"""Final labels, the review queue and search indexing (02 §3.2, 03 §3.3 「其他／不確定」, 05 §2; REV-*, ORG-009/010).

Precedence (CORE-RULE-010): a human correction/approval of the asset wins; a "skip the rest" in this job means
``other``; otherwise the model decision re-derived from stored stages (ADR-0001), where anything not accepted
goes to 「其他」 (REV-004).
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from typing import Any

from opagent_core.decide import Policy, VlmResult, decide, redecide
from opagent_core.ids import uuid7
from opagent_db.schema import asset, event, index_outbox, job, job_item, result, review, search_doc
from sqlalchemy import ARRAY, BigInteger, Text, and_, any_, cast, func, insert, select, text, true, update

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


def _given_category(answers: list[Any], domain: _Domain) -> dict[str, Any] | None:
    """The latest person-given category in this vocabulary; tag-only corrections don't count."""
    for r in answers:
        cat = (r.corrected or {}).get("category") or (r.suggested or {}).get("category")
        if not cat or _domain(r.params) != domain:
            continue
        if domain is not None and cat != "other" and not any(key == cat for key, _, _ in domain):
            continue
        return {"category": cat, "source": r.source or "review"}
    return None


def _human_label(c: Any, asset_id: str, job_id: str | None, domain: _Domain) -> dict[str, Any] | None:
    given = _given_category(_answers(c, [asset_id]).get(asset_id, []), domain)
    if given is not None:
        return given
    if job_id is not None:
        s = c.execute(
            select(review.c.id).where(
                review.c.asset_id == asset_id, review.c.job_id == job_id, review.c.status == "skipped"
            )
        ).first()
        if s is not None:
            return {"category": "other", "source": "review_skip"}
    return None


def _human_labels(c: Any, ids: list[str], job_id: str, domain: _Domain) -> dict[str, dict[str, Any]]:
    """``_human_label`` for all photos of a job, a page at a time: a draft is rendered after every answer (REV-120)."""
    skipped = select(review.c.asset_id).where(review.c.job_id == job_id, review.c.status == "skipped")
    out: dict[str, dict[str, Any]] = {a: {"category": "other", "source": "review_skip"} for a in c.scalars(skipped)}
    for page in _pages(ids):
        for a, answers in _answers(c, page).items():
            if (given := _given_category(answers, domain)) is not None:
                out[a] = given
    return out


def on_result(st: Any, c: Any, job_id: str, asset_id: str, result_id: str, out: dict[str, Any]) -> None:
    """Called for every new model result: review queue for needs_review, search index outbox."""
    c.execute(insert(index_outbox).values(asset_id=asset_id))
    _ask(st, c, job_id, asset_id, result_id, _judged(out, job_policy(c, job_id)))


def on_repeat(st: Any, c: Any, job_id: str, asset_id: str, result_id: str) -> None:
    """Another job stored this photo's result first and it was kept (Q-005): this job still has to ask (REV-113)."""
    raw = c.execute(select(result.c.raw).where(result.c.id == result_id)).scalar()
    out = _judged((raw or {}).get("output") or {}, job_policy(c, job_id))
    if out.get("decision") == "needs_review":
        _ask(st, c, job_id, asset_id, result_id, out)


def _judged(out: dict[str, Any], policy: Policy) -> dict[str, Any]:
    """The worker decided with the default thresholds. What is asked follows those of the plan, as its folders do."""
    if not out.get("stages"):
        return out
    o = redecide(out["stages"], policy)
    return {**out, "decision": o.decision, "category": o.category, "confidence": o.confidence, "reason": o.reason}


def on_sample(c: Any, asset_id: str) -> None:
    """A new result of a preview: it can be searched, and is no question. The plan asks (REV-109)."""
    c.execute(insert(index_outbox).values(asset_id=asset_id))


def _ask(st: Any, c: Any, job_id: str, asset_id: str, result_id: str, out: dict[str, Any]) -> None:
    domain = _job_domain(c, job_id)
    pending = pending_in_scope(c, asset_id, domain)
    # accepted only because this plan's thresholds are looser: another plan's question is still one (REV-113)
    usual = _judged(out, workspace_policy(c))
    settled = out.get("decision") == "needs_review" or usual.get("decision") != "needs_review"
    if pending and settled:  # only retire a question replaced in the same vocabulary (IMP-024)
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


