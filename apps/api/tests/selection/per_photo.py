"""How a batch of labels was written until it was made set-based: one photo at a time, some fifteen statements each. Kept
as what LABEL-020 compares with, so it is not to be tidied up or sped up."""

from typing import Any

from opagent_api.faces import person_fields
from opagent_api.labels import (
    LOCAL_TZ,
    _Domain,
    _domain,
    _tag_key,
    emit,
    model_outcome,
    tokenizer,
)
from opagent_core.decide import Policy
from opagent_db.schema import index_outbox, job, job_item, result, review, search_doc
from sqlalchemy import func, insert, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert


def batch(st: Any, c: Any, ids: list[str], category: str | None, additions: list[str] | None) -> None:
    for aid in ids:
        tags = append_tags(c, aid, additions) if additions else None
        apply_correction(st, c, aid, category, tags, reason="batch")
    drain(c)


def drain(c: Any) -> None:
    q = select(index_outbox.c.id, index_outbox.c.asset_id).where(index_outbox.c.processed_at.is_(None))
    rows = c.execute(q.order_by(index_outbox.c.id)).all()
    for asset_id in dict.fromkeys(r.asset_id for r in rows):
        index_asset(c, asset_id)
    c.execute(update(index_outbox).where(index_outbox.c.id.in_([r.id for r in rows])).values(processed_at=func.now()))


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


def pending_in_scope(c: Any, asset_id: str, domain: _Domain = None) -> list[str]:
    rows = c.execute(
        select(review.c.id, job.c.params)
        .outerjoin(job, job.c.id == review.c.job_id)
        .where(review.c.asset_id == asset_id, review.c.status == "pending")
    )
    return [r.id for r in rows if _domain(r.params) == domain]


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
        human = _human_label(c, asset_id, None, None)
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
        **person_fields(c, asset_id),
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


def apply_correction(
    st: Any,
    c: Any,
    asset_id: str,
    category: str | None,
    tags: list[str] | None,
    reason: str,
    caption: str | None = None,
    note: str | None = None,
) -> str:
    """A person's label for one photo: a corrected review that wins over the model and resolves pending ones."""
    from opagent_core.ids import uuid7
    from opagent_db.schema import index_outbox

    rid = uuid7(st.clock)
    corrected: dict[str, Any] = {}
    if category is not None:
        corrected["category"] = category
    if tags is not None:
        corrected["tags"] = tags
    if caption is not None:
        corrected["caption"] = caption
    if note:
        corrected["note"] = note[:500]
    c.execute(
        insert(review).values(
            id=rid,
            asset_id=asset_id,
            status="corrected",
            reason=reason,
            source=reason,
            corrected=corrected,
            resolved_at=st.clock.now(),
        )
    )
    if category is not None:
        for pending_id in pending_in_scope(c, asset_id):
            resolve(st, c, pending_id, "correct", category, source=reason)
    emit(c, "asset.labels_changed", {"asset_id": asset_id, "category": category})
    c.execute(insert(index_outbox).values(asset_id=asset_id))
    return rid
