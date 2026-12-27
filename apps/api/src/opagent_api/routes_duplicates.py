"""Duplicate groups (05 §2.2; 09b SRCH-DUP-*). Exact: one asset (content hash) at several locations. Near: pHash /
embedding neighbours grouped by `recluster` (union-find). Rows only — the API never reads photo files."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request
from opagent_core.ids import uuid7
from opagent_db.schema import Vector, asset, asset_embedding, asset_location, duplicate_member, source
from opagent_search.dedup import cosine, group_duplicates, hamming
from opagent_search.fusion import representative
from pydantic import BaseModel
from sqlalchemy import bindparam, cast, delete, func, insert, select

from .db import among
from .operations import ensure_operation, set_op_status
from .same_file import a_photo, keys
from .search import active_space
from .state import DEFAULT_WS, AppState

router = APIRouter()


def _st(req: Request) -> AppState:
    return req.app.state.opa  # type: ignore[no-any-return]


def _asset_view(r: Any) -> dict[str, Any]:
    return {
        "id": r.id,
        "asset_id": r.id,
        "width": r.width,
        "height": r.height,
        "size_bytes": r.size_bytes,
        "taken_at": r.taken_at,
        "ch": r.content_hash,
    }


NEAR_BITS, VETO_COSINE = 6, 0.90  # ADR-0043: what makes two photos near copies


def _near(a: str | None, b: str | None) -> bool:
    return a is None or b is None or hamming(a, b) <= NEAR_BITS


def _vectors(c: Any, ids: list[str]) -> dict[str, list[float]]:
    space = active_space(c) if ids else None
    if space is None:
        return {}
    q = select(asset_embedding.c.asset_id, asset_embedding.c.vec).where(
        asset_embedding.c.space_id == space.id, among(asset_embedding.c.asset_id, ids)
    )
    return {
        a: [float(x) for x in (v.strip("[]").split(",") if isinstance(v, str) else v)]
        for a, v in c.execute(q)
        if v is not None
    }


def _vetoed(a: list[float] | None, b: list[float] | None) -> bool:
    return bool(a and b and cosine(a, b) < VETO_COSINE)


def _held(c: Any) -> set[str]:
    """Photos an earlier clean-up kept for a near copy that is in the trash now. The next one may not move them for a
    third photo, near to them but not to it (SRCH-DUP-026). Until that clean-up is undone, as the worker's journal has
    it: a copy of the other one added since is not known there, and an offer it refuses every time helps nobody."""
    from opagent_db.schema import job, output_action, output_plan

    kept = asset.alias()
    a = output_action.c
    q = (
        select(kept.c.id)
        .select_from(output_action)
        .join(output_plan, output_plan.c.id == a.plan_id)
        .join(job, job.c.id == output_plan.c.job_id)
        .join(kept, kept.c.content_hash == a.payload["keep"]["hash"].astext)
        .where(job.c.kind == "cleanup", a.status.in_(("done", "conflict")), kept.c.id != a.asset_id)
    )
    return set(c.execute(q).scalars())


@router.get("/duplicates")
def list_duplicates(req: Request) -> dict[str, Any]:
    st = _st(req)
    groups: list[dict[str, Any]] = []
    with st.engine.begin() as c:
        file_of = keys(c)
        held = _held(c)
        multi = (
            select(asset_location.c.asset_id)
            .where(asset_location.c.missing.is_(False))
            .group_by(asset_location.c.asset_id)
            .having(func.count() > 1)
        )
        for a in c.execute(select(asset).where(asset.c.workspace_id == DEFAULT_WS, asset.c.id.in_(multi))).all():
            found = c.execute(
                select(asset_location.c.source_id, asset_location.c.rel_path, source.c.root_alias, source.c.worker_id)
                .join(source, source.c.id == asset_location.c.source_id)
                .where(asset_location.c.asset_id == a.id, asset_location.c.missing.is_(False))
                .order_by(asset_location.c.rel_path, asset_location.c.source_id)
            ).all()
            by_file = {file_of(r.worker_id, r.root_alias, r.rel_path): r for r in reversed(found)}
            locs = [
                r for r in found if a_photo(r.rel_path) and by_file[file_of(r.worker_id, r.root_alias, r.rel_path)] is r
            ]
            if len(locs) < 2:
                continue
            shape = {"width": a.width, "height": a.height, "size_bytes": a.size_bytes}
            groups.append(
                {
                    "group_id": f"hash:{a.content_hash}",
                    "reason": "hash",
                    "members": [
                        {
                            "asset_id": a.id,
                            "source_id": s,
                            "rel_path": r,
                            "root_alias": root,
                            "ch": a.content_hash,
                            **shape,
                        }
                        for s, r, root, _w in locs
                    ],
                    "representative": {"asset_id": a.id},
                    "reclaimable_bytes": (len(locs) - 1) * int(a.size_bytes),
                }
            )
        rows = c.execute(
            select(duplicate_member.c.group_id, asset)
            .join(asset, asset.c.id == duplicate_member.c.asset_id)
            .order_by(duplicate_member.c.group_id, asset.c.id)
        ).all()
        first_loc = {  # a file that is still there comes before one that is gone
            r.asset_id: {"rel_path": r.rel_path, "root_alias": r.root_alias}
            for r in c.execute(
                select(asset_location.c.asset_id, asset_location.c.rel_path, source.c.root_alias)
                .distinct(asset_location.c.asset_id)
                .join(source, source.c.id == asset_location.c.source_id)
                .where(asset_location.c.asset_id.in_(select(duplicate_member.c.asset_id)))
                .order_by(asset_location.c.asset_id, asset_location.c.missing, asset_location.c.rel_path)
            )
        }
        places: dict[str, list[dict[str, Any]]] = {}  # every file a clean-up would move (SRCH-DUP-016)
        listed: set[Any] = set()
        for r in c.execute(
            select(asset_location.c.asset_id, asset_location.c.rel_path, source.c.root_alias, source.c.worker_id)
            .join(source, source.c.id == asset_location.c.source_id)
            .where(
                asset_location.c.asset_id.in_(select(duplicate_member.c.asset_id)), asset_location.c.missing.is_(False)
            )
            .order_by(source.c.root_alias, asset_location.c.rel_path)
        ):
            if a_photo(r.rel_path) and (file := file_of(r.worker_id, r.root_alias, r.rel_path)) not in listed:
                listed.add(file)
                places.setdefault(r.asset_id, []).append({"root_alias": r.root_alias, "rel_path": r.rel_path})
        vectors = _vectors(c, [r.id for r in rows])
    by_group: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        where = {**(first_loc.get(r.id) or {"rel_path": None}), "locations": places.get(r.id, [])}
        by_group.setdefault(r.group_id, []).append({**_asset_view(r), **where, "phash": r.phash})
    members: list[dict[str, Any]]
    for gid, in_group in by_group.items():
        members = [m for m in in_group if m["locations"]]  # not what is in the trash, or gone (TRASH-026)
        if len(members) < 2:
            continue
        rep = representative(members)
        # each one a near copy of the photo that stays: with the centre gone, the others only shared it (SRCH-DUP-025)
        members = [m for m in members if m is rep or _near(m["phash"], rep["phash"])]
        for m in members:
            # two that are only both near the representative: the image vector decides as it did for the group
            m["near"] = [
                o["asset_id"]
                for o in members
                if o is not m
                and _near(m["phash"], o["phash"])
                and (rep in (m, o) or not _vetoed(vectors.get(m["asset_id"]), vectors.get(o["asset_id"])))
            ]
            m["held"] = m["asset_id"] in held
        for m in members:
            del m["phash"]
        if not any(m is not rep and not m["held"] for m in members):
            continue
        groups.append(
            {
                "group_id": gid,
                "reason": "near",
                "members": members,
                "representative": {"asset_id": rep["asset_id"]},
                "reclaimable_bytes": sum(int(m["size_bytes"]) for m in members if m is not rep and not m["held"]),
            }
        )
    return {"groups": groups}


@router.get("/assets/{asset_id}/duplicates")
def asset_duplicates(asset_id: str, req: Request) -> dict[str, Any]:
    """A photo's near-duplicate group, its kept photo first (SRCH-DUP-011): what 「+N」 on a search result opens. A
    photo in no group is a group of one. Rows only."""
    with _st(req).engine.begin() as c:
        gid = c.execute(select(duplicate_member.c.group_id).where(duplicate_member.c.asset_id == asset_id)).scalar()
        ids = (
            [
                r[0]
                for r in c.execute(
                    select(duplicate_member.c.asset_id)
                    .where(duplicate_member.c.group_id == gid)
                    .order_by(duplicate_member.c.is_representative.desc(), duplicate_member.c.asset_id)
                )
            ]
            if gid
            else [asset_id]
        )
        rows = {
            r.id: r
            for r in c.execute(
                select(asset.c.id, asset.c.content_hash, asset.c.rotation, asset.c.taken_at).where(
                    asset.c.workspace_id == DEFAULT_WS, asset.c.id.in_(ids)
                )
            )
        }
    return {
        "photos": [
            {
                "asset_id": a,
                "ch": rows[a].content_hash,
                "rot": rows[a].rotation,
                "taken_at": rows[a].taken_at.isoformat() if rows[a].taken_at else None,
            }
            for a in ids
            if a in rows
        ]
    }


def regroup(st: Any, c: Any) -> int:
    """Near-duplicate groups from stored hashes and vectors, the previous ones replaced in the same transaction. Run
    when an analysis finishes (SRCH-DUP-005): nothing called the route, the groups stayed empty and search counted
    every copy."""
    # duplicates are pHash near-copies of the photo kept, vetoed by the image vector (ADR-0043); look-alikes found by
    # the vector alone grouped different children in one gym and offered them for cleanup
    rows = c.execute(
        select(asset.c.id, asset.c.phash, asset.c.width * asset.c.height, asset.c.size_bytes).where(
            asset.c.workspace_id == DEFAULT_WS,
            # what is in the trash, or gone, is no copy and no centre of a group (SRCH-DUP-025)
            asset.c.id.in_(select(asset_location.c.asset_id).where(asset_location.c.missing.is_(False))),
        )
    ).all()
    space = active_space(c)
    cache: dict[str, list[float] | None] = {}

    def vector(aid: str) -> list[float] | None:
        if aid not in cache:
            v = (
                c.execute(
                    select(asset_embedding.c.vec).where(
                        asset_embedding.c.asset_id == aid, asset_embedding.c.space_id == space.id
                    )
                ).scalar()
                if space is not None
                else None
            )
            cache[aid] = (
                None if v is None else [float(x) for x in (v if not isinstance(v, str) else v.strip("[]").split(","))]
            )
        return cache[aid]

    rank = {r[0]: (r[2] or 0, r[3] or 0) for r in rows}  # highest resolution, then largest file (SRCH-DUP-003)
    groups = group_duplicates([(r[0], r[1], None) for r in rows], rank, vector=vector)
    c.execute(delete(duplicate_member))
    for g in groups:
        gid = uuid7(st.clock)
        rep = max(g, key=lambda a: (rank.get(a, (0, 0)), a))
        c.execute(
            insert(duplicate_member),
            [{"group_id": gid, "asset_id": a, "reason": "near", "is_representative": a == rep} for a in g],
        )
    return len(groups)


@router.post("/duplicates/recluster")
def recluster(req: Request) -> dict[str, Any]:
    """The `dedup` background task (05 §2.2) as an Operation: recompute near-duplicate groups from stored hashes and
    vectors; previous groups are replaced atomically."""
    st = _st(req)
    op_id = uuid7(st.clock)
    with st.engine.begin() as c:
        ensure_operation(c, st.clock, op_id, "dedup")
        set_op_status(c, st.clock, op_id, "running")
        n = regroup(st, c)
        set_op_status(c, st.clock, op_id, "succeeded")
    return {"operation_id": op_id, "groups": n}


@router.get("/assets/{asset_id}/similar")
def similar(
    asset_id: str, req: Request, k: int = 20, min_score: float = 0.0, exclude_duplicates: bool = True
) -> dict[str, Any]:
    """find_similar (05 §2.2): the asset's own vector in the active space → k-NN by cosine; no inference."""
    from fastapi import HTTPException
    from sqlalchemy import and_, literal_column

    st = _st(req)
    k = max(1, min(int(k), 200))
    with st.engine.begin() as c:
        space = active_space(c)
        vec = (
            c.execute(
                select(asset_embedding.c.vec).where(
                    asset_embedding.c.asset_id == asset_id, asset_embedding.c.space_id == space.id
                )
            ).scalar()
            if space is not None
            else None
        )
        if vec is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        qv = vec if isinstance(vec, str) else str([float(x) for x in vec])
        dist = asset_embedding.c.vec.op("<=>")(cast(bindparam("qv", qv), Vector()))
        q = (
            select(asset_embedding.c.asset_id, (literal_column("1") - dist).label("score"))
            .where(and_(asset_embedding.c.space_id == space.id, asset_embedding.c.asset_id != asset_id))
            .order_by(dist, asset_embedding.c.asset_id)
            .limit(k)
        )
        if exclude_duplicates:
            group = select(duplicate_member.c.group_id).where(duplicate_member.c.asset_id == asset_id)
            same = select(duplicate_member.c.asset_id).where(duplicate_member.c.group_id.in_(group))
            q = q.where(asset_embedding.c.asset_id.notin_(same))
        rows = c.execute(q).all()
    return {"items": [{"asset_id": a, "score": round(float(s), 6)} for a, s in rows if float(s) >= min_score]}


