"""Selections and batch actions (10 §6): a selection is a query handle — "select all 3,214 results" sends the
query, not 3,214 IDs; the server resolves it. Batch labels become corrections (reviews); "move to folder" only
produces a draft output plan that a person approves (invariant 3/5)."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from opagent_core.ids import uuid7
from opagent_core.planner import PlanItem, assign_collisions, plan, summarize
from opagent_db.schema import asset, asset_location, job, output_action, output_plan, selection, source, worker
from pydantic import BaseModel, Field
from sqlalchemy import ARRAY, Text, any_, cast, insert, select

from . import labels
from .organize import check_target, preset
from .state import DEFAULT_WS, AppState

router = APIRouter()
MAX_SELECTION = 200_000


def _st(req: Request) -> AppState:
    return req.app.state.opa  # type: ignore[no-any-return]


class SelectionIn(BaseModel):
    query: dict[str, Any] | None = None
    asset_ids: list[str] | None = None
    # with a query: photos taken back out after 「全選」/Ctrl+A (COL-021)
    exclude: list[str] = Field(default_factory=list, max_length=MAX_SELECTION)


def _resolve_query(st: AppState, query: dict[str, Any]) -> list[str]:
    from .search import SearchIn, run_search

    query = {**query, "plan_places": True}  # as the page that was shown read it (SRCH-PLACE-009)
    body = SearchIn(**{**query, "limit": 500, "cursor": None, "facets": []})
    ids: list[str] = []
    while True:
        r = run_search(st, body)
        ids += [i["asset_id"] for i in r["items"]]
        if len(ids) > MAX_SELECTION:  # never truncate silently: the batch must cover what was counted (ADR-0005)
            raise HTTPException(
                422,
                detail={
                    "code": "SELECTION_TOO_LARGE",
                    "params": {"n": r["total"], "max": MAX_SELECTION},
                    "fixes": [{"id": "narrow_filters", "type": "open_docs", "target": "search/filters"}],
                },
            )
        if not r["next_cursor"]:
            return ids
        body = SearchIn(**{**query, "limit": 500, "cursor": r["next_cursor"], "facets": []})


@router.post("/selections", status_code=201)
def create_selection(body: SelectionIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    if body.query is None and not body.asset_ids:
        raise HTTPException(422, detail={"code": "SELECTION_EMPTY"})
    ids = _resolve_query(st, body.query) if body.query is not None else list(dict.fromkeys(body.asset_ids or []))
    if body.exclude:
        out = set(body.exclude)
        ids = [i for i in ids if i not in out]
    sid = uuid7(st.clock)
    with st.engine.begin() as c:
        c.execute(insert(selection).values(id=sid, query=body.query, asset_ids=ids, count=len(ids)))
    return {"id": sid, "count": len(ids), "kind": "query" if body.query is not None else "ids"}


def _ids(c: Any, sid: str) -> list[str]:
    r = c.execute(select(selection.c.asset_ids).where(selection.c.id == sid)).first()
    if r is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    return list(r.asset_ids or [])


class BatchLabels(BaseModel):
    category: str | None = None
    tags: list[str] | None = None


@router.post("/selections/{sid}/labels")
def batch_labels(sid: str, body: BatchLabels, req: Request) -> dict[str, Any]:
    """Category / tags for every selected photo: corrected reviews that win over the model (ORG-010)."""
    st = _st(req)
    if body.category is None and not body.tags:
        raise HTTPException(422, detail={"code": "NOTHING_TO_CHANGE"})
    with st.engine.begin() as c:
        ids = _ids(c, sid)
        # A 200k selection exceeds the bind limit of IN (...). One array and a deterministic lock order
        # preserve atomicity for overlapping additions and reject stale handles before the first correction.
        rows = c.execute(
            select(asset.c.id).where(asset.c.id == any_(cast(ids, ARRAY(Text)))).order_by(asset.c.id).with_for_update()
        ).all()
        if len(rows) != len(ids):
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        labels.label_many(st, c, ids, body.category, body.tags, reason="batch")
    return {"updated": len(ids)}


class Target(BaseModel):
    root_alias: str
    sub_path: str = ""


class BatchOrganize(BaseModel):
    target: Target
    action: str = Field(default="copy", pattern="^(copy|move)$")
    layout: str = Field(default="one", pattern="^(one|date|content)$")  # COL-033, COL-034


def check_output_roots(c: Any, wid: str, sources: set[str], targets: set[str]) -> None:
    roots = c.scalar(select(worker.c.roots).where(worker.c.id == wid).with_for_update()) or []
    if not targets <= {r["alias"] for r in roots if r.get("mode") == "rw"}:
        raise HTTPException(409, detail={"code": "TARGET_NOT_WRITABLE"})
    if not sources <= {r["alias"] for r in roots}:
        raise HTTPException(409, detail={"code": "SELECTION_CHANGED"})


def verify_selection_plan(c: Any, wid: str, plan_id: str, acts: Sequence[Any], *, person: bool = False) -> None:
    """A rescan or changed worker registration must not silently change an approved selection."""
    check_output_roots(c, wid, {a.src_alias for a in acts}, {a.dst_alias for a in acts})
    location = (
        select(asset_location.c.asset_id)
        .join(source, source.c.id == asset_location.c.source_id)
        .join(asset, asset.c.id == asset_location.c.asset_id)
        .where(
            asset_location.c.asset_id == output_action.c.asset_id,
            asset_location.c.rel_path == output_action.c.src_rel,
            asset_location.c.missing.is_(False),
            asset.c.content_hash == output_action.c.src_hash,
            source.c.root_alias == output_action.c.src_alias,
        )
    )
    if person:
        from .faces import person_plan_sources

        permitted = person_plan_sources(c)
        if permitted is not None:
            location = location.where(source.c.id.in_(permitted))
    # Older drafts kept only the alias, path and hash. The same triple can exist on two machines.
    missing = ~location.where(source.c.worker_id == wid).exists()
    ambiguous = location.where(source.c.worker_id.is_distinct_from(wid)).exists()
    if c.scalar(select(output_action.c.id).where(output_action.c.plan_id == plan_id, missing | ambiguous).limit(1)):
        raise HTTPException(409, detail={"code": "SELECTION_CHANGED"})


@router.post("/selections/{sid}/organize", status_code=201)
def batch_organize(sid: str, body: BatchOrganize, req: Request) -> dict[str, Any]:
    """「移到資料夾」: a draft plan copying (or moving) the selected photos into one folder, for approval."""
    st = _st(req)
    with st.engine.begin() as c:
        ids = _ids(c, sid)
        rows = c.execute(
            select(
                asset_location.c.asset_id,
                asset_location.c.rel_path,
                asset_location.c.mtime,
                asset_location.c.missing,
                source.c.root_alias,
                source.c.worker_id,
                asset.c.content_hash,
                asset.c.taken_at,
                asset.c.date_source,
            )
            .join(source, source.c.id == asset_location.c.source_id)
            .join(asset, asset.c.id == asset_location.c.asset_id)
            .where(asset_location.c.asset_id == any_(cast(ids, ARRAY(Text))))
            .order_by(asset_location.c.asset_id, asset_location.c.rel_path, source.c.id)
        ).all()
        first: dict[str, Any] = {}
        for r in rows:
            if not r.missing:
                first.setdefault(r.asset_id, r)
        picked = [first[a] for a in ids if a in first]
        if not picked:
            raise HTTPException(422, detail={"code": "SELECTION_EMPTY"})
        if len(first) != len({r.asset_id for r in rows}):
            raise HTTPException(409, detail={"code": "SELECTION_CHANGED"})
        owners = {r.worker_id for r in picked}
        if len(owners) != 1:
            raise HTTPException(409, detail={"code": "MULTIPLE_WORKERS"})
        wid = owners.pop()
        if not wid:
            raise HTTPException(409, detail={"code": "PLAN_WORKER_UNAVAILABLE"})
        check_output_roots(c, wid, {r.root_alias for r in picked}, {body.target.root_alias})
        check_target(body.target.sub_path)
        kinds: dict[str, tuple[str | None, bool]] = {}
        names: dict[str, str] = {}
        if body.layout == "content":  # what the library says of each, nothing is analysed for it
            kinds = labels.library_labels(c, [r.asset_id for r in picked])
            names = {k["key"]: k["zh-TW"] for k in preset("by-content-12", None, c).categories}
        items = [
            PlanItem(
                asset_id=r.asset_id,
                src_rel=r.rel_path,
                content_hash=r.content_hash,
                taken_at=r.taken_at,
                taken_at_source=r.date_source,
                mtime=r.mtime,
                category=names.get(kinds[r.asset_id][0] or "other", "其他") if kinds else None,
                category_key=(kinds[r.asset_id][0] or "other") if kinds else None,
            )
            for r in picked
        ]
        by = "by-content-12" if body.layout == "content" else "by-date"
        template = "{stem}{ext}" if body.layout == "one" else None
        planned = assign_collisions(plan(items, by, body.target.sub_path.strip("/"), template=template))
        summary: dict[str, Any] = dict(summarize(planned))
        if unsure := sum(key is None or not settled for key, settled in kinds.values()):
            summary["unsure"] = unsure  # in 「其他」 because nobody has settled what they are
        jid, pid = uuid7(st.clock), uuid7(st.clock)
        src_alias = {r.asset_id: r.root_alias for r in picked}
        c.execute(
            insert(job).values(
                id=jid,
                workspace_id=DEFAULT_WS,
                kind="organize",
                status="awaiting_approval",
                mode="dry_run",
                plan_id=pid,
                params={
                    "preset": "selection",
                    "selection_id": sid,
                    "action": body.action,
                    "target": body.target.model_dump(),
                    "worker_id": wid,
                },
            )
        )
        c.execute(insert(output_plan).values(id=pid, job_id=jid, status="draft", summary=summary))
        c.execute(
            insert(output_action),
            [
                {
                    "id": uuid7(st.clock),
                    "plan_id": pid,
                    "seq": i,
                    "asset_id": a.asset_id,
                    "action": body.action,
                    "src_alias": src_alias[a.asset_id],
                    "src_rel": a.src_rel,
                    "dst_alias": body.target.root_alias,
                    "dst_rel": a.dst_rel,
                    "src_hash": a.src_hash,
                    "date_source": a.date_source,
                }
                for i, a in enumerate(planned)
            ],
        )
        from .operations import plan_made

        plan_made(c, st.clock, jid, pid, "organize")  # in 活動 (ACT-021)
    return {"job_id": jid, "plan_id": pid, "count": len(planned)}


class ToAlbum(BaseModel):
    album_id: str


@router.post("/selections/{sid}/album")
def batch_album(sid: str, body: ToAlbum, req: Request) -> dict[str, Any]:
    """A selection into an album or 收藏 at once (COL-014, ADR-0041): database sets, never files."""
    from .routes_albums import FAVORITES, _add, _album, _count, _favorites

    with _st(req).engine.begin() as c:
        ids = _ids(c, sid)
        if body.album_id == FAVORITES:
            _favorites(c)
        _album(c, body.album_id)
        added = _add(c, body.album_id, ids)
        return {"id": body.album_id, "count": _count(c, body.album_id), "added": added}


@router.post("/selections/{sid}/trash")
def batch_trash(sid: str, req: Request) -> dict[str, Any]:
    """「移到垃圾桶」 for chosen photos (TRASH-011; approved by the user 2026-11-12): a draft plan moving every file of
    them into its own root's `.opagent-trash/`, applied only after a person approves, and undoable (invariant 3)."""
    from opagent_db.schema import asset_location, source, worker

    from .routes_duplicates import trash_plan

    st = _st(req)
    with st.engine.begin() as c:
        ids = _ids(c, sid)
        srcs = {r.id: r for r in c.execute(select(source)).all()}
        modes = {}
        for wid, roots in c.execute(select(worker.c.id, worker.c.roots)).all():
            for r in roots or []:
                modes[(wid, r["alias"])] = r.get("mode", "ro")
        drops = [
            (r.asset_id, r.source_id, r.rel_path, "")
            for r in c.execute(
                select(asset_location.c.asset_id, asset_location.c.source_id, asset_location.c.rel_path)
                .where(asset_location.c.asset_id == any_(cast(ids, ARRAY(Text))), asset_location.c.missing.is_(False))
                .order_by(asset_location.c.asset_id, asset_location.c.rel_path)
            )
        ]
        out = trash_plan(st, c, srcs, modes, drops, "trash", {"selection": sid})
        from .operations import plan_made

        plan_made(c, st.clock, out["job_id"], out["plan_id"], "trash")  # in 活動 (ACT-021)
        return out
