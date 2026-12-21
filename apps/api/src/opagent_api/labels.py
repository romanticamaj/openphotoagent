"""Final labels, the review queue and search indexing (02 §3.2, 03 §3.3 「其他／不確定」, 05 §2; REV-*, ORG-009/010).

Precedence (CORE-RULE-010): a human correction/approval of the asset wins; a "skip the rest" in this job means
``other``; otherwise the model decision re-derived from stored stages (ADR-0001), where anything not accepted
goes to 「其他」 (REV-004).
"""

from __future__ import annotations

from typing import Any

from opagent_core.decide import Policy, VlmResult, decide, redecide
from opagent_core.ids import uuid7
from opagent_db.schema import asset, event, index_outbox, job, job_item, result, review, search_doc
from sqlalchemy import and_, func, insert, select, true, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from .db import write_setting

LOCAL_TZ = "Asia/Taipei"  # the planner's zone for dates (05 §2.3)


def emit(c: Any, kind: str, payload: dict[str, Any]) -> None:
    c.execute(insert(event).values(kind=kind, payload=payload))


def model_outcome(raw: dict[str, Any] | None, category: str | None, confidence: float | None, policy: Policy) -> Any:
    stages = ((raw or {}).get("output") or {}).get("stages")
    if stages:
        return redecide(stages, policy)
    return decide(vlm=VlmResult(category or "other", confidence or 0.0), policy=policy)


# The wizard numbers categories locally (c1, c2…). Identical keys in two vocabularies do not
# represent the same judgement. Examples can be refined without changing the vocabulary.
_Domain = tuple[tuple[str, str, str], ...] | None


def _domain(params: dict[str, Any] | None) -> _Domain:
    if not params or params.get("preset") != "custom":
        return None
    return tuple(sorted((x["key"], x["name"], x.get("description") or "") for x in params.get("categories") or []))


def _job_domain(c: Any, job_id: str | None) -> _Domain:
    if job_id is None:
        return None
    return _domain(c.execute(select(job.c.params).where(job.c.id == job_id)).scalar())


def pending_in_scope(c: Any, asset_id: str, domain: _Domain = None) -> list[str]:
    rows = c.execute(
        select(review.c.id, job.c.params)
        .outerjoin(job, job.c.id == review.c.job_id)
        .where(review.c.asset_id == asset_id, review.c.status == "pending")
    )
    return [r.id for r in rows if _domain(r.params) == domain]


def human_label(c: Any, asset_id: str, job_id: str | None) -> dict[str, Any] | None:
    return _human_label(c, asset_id, job_id, _job_domain(c, job_id))


def _human_label(c: Any, asset_id: str, job_id: str | None, domain: _Domain) -> dict[str, Any] | None:
    for r in c.execute(  # the latest person-given category; tag-only corrections don't count
        select(review, job.c.params)
        .outerjoin(job, job.c.id == review.c.job_id)
        .where(review.c.asset_id == asset_id, review.c.status.in_(("corrected", "approved")))
        .order_by(review.c.resolved_at.desc().nulls_last(), review.c.created_at.desc(), review.c.id.desc())
    ):
        cat = (r.corrected or {}).get("category") or (r.suggested or {}).get("category")
        if not cat or _domain(r.params) != domain:
            continue
        if domain is not None and cat != "other" and not any(key == cat for key, _, _ in domain):
            continue
        return {"category": cat, "source": r.source or "review"}
    if job_id is not None:
        s = c.execute(
            select(review.c.id).where(
                review.c.asset_id == asset_id, review.c.job_id == job_id, review.c.status == "skipped"
            )
        ).first()
        if s is not None:
            return {"category": "other", "source": "review_skip"}
    return None


def on_result(st: Any, c: Any, job_id: str, asset_id: str, result_id: str, out: dict[str, Any]) -> None:
    """Called for every new model result: review queue for needs_review, search index outbox."""
    domain = _job_domain(c, job_id)
    pending = pending_in_scope(c, asset_id, domain)
    if pending:  # only retire a question replaced in the same vocabulary (IMP-024)
        c.execute(
            update(review)
            .where(review.c.id.in_(pending), review.c.status == "pending", review.c.job_id != job_id)
            .values(status="superseded", resolved_at=st.clock.now())
        )
    if out.get("decision") == "needs_review" and _human_label(c, asset_id, job_id, domain) is None:
        exists = c.execute(select(review.c.id).where(review.c.asset_id == asset_id, review.c.job_id == job_id)).first()
        if exists is None:
            rid = uuid7(st.clock)
            stages = out.get("stages") or {}
            c.execute(
                insert(review).values(
                    id=rid,
                    asset_id=asset_id,
                    job_id=job_id,
                    result_id=result_id,
                    status="pending",
                    reason=out.get("reason") or "low_confidence",
                    suggested={
                        "category": out.get("category"),
                        "confidence": out.get("confidence"),
                        "candidates": stages.get("hints") or [],
                    },
                )
            )
            emit(c, "review.created", {"review_id": rid, "job_id": job_id, "asset_id": asset_id})
    c.execute(insert(index_outbox).values(asset_id=asset_id))