class CleanupIn(BaseModel):
    group_ids: list[str]
    #: group → the copy to keep instead of the representative: a near group's asset id, an exact group's
    #: "source_id/rel_path" (SRCH-DUP-015)
    keep: dict[str, str] = {}


@router.post("/duplicates/cleanup-plan")
def cleanup_plan(body: CleanupIn, req: Request) -> dict[str, Any]:
    """One-click duplicate clean-up (09b TRASH-005): a draft output plan that keeps each group's representative and
    moves every other copy to its root's `.opagent-trash/` (reversible). Nothing changes until a person approves."""
    from fastapi import HTTPException
    from opagent_db.schema import source, worker

    st = _st(req)
    wanted = set(body.group_ids)
    groups = [g for g in list_duplicates(req)["groups"] if g["group_id"] in wanted]
    if not groups:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})

    def copy_id(g: dict[str, Any], m: dict[str, Any]) -> str:
        return f"{m['source_id']}/{m['rel_path']}" if g["reason"] == "hash" else str(m["asset_id"])

    # the list may have changed since the choice was made: a group without the chosen copy would keep none
    there = {g["group_id"]: {copy_id(g, m) for m in g["members"]} for g in groups}
    if any(kept not in there.get(gid, ()) for gid, kept in body.keep.items()):
        raise HTTPException(409, detail={"code": "SELECTION_CHANGED"})
    with st.engine.begin() as c:
        srcs = {r.id: r for r in c.execute(select(source)).all()}
        modes = {}
        for wid, roots in c.execute(select(worker.c.id, worker.c.roots)).all():
            for r in roots or []:
                modes[(wid, r["alias"])] = r.get("mode", "ro")
        drops: list[tuple[str, str, str, str]] = []  # (asset_id, source_id, rel_path, hash)
        for g in groups:
            rep = body.keep.get(g["group_id"]) or g["representative"]["asset_id"]
            if g["reason"] == "hash":
                kept = body.keep.get(g["group_id"]) or copy_id(g, g["members"][0])
                rest = [m for m in g["members"] if copy_id(g, m) != kept]
                drops += [(m["asset_id"], m["source_id"], m["rel_path"], "") for m in rest]
            else:
                for m in g["members"]:
                    if m["asset_id"] == rep or m["held"] or rep not in m["near"]:
                        continue
                    for sid, rel in c.execute(
                        select(asset_location.c.source_id, asset_location.c.rel_path).where(
                            asset_location.c.asset_id == m["asset_id"], asset_location.c.missing.is_(False)
                        )
                    ).all():
                        drops.append((m["asset_id"], sid, rel, ""))
        # a photo can be in an exact and a near group, and in a folder and one inside it: its file moves once
        file_of = keys(c)
        once: dict[Any, tuple[str, str, str, str]] = {}
        for d in drops:
            once.setdefault(file_of(srcs[d[1]].worker_id, srcs[d[1]].root_alias, d[2]), d)
        drops = list(once.values())
        keep = _survivors(c, groups, body.keep, srcs, drops)
        return trash_plan(st, c, srcs, modes, drops, "cleanup", {"groups": sorted(wanted)}, keep)


def _survivors(
    c: Any, groups: list[dict[str, Any]], chosen: dict[str, str], srcs: dict[str, Any], drops: list[Any]
) -> dict[tuple[str, str], dict[str, str]]:
    """For every file that goes, one that stays after the whole plan: of the same photo, else of the photo its near
    group keeps (TRASH-024). A plan that would leave a photo with neither is not made."""
    from fastapi import HTTPException

    file_of = keys(c)

    def file(sid: str, rel: str) -> Any:
        return file_of(srcs[sid].worker_id, srcs[sid].root_alias, rel)

    going = {file(sid, rel) for _a, sid, rel, _h in drops}
    instead = {}  # near copy → the photo kept for it
    for g in groups:
        if g["reason"] == "near":
            rep = chosen.get(g["group_id"]) or g["representative"]["asset_id"]
            instead.update({m["asset_id"]: rep for m in g["members"] if m["asset_id"] != rep})
    ids = {a for a, *_ in drops} | set(instead.values())
    stays: dict[str, dict[str, str]] = {}
    for r in c.execute(
        select(asset_location.c.asset_id, asset_location.c.source_id, asset_location.c.rel_path, asset.c.content_hash)
        .join(asset, asset.c.id == asset_location.c.asset_id)
        .where(among(asset_location.c.asset_id, ids), asset_location.c.missing.is_(False))
        .order_by(asset_location.c.source_id, asset_location.c.rel_path)
    ):
        if a_photo(r.rel_path) and file(r.source_id, r.rel_path) not in going:
            where = {"alias": srcs[r.source_id].root_alias, "rel": r.rel_path, "hash": r.content_hash}
            stays.setdefault(r.asset_id, where)
    out = {}
    for a, sid, rel, _h in drops:
        kept = stays.get(a) or stays.get(instead.get(a, ""))
        if kept is None:
            raise HTTPException(409, detail={"code": "KEPT_COPY_MISSING"})
        out[(sid, rel)] = kept
    return out


def verify_kept(c: Any, wid: str, acts: Any) -> None:
    """Before a clean-up is approved, every copy it promises to keep is still in the library and stays (TRASH-025).
    The worker looks at the file itself again before each move (TRASH-023). A draft from before says no copy."""
    from fastapi import HTTPException

    file_of = keys(c)
    going = {file_of(wid, a.src_alias, a.src_rel) for a in acts}
    kept = {
        tuple(k.get(x) for x in ("alias", "rel", "hash")) for k in ((a.payload or {}).get("keep") or {} for a in acts)
    }
    there = {
        tuple(r)
        for r in c.execute(
            select(source.c.root_alias, asset_location.c.rel_path, asset.c.content_hash)
            .join(source, source.c.id == asset_location.c.source_id)
            .join(asset, asset.c.id == asset_location.c.asset_id)
            .where(
                source.c.worker_id == wid,
                asset_location.c.missing.is_(False),
                among(asset_location.c.rel_path, [k[1] for k in kept]),
            )
        )
    }
    if any(k not in there or file_of(wid, k[0], k[1]) in going for k in kept):
        raise HTTPException(409, detail={"code": "KEPT_COPY_MISSING"})
    held = _held(c)
    if any(a.asset_id in held and a.payload["keep"]["hash"] != a.src_hash for a in acts):
        raise HTTPException(409, detail={"code": "SELECTION_CHANGED"})


def trash_plan(
    st: Any,
    c: Any,
    srcs: dict[str, Any],
    modes: dict[tuple[str, str], str],
    drops: list[tuple[str, str, str, str]],
    kind: str,
    params: dict[str, Any],
    keep: dict[tuple[str, str], dict[str, str]] | None = None,
) -> dict[str, Any]:
    """A draft plan moving each (asset, source, rel) into its own root's `.opagent-trash/` (TRASH-005, TRASH-011):
    nothing changes until a person approves; undo puts the files back (invariant 3). A read-only root refuses the
    plan with its reason, never another action (TRASH-004)."""
    from fastapi import HTTPException
    from opagent_db.schema import job, output_action, output_plan

    hashes = dict(c.execute(select(asset.c.id, asset.c.content_hash)).all())
    blocked = sorted(
        {
            f"{srcs[sid].root_alias}"
            for _a, sid, _r, _h in drops
            if modes.get((srcs[sid].worker_id, srcs[sid].root_alias), "ro") != "rw"
        }
    )
    if blocked:  # plan-time blocker, never quietly turned into another action (TRASH-004)
        raise HTTPException(409, detail={"code": "FS_NOT_WRITABLE", "roots": blocked})
    owners = {srcs[sid].worker_id for _a, sid, _r, _h in drops}
    if len(owners) > 1:
        raise HTTPException(409, detail={"code": "MULTIPLE_WORKERS"})
    wid = next(iter(owners), None)
    if not wid:
        raise HTTPException(409, detail={"code": "PLAN_WORKER_UNAVAILABLE"})
    jid, pid = uuid7(st.clock), uuid7(st.clock)
    c.execute(
        insert(job).values(
            id=jid,
            workspace_id=DEFAULT_WS,
            kind=kind,
            status="awaiting_approval",
            params={"worker_id": wid, **params},
        )
    )
    c.execute(
        insert(output_plan).values(
            id=pid,
            job_id=jid,
            status="draft",
            summary={"trash": len(drops), "total": len(drops), "folders": 0, "kind": kind},
        )
    )
    if drops:
        c.execute(
            insert(output_action),
            [
                {
                    "id": uuid7(st.clock),
                    "plan_id": pid,
                    "seq": i,
                    "asset_id": aid,
                    "action": "trash",
                    "src_alias": srcs[sid].root_alias,
                    "src_rel": rel,
                    "dst_alias": srcs[sid].root_alias,
                    "dst_rel": rel,
                    "src_hash": hashes[aid],
                    **({"payload": {"keep": keep[(sid, rel)]}} if keep else {}),
                }
                for i, (aid, sid, rel, _h) in enumerate(drops)
            ],
        )
    return {"plan_id": pid, "job_id": jid, "trash": len(drops)}