def ask_known(st: Any, c: Any, job_id: str) -> None:
    """A plan that reuses earlier results asks about the uncertain ones as if they were new (REV-110): they went to
    「其他」 without a word. What a person answered stands, 「略過」 too."""
    known = {
        r.asset_id: r
        for r in c.execute(
            select(job_item.c.asset_id, result.c.id, result.c.raw)
            .join(result, result.c.id == job_item.c.result_id)
            .where(job_item.c.job_id == job_id, job_item.c.status == "cached")
        )
    }
    if not known:
        return
    domain = _job_domain(c, job_id)
    policy = job_policy(c, job_id)
    passed = {
        r.asset_id
        for ids in _pages(known)
        for r in c.execute(
            select(review.c.asset_id, job.c.params)
            .outerjoin(job, job.c.id == review.c.job_id)
            .where(_in(review.c.asset_id, ids), review.c.status == "skipped")
        )
        if _domain(r.params) == domain
    }
    for asset_id, label in labels_for(c, job_id).items():
        r = known.get(asset_id)
        if r is not None and label["decision"] == "needs_review" and asset_id not in passed:
            out = _judged((r.raw or {}).get("output") or {}, policy)
            _ask(st, c, job_id, asset_id, r.id, {**out, "decision": "needs_review"})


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


def _scope_keys(places: Iterable[tuple[str, str]]) -> list[str]:
    keys: set[str] = set()
    for src, rel in places:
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


BATCH = 1000  # photos in one statement


def _pages(ids: Iterable[str]) -> Iterable[list[str]]:
    all_ids = list(ids)
    for at in range(0, len(all_ids), BATCH):
        yield all_ids[at : at + BATCH]


def _in(col: Any, ids: list[str]) -> Any:
    """One array: ``IN`` binds each id and stops at 65,535."""
    return col == any_(cast(ids, ARRAY(Text)))


def _newest_first() -> tuple[Any, ...]:
    return review.c.resolved_at.desc().nulls_last(), review.c.created_at.desc(), review.c.id.desc()


def _answers(c: Any, ids: list[str], *only: Any) -> dict[str, list[Any]]:
    """What people said about each photo, the latest first, with the parameters of the job it was asked in."""
    out: dict[str, list[Any]] = {}
    for r in c.execute(
        select(review, job.c.params)
        .outerjoin(job, job.c.id == review.c.job_id)
        .where(_in(review.c.asset_id, ids), review.c.status.in_(("corrected", "approved")), *only)
        .order_by(review.c.asset_id, *_newest_first())
    ):
        out.setdefault(r.asset_id, []).append(r)
    return out


def _said(answers: list[Any], field: str, kind: type) -> Any:
    """The latest answer that has this field. For tags, no answer (None) and clearing them all ([]) differ. A caption
    a person (or an assistant on their behalf) wrote was stored but never shown (MCP-TOOL-036)."""
    r = next((r for r in answers if isinstance(r.corrected, dict) and field in r.corrected), None)
    return r.corrected[field] if r is not None and isinstance(r.corrected[field], kind) else None


def library_labels(c: Any, ids: list[str]) -> dict[str, tuple[str | None, bool]]:
    """(category key, whether that is settled) for photos no job of this plan analysed: the same rules as
    ``labels_for`` — a person's answer first, a suggestion nobody confirmed is 「其他」 — over the library's results."""
    pol = workspace_policy(c)
    results = _library_results(c, ids, result.c.category, result.c.confidence, result.c.raw)
    answers = _answers(c, ids)
    out: dict[str, tuple[str | None, bool]] = {}
    for a in ids:
        human = _given_category(answers.get(a, []), None)
        res = results.get(a)
        if human is not None:
            out[a] = (human["category"], True)
        elif res is None:
            out[a] = (None, True)
        else:
            o = model_outcome(res.raw, res.category, res.confidence, pol)
            out[a] = (o.category if o.decision == "accepted" else "other", o.decision != "needs_review")
    return out