_TOK: Any = None


def tokenizer() -> Any:
    """One tokenizer per process: vocabulary aliases + built-in category names as custom words (05 §1.3)."""
    global _TOK
    if _TOK is None:
        from opagent_search.tokenize import Tokenizer

        from .organize import preset

        words = [c.get("zh-TW", "") for c in preset("by-content-12").categories] + [
            c.get("en", "") for c in preset("by-content-12").categories
        ]
        _TOK = Tokenizer(custom_words=[w for w in words if w])
    return _TOK


def _scope_keys(c: Any, asset_id: str) -> list[str]:
    from opagent_db.schema import asset_location

    keys: set[str] = set()
    for src, rel in c.execute(
        select(asset_location.c.source_id, asset_location.c.rel_path).where(
            asset_location.c.asset_id == asset_id, asset_location.c.missing.is_(False)
        )
    ):
        parts = rel.split("/")[:-1]
        keys.add(f"src:{src}:/")
        for i in range(1, len(parts) + 1):
            keys.add(f"src:{src}:/" + "/".join(parts[:i]))
    return sorted(keys)


def _tag_key(tok: Any, t: str) -> str:
    """Canonical key for a tag label (alias → ``animal.cat``); unknown tags keep their normalised form."""
    if "." in t and t.isascii():
        return t
    k = tok.tag_key(t)
    if k:
        return str(k)
    from opagent_search.tokenize import normalize

    return normalize(t).strip()


def _human_tags(c: Any, asset_id: str) -> list[str] | None:
    """Latest explicit tag edit. No edit (None) and clearing all tags ([]) have different meanings."""
    row = c.execute(
        select(review.c.corrected)
        .where(
            review.c.asset_id == asset_id,
            review.c.status.in_(("corrected", "approved")),
            review.c.corrected.op("?")("tags"),
        )
        .order_by(review.c.resolved_at.desc().nulls_last(), review.c.created_at.desc(), review.c.id.desc())
        .limit(1)
    ).scalar()
    return list(row["tags"]) if row and isinstance(row.get("tags"), list) else None


def _human_caption(c: Any, asset_id: str) -> str | None:
    """Latest caption a person (or an assistant on their behalf) wrote. It was stored but never shown
    (MCP-TOOL-036)."""
    row = c.execute(
        select(review.c.corrected)
        .where(
            review.c.asset_id == asset_id,
            review.c.status.in_(("corrected", "approved")),
            review.c.corrected.op("?")("caption"),
        )
        .order_by(review.c.resolved_at.desc().nulls_last(), review.c.created_at.desc(), review.c.id.desc())
        .limit(1)
    ).scalar()
    return str(row["caption"]) if row and isinstance(row.get("caption"), str) else None


def _library_result(c: Any, asset_id: str) -> Any:
    """Private categorisation jobs must not replace a library's model labels."""
    return c.execute(
        select(result)
        .outerjoin(job_item, job_item.c.id == result.c.job_item_id)
        .outerjoin(job, job.c.id == job_item.c.job_id)
        .where(result.c.asset_id == asset_id, job.c.params["preset"].astext.is_distinct_from("custom"))
        .order_by(result.c.created_at.desc(), result.c.id.desc())
        .limit(1)
    ).first()


def append_tags(c: Any, asset_id: str, additions: list[str]) -> list[str]:
    """Build one corrected snapshot per photo. A different photo in the batch may have different tags."""
    current = _human_tags(c, asset_id)
    if current is None:
        latest = _library_result(c, asset_id)
        current = (latest.tags or []) if latest else []
    tok = tokenizer()
    values: dict[str, str] = {}
    for name in [*current, *additions]:
        key = _tag_key(tok, name)
        if key:
            values.setdefault(key, name)
    return list(values.values())


def _person_fields(c: Any, asset_id: str) -> dict[str, Any]:
    from .faces import person_fields

    return person_fields(c, asset_id)


def index_asset(c: Any, asset_id: str) -> None:
    """Rebuild one search_doc row: latest model result + human label, facets, scope keys, weighted tsvector."""
    from opagent_db.schema import asset, asset_location
    from sqlalchemy import text as sqltext

    a = c.execute(select(asset).where(asset.c.id == asset_id)).first()
    if a is None:
        return
    res = _library_result(c, asset_id)
    caption = res.caption if res else None
    tags = [str(t) for t in (res.tags or [])] if res else []
    cat, conf = (res.category, res.confidence) if res else (None, None)
    review_state = None
    if res is not None:
        o = model_outcome(res.raw, res.category, res.confidence, Policy())
        cat = o.category if o.decision == "accepted" else ("other" if o.decision == "other" else cat)
        review_state = o.decision
    hr = c.execute(
        select(review)
        .outerjoin(job, job.c.id == review.c.job_id)
        .where(
            review.c.asset_id == asset_id,
            review.c.status.in_(("corrected", "approved")),
            job.c.params["preset"].astext.is_distinct_from("custom"),
        )
        .order_by(review.c.resolved_at.desc().nulls_last(), review.c.created_at.desc(), review.c.id.desc())
        .limit(1)
    ).first()
    if hr is not None:
        # Resolve each field independently. Tag-only edits must not undo a previous category, or vice versa.
        human = human_label(c, asset_id, None)
        if human is not None:
            cat = human["category"]
        edited = _human_tags(c, asset_id)
        if edited is not None:
            tags = edited
        said = _human_caption(c, asset_id)
        if said is not None:
            caption = said
        review_state = hr.status
    tok = tokenizer()
    keys = sorted({_tag_key(tok, t) for t in tags} - {""})
    rel = c.execute(select(asset_location.c.rel_path).where(asset_location.c.asset_id == asset_id).limit(1)).scalar()
    doc = tok.document(caption=caption, tags=tags, category=cat, path=rel)
    en = " ".join(w for w in (caption or "").lower().split() if w.isascii())
    taken = a.taken_at
    if taken is None and getattr(a, "local_at", None) is not None:
        # no capture date: the file time the timeline places it by, so a date search finds what the timeline shows
        # (SRCH-IDX-010: 「11月」 found 0 of the 80 photos the timeline had in 2026-11)
        from zoneinfo import ZoneInfo

        taken = a.local_at.replace(tzinfo=ZoneInfo(LOCAL_TZ))
    vals = {
        "workspace_id": a.workspace_id,
        "caption": caption,
        "tags": keys,
        "tag_labels": tags,
        "category": cat,
        "taken_at": taken,
        "taken_year": taken.year if taken else None,
        "date_source": a.date_source,
        "scope_keys": _scope_keys(c, asset_id),
        **_person_fields(c, asset_id),
        "review_state": review_state,
        "confidence": conf,
        "body": " ".join(doc["A"] + doc["B"] + doc["C"] + doc["D"]),
    }
    c.execute(
        pg_insert(search_doc)
        .values(asset_id=asset_id, **vals)
        .on_conflict_do_update(index_elements=["asset_id"], set_={**vals, "updated_at": func.now()})
    )
    c.execute(
        sqltext(
            "UPDATE search_doc SET tsv = setweight(array_to_tsvector(CAST(:a AS text[])), 'A') "
            "|| setweight(array_to_tsvector(CAST(:b AS text[])), 'B') || setweight(to_tsvector('english', :en), 'B') "
            "|| setweight(array_to_tsvector(CAST(:c AS text[])), 'C') "
            "|| setweight(array_to_tsvector(CAST(:d AS text[])), 'D') "
            "WHERE asset_id = :id"
        ),
        {"a": doc["A"], "b": doc["B"], "en": en, "c": doc["C"], "d": doc["D"], "id": asset_id},
    )


INDEX_PAGE = 10_000


def drain_index_snapshot(c: Any) -> None:
    """Publish a whole batch before returning, without chasing unrelated later arrivals forever."""
    through = c.execute(select(func.max(index_outbox.c.id))).scalar()
    if through is not None:
        while drain_index(c, through=through) == INDEX_PAGE:
            pass


def drain_index(c: Any, limit: int = INDEX_PAGE, *, through: int | None = None) -> int:
    """index_outbox → search_doc, in order (02 §10, ORG-009, SRCH-SEM-006)."""
    rows = c.execute(
        select(index_outbox.c.id, index_outbox.c.asset_id)
        .where(index_outbox.c.processed_at.is_(None), index_outbox.c.id <= through if through is not None else true())
        .order_by(index_outbox.c.id)
        .limit(limit)
        .with_for_update(skip_locked=True)
    ).all()
    for asset_id in dict.fromkeys(r.asset_id for r in rows):
        index_asset(c, asset_id)
    if rows:
        c.execute(
            update(index_outbox).where(index_outbox.c.id.in_([r.id for r in rows])).values(processed_at=func.now())
        )
    return len(rows)


