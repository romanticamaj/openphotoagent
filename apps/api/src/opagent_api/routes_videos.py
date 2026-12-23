"""Search a desktop's local videos. No original files, decoder, model or GPU in this process (ADR-0059)."""

from __future__ import annotations

import json
import math
import re
from datetime import date
from types import SimpleNamespace
from typing import Any, Literal

import blake3
from fastapi import APIRouter, HTTPException, Query, Request, Response
from opagent_core.video import DateTerm, split_dates
from opagent_db.schema import Vector, operation, video, video_frame, worker_task
from sqlalchemy import DateTime, Float, and_, case, cast, false, func, literal, or_, select, true, union_all
from sqlalchemy.dialects import postgresql

from . import routes_public, search, video_index, video_play
from .labels import tokenizer
from .state import AppState

router = APIRouter()
SKIP_REASONS = ("format", "cloud", "name")
DateBasis = Literal["modified", "created", "best"]


@router.get("/sources/{source_id}/videos/estimate")
def estimate(source_id: str, req: Request) -> dict[str, Any]:
    st = video_index.local_ui(req)
    with st.engine.begin() as c:
        s = video_index.checked_source(c, st, source_id)
    return dict(routes_public.worker_rpc(st, s.worker_id, "video_estimate", video_index.payload(s), timeout_s=15.0))


@router.get("/sources/{source_id}/videos/skipped")
def skipped(source_id: str, req: Request) -> dict[str, Any]:
    """Video files the last finished index left out, and why (VID-IDX-006). Names stay with the local UI: they are
    not in the Operation, which other readers may list."""
    st = video_index.local_ui(req)
    with st.engine.begin() as c:
        report = c.scalar(
            select(worker_task.c.result["skipped"])
            .join(operation, operation.c.id == worker_task.c.id)
            .where(
                worker_task.c.kind == "video_index",
                worker_task.c.payload["source_id"].astext == source_id,
                operation.c.status == "succeeded",
            )
            .order_by(operation.c.finished_at.desc(), operation.c.id.desc())
            .limit(1)
        )
    if not isinstance(report, dict) or type(report.get("total")) is not int:
        return {"total": 0, "items": []}
    rows = report.get("items") if isinstance(report.get("items"), list) else []
    items = [
        {"rel": r["rel"], "reason": r["reason"]}
        for r in rows or []
        if isinstance(r, dict) and isinstance(r.get("rel"), str) and r.get("reason") in SKIP_REASONS
    ]
    return {"total": report["total"], "items": items[:50]}


@router.post("/sources/{source_id}/videos/index", status_code=202)
def index(source_id: str, req: Request) -> dict[str, str]:
    oid = video_index.start(video_index.local_ui(req), source_id)
    return {"operation_id": oid, "task_id": oid}


def _first_per(stmt: Any, *keys: Any) -> Any:
    """PostgreSQL DISTINCT ON moved to a statement extension in SQLAlchemy 2.1. Also support 2.0 installs."""
    distinct_on = getattr(postgresql, "distinct_on", None)
    return stmt.ext(distinct_on(*keys)) if distinct_on else stmt.distinct(*keys)


def _scope(source_id: str | None, folders: list[dict[str, str]] | None) -> Any:
    """Filter before grouping and counting. The token's path already includes the source's sub_path."""
    sources = video_index.local_sources().subquery()
    stmt = select(
        video,
        sources.c.root_alias,
        sources.c.worker_id,
        sources.c.capabilities["models"]["embed"].astext.label("current_fp"),
    ).join(sources, sources.c.id == video.c.source_id)
    if source_id is not None:
        stmt = stmt.where(video.c.source_id == source_id)
    if folders is not None:
        allowed = []
        for f in folders:
            sid, path = f.get("source_id"), f.get("path")
            if not sid or not isinstance(path, str):
                continue
            inside = func.starts_with(video.c.rel_path, path.rstrip("/") + "/") if path else true()
            allowed.append(and_(video.c.source_id == sid, inside))
        stmt = stmt.where(or_(false(), *allowed))
    # Two registered sources may be nested on a single disk. The same path counts once, within the allowed rows.
    keys = sources.c.worker_id, sources.c.root_alias, video.c.rel_path
    if source_id is not None:
        return stmt.cte("visible")  # already unique by (source_id, rel_path)
    return _first_per(stmt, *keys).order_by(*keys, video.c.generation.desc(), video.c.id).cte("visible")


def _checked_dates(start: str | None, end: str | None) -> bool:
    try:
        for value in (start, end):
            if value is not None and date.fromisoformat(value).isoformat() != value:
                return False
    except ValueError:
        return False
    return not start or not end or start < end