def person_answered(c: Any, ids: list[str]) -> dict[str, set[str]]:
    """The fields of each photo whose standing answer is a person's: approved, corrected or skipped in the app, not
    what an AI assistant wrote through MCP (its reviews say ``mcp:<client>``)."""
    latest: dict[tuple[str, str], bool] = {}
    for r in c.execute(
        select(review, job.c.params)
        .outerjoin(job, job.c.id == review.c.job_id)
        .where(_in(review.c.asset_id, ids), review.c.status.in_(("corrected", "approved", "skipped")))
        .order_by(review.c.asset_id, *_newest_first())
    ):
        said = r.corrected if isinstance(r.corrected, dict) else {}
        fields = {f for f in ("tags", "caption") if f in said}
        # an answer in a one-off job's own categories says nothing about the library's (_given_category)
        if _domain(r.params) is None and (r.status != "corrected" or said.get("category")):
            fields.add("category")
        for f in fields:
            latest.setdefault((r.asset_id, f), not str(r.source or "").startswith("mcp:"))
    out: dict[str, set[str]] = {}
    for (a, f), person in latest.items():
        if person:
            out.setdefault(a, set()).add(f)
    return out


def _library_results(c: Any, ids: list[str], *cols: Any) -> dict[str, Any]:
    """The newest model result of each photo. Private categorisation jobs must not replace a library's model labels."""
    rows = c.execute(
        select(result.c.asset_id, *cols)
        .distinct(result.c.asset_id)
        .outerjoin(job_item, job_item.c.id == result.c.job_item_id)
        .outerjoin(job, job.c.id == job_item.c.job_id)
        .where(_in(result.c.asset_id, ids), job.c.params["preset"].astext.is_distinct_from("custom"))
        .order_by(result.c.asset_id, result.c.created_at.desc(), result.c.id.desc())
    )
    return {r.asset_id: r for r in rows}


def _appended(c: Any, ids: list[str], additions: list[str]) -> dict[str, list[str]]:
    """The whole tag set of each photo once these are added: different photos of a batch may have different tags."""
    edits = _answers(c, ids, review.c.corrected.op("?")("tags"))
    found = _library_results(c, ids, result.c.tags)
    tok = tokenizer()
    keys: dict[str, str] = {}
    out = {}
    for a in ids:
        current = _said(edits.get(a, []), "tags", list)
        if current is None:
            current = (found[a].tags or []) if a in found else []
        values: dict[str, str] = {}
        for name in [*current, *additions]:
            if name not in keys:
                keys[name] = _tag_key(tok, name)
            if keys[name]:
                values.setdefault(keys[name], name)
        out[a] = list(values.values())
    return out


def correct_many(st: Any, c: Any, items: list[tuple[str, dict[str, Any]]], reason: str) -> list[str]:
    """What a person says about each photo (asset, {category, tags, caption, note}): a corrected review that wins over
    the model, and with a category answers the questions still open about it. The review ids, in order. The caller
    drains the index."""
    now = st.clock.now()
    rids = [uuid7(st.clock) for _ in items]
    asked = [a for a, said in items if said.get("category") is not None]
    open_: dict[str, list[Any]] = {}
    if asked:
        for r in c.execute(
            select(review.c.id, review.c.asset_id, review.c.job_id, job.c.params)
            .outerjoin(job, job.c.id == review.c.job_id)
            .where(_in(review.c.asset_id, asked), review.c.status == "pending")
            .order_by(review.c.id)
            .with_for_update(of=review)
        ):
            if _domain(r.params) is None:
                open_.setdefault(r.asset_id, []).append(r)
    events: list[tuple[str, dict[str, Any]]] = []
    answered: list[tuple[str, Any]] = []
    queued: list[str] = []
    for a, said in items:
        category = said.get("category")
        for r in open_.pop(a, []) if category is not None else []:
            answered.append((r.id, category))
            events.append(("review.resolved", {"review_id": r.id, "job_id": r.job_id, "status": "corrected"}))
            queued.append(a)
        events.append(("asset.labels_changed", {"asset_id": a, "category": category}))
        queued.append(a)
    c.execute(
        text(
            "INSERT INTO review(id, asset_id, status, reason, source, corrected, resolved_at)"
            " SELECT i, a, 'corrected', :why, :why, v, :now"
            " FROM unnest(CAST(:i AS text[]), CAST(:a AS text[]), CAST(:v AS jsonb[])) t(i, a, v)"
        ),
        {"i": rids, "a": [a for a, _s in items], "v": [json.dumps(s) for _a, s in items], "why": reason, "now": now},
    )
    if answered:
        c.execute(
            text(
                "UPDATE review SET status = 'corrected', resolved_at = :now, source = :why,"
                " corrected = jsonb_build_object('category', t.k)"
                " FROM unnest(CAST(:i AS text[]), CAST(:k AS text[])) t(i, k) WHERE review.id = t.i"
            ),
            {"i": [i for i, _k in answered], "k": [k for _i, k in answered], "why": reason, "now": now},
        )
    c.execute(
        text(
            "INSERT INTO event(kind, payload) SELECT k, p"
            " FROM unnest(CAST(:k AS text[]), CAST(:p AS jsonb[])) WITH ORDINALITY t(k, p, n) ORDER BY n"
        ),
        {"k": [k for k, _p in events], "p": [json.dumps(p) for _k, p in events]},
    )
    enqueue(c, queued)
    return rids