def workspace_policy(c: Any) -> Policy:
    """Thresholds the user applied (e.g. from a benchmark, BENCH-003). Only decisions change; no re-inference."""
    from opagent_db.schema import workspace

    cur = c.execute(select(workspace.c.settings).where(workspace.c.id == "default")).scalar() or {}
    th = (cur.get("thresholds") or {}).get("default") or {}
    base = Policy()
    accept = float(th.get("accept", base.accept))
    return Policy(accept=accept, review=min(base.review, accept))


def labels_for(c: Any, job_id: str, policy: Policy | None = None) -> dict[str, dict[str, Any]]:
    pol = policy or workspace_policy(c)
    domain = _job_domain(c, job_id)
    rows = c.execute(
        select(job_item.c.asset_id, result.c.category, result.c.confidence, result.c.raw)
        .join(result, result.c.id == job_item.c.result_id)
        .where(job_item.c.job_id == job_id)
    ).all()
    out = {}
    for r in rows:
        o = model_outcome(r.raw, r.category, r.confidence, pol)
        hl = _human_label(c, r.asset_id, job_id, domain)
        if hl:
            out[r.asset_id] = {
                "category_key": hl["category"],
                "decision": "accepted",
                "confidence": 1.0,
                "source": hl["source"],
            }
        else:
            out[r.asset_id] = {
                "category_key": o.category if o.decision == "accepted" else "other",
                "decision": o.decision,
                "confidence": o.confidence,
                "source": o.source,
            }
    return out


def review_view(r: Any, c: Any) -> dict[str, Any]:
    final = None
    if r.status in ("corrected", "approved"):
        final = {
            "category": (r.corrected or {}).get("category") or (r.suggested or {}).get("category"),
            "source": r.source or "review",
        }
    elif r.status == "skipped":
        final = {"category": "other", "source": r.source or "review_skip"}
    ch = c.execute(select(asset.c.content_hash).where(asset.c.id == r.asset_id)).scalar()
    return {
        "id": r.id,
        "asset_id": r.asset_id,
        "ch": ch,
        "job_id": r.job_id,
        "status": r.status,
        "reason": r.reason,
        "suggested": r.suggested,
        "final": final,
        "created_at": r.created_at.isoformat() if r.created_at else None,
    }


def resolve(st: Any, c: Any, review_id: str, action: str, category: str | None = None, source: str = "review") -> Any:
    r = c.execute(select(review).where(review.c.id == review_id).with_for_update()).first()
    if r is None:
        return None
    status = {"accept": "approved", "correct": "corrected", "skip": "skipped"}[action]
    vals: dict[str, Any] = {"status": status, "resolved_at": st.clock.now(), "source": source}
    if action == "correct":
        vals["corrected"] = {"category": category}
    c.execute(update(review).where(review.c.id == review_id).values(**vals))
    c.execute(insert(index_outbox).values(asset_id=r.asset_id))
    emit(c, "review.resolved", {"review_id": review_id, "job_id": r.job_id, "status": status})
    return c.execute(select(review).where(review.c.id == review_id)).first()


def skip_rest(st: Any, c: Any, job_id: str) -> int:
    res = c.execute(
        update(review)
        .where(and_(review.c.job_id == job_id, review.c.status == "pending"))
        .values(status="skipped", source="review_skip", resolved_at=st.clock.now())
        .returning(review.c.asset_id)
    ).all()
    for r in res:
        c.execute(insert(index_outbox).values(asset_id=r.asset_id))
    emit(c, "review.skipped_rest", {"job_id": job_id, "n": len(res)})
    return len(res)


RETOKENIZE_BATCH = 500


def retokenize(st: Any) -> int:
    """When the search tokenizer changed (TOKENIZER_VERSION), every photo's text is indexed again (SRCH-TOK-012).
    Returns how many photos were queued; the drain runs in batches so a big library does not hold one transaction."""
    from opagent_db.schema import workspace
    from opagent_search.tokenize import TOKENIZER_VERSION

    with st.engine.begin() as c:
        cur = c.execute(select(workspace.c.settings).where(workspace.c.id == "default")).scalar()
        if cur is None or cur.get("search_tokenizer") == TOKENIZER_VERSION:
            return 0
        n = c.execute(select(func.count()).select_from(search_doc)).scalar_one()
        c.execute(index_outbox.insert().from_select(["asset_id"], select(search_doc.c.asset_id)))
        write_setting(c, "default", "search_tokenizer", TOKENIZER_VERSION)
    while True:
        with st.engine.begin() as c:
            if not drain_index(c, limit=RETOKENIZE_BATCH):
                break
    return int(n or 0)