def _stamp(columns: Any, basis: DateBasis) -> Any:
    if basis == "created":
        return columns.created_at
    if basis == "best":
        return func.coalesce(columns.created_at, columns.modified_at)
    return columns.modified_at


def _has(column: Any, term: str) -> Any:
    """A short word of Latin letters or digits must begin a word: 「cat」 is not in "vacation" (VID-019)."""
    if len(term) > 3 or not re.fullmatch("[a-z]+|[0-9]+", term):
        return func.strpos(func.lower(column), term) > 0
    if term.isdigit():
        return column.op("~")(f"(?:^|[^0-9]){term}")
    anycase = "".join(f"[{c.upper()}{c}]" for c in term)
    return column.op("~")(f"(?:^|[^A-Za-z]|[a-z](?=[A-Z])){anycase}")


def _read(q: str, today: date) -> tuple[list[DateTerm], str]:
    """(dates, the words beside them: what is to be seen). 「去年」 and its like count from today by the
    photo search's own rules; a bare year beside other words is a date too (VID-022)."""
    from opagent_search.planner import relative_dates

    if (relative := relative_dates(q, today)) is not None:
        start, end, scene = relative
        return [DateTerm("", span=(start, end))], scene
    dates, words = split_dates(q)
    rest = words.split()
    years = [w for w in rest if re.fullmatch(r"(?:19|20)\d\d", w) and int(w) <= today.year]
    if len(years) == 1 and not dates and len(rest) > 1:
        dates = [DateTerm(years[0], year=int(years[0]))]
        words = " ".join(w for w in rest if w != years[0])
    return dates, words


def _on(day: Any, term: DateTerm) -> Any:
    if term.span is not None:
        return and_(day >= term.span[0], day < term.span[1])
    parts = ((term.year, 1, 4), (term.month, 6, 2), (term.day, 9, 2))
    return and_(*(func.substr(day, at, n) == f"{value:0{n}d}" for value, at, n in parts if value is not None))


def _written(v: Any, day: Any, d: DateTerm) -> Any:
    return or_(_on(day, d), _has(v.rel_path, d.raw.lower())) if d.raw else _on(day, d)


def _metadata(v: Any, q: str, day: Any, dates: list[DateTerm], words: str) -> Any:
    if not q:
        return literal("all")
    # as it was typed, a date in a name included: 「去年」 also finds the folder 去年精選
    typed = split_dates(q)
    terms = [*typed[1].lower().split(), *(d.raw.lower() for d in typed[0])]
    names = [_has(v.name, term) for term in terms]
    paths = [_has(v.rel_path, term) for term in terms]
    beside = [_has(v.rel_path, term) for term in words.lower().split()]
    days = [func.strpos(day, term) > 0 for term in words.lower().split()]
    return case(
        (and_(*names), "name"),
        (and_(*paths), "folder"),
        (and_(*(or_(p, d) for p, d in zip(beside, days, strict=True)), *(_written(v, day, d) for d in dates)), "date"),
    )


def _visual(st: AppState, visible: Any, query: str | None, fp: str | None, wid: str | None) -> Any:
    if not query or not fp or not wid:
        return None
    space = SimpleNamespace(fingerprint=fp, model_key=fp.split("@")[0])
    bars = (search.vector_alone(st, space), search.vector_floor(st, space))
    threshold = max((value for value in bars if value is not None), default=None)
    if threshold is None:
        return None  # never claim a match without a calibrated model-specific threshold
    vec = search.query_vector(st, query, space, local_worker_id=wid)
    if not vec or not any(vec) or not all(map(math.isfinite, vec)) or len(vec) > 16_000:
        return None
    frame = video_frame.c
    # CASE guards the distance operator even if the planner pushes the threshold below the dimension predicate.
    score = case(
        (
            func.vector_dims(frame.vec) == len(vec),
            1.0 - frame.vec.op("<=>", return_type=Float)(cast(json.dumps(vec), Vector())),
        )
    )
    candidates = (
        select(frame.video_id, frame.at_ms, score.label("score"))
        .join(visible, visible.c.id == frame.video_id)
        .where(
            visible.c.fingerprint == fp,
            visible.c.worker_id == wid,
            visible.c.current_fp == fp,
            frame.vec.is_not(None),
            score >= threshold,
        )
    )
    return _first_per(candidates, frame.video_id).order_by(frame.video_id, score.desc(), frame.at_ms).subquery()