def enqueue(c: Any, ids: list[str]) -> None:
    """These photos' search entries are out of date."""
    c.execute(
        text(
            "INSERT INTO index_outbox(asset_id) SELECT a"
            " FROM unnest(CAST(:a AS text[])) WITH ORDINALITY t(a, n) ORDER BY n"
        ),
        {"a": ids},
    )


def label_many(st: Any, c: Any, ids: list[str], category: str | None, additions: list[str] | None, reason: str) -> None:
    """A category and more tags for each of these photos, searchable when this returns. The rows are those of one photo
    at a time (LABEL-020); 3,214 photos took 17 s that way."""
    for page in _pages(ids):
        tags = _appended(c, page, additions) if additions else {}
        said = {k: v for k, v in (("category", category),) if v is not None}
        correct_many(st, c, [(a, {**said, **({"tags": tags[a]} if a in tags else {})}) for a in page], reason)
    drain_index_snapshot(c)


def _people(c: Any, ids: list[str]) -> dict[str, dict[str, Any]]:
    """``faces.person_fields`` for many photos."""
    from .faces import fsettings

    if not fsettings(c).get("enabled"):
        return {}
    rows = c.execute(
        text(
            "SELECT a.id, ARRAY(SELECT DISTINCT f.person_id FROM face f JOIN person p ON p.id = f.person_id"
            "   AND p.status <> 'ignored' AND p.merged_into IS NULL"
            "  WHERE f.asset_id = a.id AND f.state IN ('auto', 'confirmed')) AS person_ids,"
            " ARRAY(SELECT DISTINCT s.person_id FROM face f JOIN face_assignment s ON s.face_id = f.id"
            "   AND s.superseded_at IS NULL AND s.kind = 'suggested'"
            "  JOIN person p ON p.id = s.person_id AND p.status <> 'ignored' AND p.merged_into IS NULL"
            "  WHERE f.asset_id = a.id) AS person_ids_suggested,"
            " (SELECT count(*) FROM face f WHERE f.asset_id = a.id AND f.quality_tier >= 1) AS face_count"
            " FROM unnest(CAST(:a AS text[])) a(id)"
        ),
        {"a": ids},
    )
    return {
        r.id: {
            "person_ids": sorted(r.person_ids),
            "person_ids_suggested": sorted(r.person_ids_suggested),
            "face_count": int(r.face_count),
        }
        for r in rows
    }


NO_PEOPLE = {"person_ids": None, "person_ids_suggested": None, "face_count": None}


def index_asset(c: Any, asset_id: str) -> None:
    index_assets(c, [asset_id])


def index_assets(c: Any, asset_ids: Iterable[str]) -> None:
    """Rebuild these photos' search_doc rows: latest model result + human labels, facets, scope keys, weighted
    tsvector. A page of photos takes the same few statements as one (LABEL-021)."""
    for page in _pages(sorted(set(asset_ids))):  # one order, so that two of these never wait for each other
        _index_page(c, page)


# the columns of a search entry, as the JSON records they are sent in
_DOC = {
    "asset_id": "text",
    "workspace_id": "text",
    "caption": "text",
    "tags": "text[]",
    "tag_labels": "jsonb",
    "category": "text",
    "taken_at": "timestamptz",
    "taken_year": "int",
    "date_source": "text",
    "scope_keys": "text[]",
    "person_ids": "text[]",
    "person_ids_suggested": "text[]",
    "face_count": "int",
    "review_state": "text",
    "confidence": "float8",
    "body": "text",
}
_WRITE_DOCS = (
    f"INSERT INTO search_doc({', '.join(_DOC)}, tsv) SELECT {', '.join('r.' + k for k in _DOC)},"  # noqa: S608  # nosec B608 - the names above; values are bound
    " setweight(array_to_tsvector(r.wa), 'A') || setweight(array_to_tsvector(r.wb), 'B')"
    " || setweight(to_tsvector('english', r.en), 'B') || setweight(array_to_tsvector(r.wc), 'C')"
    " || setweight(array_to_tsvector(r.wd), 'D')"
    f" FROM jsonb_to_recordset(CAST(:docs AS jsonb)) AS r({', '.join(f'{k} {t}' for k, t in _DOC.items())},"
    " wa text[], wb text[], en text, wc text[], wd text[])"
    " ON CONFLICT (asset_id) DO UPDATE SET"
    f" {', '.join(f'{k} = excluded.{k}' for k in [*_DOC, 'tsv'] if k != 'asset_id')}, updated_at = now()"
)


def _index_page(c: Any, ids: list[str]) -> None:
    from zoneinfo import ZoneInfo

    from opagent_db.schema import asset_location

    cols = (asset.c.id, asset.c.workspace_id, asset.c.taken_at, asset.c.local_at, asset.c.date_source)
    photos = c.execute(select(*cols).where(_in(asset.c.id, ids)).order_by(asset.c.id)).all()
    if not photos:
        return
    results = _library_results(
        c, ids, result.c.caption, result.c.tags, result.c.category, result.c.confidence, result.c.raw
    )
    answers = _answers(c, ids)
    people = _people(c, ids)
    places: dict[str, list[Any]] = {}
    for r in c.execute(
        select(
            asset_location.c.asset_id, asset_location.c.source_id, asset_location.c.rel_path, asset_location.c.missing
        )
        .where(_in(asset_location.c.asset_id, ids))
        .order_by(asset_location.c.id)
    ):
        places.setdefault(r.asset_id, []).append(r)
    tok = tokenizer()
    docs = []
    for a in photos:
        res = results.get(a.id)
        caption = res.caption if res else None
        tags = [str(t) for t in (res.tags or [])] if res else []
        cat, conf = (res.category, res.confidence) if res else (None, None)
        review_state = None
        if res is not None:
            o = model_outcome(res.raw, res.category, res.confidence, Policy())
            cat = o.category if o.decision == "accepted" else ("other" if o.decision == "other" else cat)
            review_state = o.decision
        said = answers.get(a.id, [])
        hr = next((r for r in said if (r.params or {}).get("preset") != "custom"), None)
        if hr is not None:
            # Resolve each field independently. Tag-only edits must not undo a previous category, or vice versa.
            human = _given_category(said, None)
            if human is not None:
                cat = human["category"]
            edited = _said(said, "tags", list)
            if edited is not None:
                tags = list(edited)
            wrote = _said(said, "caption", str)
            if wrote is not None:
                caption = wrote
            review_state = hr.status
        at = places.get(a.id, [])
        doc = tok.document(caption=caption, tags=tags, category=cat, path=at[0].rel_path if at else None)
        taken = a.taken_at
        if taken is None and a.local_at is not None:
            # no capture date: the file time the timeline places it by, so a date search finds what the timeline shows
            # (SRCH-IDX-010: 「11月」 found 0 of the 80 photos the timeline had in 2026-11)
            taken = a.local_at.replace(tzinfo=ZoneInfo(LOCAL_TZ))
        docs.append(
            {
                "asset_id": a.id,
                "workspace_id": a.workspace_id,
                "caption": caption,
                "tags": sorted({_tag_key(tok, t) for t in tags} - {""}),
                "tag_labels": tags,
                "category": cat,
                "taken_at": taken.isoformat() if taken else None,
                "taken_year": taken.year if taken else None,
                "date_source": a.date_source,
                "scope_keys": _scope_keys((r.source_id, r.rel_path) for r in at if not r.missing),
                **people.get(a.id, NO_PEOPLE),
                "review_state": review_state,
                "confidence": conf,
                "body": " ".join(doc["A"] + doc["B"] + doc["C"] + doc["D"]),
                "en": " ".join(w for w in (caption or "").lower().split() if w.isascii()),
                **{f"w{k.lower()}": doc[k] for k in "ABCD"},
            }
        )
    c.execute(text(_WRITE_DOCS), {"docs": json.dumps(docs)})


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
    if rows:
        index_assets(c, (r.asset_id for r in rows))
        done = index_outbox.c.id == any_(cast([r.id for r in rows], ARRAY(BigInteger)))
        c.execute(update(index_outbox).where(done).values(processed_at=func.now()))
    return len(rows)


def workspace_policy(c: Any) -> Policy:
    """Thresholds the user applied (e.g. from a benchmark, BENCH-003). Only decisions change; no re-inference."""
    from opagent_db.schema import workspace

    cur = c.execute(select(workspace.c.settings).where(workspace.c.id == "default")).scalar() or {}
    th = (cur.get("thresholds") or {}).get("default") or {}
    base = Policy()
    # below the floor "accept" would take photos no other rule lets through (ADR-0092)
    accept = min(1.0, max(base.min_confidence, float(th.get("accept", base.accept))))
    return Policy(accept=accept, review=min(base.review, accept))


def thresholds_of(policy: Policy) -> dict[str, float]:
    return {"accept": policy.accept, "review": policy.review}


def plan_thresholds(c: Any, chosen: dict[str, float] | None) -> dict[str, Any]:
    """What a new plan keeps: the values it was made with. Settings changed later do not move its photos (ADR-0092)."""
    if chosen is not None:
        return {**chosen, "from": "chosen"}
    policy = workspace_policy(c)
    return {**thresholds_of(policy), "from": "default" if policy == Policy() else "settings"}


def job_policy(c: Any, job_id: str) -> Policy:
    kept = c.execute(select(job.c.params["thresholds"]).where(job.c.id == job_id)).scalar()
    if not kept:  # an analysis, a preview, or a plan made before plans kept them
        return workspace_policy(c)
    return Policy(accept=float(kept["accept"]), review=float(kept["review"]))


def labels_for(c: Any, job_id: str, policy: Policy | None = None) -> dict[str, dict[str, Any]]:
    pol = policy or job_policy(c, job_id)
    domain = _job_domain(c, job_id)
    rows = c.execute(
        select(job_item.c.asset_id, result.c.category, result.c.confidence, result.c.raw)
        .join(result, result.c.id == job_item.c.result_id)
        .where(job_item.c.job_id == job_id)
    ).all()
    human = _human_labels(c, [r.asset_id for r in rows], job_id, domain)
    out = {}
    for r in rows:
        o = model_outcome(r.raw, r.category, r.confidence, pol)
        hl = human.get(r.asset_id)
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
                "suggested": o.category,
            }
    return out


BATCHED = "review_batch"  # confirmed together with others of its category (REV-095)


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


def take_back(c: Any, review_id: str) -> Any:
    """「復原上一張」 (REV-116): an answer given one at a time waits again, with nothing of it left. One confirmed in a
    batch, or skipped with the rest, was not said about this photo alone: it stays as it is."""
    r = c.execute(
        update(review)
        .where(review.c.id == review_id, review.c.status != "pending", review.c.source == "review")
        .values(status="pending", source=None, resolved_at=None, corrected=None)
        .returning(review.c.asset_id, review.c.job_id)
    ).first()
    if r is not None:
        enqueue(c, [r.asset_id])
        emit(c, "review.reopened", {"job_id": r.job_id, "n": 1})
    return c.execute(select(review).where(review.c.id == review_id)).first()


def skip_rest(st: Any, c: Any, job_id: str) -> int:
    res = c.execute(
        update(review)
        .where(and_(review.c.job_id == job_id, review.c.status == "pending"))
        .values(status="skipped", source="review_skip", resolved_at=st.clock.now())
        .returning(review.c.asset_id)
    ).all()
    enqueue(c, [r.asset_id for r in res])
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