def search_videos(
    st: AppState,
    q: str = "",
    source_id: str | None = None,
    limit: int = 24,
    offset: int = 0,
    visual: bool = True,
    from_date: str | None = None,
    to_date: str | None = None,
    folders: list[dict[str, str]] | None = None,
    *,
    suggest: bool = False,
    plan_persons: bool = False,
    date_basis: DateBasis = "modified",
) -> dict[str, Any]:
    """Shared with the scoped MCP reader. Both its counters and its query vector respect the token's folders."""
    if st.multi_user:
        raise HTTPException(403, detail={"code": "LOCAL_ONLY"})
    if (
        len(q) > 200
        or "\x00" in q
        or "\x00" in (source_id or "")
        or not 1 <= limit <= 100
        or not 0 <= offset < 2**63
        or not _checked_dates(from_date, to_date)
        or date_basis not in ("modified", "created", "best")
    ):
        raise HTTPException(422, detail={"code": "INVALID_ARGUMENT"})
    q = q.strip()
    visible = _scope(source_id, folders)
    v = visible.c
    eligible = v.fingerprint == v.current_fp
    names: dict[str, str] = {}
    with st.engine.begin() as c:
        summary = c.execute(
            select(
                func.count().label("indexed"),
                func.count().filter(func.cardinality(v.frames_ms) > 0).label("previewed"),
                func.count(v.fingerprint).label("embedded"),
                func.max(v.worker_id).filter(eligible).label("wid"),
            ).select_from(visible)
        ).one()
        # Each Worker advertises a single current fingerprint. Other spaces stay in the inventory,
        # but do not count as covered by the query this Worker can answer.
        fp, current_embedded = None, 0
        if summary.wid:
            fp, current_embedded = c.execute(
                select(func.max(v.current_fp), func.count()).where(eligible, v.worker_id == summary.wid)
            ).one()
        if plan_persons and visual and q and summary.wid:
            from .faces import person_aliases

            # The scoped MCP reader never sees aliases. The desktop reads none while faces are off.
            names = person_aliases(c)

    query, raw = None, None
    dates, scene = _read(q, date.fromisoformat(search._local_today(st)))
    # a date beside a scene limits the scene, it is not part of the picture (VID-018)
    if visual and scene:
        tok = tokenizer()
        query = tok.video_vector_text(scene, person_names=names)
        if suggest and offset == 0:
            raw = tok.raw_visual_text(split_dates(q)[1], person_names=names)
    hits = _visual(st, visible, query, fp, summary.wid)
    similar = _visual(st, visible, raw, fp, summary.wid) if raw else None
    status = "available" if hits is not None else "unavailable" if visual and scene else "unused"
    # A date filter follows the source calendar. Ranking follows the actual instant, even across offsets.
    day = func.left(_stamp(v, date_basis), 10)
    meta = _metadata(v, q, day, dates, scene)
    written = and_(true(), *(_written(v, day, d) for d in dates))
    cols = [
        v.id,
        v.source_id,
        v.root_alias,
        v.worker_id,
        v.generation,
        and_(v.file_identity.is_not(None), func.cardinality(v.frames_ms) > 0).label("copy_ready"),
        v.rel_path,
        v.name,
        v.size_bytes,
        v.modified_at,
        v.created_at,
        v.created_source,
        v.duration_ms,
        v.frames_ms,
        v.sample_target,
        v.preview_issue,
        v.visual_issue,
    ]
    if hits is None:
        no_time = cast(None, video_frame.c.at_ms.type)
        stmt = select(*cols, meta.label("match"), no_time.label("at_ms"), literal(0).label("score")).where(
            meta.is_not(None)
        )
    else:
        stmt = (
            select(*cols, func.coalesce(meta, "visual").label("match"), hits.c.at_ms, hits.c.score)
            .outerjoin(hits, v.id == hits.c.video_id)
            .where(or_(meta.is_not(None), and_(hits.c.video_id.is_not(None), written)))
        )
    days = []
    if date_basis == "created":
        days.append(v.created_at.is_not(None))
    if from_date:
        days.append(day >= from_date)
    if to_date:
        days.append(day < to_date)
    matched = stmt.where(*days).cte("matched")
    # One shared evaluation, including for offsets beyond the last result.
    total = select(func.count().label("total")).select_from(matched).subquery()

    def order(columns: Any) -> tuple[Any, ...]:
        return (
            # a file nobody can watch does not come before those that play (VID-020)
            case(
                (and_(columns.preview_issue == "decode_failed", func.cardinality(columns.frames_ms) == 0), 1), else_=0
            ),
            case((columns.match == "name", 0), (columns.match == "visual", 2), else_=1),
            columns.score.desc().nulls_last(),
            cast(_stamp(columns, date_basis), DateTime(timezone=True)).desc(),
            columns.id,
        )

    selected = select(matched).order_by(*order(matched.c)).offset(offset).limit(limit)
    if similar is not None:
        # Exclude direct hits on *every* page. Keep both result sets in one PostgreSQL snapshot, count only matched.
        suggestions = (
            select(*cols, literal("suggested").label("match"), similar.c.at_ms, similar.c.score)
            .join(similar, v.id == similar.c.video_id)
            .where(*days, written, ~select(matched.c.id).where(matched.c.id == v.id).exists())
            .order_by(similar.c.score.desc(), cast(_stamp(v, date_basis), DateTime(timezone=True)).desc(), v.id)
            .limit(min(8, limit))
        )
        page = union_all(selected, suggestions).subquery()
    else:
        page = selected.subquery()
    with st.engine.begin() as c:
        rows = (
            c.execute(select(total.c.total, page).select_from(total.outerjoin(page, true())).order_by(*order(page.c)))
            .mappings()
            .all()
        )
    items = []
    suggested = []
    for row in rows:
        if row["id"] is None:
            continue
        item = {k: value for k, value in row.items() if k not in ("score", "total")}
        item["date_source"] = "created" if date_basis != "modified" and item["created_at"] else "modified"
        times = item["frames_ms"]
        # A file name can match alongside a frame. A fallback cover is never evidence of a match.
        item["matched_at_ms"] = item["at_ms"]
        if times and item["at_ms"] is None:
            item["at_ms"] = times[len(times) // 2]
        if item["match"] == "suggested":
            suggested.append(item)
        else:
            items.append(item)
    return {
        "items": items,
        "total": rows[0]["total"],
        "indexed": summary.indexed,
        "previewed": summary.previewed,
        "embedded": summary.embedded,
        "current_embedded": current_embedded,
        "visual_status": status,
        **(
            {
                "suggested": suggested,
                "suggestion_status": "available" if similar is not None else "unavailable" if raw else "unused",
            }
            if suggest
            else {}
        ),
    }


@router.get("/videos")
def videos(
    req: Request,
    q: str = "",
    source_id: str | None = None,
    limit: int = 24,
    offset: int = 0,
    visual: bool = True,
    from_date: str | None = Query(None, alias="from"),
    to_date: str | None = Query(None, alias="to"),
    suggest: bool = False,
    date_basis: DateBasis = "modified",
) -> dict[str, Any]:
    st = video_index.local_ui(req)
    page = search_videos(
        st,
        q,
        source_id,
        limit,
        offset,
        visual,
        from_date,
        to_date,
        suggest=suggest,
        plan_persons=True,
        date_basis=date_basis,
    )
    shown = [*page["items"], *page.get("suggested", [])]
    ready = video_play.ready(st, [v["id"] for v in shown])
    for v in shown:
        v["play_ready"] = v["id"] in ready
    return page


@router.get(
    "/videos/{video_id}/frames/{at_ms}", response_class=Response, responses={200: {"content": {"image/webp": {}}}}
)
def frame(
    video_id: str, at_ms: int, req: Request, generation: str | None = None, frame_hash: str | None = None
) -> Response:
    st = video_index.local_ui(req)
    missing = HTTPException(404, detail={"code": "NOT_FOUND"})
    if st.thumbs_dir is None or not re.fullmatch("[a-f0-9-]{36}", video_id) or not 0 <= at_ms <= 604_800_000:
        raise missing
    if (generation is None) != (frame_hash is None):
        raise missing
    sources = video_index.local_sources().subquery()
    with st.engine.begin() as c:
        h = c.execute(
            select(video_frame.c.content_hash)
            .join(video, video_frame.c.video_id == video.c.id)
            .join(sources, video.c.source_id == sources.c.id)
            .where(
                video.c.id == video_id,
                video_frame.c.at_ms == at_ms,
                video.c.generation == generation if generation is not None else true(),
            )
        ).scalar()
    if not h or not video_index.HASH.fullmatch(h) or (frame_hash is not None and frame_hash != h):
        raise missing
    # Only a Worker-created derivative, with no user-supplied path, token in the URL or permanent browser cache.
    try:
        root = st.thumbs_dir.resolve(strict=True)
        file = root / h[:2] / f"{h}.video.webp"
        if file.resolve(strict=True) != file or not file.is_file() or file.stat().st_size > 2_000_000:
            raise missing
        data = file.read_bytes()
    except (OSError, RuntimeError):
        raise missing from None
    if frame_hash is not None and blake3.blake3(data).hexdigest() != frame_hash:
        raise missing
    if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise missing
    return Response(
        data,
        media_type="image/webp",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )
