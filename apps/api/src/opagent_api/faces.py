"""Faces (07): opt-in, ingestion and online assignment, clustering, person management, find this person, purge.

Biometric vectors live only in the ``bio`` schema, owned by the ``opagent_bio`` role. The API's connections run as
``opagent_api``, which has no access to ``bio``; this module alone switches role, per transaction, through
``bio_session`` (ADR-0011: a guard against accidental queries and leaks, not a boundary against local code).
Detection and embedding happen only on the Worker (invariant 1); here is only vector arithmetic.
"""

from __future__ import annotations

import contextlib
import dataclasses
import hashlib
import secrets
import unicodedata
from collections.abc import Iterator
from datetime import timedelta
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from opagent_core import faces as F
from opagent_core.ids import uuid7
from opagent_db.schema import (
    asset,
    asset_location,
    audit_log,
    embedding_space,
    face,
    face_assignment,
    face_cluster_run,
    face_consent,
    index_outbox,
    person,
    person_link,
    search_doc,
    source,
    worker_task,
    workspace,
)
from pydantic import BaseModel, Field
from sqlalchemy import ARRAY, Text, and_, any_, cast, delete, false, func, insert, select, text, true, update

from .approvals import ui_only
from .db import write_setting
from .state import DEFAULT_WS, AppState

router = APIRouter()
worker_router = APIRouter()
BIO_ROLE = "opagent_bio"
API_ROLE = "opagent_api"
QUERY_TTL_S = 600
SPACE_RETAIN = timedelta(days=7)
VANISHED_AFTER = timedelta(days=30)
K = 16
SQL_REFS = 64  # up to this many references are compared inside PostgreSQL; more go through numpy
ANN_FROM = 20_000  # faces: from here online assignment uses an approximate index; finding a person never does
GROUPING = "strict_groups_joined"  # how faces are grouped (07 §2.3, ADR-0086); another name means group again once


def _st(req: Request) -> AppState:
    return req.app.state.opa  # type: ignore[no-any-return]


# ---------------------------------------------------------------- roles (ADR-0011)
ROLE_DDL = f"""
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{API_ROLE}') THEN CREATE ROLE {API_ROLE} NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{BIO_ROLE}') THEN CREATE ROLE {BIO_ROLE} NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO {API_ROLE}, {BIO_ROLE};
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES ON ALL TABLES IN SCHEMA public TO {API_ROLE};
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO {API_ROLE};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {BIO_ROLE};
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO {BIO_ROLE};
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES ON TABLES
  TO {API_ROLE};
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO {API_ROLE};
ALTER SCHEMA bio OWNER TO {BIO_ROLE};
ALTER TABLE bio.face_embedding OWNER TO {BIO_ROLE};
ALTER TABLE bio.person_prototype OWNER TO {BIO_ROLE};
REVOKE ALL ON SCHEMA bio FROM PUBLIC;
REVOKE ALL ON SCHEMA bio FROM {API_ROLE};
"""  # noqa: S608  # nosec B608 - module constants only, no input


def install_roles(engine: Any) -> None:
    """Called once at start-up with the bootstrap (owner) connection, before the API role hook is installed."""
    with engine.begin() as c:
        c.execute(text("SELECT pg_advisory_xact_lock(4242)"))
        c.execute(text(ROLE_DDL))


def api_role_hook(engine: Any) -> None:
    from sqlalchemy import event

    @event.listens_for(engine, "connect")
    def _set_role(dbapi_conn: Any, _rec: Any) -> None:
        cur = dbapi_conn.cursor()
        cur.execute(f"SET ROLE {API_ROLE}")
        cur.close()
        dbapi_conn.commit()


@contextlib.contextmanager
def bio_session(st: AppState) -> Iterator[Any]:
    """The only way to touch ``bio``: one transaction as ``opagent_bio``; afterwards the session is the API role."""
    with st.engine.begin() as c:
        c.execute(text(f"SET LOCAL ROLE {BIO_ROLE}"))
        yield c


def _part(ws: str) -> str:
    return "w" + hashlib.sha256(ws.encode()).hexdigest()[:10]


# ---------------------------------------------------------------- settings
def fsettings(c: Any, ws: str = DEFAULT_WS) -> dict[str, Any]:
    s = c.execute(select(workspace.c.settings).where(workspace.c.id == ws)).scalar() or {}
    return dict(s.get("faces") or {})


def _put(c: Any, ws: str, faces: dict[str, Any]) -> None:
    write_setting(c, ws, "faces", faces, merge=True)


def _searchable(c: Any, ws: str = DEFAULT_WS) -> int | None:
    """The space to compare faces in, None when nothing was ever analysed. Turned off, maybe with the vectors kept:
    409, and nothing is read (FACE-FIND-034, FACE-GATE-006)."""
    s = fsettings(c, ws)
    if s.get("enabled") is False:
        raise HTTPException(409, detail={"code": "FACES_DISABLED"})
    space: int | None = s.get("space_id")
    return space


def _hold(c: Any, ws: str) -> dict[str, Any]:
    """The face settings, unable to change until this transaction ends. Turning faces off and a purge update the same
    row, so each happens wholly before or wholly after what is written here (FACE-GATE-007)."""
    c.execute(select(workspace.c.id).where(workspace.c.id == ws).with_for_update())
    return fsettings(c, ws)


def _still(c: Any, ws: str, space: int) -> bool:
    """Whether what was computed for ``space`` may be written: faces are on, and not started over since."""
    s = _hold(c, ws)
    return bool(s.get("enabled")) and s.get("space_id") == space


def enabled_for(c: Any, source_id: str | None, ws: str = DEFAULT_WS) -> bool:
    s = fsettings(c, ws)
    if not s.get("enabled"):
        return False
    srcs = s.get("sources")
    return srcs is None or source_id in srcs


class PresentIn(BaseModel):
    asset_ids: list[str] = Field(max_length=200)


@router.post("/faces/present")
def faces_present(body: PresentIn, req: Request) -> dict[str, Any]:
    """Which of the chosen photos have a face, before a share (ADR-0049 addendum 8, FACE-SHR-001): faces were on 13 of
    14 memory covers and went out with no word. Only when faces are on, from sources faces are on for; an ignored face
    does not count, a small reject-tier one does. Never who: no person, name or count per person. Off, nothing is said
    or guessed."""
    ui_only(req)  # the app's own question, not an AI client's
    with _st(req).engine.begin() as c:
        s = fsettings(c)
        if not s.get("enabled"):
            return {"enabled": False}
        q = (
            select(face.c.asset_id)
            .distinct()
            .join(asset_location, asset_location.c.asset_id == face.c.asset_id)
            .where(
                face.c.workspace_id == DEFAULT_WS,
                face.c.asset_id.in_(body.asset_ids or ["-"]),
                face.c.state != "ignored",  # a small, reject-tier face counts: two photos with 5 went unsaid (r141)
            )
        )
        if s.get("sources") is not None:
            q = q.where(asset_location.c.source_id.in_(list(s["sources"]) or ["-"]))
        found = sorted(r[0] for r in c.execute(q))
    return {"enabled": True, "with_faces": found}


def _progress(c: Any, s: dict[str, Any]) -> dict[str, int]:
    """Photos looked at for faces, of those in folders faces are on for (FACE-BKL-003). A photo with nobody in it
    leaves no row, so the scan's place in the library tells: everything up to there was looked at."""
    q = text(
        "SELECT count(*), count(*) FILTER (WHERE e.asset_id <= :at OR f.asset_id IS NOT NULL)"
        " FROM (SELECT DISTINCT asset_id FROM asset_location"
        "  WHERE NOT missing AND (CAST(:src AS text[]) IS NULL OR source_id = ANY(CAST(:src AS text[])))) e"
        " LEFT JOIN (SELECT DISTINCT asset_id FROM face WHERE workspace_id = :ws) f USING (asset_id)"
    )
    total, done = c.execute(q, {"at": s.get("scanned_to") or "", "src": s.get("sources"), "ws": DEFAULT_WS}).one()
    return {"analysed": int(done), "total": int(total)}


@router.get("/faces/settings")
def get_settings(req: Request) -> dict[str, Any]:
    from . import face_model

    st = _st(req)
    with st.engine.begin() as c:
        s = fsettings(c)
        pending = c.execute(
            select(func.count())
            .select_from(worker_task)
            .where(worker_task.c.kind == "face_purge", worker_task.c.status.in_(("pending", "leased")))
        ).scalar_one()
        progress = _progress(c, s) if s.get("enabled") else None
        model = face_model.describe(st, c, s)
    with _st(req).engine.begin() as c:
        name = c.execute(select(workspace.c.name).where(workspace.c.id == DEFAULT_WS)).scalar()
    return {
        "enabled": bool(s.get("enabled")),
        "prompt_dismissed": bool(s.get("prompt_dismissed")),
        "workspace_name": name,
        "sources": s.get("sources"),
        "space_id": s.get("space_id"),
        "show_people": bool(s.get("enabled")),
        "worker_purge_pending": bool(pending),
        "progress": progress,
        "model": model,
    }


@router.post("/faces/prompt/dismiss")
def dismiss_prompt(req: Request) -> dict[str, Any]:
    """「稍後」 on the opt-in card: never asked again on the photos page; Settings still has the switch."""
    ui_only(req)
    st = _st(req)
    with st.engine.begin() as c:
        _put(c, DEFAULT_WS, {"prompt_dismissed": True})
    return get_settings(req)


class DisableIn(BaseModel):
    delete: bool = True  # the UI ticks 「同時刪除」 by default (07 §6.3; FACE-PRG-004)
    confirm: str | None = None


@router.post("/faces/disable")
def disable(body: DisableIn, req: Request) -> dict[str, Any]:
    ui_only(req)
    st = _st(req)
    if body.delete:
        return {"purged": purge(PurgeIn(confirm=body.confirm or ""), req)}
    with st.engine.begin() as c:
        from .face_model import on_disable

        on_disable(st, c, _hold(c, DEFAULT_WS))
        _put(c, DEFAULT_WS, {"enabled": False})
        c.execute(
            insert(face_consent).values(
                id=uuid7(st.clock),
                workspace_id=DEFAULT_WS,
                user_id="local",
                action="disable",
                consent_text_version="-",
                at=st.clock.now(),
            )
        )
    return {"purged": None}


class EnableIn(BaseModel):
    consent: bool
    consent_text_version: str
    sources: list[str] | None = None


@router.post("/faces/enable")
def enable(body: EnableIn, req: Request) -> dict[str, Any]:
    ui_only(req)
    if not body.consent:
        raise HTTPException(422, detail={"code": "FACE_CONSENT_REQUIRED"})
    st = _st(req)
    with st.engine.begin() as c:
        c.execute(
            insert(face_consent).values(
                id=uuid7(st.clock),
                workspace_id=DEFAULT_WS,
                user_id="local",
                action="enable",
                consent_text_version=body.consent_text_version,
                source_ids=body.sources,
                at=st.clock.now(),
            )
        )
        was = _hold(c, DEFAULT_WS)
        put: dict[str, Any] = {"enabled": True, "sources": body.sources}
        had = was.get("sources")
        if was.get("scanned_to") and had is not None and (body.sources is None or set(body.sources) - set(had)):
            put |= {"scanned_to": "", "rescan": True}  # the scan went past the photos of the folders added now
        _put(c, DEFAULT_WS, put)
    _ensure_partitions(st, DEFAULT_WS)
    return get_settings(req)


def _ensure_partitions(st: AppState, ws: str) -> None:
    p = _part(ws)
    with bio_session(st) as c:
        for t in ("face_embedding", "person_prototype"):
            lit = ws.replace("'", "''")  # DDL takes no parameters; workspace ids are app-generated
            c.execute(text(f"CREATE TABLE IF NOT EXISTS bio.{t}_{p} PARTITION OF bio.{t} FOR VALUES IN ('{lit}')"))


def _thresholds(st: AppState, space: int | None) -> dict[str, float]:
    """The thresholds of the model this space belongs to (FACE-THR-001)."""
    from .face_model import thresholds

    return thresholds(st, space)


def _space(c: Any, fingerprint: str) -> int:
    from sqlalchemy.dialects.postgresql import insert as pg_insert

    c.execute(
        pg_insert(embedding_space)
        .values(model_key=fingerprint, fingerprint=fingerprint, dim=512, modality="face", thresholds=F.THRESHOLDS)
        .on_conflict_do_nothing(index_elements=["fingerprint"])
    )
    return int(c.execute(select(embedding_space.c.id).where(embedding_space.c.fingerprint == fingerprint)).scalar_one())


# ---------------------------------------------------------------- vectors
def _ids(col: Any, ids: Any) -> Any:
    """``col`` is one of ``ids``, as one array parameter: PostgreSQL takes at most 65,535 (FACE-PERF-003)."""
    return col == any_(cast(list(ids), ARRAY(Text)))


def _literal(vec: Any) -> str:
    return "[" + ",".join(map(repr, vec)) + "]"


@contextlib.contextmanager
def _scan(st: AppState) -> Iterator[Any]:
    """``bio_session`` for a pass over every vector: the planner's costs know nothing of how dear a distance is, so
    let it share the pass between processes. Small tables stay in one."""
    with bio_session(st) as c:
        for s in ("parallel_setup_cost = 0", "parallel_tuple_cost = 0", "jit = off"):
            c.execute(text(f"SET LOCAL {s}"))
        yield c


STREAM_ROWS = 8192


def _stream(st: AppState, ws: str, space: int, face_ids: list[str] | None = None) -> Iterator[tuple[list[str], Any]]:
    """(face ids, float32 matrix) a few thousand rows at a time, in binary: nothing of the library stays in memory."""
    import numpy as np

    q = "SELECT face_id, vector_send(vec) FROM bio.face_embedding WHERE workspace_id = %(ws)s AND space_id = %(s)s"
    params: dict[str, Any] = {"ws": ws, "s": space}
    if face_ids is not None:
        q += " AND face_id = ANY(%(ids)s)"
        params["ids"] = face_ids

    def matrix(rows: list[Any]) -> tuple[list[str], Any]:  # vector_send: two int16, then big-endian float4
        x = np.frombuffer(b"".join(r[1] for r in rows), dtype=np.uint8).reshape(len(rows), -1)[:, 4:]
        return [r[0] for r in rows], x.copy().view(">f4").astype(np.float32)

    with (
        bio_session(st) as c,
        c.connection.driver_connection.cursor() as cur,
        cur.copy(f"COPY ({q}) TO STDOUT (FORMAT BINARY)", params) as copy,
    ):
        copy.set_types(["text", "bytea"])
        rows = []
        for r in copy.rows():
            rows.append(r)
            if len(rows) == STREAM_ROWS:
                yield matrix(rows)
                rows = []
        if rows:
            yield matrix(rows)


def _load(st: AppState, ws: str, space: int, face_ids: list[str]) -> tuple[list[str], Any]:
    """The faces of ``face_ids`` that have a vector, in that order, and their vectors as the rows of a matrix."""
    import numpy as np

    at = {f: i for i, f in enumerate(face_ids)}
    have = np.zeros(len(face_ids), dtype=bool)
    out = None
    for ids, x in _stream(st, ws, space, face_ids) if face_ids else ():
        if out is None:
            out = np.empty((len(face_ids), x.shape[1]), dtype=np.float32)
        rows = [at[f] for f in ids]
        out[rows], have[rows] = x, True
    if out is None:
        return [], np.empty((0, 0), dtype=np.float32)
    return [f for f, h in zip(face_ids, have, strict=True) if h], out if have.all() else out[have]


def _ann_index(ws: str, space: int) -> str:
    return f"face_ann_{_part(ws)}_s{int(space)}"


def _ann_build(st: AppState, ws: str, space: int) -> None:
    """The approximate index for online assignment, once the library is large; dropped with its partition by a purge.
    Built by a grouping run, which takes long anyway, never while a photo waits. Needs pgvector 0.7 (halfvec)."""
    part = f"bio.face_embedding_{_part(ws)}"
    with bio_session(st) as c:
        s = fsettings(c, ws)
        if not s.get("enabled") or s.get("space_id") != space:
            return
        size, half, there, dim = c.execute(
            text(
                "SELECT (SELECT count(*) FROM bio.face_embedding WHERE workspace_id = :ws AND space_id = :s),"
                " to_regtype('halfvec'), to_regclass(:i),"
                " (SELECT vector_dims(vec) FROM bio.face_embedding WHERE workspace_id = :ws AND space_id = :s LIMIT 1)"
            ),
            {"ws": ws, "s": space, "i": f"bio.{_ann_index(ws, space)}"},
        ).one()
        if size < ANN_FROM or half is None or there is not None:
            return
        c.execute(text("SET LOCAL maintenance_work_mem = '256MB'"))
        c.execute(
            text(
                f"CREATE INDEX {_ann_index(ws, space)} ON {part} USING hnsw ((vec::halfvec({int(dim)}))"
                f" halfvec_cosine_ops) WHERE space_id = {int(space)}"
            )
        )


ANN_POOL = 64  # nearest by the index, then ranked by the exact distance
ANN_EF = 200


def _knn(st: AppState, ws: str, space: int, vec: list[float], k: int, exclude: str | None = None) -> list[Any]:
    """The ``k`` nearest faces, for assigning one new face. On a large library through the index: 200,000 faces read
    for each new one made an import quadratic. When the index shows nobody close enough to suggest, every face is read
    after all: it may name someone, but only the exact answer says there is nobody (FACE-PERF-009)."""
    n = len(vec)
    params = {"q": str(vec), "ws": ws, "sp": space, "ex": exclude or "-", "k": k}
    nearest = (  # the names and numbers put in here are this module's own
        "SELECT face_id, 1 - (vec <=> CAST(:q AS vector)) AS s FROM {}"
        " WHERE workspace_id = :ws AND space_id = :sp AND face_id <> :ex"
        " ORDER BY vec <=> CAST(:q AS vector), face_id LIMIT :k"
    )
    suggest = _thresholds(st, space)["suggest"]
    with _scan(st) as c:
        if c.execute(text("SELECT to_regclass(:i)"), {"i": f"bio.{_ann_index(ws, space)}"}).scalar() is not None:
            c.execute(text(f"SET LOCAL hnsw.ef_search = {ANN_EF}"))
            pool = (
                "(SELECT * FROM bio.face_embedding"  # noqa: S608  # nosec B608 - integers only
                f" WHERE workspace_id = :ws AND space_id = {int(space)}"
                f" ORDER BY vec::halfvec({n}) <=> CAST(:half AS halfvec({n})) LIMIT {ANN_POOL}) near"
            )
            # its own parameter: one shared with the exact distance is rounded to halfvec
            near = c.execute(text(nearest.format(pool)), {**params, "half": params["q"]}).all()
            if near and near[0].s >= suggest:
                return list(near)
        return list(c.execute(text(nearest.format("bio.face_embedding")), params).all())


def _alike(st: AppState, ws: str, space: int, refs: list[Any], floor: float) -> list[tuple[Any, ...]]:
    """Every face at least ``floor`` alike to any reference, however many: (face, best cosine to ``refs[0]``, to
    ``refs[1]``, …), one matrix of references each. Always every vector, exactly: finding someone means all of them,
    and an index may miss some. One pass whatever the number of references (FACE-PERF-001, 002)."""
    import numpy as np

    from .face_math import best_cosine, each_cosine

    if not sum(len(r) for r in refs):
        return []
    if sum(len(r) for r in refs) > SQL_REFS:
        out = []
        if all(len(r) == 1 for r in refs):  # each on its own: one product, not one for each
            for ids, x in _stream(st, ws, space):
                rows, cosines = each_cosine(x, np.concatenate(refs), floor)
                out += [(ids[i], *cos) for i, cos in zip(rows, cosines.tolist(), strict=True)]
            return out
        for ids, x in _stream(st, ws, space):
            best = np.full((len(refs), len(ids)), -1.0)
            for b, r in zip(best, refs, strict=True):
                if len(r):
                    rows, cos = best_cosine(x, r, floor)
                    b[rows] = cos
            out += [(ids[i], *best[:, i].tolist()) for i in np.flatnonzero((best >= floor).any(0))]
        return out
    params: dict[str, Any] = {"ws": ws, "sp": space, "far": 1 - floor}
    cols = []
    for g, r in enumerate(refs):
        for i, v in enumerate(r):
            params[f"q{g}_{i}"] = _literal(v.tolist())
        d = ", ".join(f"vec <=> CAST(:q{g}_{i} AS vector)" for i in range(len(r)))
        cols.append(f"{f'least({d})' if d else 'NULL::float8'} AS d{g}")
    names = [f"d{g}" for g in range(len(refs))]
    q = (
        f"SELECT face_id, {', '.join(f'coalesce(1 - {d}, -1)' for d in names)} FROM (SELECT face_id, {', '.join(cols)}"  # noqa: S608  # nosec B608 - names made above, vectors are bound
        " FROM bio.face_embedding WHERE workspace_id = :ws AND space_id = :sp OFFSET 0) x"
        f" WHERE least({', '.join(names)}) <= :far"
    )
    with _scan(st) as c:
        return [tuple(r) for r in c.execute(text(q), params)]


def _group_sums(
    st: AppState, ws: str, space: int, where: str = "true", side: int = F.CLUSTER_MIN_SIDE, **params: Any
) -> tuple[list[str], Any, Any]:
    """(person ids, sum of their faces' vectors, how many), added up inside PostgreSQL. Faces of ``side`` pixels and
    up (``_clusterable``); the vectors are unit length, as the worker makes them."""
    import numpy as np

    with _scan(st) as c:
        rows = c.execute(
            text(
                "SELECT f.person_id, count(*), avg(e.vec)::text FROM bio.face_embedding e"  # noqa: S608  # nosec B608 - where is text of this module, values are bound
                " JOIN face f ON f.id = e.face_id JOIN person p ON p.id = f.person_id"
                " WHERE e.workspace_id = :ws AND e.space_id = :sp"
                " AND f.workspace_id = :ws AND coalesce(CAST(f.quality->>'min_side_px' AS float), :side) >= :side"
                f" AND {where} GROUP BY f.person_id"
            ),
            {"ws": ws, "sp": space, "side": side, **params},
        ).all()
    n = np.array([r[1] for r in rows], dtype=np.float64)
    mean = np.array([np.fromstring(r[2][1:-1], sep=",") for r in rows])
    return [r[0] for r in rows], mean * n[:, None] if rows else mean, n


# ---------------------------------------------------------------- ingestion + online assignment
class FaceIn(BaseModel):
    bbox: list[float]
    landmarks: list[float] | None = None
    det_score: float
    quality: dict[str, Any]
    quality_tier: int
    vec: list[float] | None = None
    nobody: bool = False  # this model gives pictures of nothing about this vector (ADR-0085): a box, never matched


class FacesIn(BaseModel):
    worker_id: str
    asset_id: str
    fingerprint: str
    truncated: bool = False
    faces: list[FaceIn]


@worker_router.get("/faces/plan")
def face_plan(asset_id: str, req: Request) -> dict[str, Any]:
    with _st(req).engine.begin() as c:
        sid = c.execute(select(asset_location.c.source_id).where(asset_location.c.asset_id == asset_id)).scalar()
        return {"run": enabled_for(c, sid)}


@worker_router.get("/faces/backlog")
def backlog(req: Request, after: str = "", limit: int = 32) -> dict[str, Any]:
    """Photos with no face step yet. It rides on a job's decode, and a cached photo never reaches that, so a library
    organized before faces were turned on is scanned from here, when the worker is idle. Ordered by asset id: the
    worker keeps the cursor, so a photo with no faces in it is not listed forever."""
    with _st(req).engine.begin() as c:
        s = fsettings(c)
        if not s.get("enabled"):
            return {"items": [], "next": after}
        if s.get("rescan"):
            after = ""
        if s.get("rescan") or after != (s.get("scanned_to") or ""):  # how far it is, for ``_progress``
            _put(c, DEFAULT_WS, {"scanned_to": after, "rescan": False})
        q = (
            select(
                asset_location.c.asset_id, asset_location.c.rel_path, asset_location.c.source_id, source.c.root_alias
            )
            .join(source, source.c.id == asset_location.c.source_id)
            .where(asset_location.c.missing.is_(False), asset_location.c.asset_id > after)
            .order_by(asset_location.c.asset_id)
            .limit(limit)
        )
        rows = c.execute(q).all()
        seen = {r for (r,) in c.execute(select(face.c.asset_id).where(face.c.asset_id.in_([r.asset_id for r in rows])))}
        items = [
            {"asset_id": r.asset_id, "root_alias": r.root_alias, "rel": r.rel_path}
            for r in rows
            if r.asset_id not in seen and enabled_for(c, r.source_id)
        ]
    return {"items": items, "next": rows[-1].asset_id if rows else after}


REEMBED_PAGE = 32


@worker_router.get("/faces/reembed")
def reembed_backlog(req: Request, limit: int = Query(8, ge=1, le=REEMBED_PAGE)) -> dict[str, Any]:
    """Faces an older version stored as tier 0 that the small-face lane now embeds (24-31 px, not turned away,
    not blurred; ADR-0036), grouped by photo; each is tried once."""
    st = _st(req)
    with st.engine.begin() as c:
        s = fsettings(c)
        if not s.get("enabled") or s.get("space_id") is None:
            return {"items": []}
        side = face.c.quality["min_side_px"].as_float()
        yaw = func.abs(face.c.quality["yaw"].as_float())
        blur = face.c.quality["blur"].as_float()
        rows = c.execute(
            select(
                face.c.id,
                face.c.bbox,
                face.c.asset_id,
                asset_location.c.rel_path,
                asset_location.c.source_id,
                source.c.root_alias,
            )
            .join(asset_location, asset_location.c.asset_id == face.c.asset_id)
            .join(source, source.c.id == asset_location.c.source_id)
            .where(
                face.c.workspace_id == DEFAULT_WS,
                face.c.quality_tier == 0,
                face.c.state == "unassigned",  # never reopens a face a person decided on (FACE-DET-014)
                side >= F.SMALL_FACE_MIN,
                side < F.CLUSTER_MIN_SIDE,
                yaw <= 75,
                blur >= 20,
                face.c.quality["reembed_tried"].as_boolean().is_not(True),
                asset_location.c.missing.is_(False),
            )
            .order_by(face.c.asset_id, face.c.id)
            .limit(limit * 8)
        ).all()
        rows = [r for r in rows if enabled_for(c, r.source_id)]
    if rows:
        with bio_session(st) as b:
            have = {
                r[0]
                for r in b.execute(
                    text("SELECT face_id FROM bio.face_embedding WHERE face_id = ANY(:ids)"),
                    {"ids": [r.id for r in rows]},
                )
            }
        rows = [r for r in rows if r.id not in have]
    items: dict[str, dict[str, Any]] = {}
    for r in rows:
        it = items.setdefault(
            r.asset_id, {"asset_id": r.asset_id, "root_alias": r.root_alias, "rel": r.rel_path, "faces": []}
        )
        if not any(x["face_id"] == r.id for x in it["faces"]):
            it["faces"].append({"face_id": r.id, "bbox": list(r.bbox)})
    return {"items": list(items.values())[:limit]}


class EmbeddingIn(BaseModel):
    fingerprint: str | None = None
    vec: list[float] | None = None
    quality_tier: int | None = None


@worker_router.post("/faces/{fid}/embedding")
def put_embedding(fid: str, body: EmbeddingIn, req: Request) -> dict[str, Any]:
    """The worker's answer for one face of the re-embed backlog: a vector, or none when the photo no longer shows it."""
    st = _st(req)
    with st.engine.begin() as c:
        row = c.execute(
            select(face.c.quality, face.c.space_id, face.c.quality_tier, face.c.state, asset_location.c.source_id)
            .join(asset_location, asset_location.c.asset_id == face.c.asset_id)
            .where(face.c.id == fid, face.c.workspace_id == DEFAULT_WS)
            .with_for_update(of=face)
        ).first()
        if row is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        # the same consent and eligibility as the backlog that listed it (FACE-DET-014)
        if not fsettings(c).get("enabled") or not enabled_for(c, row.source_id):
            raise HTTPException(409, detail={"code": "FACES_DISABLED"})
        if body.fingerprint is not None:
            from .face_model import fingerprint_of

            if F.embedder_of(fingerprint_of(c, row.space_id) or "") != F.embedder_of(body.fingerprint):
                raise HTTPException(409, detail={"code": "FACE_MODEL_CHANGED"})
        m = _measures(row.quality)
        with bio_session(st) as b:
            has_vec = b.execute(text("SELECT 1 FROM bio.face_embedding WHERE face_id = :f"), {"f": fid}).first()
        if (
            row.quality_tier != 0
            or row.state != "unassigned"
            or not F.small_face(m["min_side"])
            or (row.quality or {}).get("reembed_tried")
            or has_vec is not None
        ):
            raise HTTPException(409, detail={"code": "FACE_NOT_REEMBEDDABLE"})
        q = {**(row.quality or {}), "reembed_tried": True}
        tier = max(1, body.quality_tier or 1) if body.vec is not None else 0
        c.execute(update(face).where(face.c.id == fid).values(quality=q, quality_tier=tier))
    if body.vec is None:
        return {"ok": True, "embedded": False}
    with bio_session(st) as b:
        if not _still(b, DEFAULT_WS, row.space_id):
            raise HTTPException(409, detail={"code": "FACES_DISABLED"})
        b.execute(
            text(
                "INSERT INTO bio.face_embedding(workspace_id, face_id, space_id, vec) VALUES (:w,:f,:s,:v)"
                " ON CONFLICT DO NOTHING"
            ),
            {"w": DEFAULT_WS, "f": fid, "s": row.space_id, "v": str(body.vec)},
        )
    assign_online(st, DEFAULT_WS, row.space_id, fid, body.vec, tier, small=F.small_face(q.get("min_side_px")))
    with st.engine.begin() as c:
        aid = c.execute(select(face.c.asset_id).where(face.c.id == fid)).scalar()
        c.execute(insert(index_outbox).values(asset_id=aid))
        _drain(c)
    return {"ok": True, "embedded": True}


@worker_router.post("/faces")
def ingest(body: FacesIn, req: Request) -> dict[str, Any]:
    from .face_model import arrived, space_for

    st = _st(req)
    with st.engine.begin() as c:
        s = fsettings(c)
        if not s.get("enabled"):
            raise HTTPException(409, detail={"code": "FACES_DISABLED"})
        sid = c.execute(select(asset_location.c.source_id).where(asset_location.c.asset_id == body.asset_id)).scalar()
        if not enabled_for(c, sid):
            raise HTTPException(409, detail={"code": "FACES_NOT_FOR_SOURCE"})
        space, made_in = space_for(st, c, s, body.fingerprint)
        # a photo is analysed again and again; the job and the idle backlog can also meet on it, hence the row lock
        c.execute(select(asset.c.id).where(asset.c.id == body.asset_id).with_for_update())
        known = c.execute(
            select(face.c.id).where(
                face.c.asset_id == body.asset_id, face.c.space_id == space, face.c.source == "detected"
            )
        )
        existing = [r[0] for r in known]
        if existing:
            return {"face_ids": existing, "truncated": False}
        kept, truncated = F.cap_faces([f.model_dump() for f in body.faces])
        ids = []
        for f in kept:
            fid = uuid7(st.clock)
            ids.append(fid)
            c.execute(
                insert(face).values(
                    id=fid,
                    workspace_id=DEFAULT_WS,
                    asset_id=body.asset_id,
                    space_id=space,
                    bbox=f["bbox"],
                    landmarks=f["landmarks"],
                    det_score=f["det_score"],
                    quality={
                        **f["quality"],
                        "truncated": truncated or body.truncated,
                        **({"no_vec_in": [made_in]} if f["nobody"] else {}),
                    },
                    quality_tier=f["quality_tier"],
                )
            )
    with bio_session(st) as c:
        s = _hold(c, DEFAULT_WS)
        if not s.get("enabled"):  # off, or purged, since the lines above
            return {"face_ids": [], "truncated": truncated}
        n = 0
        for fid, f in zip(ids, kept, strict=True):
            if f["vec"] is not None and f["quality_tier"] >= 1:  # tier 0: bbox only (FACE-DET-001)
                n += c.execute(
                    text(
                        "INSERT INTO bio.face_embedding(workspace_id, face_id, space_id, vec)"
                        " SELECT :w, id, :s, CAST(:v AS vector) FROM face WHERE id = :f"  # purged and on again: no face
                    ),
                    {"w": DEFAULT_WS, "f": fid, "s": made_in, "v": str(f["vec"])},
                ).rowcount
        arrived(st, c, s, n)
        usable = made_in == s.get("space_id")
    for fid, f in zip(ids, kept, strict=True):
        if usable and f["vec"] is not None and f["quality_tier"] >= 1:
            small = F.small_face((f.get("quality") or {}).get("min_side_px"))
            assign_online(st, DEFAULT_WS, space, fid, f["vec"], f["quality_tier"], small=small)
    with st.engine.begin() as c:
        c.execute(insert(index_outbox).values(asset_id=body.asset_id))
        _drain(c)
    return {"face_ids": ids, "truncated": truncated}


def _write(c: Any, st: AppState, fid: str, pid: str | None, kind: str, method: str, actor: str, **kw: Any) -> None:
    """Supersede the face's current (non-rejection) assignment and record a new one; keep ``face`` in step."""
    now = st.clock.now()
    cur = c.execute(
        select(face_assignment.c.id).where(
            face_assignment.c.face_id == fid,
            face_assignment.c.superseded_at.is_(None),
            face_assignment.c.kind != "rejected",
        )
    ).scalar()
    if cur is not None:
        c.execute(update(face_assignment).where(face_assignment.c.id == cur).values(superseded_at=now))
    if pid is not None:
        c.execute(
            insert(face_assignment).values(
                id=uuid7(st.clock),
                face_id=fid,
                person_id=pid,
                kind=kind,
                method=method,
                actor=actor,
                created_at=now,
                replaces=cur,
                **kw,
            )
        )
    state = {"auto": "auto", "suggested": "suggested", "confirmed": "confirmed"}.get(kind, "unassigned")
    c.execute(
        update(face)
        .where(face.c.id == fid)
        .values(person_id=pid if state in ("auto", "confirmed") else None, state=state, confidence=kw.get("confidence"))
    )


def _write_many(
    c: Any, st: AppState, moves: list[tuple[str, str]], kind: str, method: str, actor: str, **kw: str | int | None
) -> None:
    """``_write`` for many (face, person) at once, ``auto`` or ``confirmed``: two statements, not four a face."""
    if not moves:
        return
    p = {
        "i": [uuid7(st.clock) for _ in moves],
        "f": [m[0] for m in moves],
        "p": [m[1] for m in moves],
        "now": st.clock.now(),
        "kind": kind,
        "method": method,
        "actor": actor,
        "sp": kw.get("space_id"),
        "undo": kw.get("undo_of"),
    }
    c.execute(
        text(
            "WITH n AS (SELECT * FROM unnest(CAST(:i AS text[]), CAST(:f AS text[]), CAST(:p AS text[])) t(id, f, p)),"
            " old AS (UPDATE face_assignment a SET superseded_at = :now FROM n"
            "  WHERE a.face_id = n.f AND a.superseded_at IS NULL AND a.kind <> 'rejected' RETURNING a.face_id, a.id),"
            " was AS (SELECT face_id, max(id) AS id FROM old GROUP BY face_id)"
            " INSERT INTO face_assignment(id, face_id, person_id, kind, method, actor, created_at, replaces, space_id,"
            "  undo_of) SELECT n.id, n.f, n.p, :kind, :method, :actor, :now, was.id, CAST(:sp AS int),"
            "  CAST(:undo AS text) FROM n LEFT JOIN was ON was.face_id = n.f"
        ),
        p,
    )
    c.execute(
        text(
            "UPDATE face SET person_id = t.p, state = :kind, confidence = NULL"
            " FROM unnest(CAST(:f AS text[]), CAST(:p AS text[])) t(f, p) WHERE face.id = t.f"
        ),
        {"f": p["f"], "p": p["p"], "kind": kind},
    )


def _reject_many(c: Any, st: AppState, fids: list[str], pid: str, method: str, undo_of: str) -> None:
    """``_reject`` for many faces at once."""
    if not fids:
        return
    p = {"f": fids, "p": pid, "now": st.clock.now()}
    was = {
        r.face_id: r.id
        for r in c.execute(
            text(
                "UPDATE face_assignment SET superseded_at = :now WHERE face_id = ANY(CAST(:f AS text[]))"
                " AND person_id = :p AND superseded_at IS NULL AND kind <> 'rejected' RETURNING face_id, id"
            ),
            p,
        )
    }
    c.execute(update(face).where(_ids(face.c.id, was)).values(person_id=None, state="unassigned", confidence=None))
    c.execute(
        text(
            "INSERT INTO face_assignment(id, face_id, person_id, kind, method, actor, created_at, replaces, undo_of)"
            " SELECT t.id, t.f, :p, 'rejected', :method, 'user:local', :now, t.was, :undo"
            " FROM unnest(CAST(:i AS text[]), CAST(:f AS text[]), CAST(:was AS text[])) t(id, f, was)"
        ),
        {
            **p,
            "i": [uuid7(st.clock) for _ in fids],
            "was": [was.get(f) for f in fids],
            "method": method,
            "undo": undo_of,
        },
    )


def assign_online(
    st: AppState, ws: str, space: int, fid: str, vec: list[float], tier: int, small: bool = False
) -> F.Decision:
    near = _knn(st, ws, space, vec, K, exclude=fid)
    t = _thresholds(st, space)
    with st.engine.begin() as c:
        owners = dict(
            c.execute(
                select(face.c.id, face.c.person_id).where(
                    face.c.id.in_([n.face_id for n in near] or ["-"]),
                    face.c.state.in_(("auto", "confirmed")),
                    face.c.person_id.is_not(None),
                )
            ).all()
        )
        live = {
            r.id: r
            for r in c.execute(
                select(person).where(
                    person.c.id.in_(set(owners.values()) or {"-"}),
                    person.c.merged_into.is_(None),
                    person.c.status != "ignored",
                    # a small face is only ever suggested for someone named (ADR-0036)
                    person.c.display_name.is_not(None) if small else true(),
                )
            ).all()
        }
        rejected = {
            r[0]
            for r in c.execute(
                select(face_assignment.c.person_id).where(
                    face_assignment.c.face_id == fid, face_assignment.c.kind == "rejected"
                )
            ).all()
        }
        # one person has one face per photo: whoever is in this one already is not this face too (FACE-ASN-008)
        here = select(face.c.asset_id).where(face.c.id == fid).scalar_subquery()
        present = set(
            c.execute(
                select(face.c.person_id).where(
                    face.c.asset_id == here, face.c.id != fid, face.c.state.in_(("auto", "confirmed"))
                )
            ).scalars()
        )
        rejected |= present
        scores: dict[str, list[float]] = {}
        for n in near:
            p = owners.get(n.face_id)
            if p is not None and p in live:
                scores.setdefault(p, []).append(float(n.s))
        links = c.execute(
            select(person_link.c.person_a, person_link.c.person_b).where(person_link.c.kind == "confusable")
        )
        d = F.decide_assignment(
            scores,
            neighbours_of_p1=0,
            tier=tier,
            rejected=rejected,
            age_variation={p for p, r in live.items() if r.age_variation},
            confusable={frozenset(x) for x in links.all()},
            t=t,
        )
        if d.person is not None:
            d = F.decide_assignment(
                scores,
                neighbours_of_p1=len(scores.get(d.person, [])),
                tier=tier,
                rejected=rejected,
                age_variation={p for p, r in live.items() if r.age_variation},
                confusable={
                    frozenset(x)
                    for x in c.execute(
                        select(person_link.c.person_a, person_link.c.person_b).where(person_link.c.kind == "confusable")
                    ).all()
                },
                t=t,
            )
            closest = max(scores, key=lambda p: max(scores[p]))
            if d.kind == "auto" and closest in present:  # most like someone who is beside them: a person decides
                d = dataclasses.replace(d, kind="suggested")
            _write(
                c,
                st,
                fid,
                d.person,
                d.kind,
                "online_knn",
                "system",
                confidence=d.score,
                margin=d.margin,
                space_id=space,
            )
    return d


# ---------------------------------------------------------------- clustering (07 §2.3)
@router.post("/faces/cluster")
def cluster(req: Request) -> dict[str, Any]:
    return run_cluster(_st(req), DEFAULT_WS)


class ClusterDueIn(BaseModel):
    min_new: int = 1


CLUSTER_BATCH = 200  # 07 §2.3: a batch run once the unassigned pool has grown by this much


def enough_new(new: int, asked: int, faces: int) -> bool:
    """A grouping reads every face, so how many new ones are worth it grows with the library: 5% of it while the
    worker is still scanning (else 200,000 faces mean a thousand runs), 0.1% once it is idle. Until then a new face is
    in every search for a person, and joins a known one, as always."""
    share = faces // 20 if asked >= CLUSTER_BATCH else faces // 1000
    return new >= max(asked, share)


@worker_router.post("/faces/cluster-due")
def cluster_due(body: ClusterDueIn, req: Request) -> dict[str, Any]:
    """The idle worker asks; faces found since the last run decide. A long run, so it is an Operation (invariant 9)."""
    from .face_model import delete_retired
    from .operations import ensure_operation, set_op_status

    st = _st(req)
    delete_retired(st)
    with st.engine.begin() as c:
        s = fsettings(c)
        if not s.get("enabled"):
            return {"ran": False, "new": 0}
        last = c.execute(
            select(face_cluster_run.c.id, face_cluster_run.c.algo)
            .where(face_cluster_run.c.workspace_id == DEFAULT_WS)
            .order_by(face_cluster_run.c.id.desc())
            .limit(1)
        ).first()
        since = last.id if last is not None else ""
        new = c.execute(
            select(func.count())
            .select_from(face)
            .where(
                face.c.workspace_id == DEFAULT_WS,
                face.c.quality_tier >= 2,
                face.c.state == "unassigned",
                face.c.id > since,
            )
        ).scalar_one()
        total = c.execute(select(func.count()).select_from(face).where(face.c.workspace_id == DEFAULT_WS)).scalar_one()
        # once more for everyone nobody decided on: another model took over, or an older version grouped them
        again = s.get("regroup") or (last is not None and last.algo != GROUPING)
        if not enough_new(int(new), body.min_new, int(total)) and not again:
            return {"ran": False, "new": int(new)}
        oid = uuid7(st.clock)
        ensure_operation(c, st.clock, oid, "face.cluster", {"kind": "faces", "id": DEFAULT_WS})
        set_op_status(c, st.clock, oid, "running")
    try:
        out = run_cluster(st, DEFAULT_WS)
    except Exception:
        with st.engine.begin() as c:
            set_op_status(c, st.clock, oid, "failed")
        raise
    with st.engine.begin() as c:
        set_op_status(c, st.clock, oid, "succeeded")
    return {"ran": True, **out}


def run_cluster(st: AppState, ws: str) -> dict[str, Any]:
    import numpy as np

    from .face_math import group_people

    with st.engine.begin() as c:
        s = fsettings(c, ws)
        space = s.get("space_id")
        if not s.get("enabled") or space is None:
            return {"clusters": 0, "noise": 0, "input_faces": 0}
        pool = [
            r.id
            for r in c.execute(
                select(face.c.id).where(
                    face.c.workspace_id == ws, face.c.quality_tier >= 2, face.c.state.in_(("unassigned",))
                )
            ).all()
        ]
        # faces of ignored persons that kept their embedding pull a stranger back into that person, not a group
        ignored_faces = {
            r[0]
            for r in c.execute(
                select(face.c.id).join(person, person.c.id == face.c.person_id).where(person.c.status == "ignored")
            ).all()
        }
        soft: dict[str, set[str]] = {
            r.id: set()
            for r in c.execute(
                select(person).where(
                    person.c.workspace_id == ws,
                    person.c.is_frozen.is_(False),
                    person.c.origin == "cluster",
                    person.c.merged_into.is_(None),
                    person.c.status != "ignored",
                )
            ).all()
        }
        for fid, pid in c.execute(select(face.c.id, face.c.person_id).where(_ids(face.c.person_id, soft))):
            soft[pid].add(fid)
        pool += [f for fs in soft.values() for f in fs]
    t = _thresholds(st, space)
    ids, x = _load(st, ws, space, sorted(set(pool) - ignored_faces))
    run_id = uuid7(st.clock)
    with st.engine.begin() as c:
        facts = {
            r.id: r
            for r in c.execute(
                select(face.c.id, face.c.asset_id, face.c.state, face.c.person_id).where(_ids(face.c.id, ids))
            )
        }
        no = c.execute(
            select(face_assignment.c.face_id, face_assignment.c.person_id).where(
                face_assignment.c.kind == "rejected",
                face_assignment.c.superseded_at.is_(None),
                _ids(face_assignment.c.face_id, ids),
            )
        ).all()
    who = {
        p: k for k, p in enumerate(sorted({r.person_id for r in facts.values() if r.person_id} | {r[1] for r in no}))
    }
    held = [facts.get(i) for i in ids]
    owner = np.array([who[r.person_id] if r is not None and r.person_id else -1 for r in held], dtype=np.int64)
    yes = np.array([r is not None and r.state == "confirmed" for r in held], dtype=bool)
    photo = np.unique(
        [r.asset_id if r is not None else i for r, i in zip(held, ids, strict=True)], return_inverse=True
    )[1]
    at = {i: k for k, i in enumerate(ids)}
    parts, alone = group_people(
        x,
        photo,
        floor=t["group_floor"],
        join=t["group_join"],
        confirmed=np.where(yes, owner, -1),
        owner=owner,
        rejected=[(at[r[0]], who[r[1]]) for r in no],
    )
    left_out = [ids[i] for i in alone]
    groups: list[set[str]] = [{ids[i] for i in g} for g in parts]
    noise = len(left_out)
    del x
    # cannot-link: a face rejected for a person never joins that person's group again
    with st.engine.begin() as c:
        if not _still(c, ws, space):  # turned off or purged while this ran: nothing about anyone is written back
            return {"clusters": 0, "noise": 0, "input_faces": 0}
        rejected = {
            (r[0], r[1])
            for r in c.execute(
                select(face_assignment.c.face_id, face_assignment.c.person_id).where(
                    face_assignment.c.kind == "rejected"
                )
            ).all()
        }
        # that took a while: a group someone named meanwhile is theirs, and so are its faces (FACE-PERF-007)
        still = select(person.c.id).where(
            _ids(person.c.id, soft), person.c.is_frozen.is_(False), person.c.merged_into.is_(None)
        )
        now_soft = {r[0] for r in c.execute(still.with_for_update())}
        soft = {pid: fs for pid, fs in soft.items() if pid in now_soft}
        new_ids = F.stable_ids(soft, groups, new_id=lambda: uuid7(st.clock))
        dissolved = set(soft) - set(new_ids)
        # photos to index again: who is in them changed, or a suggestion for a dissolved group goes with it
        touched = {
            r[0]
            for r in c.execute(
                select(face.c.asset_id).where(
                    _ids(face.c.person_id, dissolved)
                    | face.c.id.in_(
                        select(face_assignment.c.face_id).where(_ids(face_assignment.c.person_id, dissolved))
                    )
                )
            )
        }
        c.execute(update(face).where(_ids(face.c.person_id, dissolved)).values(person_id=None, state="unassigned"))
        c.execute(delete(person).where(_ids(person.c.id, dissolved)))
        fresh = [pid for pid in new_ids if pid not in soft]
        if fresh:
            made = {"workspace_id": ws, "origin": "cluster", "status": "unnamed", "created_by": "system"}
            c.execute(insert(person), [{"id": pid, "created_at": st.clock.now(), **made} for pid in fresh])
        now = {
            r.id: r
            for r in c.execute(
                select(face.c.id, face.c.asset_id, face.c.person_id, face.c.state)
                .where(_ids(face.c.id, [*left_out, *(f for g in groups for f in g)]))
                .with_for_update()
            )
        }
        moves = [
            (fid, pid)
            for pid, g in zip(new_ids, groups, strict=True)
            for fid in sorted(g)
            if fid in now
            and now[fid].person_id != pid
            and now[fid].state != "confirmed"
            and (now[fid].person_id is None or now[fid].person_id in soft)
            and (fid, pid) not in rejected
        ]
        _write_many(c, st, moves, "auto", "cluster", "system", space_id=space)
        touched |= {now[fid].asset_id for fid, _ in moves}
        # like nobody enough, or a second face in a photo: in no group, also when an older grouping put it in one
        out = [f for f in left_out if f in now and now[f].person_id in soft and now[f].state != "confirmed"]
        if out:
            c.execute(
                update(face_assignment)
                .where(
                    _ids(face_assignment.c.face_id, out),
                    face_assignment.c.superseded_at.is_(None),
                    face_assignment.c.kind != "rejected",
                )
                .values(superseded_at=st.clock.now())
            )
            c.execute(
                update(face).where(_ids(face.c.id, out)).values(person_id=None, state="unassigned", confidence=None)
            )
            touched |= {now[f].asset_id for f in out}
        c.execute(
            insert(face_cluster_run).values(
                id=run_id,
                workspace_id=ws,
                space_id=space,
                algo=GROUPING,
                params={"floor": t["group_floor"], "join": t["group_join"], "min_size": F.MIN_GROUP},
                input_faces=len(ids),
                clusters=len(groups),
                noise=noise,
                started_at=st.clock.now(),
                finished_at=st.clock.now(),
            )
        )
        if touched:
            c.execute(insert(index_outbox), [{"asset_id": aid} for aid in sorted(touched)])
        if s.get("regroup"):
            _put(c, ws, {"regroup": False})
        _drain(c)
    _merge_suggestions(st, ws, space)
    _ann_build(st, ws, space)
    return {"run_id": run_id, "algo": GROUPING, "clusters": len(groups), "noise": noise, "input_faces": len(ids)}


def _merge_suggestions(st: AppState, ws: str, space: int) -> None:
    with st.engine.begin() as c:
        # person_link has no cascade: links about groups a re-grouping deleted go here (FACE-MGT-011)
        gone = ~person_link.c.person_a.in_(select(person.c.id)) | ~person_link.c.person_b.in_(select(person.c.id))
        c.execute(delete(person_link).where(person_link.c.workspace_id == ws, gone))
    from sqlalchemy.dialects.postgresql import insert as pg_insert

    from .face_math import cohesive_pairs

    t = _thresholds(st, space)
    pids, sums, counts = _group_sums(st, ws, space)
    covers = _typical_faces(st, ws, space, pids, sums)

    with st.engine.begin() as c:
        if not _still(c, ws, space):
            return
        # open cards are recomputed every time; an answered pair (dismissed) stays answered (ADR-0033)
        c.execute(
            delete(person_link).where(
                person_link.c.workspace_id == ws,
                person_link.c.kind == "merge_suggestion",
                person_link.c.status == "open",
            )
        )
        _set_covers(c, covers)
        for a, b, sc in cohesive_pairs(pids, sums, counts, t["merge"], t["merge_ratio"]):
            c.execute(
                pg_insert(person_link)
                .values(workspace_id=ws, person_a=a, person_b=b, kind="merge_suggestion", score=sc)
                .on_conflict_do_update(
                    index_elements=["workspace_id", "person_a", "person_b", "kind"], set_={"score": sc}
                )
            )


def _typical_faces(
    st: AppState, ws: str, space: int, pids: list[str], sums: Any, side: int = F.CLUSTER_MIN_SIDE
) -> dict[str, str]:
    """The face of each group that looks most like it (FACE-UI-017, 018), from the groups' sums and one pass."""
    import numpy as np

    from .face_math import unit_rows

    if not pids:
        return {}
    at = {p: i for i, p in enumerate(pids)}
    facts = {}
    with st.engine.begin() as c:
        for fid, pid, q in c.execute(
            select(face.c.id, face.c.person_id, face.c.quality).where(_ids(face.c.person_id, pids), _clusterable(side))
        ):
            m = _measures(q)
            facts[fid] = (at[pid], not F.hard_to_judge(**m), m["blur"] or 0.0)
    centre = unit_rows(sums).astype(np.float32)
    cos: list[dict[str, float]] = [{} for _ in pids]
    for ids, x in _stream(st, ws, space, list(facts)):
        own = [facts[f][0] for f in ids]
        for f, g, s in zip(ids, own, np.einsum("ij,ij->i", unit_rows(x), centre[own]).tolist(), strict=True):
            cos[g][f] = s
    out = {}
    for pid, near in zip(pids, cos, strict=True):
        best = F.typical_of(near, {f: facts[f][1] for f in near}, {f: facts[f][2] for f in near})
        if best is not None:
            out[pid] = best
    return out


def _set_covers(c: Any, covers: dict[str, str]) -> None:
    c.execute(
        text(
            "UPDATE person SET cover_face_id = t.f FROM unnest(CAST(:p AS text[]), CAST(:f AS text[])) t(p, f)"
            " WHERE person.id = t.p AND person.cover_face_id IS DISTINCT FROM t.f"
        ),
        {"p": list(covers), "f": list(covers.values())},
    )


# ---------------------------------------------------------------- people
def _people(c: Any, ws: str, only: list[str] | None = None) -> list[dict[str, Any]]:
    """Everyone with a photo; of the people asked for (``only``), also someone named who has none left."""
    rows = c.execute(
        select(
            person.c.id,
            person.c.display_name,
            person.c.status,
            person.c.is_frozen,
            person.c.age_variation,
            func.count(face.c.id).label("faces"),
            func.count(func.distinct(face.c.asset_id)).label("assets"),
        )
        .outerjoin(face, face.c.person_id == person.c.id)
        .where(
            person.c.workspace_id == ws,
            face.c.id.is_not(None) | (person.c.display_name.is_not(None) if only is not None else false()),
            person.c.merged_into.is_(None),
            person.c.status != "ignored",
            _ids(person.c.id, only) if only is not None else true(),
        )
        .group_by(person.c.id)
        # named people first, then by the number shown on the card: photos, not faces (FACE-UI-012)
        .order_by(person.c.display_name.is_(None), func.count(func.distinct(face.c.asset_id)).desc(), person.c.id)
    ).all()
    covers = {
        r.person_id: {"asset_id": r.asset_id, "ch": r.content_hash, "bbox": list(r.bbox)}
        for r in c.execute(
            select(face.c.person_id, face.c.asset_id, asset.c.content_hash, face.c.bbox)
            .join(asset, asset.c.id == face.c.asset_id)
            .join(person, person.c.id == face.c.person_id)
            .where(face.c.person_id.in_([r.id for r in rows]))
            .distinct(face.c.person_id)
            # the group's most typical face when grouping chose one and it is still theirs (FACE-UI-017)
            .order_by(
                face.c.person_id,
                (face.c.id == person.c.cover_face_id).desc(),
                face.c.quality_tier.desc(),
                face.c.det_score.desc(),
                face.c.id,
            )
        )
    }
    return [
        {
            "id": r.id,
            "cover": covers.get(r.id),
            "name": r.display_name,
            "status": r.status,
            "frozen": r.is_frozen,
            "age_variation": r.age_variation,
            "face_count": int(r.faces),
            "asset_count": int(r.assets),
        }
        for r in rows
    ]


def _fill_covers(st: AppState, ws: str) -> None:
    """Groups with no cover chosen yet (a library grouped by an older version): the most typical face of each
    (FACE-UI-017). Once; the next grouping keeps them current."""
    with st.engine.begin() as c:
        settings = fsettings(c)
        space = settings.get("space_id") if settings.get("enabled") else None
        missing = [
            r[0]
            for r in c.execute(
                select(person.c.id).where(
                    person.c.workspace_id == ws, person.c.cover_face_id.is_(None), person.c.merged_into.is_(None)
                )
            )
        ]
        if space is None or not missing:
            return
    pids, sums, _n = _group_sums(st, ws, space, "p.id = ANY(CAST(:missing AS text[]))", side=0, missing=missing)
    covers = _typical_faces(st, ws, space, pids, sums, side=0)
    with st.engine.begin() as c:
        if _still(c, ws, space):
            _set_covers(c, covers)


def _fold(name: str) -> str:
    return unicodedata.normalize("NFKC", name).casefold().strip()


@router.get("/people")
def people(req: Request, q: str = "") -> dict[str, Any]:
    """Everyone; with ``q``, the named people with that in their name, those beginning with it first (FACE-MGT-017)."""
    if want := _fold(q):
        with _st(req).engine.begin() as c:
            named = select(person.c.id, person.c.display_name).where(person.c.display_name.is_not(None))
            hits = {r.id: _fold(r.display_name) for r in c.execute(named) if want in _fold(r.display_name)}
            rows = _people(c, DEFAULT_WS, only=list(hits))
        rows.sort(key=lambda r: not hits[r["id"]].startswith(want))
        return {"people": rows, "others": 0, "merge_suggestions": []}
    _fill_covers(_st(req), DEFAULT_WS)
    with _st(req).engine.begin() as c:
        rows = _people(c, DEFAULT_WS)
        # the likeliest first, a few at a time: 52 groups gave 1,101 open pairs (FACE-MGT-010)
        live = select(person.c.id).where(person.c.merged_into.is_(None), person.c.status != "ignored")
        sug = c.execute(
            select(person_link)
            .where(
                person_link.c.kind == "merge_suggestion",
                person_link.c.status == "open",
                person_link.c.person_a.in_(live),  # never about a group that is gone (FACE-MGT-011)
                person_link.c.person_b.in_(live),
            )
            .order_by(person_link.c.score.desc(), person_link.c.person_a, person_link.c.person_b)
            .limit(MERGE_SHOWN)
        ).all()
    # someone with a name is always listed, with one photo too (FACE-MGT-016)
    shown, others = F.fold_small({r["id"]: F.MIN_GROUP if r["name"] else r["face_count"] for r in rows})
    return {
        "people": [r for r in rows if r["id"] in shown],
        "others": sum(r["face_count"] for r in rows if r["id"] in others),
        "merge_suggestions": [{"a": s.person_a, "b": s.person_b, "score": s.score} for s in sug],
    }


@router.get("/people/{pid}")
def person_detail(pid: str, req: Request) -> dict[str, Any]:
    with _st(req).engine.begin() as c:
        p = next(iter(_people(c, DEFAULT_WS, only=[pid])), None)
        if p is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        fs = c.execute(
            select(face.c.id, face.c.asset_id, face.c.state, face.c.quality_tier, face.c.bbox, asset.c.content_hash)
            .join(asset, asset.c.id == face.c.asset_id)
            .where(face.c.person_id == pid)
            .order_by(face.c.id)
        ).all()
    # bbox and ch: the merge card shows a few of the faces (FACE-MGT-013)
    return {
        **p,
        "faces": [
            {
                "id": f.id,
                "asset_id": f.asset_id,
                "state": f.state,
                "tier": f.quality_tier,
                "bbox": list(f.bbox),
                "ch": f.content_hash,
            }
            for f in fs
        ],
    }


def _freeze(c: Any, st: AppState, pid: str) -> None:
    c.execute(update(person).where(person.c.id == pid).values(is_frozen=True, updated_at=st.clock.now()))


def _reindex(c: Any, pid_or_faces: Any) -> None:
    _reindex_people(c, _photos_of(c, pid_or_faces))


def _photos_of(c: Any, pid_or_faces: Any) -> set[str]:
    whose = face.c.person_id == pid_or_faces if isinstance(pid_or_faces, str) else _ids(face.c.id, pid_or_faces)
    return set(c.execute(select(face.c.asset_id).distinct().where(whose)).scalars())


def _reindex_people(c: Any, assets: set[str]) -> None:
    """Who is in these photos, in the search index, now and for any number of them: the columns ``person_fields``
    fills, in one statement. Building a photo's whole entry again takes 4 ms, 12 s for a list of 3,000 (FACE-PERF-014).
    A photo not in the index yet gets its whole entry."""
    p = {"a": sorted(assets)}
    if not fsettings(c).get("enabled"):  # off: the index says nothing about anyone
        off = {"person_ids": None, "person_ids_suggested": None, "face_count": None}
        c.execute(update(search_doc).where(_ids(search_doc.c.asset_id, assets)).values(**off))
        return
    c.execute(
        text(
            "UPDATE search_doc d SET updated_at = now(), person_ids = ARRAY(SELECT DISTINCT f.person_id FROM face f"
            "  JOIN person p ON p.id = f.person_id AND p.status <> 'ignored' AND p.merged_into IS NULL"
            "  WHERE f.asset_id = d.asset_id AND f.state IN ('auto', 'confirmed') ORDER BY 1),"
            " person_ids_suggested = ARRAY(SELECT DISTINCT s.person_id FROM face f"
            "  JOIN face_assignment s ON s.face_id = f.id AND s.superseded_at IS NULL AND s.kind = 'suggested'"
            "  JOIN person p ON p.id = s.person_id AND p.status <> 'ignored' AND p.merged_into IS NULL"
            "  WHERE f.asset_id = d.asset_id ORDER BY 1),"
            " face_count = (SELECT count(*) FROM face f WHERE f.asset_id = d.asset_id AND f.quality_tier >= 1)"
            " WHERE d.asset_id = ANY(CAST(:a AS text[]))"
        ),
        p,
    )
    left = select(asset.c.id).where(_ids(asset.c.id, p["a"]), asset.c.id.notin_(select(search_doc.c.asset_id)))
    if c.execute(insert(index_outbox).from_select(["asset_id"], left)).rowcount:
        _drain(c)


def _drain(c: Any) -> None:
    """Who is in a photo is answered by the search index (persons filter, people's photos). Face changes queue the
    update; draining it here, in the same transaction, is what makes them visible: only a job's results did before
    (FACE-CLU-012)."""
    from .labels import drain_index

    drain_index(c)


class NameIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)


@router.post("/people/{pid}/name")
def name_person(pid: str, body: NameIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    with st.engine.begin() as c:
        clash = c.execute(
            select(person.c.id).where(
                func.lower(person.c.display_name) == body.name.lower(),
                person.c.id != pid,
                person.c.merged_into.is_(None),
            )
        ).scalar()
        if clash:
            raise HTTPException(409, detail={"code": "PERSON_NAME_TAKEN", "person_id": clash})
        c.execute(update(person).where(person.c.id == pid).values(display_name=body.name.strip(), status="named"))
        _freeze(c, st, pid)
        _reindex(c, pid)
    return {"id": pid, "name": body.name.strip(), "folder": F.folder_name(body.name.strip())}


class PersonIn(BaseModel):
    person_id: str


class FaceNameIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)


@router.post("/faces/{fid}/name")
def name_face(fid: str, body: FaceNameIn, req: Request) -> dict[str, Any]:
    """「這是誰？」 on a face no group took (seen once or twice, VIEW-032): the person with that name, or a new one,
    and this face confirmed as them."""
    st = _st(req)
    name = body.name.strip()
    if not name:
        raise HTTPException(422, detail={"code": "NAME_REQUIRED"})
    with st.engine.begin() as c:
        if c.execute(select(face.c.id).where(face.c.id == fid, face.c.workspace_id == DEFAULT_WS)).first() is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        pid = c.execute(
            select(person.c.id).where(
                person.c.workspace_id == DEFAULT_WS,
                person.c.display_name == name,
                person.c.merged_into.is_(None),
                person.c.status != "ignored",
            )
        ).scalar()
        made = pid is None
        if pid is None:
            pid = uuid7(st.clock)
            c.execute(
                insert(person).values(
                    id=pid,
                    workspace_id=DEFAULT_WS,
                    origin="named_face",
                    status="named",
                    display_name=name,
                    is_frozen=True,
                    created_by="user:local",
                    created_at=st.clock.now(),
                )
            )
        token = _token("nm")
        _write(c, st, fid, pid, "confirmed", "name", "user:local", undo_of=token)
        _log(c, "person.from_find", pid, token, yes=1, created=made)
        _freeze(c, st, pid)
        _reindex(c, [fid])
    return {"person_id": pid, "name": name}


@router.post("/faces/{fid}/confirm")
def confirm(fid: str, body: PersonIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    with st.engine.begin() as c:
        token = _token("rv")
        _write(c, st, fid, body.person_id, "confirmed", "review", "user:local", undo_of=token)
        _log(c, "person.review", body.person_id, token, yes=1)
        _freeze(c, st, body.person_id)
        _reindex(c, [fid])
    return {"ok": True}


@router.post("/faces/{fid}/reject")
def reject(fid: str, body: PersonIn, req: Request) -> dict[str, Any]:
    """「不是此人」: a cannot-link that online assignment and clustering always respect (FACE-ASN-006)."""
    st = _st(req)
    with st.engine.begin() as c:
        token = _token("rv")
        _reject_many(c, st, [fid], body.person_id, "review", token)
        _log(c, "person.review", body.person_id, token, no=1)
        _freeze(c, st, body.person_id)
        _reindex(c, [fid])
    return {"ok": True}


def _margins(st: AppState, ws: str, space: int, pid: str, refs: Any, faces: dict[str, str | None]) -> dict[str, float]:
    """For each of ``faces`` (face → its group): cosine to this person's reference centroid minus cosine to the closest
    other group's centroid, a face's own group without it (ADR-0034)."""
    import numpy as np

    from .face_math import rival_margins, unit_rows

    if not len(refs) or not faces:
        return {}
    pids, sums, counts = _group_sums(
        st, ws, space, "p.id <> :me AND p.status IS DISTINCT FROM 'ignored' AND p.merged_into IS NULL", me=pid
    )
    at = {p: i for i, p in enumerate(pids)}
    with st.engine.begin() as c:  # a face too small for its group's centroid was never in it
        inside = {r[0] for r in c.execute(select(face.c.id).where(_ids(face.c.id, faces), _clusterable()))}
    ids, x = _load(st, ws, space, list(faces))
    own = np.array([at.get(faces[f] or "", -1) if f in inside else -1 for f in ids], dtype=np.int64)
    mine = unit_rows(unit_rows(refs.astype(np.float64)).mean(0))
    return dict(zip(ids, rival_margins(x, own, mine, sums, counts).tolist(), strict=True)) if ids else {}


def _misfiled(st: AppState, ws: str, space: int, refs: Any, faces: dict[str, str]) -> set[str]:
    """Those of ``faces`` (face → the person someone filed it under) that are closer to this person than to the rest
    of the one they are filed under. Nothing is said when there is no rest to compare with (FACE-FIND-052)."""
    import numpy as np

    from .face_math import rival_margins, unit_rows

    if not len(refs) or not faces:
        return set()
    pids, sums, counts = _group_sums(
        st,
        ws,
        space,
        "p.id = ANY(CAST(:them AS text[])) AND p.status IS DISTINCT FROM 'ignored' AND p.merged_into IS NULL",
        them=sorted(set(faces.values())),
    )
    with st.engine.begin() as c:  # a face too small for its group's centroid was never in it
        inside = {r[0] for r in c.execute(select(face.c.id).where(_ids(face.c.id, faces), _clusterable()))}
    ids, x = _load(st, ws, space, list(faces))
    mine = unit_rows(unit_rows(refs.astype(np.float64)).mean(0))
    out: set[str] = set()
    for i, p in enumerate(pids):
        at = [k for k, f in enumerate(ids) if faces[f] == p and counts[i] - (f in inside) >= 1]
        if at:
            own = np.array([0 if ids[k] in inside else -1 for k in at], dtype=np.int64)
            m = rival_margins(x[at], own, mine, sums[i : i + 1], counts[i : i + 1])
            out |= {ids[k] for k, v in zip(at, m.tolist(), strict=True) if v > 0}
    return out


def _beside(st: AppState, pid: str) -> set[str]:
    """The people who are certainly not this one: in more than one photo in fifty of the smaller one's they are there
    together, the rule grouping has (ADR-0086)."""
    from .face_math import MEET

    q = text(
        "WITH mine AS (SELECT DISTINCT asset_id FROM face WHERE person_id = :p AND state IN ('auto', 'confirmed')),"
        " met AS (SELECT f.person_id, count(DISTINCT f.asset_id) AS n FROM face f JOIN mine USING (asset_id)"
        "  WHERE f.person_id <> :p AND f.state IN ('auto', 'confirmed') GROUP BY 1)"
        " SELECT person_id FROM met WHERE n * :meet > least((SELECT count(*) FROM mine), (SELECT count(DISTINCT"
        "  o.asset_id) FROM face o WHERE o.person_id = met.person_id AND o.state IN ('auto', 'confirmed')))"
    )
    with st.engine.begin() as c:
        return set(c.execute(q, {"p": pid, "meet": MEET}).scalars())


def person_aliases(c: Any) -> dict[str, str]:
    """Names people gave, for the query planner: {name: person id}. Empty while faces are off, so a name stays plain
    text (07 §3.3)."""
    if not fsettings(c).get("enabled"):
        return {}
    rows = c.execute(
        select(person.c.display_name, person.c.id).where(
            person.c.workspace_id == DEFAULT_WS,
            person.c.display_name.is_not(None),
            person.c.merged_into.is_(None),
            person.c.status != "ignored",
        )
    ).all()
    return {r.display_name: r.id for r in rows if r.display_name}


def _clusterable(at_least: int = F.CLUSTER_MIN_SIDE) -> Any:
    """Faces big enough for grouping and group centroids: 32 px and up (ADR-0036)."""
    side = face.c.quality["min_side_px"].as_float()
    return (side.is_(None)) | (side >= at_least)


def _measures(q: dict[str, Any] | None) -> dict[str, float | None]:
    q = q or {}
    side, blur = q.get("min_side_px"), q.get("blur")
    return {
        "min_side": float(side) if isinstance(side, int | float) else None,
        "blur": float(blur) if isinstance(blur, int | float) else None,
    }


CANDIDATE_REFS = 24  # the newest confirmed faces


def _assigned(c: Any, pid: str) -> list[tuple[str, str, str | None, str | None]]:
    """What stands about this person, newest first, as ``F.candidate_references`` reads it."""
    prev = face_assignment.alias("prev")
    rows = c.execute(
        select(face_assignment.c.face_id, face_assignment.c.kind, face_assignment.c.method, prev.c.method)
        .outerjoin(prev, prev.c.id == face_assignment.c.replaces)
        .where(face_assignment.c.person_id == pid, face_assignment.c.superseded_at.is_(None))
        .order_by(face_assignment.c.created_at.desc(), face_assignment.c.id.desc())
    )
    return [(r[0], r[1], r[2], r[3]) for r in rows]


@router.get("/people/{pid}/candidates")
def person_candidates(pid: str, req: Request, limit: int = Query(60, ge=1, le=200)) -> dict[str, Any]:
    """「可能也是他」: faces like the ones confirmed for this person (before any: the faces of their group), best
    first. Only confirmed faces widen the search, so look-alike children do not pull it astray (FACE-FIND-003)."""
    st = _st(req)
    with st.engine.begin() as c:
        space = _searchable(c)
        who = c.execute(select(person.c.status, person.c.merged_into).where(person.c.id == pid)).first()
        if space is None or who is None or who.status == "ignored" or who.merged_into is not None:
            return {"items": [], "references": 0}
        mine = _assigned(c, pid)
        rejected = {r[0] for r in mine if r[1] == "rejected"}
        confirmed = F.reference_faces([(r[0], r[1]) for r in mine])
        # the confirmed faces, then the faces the grouping gave (ADR-0038): never online auto-assignments
        refs = F.candidate_references(mine, cap=CANDIDATE_REFS)
    import numpy as np

    t = _thresholds(st, space)
    have, vecs = _load(st, DEFAULT_WS, space, refs)
    sure_refs = np.isin(have, confirmed)
    best: dict[str, float] = {}
    via_confirmed: dict[str, float] = {}
    for fid, by_yes, by_seed in _alike(
        st, DEFAULT_WS, space, [vecs[sure_refs], vecs[~sure_refs]] if have else [], t["candidate"]
    ):
        best[fid], via_confirmed[fid] = max(by_yes, by_seed), by_yes
    seed_only = {f for f in best if via_confirmed.get(f, -1.0) < t["candidate"]}
    with st.engine.begin() as c:
        rows = c.execute(
            select(
                face.c.id,
                face.c.asset_id,
                face.c.person_id,
                face.c.state,
                face.c.bbox,
                face.c.quality_tier,
                face.c.quality,
                asset.c.content_hash,
            )
            .join(asset, asset.c.id == face.c.asset_id)
            .outerjoin(person, person.c.id == face.c.person_id)
            .where(
                face.c.workspace_id == DEFAULT_WS,
                _ids(face.c.id, best) | (face.c.person_id == pid),
                person.c.status.is_distinct_from("ignored"),  # someone set aside never comes back this way
            )
        ).all()
    facts = {r.id: (r.asset_id, r.person_id, r.state) for r in rows}
    meta = {r.id: r for r in rows}
    with st.engine.begin() as c:
        named = c.execute(select(person.c.display_name).where(person.c.id == pid)).scalar() is not None
    small = {fid for fid, r in meta.items() if F.small_face(_measures(r.quality)["min_side"])}
    rules: dict[str, Any] = {
        "low": F.candidate_floor(confirmed=bool(confirmed), t=t),
        "t": t,
        "small": small,
        "named": named,
        "seed_only": seed_only if confirmed else None,
    }
    # every other rule first: the comparison with the other groups reads vectors, and most of ``best`` is theirs already
    ranked = F.person_candidates(pid, best, facts, rejected, **rules)
    margins = _margins(st, DEFAULT_WS, space, pid, vecs, {fid: facts[fid][1] for fid, _ in ranked})
    ranked = F.person_candidates(pid, dict(ranked), facts, rejected, margins=margins, **rules)
    # the clear ones first, best first within each; the hard ones last (ADR-0035)
    clear = {fid: not F.hard_to_judge(**_measures(meta[fid].quality)) for fid, _ in ranked}
    order = F.candidate_order([(fid, s, clear[fid]) for fid, s in ranked], t)  # likely, faint, hard (FACE-FIND-028)
    score = dict(ranked)
    ranked = [(fid, score[fid]) for fid in order][:limit]
    return {
        "references": len(have),
        "items": [
            {
                "face_id": fid,
                "asset_id": meta[fid].asset_id,
                "ch": meta[fid].content_hash,
                "bbox": list(meta[fid].bbox),
                "score": round(s, 4),
                "tier": meta[fid].quality_tier,
                "clear": clear[fid],  # false: too small or soft to judge (FACE-FIND-018, ADR-0035)
                "sure": F.sure_candidate(s, t),  # 「全部都是」 only marks these (FACE-FIND-020)
                "faint": F.faint_candidate(s, t),  # 「不太像」 (FACE-FIND-028)
                "group": meta[fid].person_id,
            }
            for fid, s in ranked
        ],
    }


class ReviewIn(BaseModel):
    yes: list[str] = Field(default_factory=list, max_length=10_000)
    no: list[str] = Field(default_factory=list, max_length=10_000)


@router.post("/people/{pid}/review")
def person_review(pid: str, body: ReviewIn, req: Request) -> dict[str, Any]:
    """Several 「是他」 and 「不是」 at once, from the candidates above."""
    st = _st(req)
    with st.engine.begin() as c:
        ignored = c.execute(
            select(face.c.id)
            .join(person, person.c.id == face.c.person_id)
            .where(_ids(face.c.id, [*body.yes, *body.no]), person.c.status == "ignored")
        ).first()
        if ignored is not None or c.execute(select(person.c.status).where(person.c.id == pid)).scalar() == "ignored":
            raise HTTPException(409, detail={"code": "FACE_IGNORED"})
        token = _token("rv")  # 「復原」 takes the whole review back (FACE-FIND-016)
        no = list(dict.fromkeys(body.no))
        yes = [f for f in dict.fromkeys(body.yes) if f not in set(no)]
        _write_many(c, st, [(f, pid) for f in yes], "confirmed", "find", "user:local", undo_of=token)
        _reject_many(c, st, no, pid, "find", token)
        item = _log(c, "person.review", pid, token, yes=len(yes), no=len(no))
        _freeze(c, st, pid)
        _reindex(c, [*yes, *no])
    return {"confirmed": len(yes), "rejected": len(no), "id": item}


class ReviewUndoIn(BaseModel):
    id: str | None = None  # the ``id`` that review answered with


@router.post("/people/{pid}/review/undo")
def undo_review(pid: str, req: Request, body: ReviewUndoIn | None = None) -> dict[str, Any]:
    """Take back the answer with this ``id`` (FACE-MGT-020); without one the newest about this person that still
    stands, again for the one before (FACE-FIND-042)."""
    st = _st(req)
    with _undoing(st) as c:
        if body is not None and body.id is not None:
            log = _item(c, pid, body.id)
            return {"restored": _take_back(c, st, log if log is not None and log.action == "person.review" else None)}
        logs = c.execute(
            select(audit_log)
            .where(
                audit_log.c.action == "person.review",
                audit_log.c.target == pid,
                audit_log.c.details["undone"].astext.is_(None),
            )
            .order_by(audit_log.c.id.desc())
        ).all()
        held = _held(c, logs)
        last = next((r for r in logs if r.details["token"] in held), None)
        return {"restored": _take_back(c, st, last)}


class MergeIn(BaseModel):
    into: str


MERGE_SHOWN = 12


class PairIn(BaseModel):
    a: str
    b: str


@router.post("/people/merge-suggestions/dismiss")
def dismiss_merge(body: PairIn, req: Request) -> dict[str, Any]:
    """「不是同一人」: the pair is closed and never suggested again (FACE-MGT-010)."""
    with _st(req).engine.begin() as c:
        c.execute(
            update(person_link)
            .where(
                person_link.c.kind == "merge_suggestion",
                ((person_link.c.person_a == body.a) & (person_link.c.person_b == body.b))
                | ((person_link.c.person_a == body.b) & (person_link.c.person_b == body.a)),
            )
            .values(status="dismissed")
        )
    return {"ok": True}


@router.post("/people/{pid}/merge")
def merge(pid: str, body: MergeIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    token = _token("mg")
    with st.engine.begin() as c:
        both = select(person.c.id, person.c.merged_into).where(person.c.id.in_([pid, body.into])).order_by(person.c.id)
        there = {r.id: r.merged_into for r in c.execute(both.with_for_update())}
        if not {pid, body.into} <= set(there):
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        # into oneself made the person vanish, and a circle of merges never ended (FACE-MGT-019)
        if pid == body.into or there[pid] is not None or there[body.into] is not None:
            raise HTTPException(409, detail={"code": "ALREADY_MERGED"})
        fs = c.execute(select(face.c.id, face.c.state).where(face.c.person_id == pid).order_by(face.c.id)).all()
        for kind in ("confirmed", "auto"):
            moves = [(f.id, body.into) for f in fs if (f.state == "confirmed") == (kind == "confirmed")]
            _write_many(c, st, moves, kind, "merge", "user:local", undo_of=token)
        c.execute(update(person).where(person.c.id == pid).values(merged_into=body.into))
        _freeze(c, st, body.into)
        _log(c, "person.merge", pid, token, assigned=len(fs), into=body.into, faces=len(fs))
        _reindex(c, body.into)
    return {"undo_token": token, "moved": len(fs)}


# ---------------------------------------------------------------- history: every decision can be taken back
HISTORY_SHOWN = 50
HISTORY_FACES = 4
DECISIONS = {"person.review": "review", "person.from_find": "saved", "person.merge": "merged", "person.same": "same"}


def _token(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(8)}"


def _log(
    c: Any, action: str, target: str, token: str, *, yes: int = 0, no: int = 0, assigned: int = 0, **details: Any
) -> str:
    """A decision about a person: how many faces, never which or how they look. Its assignments carry the token.
    Returns its history item."""
    details = {"token": token, "yes": yes, "no": no, "assigned": assigned, **details}
    row = insert(audit_log).values(actor="user:local", action=action, target=target, details=details)
    return str(c.execute(row.returning(audit_log.c.id)).scalar_one())


def _held(c: Any, logs: Any) -> set[str]:
    """The tokens of these entries that still have assignments: what can be taken back."""
    tokens = [r.details["token"] for r in logs]
    q = select(face_assignment.c.undo_of).distinct().where(_ids(face_assignment.c.undo_of, tokens))
    return set(c.execute(q).scalars())


def _would(c: Any, tokens: dict[str, str]) -> dict[str, tuple[bool, bool]]:
    """For each decision (token → person): whether undoing it still does something, and whether it would leave that
    person with no faces. A face that was theirs before the decision stays theirs."""
    q = text(
        "SELECT t.token, count(*) FILTER (WHERE a.kind IN ('auto', 'confirmed') AND a.person_id = t.who"
        "  AND NOT coalesce(b.person_id = t.who AND b.kind IN ('auto', 'confirmed'), false)) AS lost,"
        " bool_or(a.kind = 'rejected' AND coalesce(b.person_id = t.who, false)) AS back,"
        " (SELECT count(*) FROM face f WHERE f.person_id = t.who) AS have"
        " FROM unnest(CAST(:t AS text[]), CAST(:w AS text[])) t(token, who)"
        " JOIN face_assignment a ON a.undo_of = t.token AND a.superseded_at IS NULL"
        " LEFT JOIN face_assignment b ON b.id = a.replaces GROUP BY t.token, t.who"
    )
    rows = c.execute(q, {"t": list(tokens), "w": list(tokens.values())})
    return {r.token: (True, r.lost > 0 and r.lost >= r.have and not r.back) for r in rows}


def _joined(c: Any, pids: set[str]) -> dict[str, dict[str, Any]]:
    """For each of these people who was merged into someone: who they are part of now, at the end of every merge. That
    merge is taken back before anything of theirs (FACE-MGT-029)."""
    q = text(
        "WITH RECURSIVE up(start, id, into_, name, n) AS ("
        " SELECT id, id, merged_into, display_name, 0 FROM person WHERE id = ANY(:p)"
        " UNION ALL SELECT u.start, p.id, p.merged_into, p.display_name, u.n + 1"
        " FROM up u JOIN person p ON p.id = u.into_ WHERE u.n < 100)"
        " SELECT start, id, name FROM up WHERE into_ IS NULL AND n > 0"
    )
    return {r.start: {"id": r.id, "name": r.name} for r in c.execute(q, {"p": list(pids)})}


def _about(pid: str) -> Any:
    """The decisions about this person: a merge is the one's it went into; a split is also the one's it came from."""
    d = audit_log.c.details
    return audit_log.c.action.in_(list(DECISIONS)) & (
        ((audit_log.c.action != "person.merge") & (audit_log.c.target == pid))
        | ((audit_log.c.action == "person.merge") & (d["into"].astext == pid))
        | (d["taken_from"].astext == pid)
    )


@router.get("/people/{pid}/history")
def person_history(pid: str, req: Request) -> dict[str, Any]:
    """What was said about this person, newest first, from the audit log and the assignments (FACE-MGT-018)."""
    with _st(req).engine.begin() as c:
        _searchable(c)
        if c.execute(select(person.c.id).where(person.c.id == pid)).first() is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        logs = c.execute(
            select(audit_log).where(_about(pid)).order_by(audit_log.c.id.desc()).limit(HISTORY_SHOWN)
        ).all()
        held = _held(c, logs)
        # whom an entry is about: a split, the person it made (FACE-MGT-027)
        about = {r.details["token"]: r.target if r.details.get("taken_from") else pid for r in logs}
        undoing = _would(c, {t: who for t, who in about.items() if t in held})
        ends = {x for r in logs if (x0 := r.details.get("taken_from")) for x in (x0, r.target)}
        called = {
            r.id: r.display_name
            for r in c.execute(select(person.c.id, person.c.display_name).where(_ids(person.c.id, ends)))
        }
        joined = _joined(c, {r.target for r in logs if r.details.get("taken_from")})
        same = c.execute(_declined(pid)).first() is not None
        counts: dict[str, dict[str, int]] = {}  # an entry from before they were written down
        old = [r.details["token"] for r in logs if "yes" not in r.details]
        for token, kind, n in c.execute(
            select(face_assignment.c.undo_of, face_assignment.c.kind, func.count())
            .where(_ids(face_assignment.c.undo_of, old))
            .group_by(face_assignment.c.undo_of, face_assignment.c.kind)
        ):
            counts.setdefault(token, {})[kind] = n
        few: dict[str, list[dict[str, Any]]] = {}  # to recognise it by; none once it was undone
        nth = func.row_number().over(
            partition_by=face_assignment.c.undo_of, order_by=(face.c.quality_tier.desc(), face_assignment.c.id)
        )
        ranked = (
            select(face_assignment.c.undo_of, face.c.asset_id, face.c.bbox, asset.c.content_hash, nth.label("nth"))
            .join(face, face.c.id == face_assignment.c.face_id)
            .join(asset, asset.c.id == face.c.asset_id)
            .where(_ids(face_assignment.c.undo_of, held))
            .subquery()
        )
        for x in c.execute(select(ranked).where(ranked.c.nth <= HISTORY_FACES).order_by(ranked.c.nth)):
            few.setdefault(x.undo_of, []).append({"asset_id": x.asset_id, "ch": x.content_hash, "bbox": list(x.bbox)})
    items = []
    for r in logs:
        d, kind = r.details, DECISIONS[r.action]
        yes, no, assigned = d.get("yes", 0), d.get("no", 0), d.get("assigned", 0)
        if "yes" not in d:
            k = counts.get(d["token"], {})
            yes, no, assigned = k.get("confirmed", 0), k.get("rejected", 0), k.get("auto", 0)
            if kind == "merged":
                yes, assigned = 0, d.get("faces", 0)
        ends_of: dict[str, Any] = {}
        if d.get("taken_from"):
            kind, yes, no, assigned = "split", 0, 0, yes + assigned
            sides = {"from": d["taken_from"], "into": r.target}
            ends_of = {k: {"id": who, "name": called.get(who)} for k, who in sides.items()}
            if r.target in joined and not d.get("undone") and d["token"] not in undoing:
                ends_of["joined"] = joined[r.target]
        if no and not yes and not assigned:
            kind = "removed"
        can, removes = undoing.get(d["token"], (False, False))
        if kind == "same":
            can = same
        items.append(
            {
                "id": str(r.id),
                "at": r.at.isoformat(),
                "kind": kind,
                "yes": yes,
                "no": no,
                "assigned": assigned,
                "undoable": can and not d.get("undone"),
                "undone": bool(d.get("undone")),
                "removes_person": removes and not d.get("undone"),
                **ends_of,
                "faces": few.get(d["token"], []),
            }
        )
    return {"items": items}


@contextlib.contextmanager
def _undoing(st: AppState) -> Iterator[Any]:
    """One undo at a time, and none once faces are off."""
    with st.engine.begin() as c:
        if not _hold(c, DEFAULT_WS).get("enabled"):
            raise HTTPException(409, detail={"code": "FACES_DISABLED"})
        yield c


@router.post("/people/{pid}/history/{item}/undo")
def undo_item(pid: str, item: str, req: Request) -> dict[str, Any]:
    """Take back one decision, in any order; what was decided since stays (FACE-MGT-018)."""
    st = _st(req)
    with _undoing(st) as c:
        return {"restored": _take_back(c, st, _item(c, pid, item))}


def _item(c: Any, pid: str, item: str) -> Any:
    if not (item.isascii() and item.isdigit() and len(item) < 19):
        return None
    return c.execute(select(audit_log).where(audit_log.c.id == int(item), _about(pid))).first()


def _by_token(c: Any, action: str, token: str) -> Any:
    return c.execute(
        select(audit_log).where(audit_log.c.action == action, audit_log.c.details["token"].astext == token)
    ).first()


def _take_back(c: Any, st: AppState, log: Any) -> int:
    """Undo one decision of the audit log and mark it so. 404 when there is none, or it was undone; 409 when every
    face of it was decided on since, and then nothing is changed (FACE-MGT-027)."""
    d = log.details if log is not None else {}
    if log is not None and log.action == "person.same" and not d.get("undone"):  # may be asked again (FACE-MGT-028)
        gone = delete(person_link).where(
            person_link.c.person_a == log.target,
            person_link.c.person_b == log.target,
            person_link.c.kind == "split_suggestion",
        )
        if not c.execute(gone).rowcount:
            raise HTTPException(409, detail={"code": "NOTHING_TO_UNDO"})
        c.execute(update(audit_log).where(audit_log.c.id == log.id).values(details={**d, "undone": True}))
        return 0
    rows = c.execute(select(face_assignment).where(face_assignment.c.undo_of == d.get("token"))).all() if d else []
    if d.get("undone") or not rows:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    pid = log.target
    if log.action == "person.merge":  # their own person again, before their faces come back
        was = c.execute(select(person).where(person.c.id == pid)).first()
        if was is not None and was.merged_into == d["into"]:
            if was.display_name and (clash := _name_taken(c, was.display_name, pid)):
                raise HTTPException(409, detail={"code": "PERSON_NAME_TAKEN", "person_id": clash})
            c.execute(update(person).where(person.c.id == pid).values(merged_into=None))
    restored = _restore(c, st, rows)
    if not restored:
        raise HTTPException(409, detail={"code": "NOTHING_TO_UNDO"})
    c.execute(update(audit_log).where(audit_log.c.id == log.id).values(details={**d, "undone": True}))
    old = d.get("before")
    if old and not (old["display_name"] and _name_taken(c, old["display_name"], pid)):  # a name given since stays
        c.execute(update(person).where(person.c.id == pid, person.c.display_name == d["name"]).values(**old))
    if d.get("created"):  # the person made for it goes too, unless something else was said about them
        used = select(face_assignment.c.id).where(
            face_assignment.c.person_id == pid, face_assignment.c.kind != "rejected"
        )
        faces = select(face.c.id).where(face.c.person_id == pid)
        if c.execute(used.limit(1)).first() is None and c.execute(faces.limit(1)).first() is None:
            c.execute(delete(person_link).where((person_link.c.person_a == pid) | (person_link.c.person_b == pid)))
            c.execute(update(person).where(person.c.merged_into == pid).values(merged_into=None))
            c.execute(delete(person).where(person.c.id == pid))
    _reindex(c, [r.face_id for r in rows])
    return restored


def _name_taken(c: Any, name: str, pid: str | None) -> str | None:
    found: str | None = c.execute(
        select(person.c.id).where(
            func.lower(person.c.display_name) == func.lower(name),
            person.c.id.is_distinct_from(pid),
            person.c.merged_into.is_(None),
        )
    ).scalar()
    return found


def _restore(c: Any, st: AppState, rows: Any) -> int:
    """Leave these assignments out and let the others stand as if they had been all (``F.replay``); how many of them
    stood until now. What was said later stays, and a decision already taken back does not return."""
    gone = {r.id for r in rows}
    held = c.execute(
        select(face_assignment)
        .where(_ids(face_assignment.c.face_id, {r.face_id for r in rows}))
        .order_by(face_assignment.c.face_id, face_assignment.c.id)
    ).all()
    followed = {r.replaces for r in held}
    by_face: dict[str, list[Any]] = {}
    for r in held:
        by_face.setdefault(r.face_id, []).append(r)
    links: list[tuple[str, str | None]] = []
    closed: list[str] = []
    stands: dict[str, str | None] = {}
    for fid, all_rows in by_face.items():
        left = [r for r in all_rows if r.id not in gone]
        live, replaced = F.replay(
            [(r.id, r.person_id, r.kind, r.superseded_at is not None and r.id not in followed) for r in left]
        )
        links += [(r.id, replaced[r.id]) for r in left if replaced[r.id] != r.replaces]
        closed += [r.id for r in left if r.kind != "rejected" and r.superseded_at is None and r.id != live]
        before = next((r.id for r in all_rows if r.kind != "rejected" and r.superseded_at is None), None)
        if live != before:
            stands[fid] = live
    c.execute(delete(face_assignment).where(_ids(face_assignment.c.id, gone)))
    c.execute(
        text(
            "UPDATE face_assignment a SET replaces = t.r FROM unnest(CAST(:i AS text[]), CAST(:r AS text[])) t(i, r)"
            " WHERE a.id = t.i"
        ),
        {"i": [x[0] for x in links], "r": [x[1] for x in links]},
    )
    back = [i for i in stands.values() if i is not None]
    c.execute(update(face_assignment).where(_ids(face_assignment.c.id, back)).values(superseded_at=None))
    c.execute(update(face_assignment).where(_ids(face_assignment.c.id, closed)).values(superseded_at=st.clock.now()))
    c.execute(
        text(
            "UPDATE face SET confidence = a.confidence,"
            "  state = CASE WHEN a.kind IN ('auto', 'confirmed', 'suggested') THEN a.kind ELSE 'unassigned' END,"
            "  person_id = CASE WHEN a.kind IN ('auto', 'confirmed') THEN a.person_id END"
            " FROM unnest(CAST(:f AS text[]), CAST(:i AS text[])) t(f, i) LEFT JOIN face_assignment a ON a.id = t.i"
            " WHERE face.id = t.f"
        ),
        {"f": list(stands), "i": list(stands.values())},
    )
    _follow_merges(c, st, list(stands))
    return sum(r.superseded_at is None for r in rows)


def _follow_merges(c: Any, st: AppState, fids: list[str]) -> None:
    """A face come back to someone merged away meanwhile goes on with the rest of their faces, as part of that merge:
    undoing it brings this one along."""
    been: set[str] = set()  # a circle, from an older version, is followed once and left
    while lost := c.execute(
        select(face.c.id, face.c.state, person.c.id.label("pid"), person.c.merged_into)
        .join(person, person.c.id == face.c.person_id)
        .where(_ids(face.c.id, fids), person.c.merged_into.is_not(None), person.c.id.not_in(been or {"-"}))
        .order_by(face.c.id)
    ).all():
        ways: dict[tuple[str, str, str], list[str]] = {}
        for r in lost:
            ways.setdefault((r.pid, r.merged_into, r.state), []).append(r.id)
        been |= {r.pid for r in lost}
        for (pid, into, kind), ids in ways.items():
            token = c.execute(
                select(audit_log.c.details["token"].astext)
                .where(
                    audit_log.c.action == "person.merge",
                    audit_log.c.target == pid,
                    audit_log.c.details["into"].astext == into,
                    audit_log.c.details["undone"].astext.is_(None),
                )
                .order_by(audit_log.c.id.desc())
                .limit(1)
            ).scalar()
            _write_many(c, st, [(f, into) for f in ids], kind, "merge", "user:local", undo_of=token)


@router.post("/people/merges/{token}/undo")
def undo_merge(token: str, req: Request) -> dict[str, Any]:
    st = _st(req)
    with _undoing(st) as c:
        return {"restored": _take_back(c, st, _by_token(c, "person.merge", token))}


class FromFindIn(BaseModel):
    name: str | None = Field(default=None, max_length=100)
    person_id: str | None = None
    face_ids: list[str]
    reference_face_ids: list[str] = Field(default_factory=list)
    confirm_mixed: bool = False  # 「就是同一個人」, after FACES_DIFFER


def _mixed(st: AppState, ws: str, space: int, listed: list[str], refs: set[str], own: set[str]) -> list[dict[str, Any]]:
    """The people these faces clearly fall into, with one to show for each; empty for one person. For a new person the
    listed ones are compared with each other, most faces first (FACE-FIND-047); joining someone, with the faces that
    person has (``own``), who comes first (FACE-FIND-049). Compared in memory only."""
    import numpy as np

    from .face_math import someone_else, two_people, unit_rows

    ids, x = _load(st, ws, space, [*sorted(own), *(f for f in listed if f not in own)])
    low = _thresholds(st, space)["find_low"]
    theirs, asked = np.array([f in own for f in ids]), np.array([f in refs for f in ids])
    if len(ids) < 2:
        label = None
    elif theirs.any():
        label = someone_else(x, theirs, asked, low)
    else:
        label = two_people(x, np.flatnonzero(asked).tolist(), low)
    if label is None:
        return []
    with st.engine.begin() as c:
        of = {
            r.id: r
            for r in c.execute(
                select(face.c.id, face.c.asset_id, face.c.bbox, face.c.quality, asset.c.content_hash)
                .join(asset, asset.c.id == face.c.asset_id)
                .where(_ids(face.c.id, ids))
            )
        }
    out: list[dict[str, Any]] = []
    for g in np.unique(label[label >= 0]):
        at = np.flatnonzero(label == g)
        part = unit_rows(x[at])
        cos = dict(zip([ids[i] for i in at], (part @ part.sum(0)).tolist(), strict=True))
        r = of[F.typical_of(cos, {f: not F.hard_to_judge(**_measures(of[f].quality)) for f in cos}) or ids[at[0]]]
        cover = {"asset_id": r.asset_id, "ch": r.content_hash, "bbox": list(r.bbox)}
        out.append({"faces": len(at), "cover": cover})
    first = out[:1] if theirs.any() else []
    return first + sorted(out[len(first) :], key=lambda g: -g["faces"])


def _choose(
    c: Any, pid: str | None, listed: list[str], *, lock: bool = False
) -> tuple[dict[str, str], list[dict[str, Any]]]:
    """Which of the listed faces ``from-find`` gives the person (face → its state now), and why not the others
    (FACE-FIND-053)."""
    q = (
        select(face.c.id, face.c.state, face.c.person_id, person.c.display_name, person.c.status)
        .outerjoin(person, person.c.id == face.c.person_id)
        .where(face.c.workspace_id == DEFAULT_WS, _ids(face.c.id, listed))
        .order_by(face.c.id)
    )
    rows = {r.id: r for r in c.execute(q.with_for_update(of=face) if lock else q)}
    said_no = set(
        c.execute(
            select(face_assignment.c.face_id).where(
                face_assignment.c.person_id == pid,
                face_assignment.c.kind == "rejected",
                face_assignment.c.superseded_at.is_(None),
            )
        ).scalars()
    )
    me = c.execute(select(person.c.display_name).where(person.c.id == pid)).scalar()
    take: dict[str, str] = {}
    left: dict[tuple[str, str | None, str | None], int] = {}
    why: tuple[str, str | None, str | None]
    for f in listed:
        r = rows.get(f)
        if r is None:
            why = ("gone", None, None)
        elif pid is not None and r.person_id == pid:
            take[f] = r.state
            continue
        elif r.status == "ignored":
            why = ("ignored", r.person_id, r.display_name)
        elif r.state == "confirmed":
            why = ("confirmed_elsewhere", r.person_id, r.display_name)
        elif r.display_name is not None:
            why = ("named_elsewhere", r.person_id, r.display_name)
        elif f in said_no:
            why = ("rejected", pid, me)
        else:
            take[f] = r.state
            continue
        left[why] = left.get(why, 0) + 1
    order = sorted(left.items(), key=lambda x: (-x[1], x[0][0], x[0][1] or ""))
    return take, [{"reason": w[0], "person_id": w[1], "name": w[2], "count": n} for w, n in order]


def _joining(c: Any, pid: str | None) -> Any:
    """The person faces are to be saved to, if it is one already here."""
    if pid is None:
        return None
    was = c.execute(select(person).where(person.c.id == pid, person.c.workspace_id == DEFAULT_WS)).first()
    if was is None or was.merged_into is not None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    if was.status == "ignored":
        raise HTTPException(409, detail={"code": "FACE_IGNORED"})
    return was


@router.post("/people/from-find/preview")
def preview_from_find(body: FromFindIn, req: Request) -> dict[str, Any]:
    """What ``from-find`` would save of these, for the number on the button. Writes nothing. A name that is taken and
    faces that differ are only told when saving."""
    listed = list(dict.fromkeys([*body.reference_face_ids, *body.face_ids]))
    with _st(req).engine.begin() as c:
        if not fsettings(c).get("enabled"):
            raise HTTPException(409, detail={"code": "FACES_DISABLED"})
        _joining(c, body.person_id)
        take, why = _choose(c, body.person_id, listed)
    return {"assigned": len(take), "skipped": len(listed) - len(take), "skipped_why": why}


@router.post("/people/from-find")
def person_from_find(body: FromFindIn, req: Request) -> dict[str, Any]:
    """「存成人物」: the results of a search become a person, or join one; the photos searched with are confirmed
    (FACE-FIND-039). Left alone, and counted: a face someone confirmed as another person or said is not this one, one
    of another named person, one of a person set aside, one that is gone. ``assigned``: the listed faces that are this
    person's now, the references included."""
    st = _st(req)
    name = body.name.strip() if body.name is not None else None
    if name == "":
        raise HTTPException(422, detail={"code": "NAME_REQUIRED"})
    refs = set(body.reference_face_ids)
    listed = list(dict.fromkeys([*body.reference_face_ids, *body.face_ids]))
    token = _token("ff")
    with st.engine.begin() as c:
        settings = _hold(c, DEFAULT_WS)
        if not settings.get("enabled"):
            raise HTTPException(409, detail={"code": "FACES_DISABLED"})
        pid = body.person_id
        was = _joining(c, pid)
        if name is not None and (clash := _name_taken(c, name, pid)):
            raise HTTPException(409, detail={"code": "PERSON_NAME_TAKEN", "person_id": clash})
        take, why = _choose(c, pid, listed, lock=True)
        if pid is None and not take:  # a person nobody could see
            raise HTTPException(409, detail={"code": "FACES_TAKEN"})
        if not body.confirm_mixed and settings.get("space_id") is not None:
            own = set(c.execute(select(face.c.id).where(face.c.person_id == pid)).scalars()) if pid else set()
            groups = _mixed(st, DEFAULT_WS, settings["space_id"], [f for f in listed if f in take], refs, own)
            if groups:
                raise HTTPException(409, detail={"code": "FACES_DIFFER", "groups": groups})
        if pid is None:
            pid = uuid7(st.clock)
            c.execute(
                insert(person).values(
                    id=pid,
                    workspace_id=DEFAULT_WS,
                    origin="find",
                    status="named" if name else "unnamed",
                    display_name=name,
                    is_frozen=True,
                    created_by="user:local",
                    created_at=st.clock.now(),
                )
            )
        elif name is not None or take:
            if name is not None:
                c.execute(update(person).where(person.c.id == pid).values(display_name=name, status="named"))
            _freeze(c, st, pid)
        new = [f for f in listed if f in take and take[f] != "confirmed"]  # already said to be theirs: stays
        yes, found = [(f, pid) for f in new if f in refs], [(f, pid) for f in new if f not in refs]
        _write_many(c, st, yes, "confirmed", "find", "user:local", undo_of=token)
        _write_many(c, st, found, "auto", "find", "user:local", undo_of=token)
        details: dict[str, Any] = {"created": was is None}
        if was is not None and name is not None:
            details |= {"name": name, "before": {"display_name": was.display_name, "status": was.status}}
        if new or name is not None:  # nothing happened: nothing in the history
            _log(c, "person.from_find", pid, token, yes=len(yes), assigned=len(found), **details)
            _reindex(c, new)
    return {
        "person_id": pid,
        "assigned": len(take),
        "skipped": len(listed) - len(take),
        "skipped_why": why,
        "undo_token": token,
    }


@router.post("/people/from-find/{token}/undo")
def undo_from_find(token: str, req: Request) -> dict[str, Any]:
    """Every face back to who it was, once. The person made for them goes too, unless someone was added since."""
    st = _st(req)
    with _undoing(st) as c:
        return {"restored": _take_back(c, st, _by_token(c, "person.from_find", token))}


class SplitIn(BaseModel):
    face_ids: list[str] = Field(min_length=1)
    suggested: bool = False  # the groups ``split-suggestion`` made, accepted as a whole


@router.post("/people/{pid}/split")
def split(pid: str, body: SplitIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    new = uuid7(st.clock)
    listed = list(dict.fromkeys(body.face_ids))
    with st.engine.begin() as c:
        _someone(c, pid)
        still = select(face.c.id).where(_ids(face.c.id, listed), face.c.person_id == pid).order_by(face.c.id)
        if moved_on := len(listed) - len(c.execute(still.with_for_update()).all()):
            # what an old page lists may be someone else's by now: that person vanished (FACE-MGT-026)
            raise HTTPException(409, detail={"code": "FACES_MOVED", "moved": moved_on})
        c.execute(
            insert(person).values(
                id=new,
                workspace_id=DEFAULT_WS,
                origin="split",
                status="unnamed",
                is_frozen=True,
                created_by="user:local",
                created_at=st.clock.now(),
            )
        )
        token, moved = _token("sp"), [(f, new) for f in listed]
        # faces picked one by one are someone's word; a suggestion accepted as a whole has a few wrong ones now and
        # then, so its faces are assigned as a saved search's are and none is confirmed (FACE-MGT-025)
        kind, method = ("auto", "find") if body.suggested else ("confirmed", "split")
        _write_many(c, st, moved, kind, method, "user:local", undo_of=token)
        _log(c, "person.from_find", new, token, assigned=len(moved), created=True, taken_from=pid)
        _freeze(c, st, pid)
        _reindex(c, body.face_ids)
    return {"person_id": new}


SPLIT_MIN = 10  # nobody is told that someone is two people for a few faces


def _someone(c: Any, pid: str) -> None:
    who = c.execute(select(person.c.status, person.c.merged_into).where(person.c.id == pid)).first()
    if who is None or who.merged_into is not None or who.status == "ignored":
        raise HTTPException(404, detail={"code": "NOT_FOUND"})


def _declined(pid: str) -> Any:
    return select(person_link.c.status).where(
        person_link.c.workspace_id == DEFAULT_WS,
        person_link.c.person_a == pid,
        person_link.c.person_b == pid,
        person_link.c.kind == "split_suggestion",
    )


@router.get("/people/{pid}/split-suggestion")
def split_suggestion(pid: str, req: Request, force: bool = False) -> dict[str, Any] | None:
    """Someone who seems to be two people: what an older grouping put under one name (ADR-0086, FACE-MGT-023). Their
    faces nobody confirmed, grouped again; only the groups that meet in photos or are not alike. A person has one face
    in a photo, so that two of them meet shows in the other faces of their photos: those are looked at too, and never
    listed. First the group the confirmed faces are like, who the name belongs to, else the largest. Changes nothing.
    ``force``, 「拆開」 by hand: also after 「是同一個人」, groups from three faces, and the confirmed faces are among
    them, as whoever is left over may be someone else (FACE-MGT-028)."""
    import numpy as np

    from .face_math import closest, group_people, two_or_more, unit_rows

    st = _st(req)
    with st.engine.begin() as c:
        space = _searchable(c)
        _someone(c, pid)
        if space is None or (not force and c.execute(_declined(pid)).first() is not None):
            return None
        photos = select(face.c.asset_id).where(face.c.person_id == pid)
        if not force:
            photos = photos.where(face.c.state != "confirmed")
        rows = {
            r.id: r
            for r in c.execute(
                select(face.c.id, face.c.asset_id, face.c.person_id, face.c.state)
                .where(face.c.workspace_id == DEFAULT_WS, face.c.quality_tier >= 2)
                .where((face.c.person_id == pid) | face.c.asset_id.in_(photos))
                .order_by(face.c.id)
            )
        }
    least = F.MIN_GROUP if force else SPLIT_MIN
    own = {f for f, r in rows.items() if r.person_id == pid and (force or r.state != "confirmed")}
    if len(own) < 2 * least:
        return None
    ids, x = _load(st, DEFAULT_WS, space, list(rows))
    if not ids:
        return None
    sure = np.array([rows[f].person_id == pid and rows[f].state == "confirmed" for f in ids])
    centre = unit_rows(x[sure].mean(0)) if sure.any() else None
    t = _thresholds(st, space)
    asked = np.array([f in own for f in ids])
    if not asked.any():
        return None
    use = asked | (~sure & (closest(x, x[asked]) >= t["group_floor"]))  # the others in the photos: only look-alikes
    ids, x, asked = [f for f, u in zip(ids, use, strict=True) if u], x[use], asked[use]
    photo = np.unique([rows[f].asset_id for f in ids], return_inverse=True)[1]
    parts, _alone = group_people(x, photo, floor=t["group_floor"], join=t["group_join"], asked=asked)
    parts = [g for g in parts if sum(ids[i] in own for i in g) >= least]
    if not force:
        parts = [parts[i] for i in two_or_more(x, photo, parts, t["group_join"])]
    if len(parts) < 2:
        return None
    mine = [[i for i in g if ids[i] in own] for g in parts]
    mine.sort(key=lambda g: (-len(g), ids[g[0]]))
    if centre is not None:
        first = max(mine, key=lambda g: float(x[g].mean(0) @ centre))
        mine = [first, *(g for g in mine if g is not first)]
    return {"groups": _shown(st, [[ids[i] for i in g] for g in mine], [x[g] for g in mine])}


def _shown(st: AppState, groups: list[list[str]], vecs: list[Any], n: int = 4) -> list[dict[str, Any]]:
    """Each group with its most typical face as the cover and a few more, the clear ones before the others."""
    from .face_math import unit_rows

    near = []
    for ids, x in zip(groups, vecs, strict=True):
        part = unit_rows(x)
        near.append(dict(zip(ids, (part @ part.sum(0)).tolist(), strict=True)))
    with st.engine.begin() as c:
        rows = {
            r.id: r
            for r in c.execute(
                select(face.c.id, face.c.asset_id, face.c.bbox, face.c.quality, asset.c.content_hash)
                .join(asset, asset.c.id == face.c.asset_id)
                .where(_ids(face.c.id, [f for g in groups for f in g]))
            )
        }
    out = []
    for ids, cos in zip(groups, near, strict=True):
        there = [f for f in ids if f in rows]
        if not there:
            continue
        hard = {f: F.hard_to_judge(**_measures(rows[f].quality)) for f in there}
        order = sorted(there, key=lambda f: (hard[f], -cos[f], f))[:n]
        few = [
            {"face_id": f, "asset_id": rows[f].asset_id, "ch": rows[f].content_hash, "bbox": list(rows[f].bbox)}
            for f in order
        ]
        photos = len({rows[f].asset_id for f in there})
        out.append({"face_ids": sorted(ids), "photos": photos, "cover": few[0], "faces": few})
    return out


@router.post("/people/{pid}/split-suggestion/dismiss")
def dismiss_split(pid: str, req: Request) -> dict[str, Any]:
    """「是同一個人」: not asked about this person again (FACE-MGT-024), until it is undone in the history."""
    from sqlalchemy.dialects.postgresql import insert as pg_insert

    with _st(req).engine.begin() as c:
        _someone(c, pid)
        row = {"workspace_id": DEFAULT_WS, "person_a": pid, "person_b": pid, "kind": "split_suggestion"}
        new = pg_insert(person_link).values(**row, status="dismissed").on_conflict_do_nothing()
        if c.execute(new.returning(person_link.c.person_a)).first() is not None:
            _log(c, "person.same", pid, _token("sm"))
    return {"ok": True}


class IgnoreIn(BaseModel):
    delete_biometrics: bool = False


@router.post("/people/{pid}/ignore")
def ignore(pid: str, body: IgnoreIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    with st.engine.begin() as c:
        c.execute(update(person).where(person.c.id == pid).values(status="ignored", is_frozen=True))
        fids = [r[0] for r in c.execute(select(face.c.id).where(face.c.person_id == pid)).all()]
        _reindex(c, fids)
    if body.delete_biometrics:  # the person may come back from new photos later (07 §2.4)
        with bio_session(st) as c:
            _hold(c, DEFAULT_WS)  # no vector on its way may arrive after this (FACE-MDL-008)
            c.execute(text("DELETE FROM bio.face_embedding WHERE face_id = ANY(:f)"), {"f": fids or ["-"]})
            c.execute(
                text(
                    "UPDATE face SET quality = quality || '{\"biometrics_deleted\": true}'"
                    " WHERE id = ANY(CAST(:f AS text[]))"
                ),
                {"f": fids},
            )
    return {"ignored": len(fids), "biometrics_deleted": body.delete_biometrics}


class FlagsIn(BaseModel):
    age_variation: bool


@router.post("/people/{pid}/flags")
def flags(pid: str, body: FlagsIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    with st.engine.begin() as c:
        c.execute(update(person).where(person.c.id == pid).values(age_variation=body.age_variation))
        _freeze(c, st, pid)
    return {"ok": True}


@router.get("/faces/review")
def review_queue(req: Request) -> list[dict[str, Any]]:
    """「這是不是 X？」: suggestions, least certain first (07 §2.7)."""
    with _st(req).engine.begin() as c:
        rows = c.execute(
            select(
                face_assignment.c.face_id,
                face_assignment.c.person_id,
                face_assignment.c.confidence,
                person.c.display_name,
                face.c.asset_id,
            )
            .join(person, person.c.id == face_assignment.c.person_id)
            .join(face, face.c.id == face_assignment.c.face_id)
            .where(face_assignment.c.kind == "suggested", face_assignment.c.superseded_at.is_(None))
            .order_by(face_assignment.c.confidence.asc().nulls_first(), face_assignment.c.face_id)
        ).all()
    return [
        {
            "face_id": r.face_id,
            "person_id": r.person_id,
            "person": r.display_name,
            "score": r.confidence,
            "asset_id": r.asset_id,
        }
        for r in rows
    ]


# ---------------------------------------------------------------- find this person (07 §2.5)
LOOKS_LIKE = 3  # people offered for a photo


def _rounded(s: float | None) -> float | None:
    return None if s is None else round(s, 4)


def _looks_like(
    st: AppState, ws: str, space: int, near: dict[str, tuple[float, ...]], refs: Any, photos: list[str | None], own: Any
) -> list[dict[str, Any]]:
    """Who the reference faces may be, for a person to confirm: at most three, best first (FACE-FIND-043). For each
    reference the mean of its 3 best cosines to a person's faces, in other photos and big enough to group; of several
    references the lowest, since all are meant to be one person. ``near``: what the search just read, each face at least
    ``find_low`` alike to one reference; only a person that leaves in doubt has the rest of their faces read.
    ``photos``: the photo of each reference, None for one from outside. ``own``: whose the references are already."""
    import numpy as np

    from .face_math import unit_rows

    t = _thresholds(st, space)
    low, floor = t["find_low"], t["looks_like"]

    def faces_of(where: Any) -> Any:
        q = (
            select(face.c.id, face.c.person_id, face.c.asset_id)
            .join(person, person.c.id == face.c.person_id)
            .where(face.c.workspace_id == ws, person.c.status != "ignored", person.c.merged_into.is_(None), where)
        )
        with st.engine.begin() as c:
            return c.execute(q.where(_clusterable())).all()

    k = len(photos)
    cosines: dict[str, list[list[float]]] = {}
    for r in faces_of(_ids(face.c.id, near)):
        mine = cosines.setdefault(r.person_id, [[] for _ in range(k)])
        for i, s in enumerate(near[r.id]):
            if s >= low and r.asset_id != photos[i]:
                mine[i].append(s)
    scores: dict[str, float | None] = {}
    doubt = set(own)
    for pid, each in cosines.items():
        if all(len(s) >= 3 for s in each):  # the 3 best are all here
            scores[pid] = min(map(F.person_score, each))
        elif all(s and max(s) >= floor for s in each):  # the mean is never above the best
            doubt.add(pid)
    if doubt:
        rows = {r.id: r for r in faces_of(_ids(face.c.person_id, doubt))}
        have, x = _load(st, ws, space, list(rows))
        cos = unit_rows(x.astype(np.float64)) @ unit_rows(refs.astype(np.float64)).T if have else np.empty((0, k))
        whose = np.array([rows[f].person_id for f in have], dtype=object)
        photo = np.array([rows[f].asset_id for f in have], dtype=object)
        for pid in doubt:
            means = [
                F.person_score(cos[(whose == pid) & (photo != p), i].tolist())
                for i, p in enumerate(photos)
                if ((whose == pid) & (photo != p)).any()
            ]
            if len(means) == k or pid in own:
                scores[pid] = min(means, default=None)
    rank = sorted(
        (pid for pid, s in scores.items() if pid in own or (s is not None and s >= floor)),
        key=lambda pid: (pid not in own, -(scores[pid] or -1.0), pid),
    )
    if not rank:
        return []
    with st.engine.begin() as c:
        cards = {r["id"]: r for r in _people(c, ws, only=rank)}
    rank = [pid for pid in rank if pid in cards][:LOOKS_LIKE]  # a reference may be of someone set aside
    typical = _typical_few(st, ws, space, rank)
    return [
        {
            "person_id": pid,
            "name": cards[pid]["name"],
            "photos": cards[pid]["asset_count"],
            "score": _rounded(scores[pid]),
            "cover": cards[pid]["cover"],
            "faces": typical.get(pid, []),
        }
        for pid in rank
    ]


def _typical_few(st: AppState, ws: str, space: int, pids: list[str], n: int = 4) -> dict[str, list[dict[str, Any]]]:
    """Up to ``n`` faces to compare with, from different photos: the clear ones closest to the person's centre, the
    others only when none is clear."""
    import numpy as np

    from .face_math import unit_rows

    with st.engine.begin() as c:
        rows = {
            r.id: r
            for r in c.execute(
                select(face.c.id, face.c.person_id, face.c.asset_id, face.c.bbox, face.c.quality, asset.c.content_hash)
                .join(asset, asset.c.id == face.c.asset_id)
                .where(face.c.workspace_id == ws, _ids(face.c.person_id, pids), _clusterable())
            )
        }
    have, x = _load(st, ws, space, list(rows))
    whose = np.array([rows[f].person_id for f in have], dtype=object)
    out: dict[str, list[dict[str, Any]]] = {}
    for pid in pids:
        at = np.flatnonzero(whose == pid)
        if not len(at):
            continue
        part = unit_rows(x[at])
        cos = part @ part.sum(0)
        clear = {i: not F.hard_to_judge(**_measures(rows[have[i]].quality)) for i in at.tolist()}
        order = [i for _s, i in sorted(zip((-cos).tolist(), at.tolist(), strict=True))]
        shown: dict[str, dict[str, Any]] = {}
        for i in [i for i in order if clear[i]] or order:
            r = rows[have[i]]
            shown.setdefault(r.asset_id, {"asset_id": r.asset_id, "ch": r.content_hash, "bbox": list(r.bbox)})
            if len(shown) == n:
                break
        out[pid] = list(shown.values())
    return out


class FindIn(BaseModel):
    face_ids: list[str] | None = Field(default=None, max_length=200)
    person_id: str | None = None
    query: str | None = None
    index: int = 0
    workspace: str = DEFAULT_WS


@router.post("/faces/find")
def find(body: FindIn, req: Request) -> dict[str, Any]:
    st = _st(req)
    ws = body.workspace
    with st.engine.begin() as c:
        space = _searchable(c, ws)
        if space is None:  # never set up, or nothing analysed yet
            return {"sure": [], "maybe": []}
        shown = list(dict.fromkeys(body.face_ids or []))  # the ones asked with: ``references`` answers for these
        refs = list(shown)
        said_no: set[str] = set()  # answered before, about this person: it stands (FACE-FIND-036)
        said_yes: set[str] = set()
        theirs: set[str] = set()
        filed: dict[str, str] = {}  # confirmed as someone else, and nothing said about this person
        if body.person_id:
            stands = _assigned(c, body.person_id)
            # confirmed and seed, all of them: one yes must not make the search narrower (FACE-FIND-038)
            refs += F.candidate_references(stands, cap=None) or [
                r[0] for r in c.execute(select(face.c.id).where(face.c.person_id == body.person_id)).all()
            ]
            said_no = {r[0] for r in stands if r[1] == "rejected"}
            for fid, pid, state in c.execute(
                select(face.c.id, face.c.person_id, face.c.state).where(
                    face.c.workspace_id == ws, (face.c.person_id == body.person_id) | (face.c.state == "confirmed")
                )
            ):
                if pid != body.person_id:
                    if fid not in said_no and pid is not None:
                        filed[fid] = pid
                    said_no.add(fid)
                else:
                    theirs.add(fid)
                    if state == "confirmed":
                        said_yes.add(fid)
        here = {
            r.id: r
            for r in c.execute(
                select(face.c.id, face.c.asset_id, face.c.person_id).where(
                    _ids(face.c.id, refs), face.c.workspace_id == ws
                )
            )
        }
        refs = [r for r in dict.fromkeys(refs) if r in here]
    import numpy as np

    from .face_math import others_alike, with_most

    t = _thresholds(st, space)
    with_vec, qvecs = _load(st, ws, space, refs)
    asked: list[str | None] = [*shown]
    at = {f: i for i, f in enumerate(with_vec)}
    row_of = [at.get(f) for f in shown]
    if body.query:
        h = st.face_queries.get(body.query)
        if h is None or st.clock.now() > h["expires"] or h.get("space", space) != space:  # of the model before
            st.face_queries.pop(body.query, None)
            raise HTTPException(410, detail={"code": "QUERY_EXPIRED"})
        dropped = np.array([h["faces"][body.index]["vec"]], dtype=np.float32)
        qvecs = np.concatenate([qvecs, dropped]) if len(qvecs) else dropped
        asked.append(None)
        row_of.append(len(qvecs) - 1)
    known = [i for i in row_of if i is not None]
    alike = dict(zip(known, others_alike(qvecs[known]), strict=True))  # can they be the same person?
    fits = dict(
        zip(known, with_most(qvecs[known], t["find_low"]), strict=True)
    )  # if not, which one is it that does not fit?
    # one pass; without a person each reference on its own too, to say who they look like (FACE-FIND-043)
    each = [qvecs] if body.person_id else [qvecs[i : i + 1] for i in range(len(qvecs))]
    near = {r[0]: r[1:] for r in _alike(st, ws, space, each, t["find_low"])}
    best = {f: float(max(s)) for f, s in near.items() if f not in said_no}
    if len(qvecs) and (rest := sorted(theirs - set(best))):  # already theirs, less alike than that: never missing
        from .face_math import best_cosine

        have, x = _load(st, ws, space, rest)
        rows, cos = best_cosine(x, qvecs, -1.0) if have else ([], [])
        best.update({have[i]: float(v) for i, v in zip(rows, cos, strict=True)})
        best.update({f: 0.0 for f in rest if f not in best})  # nothing to compare with, and still theirs (FACE-MDL-007)
    wrong = _misfiled(st, ws, space, qvecs, {f: filed[f] for f in near if f in filed})
    with st.engine.begin() as c:
        found = c.execute(
            select(
                face.c.id,
                face.c.asset_id,
                face.c.person_id,
                face.c.quality,
                face.c.bbox,
                asset.c.content_hash,
                asset.c.taken_at,
            )
            .join(asset, asset.c.id == face.c.asset_id)
            .where(_ids(face.c.id, [*best, *wrong]), face.c.workspace_id == ws)
        ).all()
    owner = {r.id: r.asset_id for r in found}
    small = {r.id for r in found if F.small_face(_measures(r.quality)["min_side"])}
    of = {r.id: r for r in found}
    # more like another known group than like this person: a sibling is alike enough, and still not them (ADR-0034)
    ask = {f: of[f].person_id for f in best if f in of and f not in theirs}
    margins = _margins(st, ws, space, body.person_id, qvecs, ask) if body.person_id and ask else {}
    # …and when that other is certainly someone else, not possible either: a sibling's 600 faces buried the few to
    # look at. A group they never met may be the same person at another age, so it stays listed (FACE-FIND-051)
    met = _beside(st, body.person_id) if body.person_id else set()
    apart = {f for f, m in margins.items() if m <= 0 and of[f].person_id in met}
    best = {f: sc for f, sc in best.items() if f not in apart}
    tiers = F.find_faces(
        {f: (owner[f], sc) for f, sc in best.items() if f in owner},
        t,
        small=small,
        yes=said_yes,
        theirs=theirs,
        rival={f for f, m in margins.items() if m <= 0},
    )
    out: dict[str, Any] = {
        k: [
            {
                "asset_id": a,
                "score": round(sc, 4),
                "taken_at": of[f].taken_at.isoformat() if of[f].taken_at else None,
                "ch": of[f].content_hash,
                "face_id": f,
                "bbox": list(of[f].bbox),  # which face it was, in a photo with several
            }
            for a, sc, f in v
        ]
        for k, v in tiers.items()
    }
    if body.person_id:
        # photos not listed, and whose they are: people they are often beside, and are more like; and those someone
        # filed under another person that are more like this one (``filed``, FACE-FIND-052)
        who: dict[tuple[bool, str], dict[str, str]] = {}
        for by_hand, some in ((False, apart), (True, wrong)):
            for f in sorted(f for f in some if f in of):
                who.setdefault((by_hand, of[f].person_id), {}).setdefault(owner[f], f)
        with st.engine.begin() as c:
            q = select(person.c.id, person.c.display_name).where(_ids(person.c.id, {p for _h, p in who}))
            called = {r.id: r.display_name for r in c.execute(q)}
        out["left_out"] = [
            {
                "person_id": p,
                "name": called.get(p),
                "photos": len(a),
                "asset_ids": list(a),
                "face_ids": list(a.values()),  # which face it is, in the same order
                "filed": by_hand,
            }
            for (by_hand, p), a in sorted(who.items(), key=lambda x: (x[0][0], -len(x[1]), x[0][1]))
        ]
    out["references"] = [
        {"face_id": f, "alike": alike[i] if i is not None else None, "with_most": i is None or fits[i]}
        for f, i in zip(asked, row_of, strict=True)
    ]
    if not body.person_id:
        shot: list[str | None] = [here[f].asset_id for f in with_vec]
        shot += [None] * (len(qvecs) - len(shot))
        own = {r.person_id for r in here.values() if r.person_id}
        out["looks_like"] = _looks_like(st, ws, space, near, qvecs, shot, own) if len(qvecs) else []
    return out


class QueryFailed(Exception):
    """The worker answered a query photo with an error code instead of faces."""


QUERY_REASONS = {"DECODE_FAILED": "unreadable", "MODEL_UNAVAILABLE": "no_model"}


def embed_query_via_worker(st: AppState, data: bytes) -> list[dict[str, Any]]:
    """``face_embed_query`` on the interactive lane: the worker fetches the bytes once by token (like by-image)."""
    import time
    import uuid

    from .face_model import fingerprint_of

    token = secrets.token_urlsafe(16)
    st.blobs[token] = data
    tid = "rpc-" + uuid.uuid4().hex[:12]
    try:
        with st.engine.begin() as c:
            w = c.execute(text("SELECT id FROM worker ORDER BY last_heartbeat_at DESC NULLS LAST LIMIT 1")).scalar()
            c.execute(
                insert(worker_task).values(
                    id=tid,
                    kind="face_embed_query",
                    lane="interactive",
                    worker_id=w,
                    payload={"blob": token, "fingerprint": fingerprint_of(c, fsettings(c).get("space_id"))},
                )
            )
        deadline = time.monotonic() + 10  # noqa: TID251 - waits on a real worker over the wire
        while time.monotonic() < deadline:  # noqa: TID251
            with st.engine.begin() as c:
                row = c.execute(
                    select(worker_task.c.status, worker_task.c.result).where(worker_task.c.id == tid)
                ).first()
            if row is not None and row.status in ("done", "failed"):
                got = row.result or {}
                if row.status == "failed" or got.get("error"):
                    raise QueryFailed(str(got.get("error") or "TASK_FAILED"))
                return list(got.get("faces") or [])
            time.sleep(0.05)  # noqa: TID251
        raise HTTPException(503, detail={"code": "WORKER_OFFLINE"})
    finally:
        st.blobs.pop(token, None)
        with st.engine.begin() as c:  # the result held vectors: never keep it in the queue table
            c.execute(update(worker_task).where(worker_task.c.id == tid).values(result=None))


@router.post("/faces/query-image")
async def query_image(req: Request) -> dict[str, Any]:
    """Drag a photo to find a person: vectors only in memory, behind a 10-minute handle (FACE-FIND-002)."""
    from starlette.concurrency import run_in_threadpool

    st = _st(req)
    form = await req.form()
    up = form.get("file")
    if up is None or isinstance(up, str):
        raise HTTPException(400, detail={"code": "FILE_REQUIRED"})
    data = await up.read()
    with st.engine.begin() as c:
        space = fsettings(c).get("space_id")
    why: dict[str, Any] = {}  # no usable face: what to tell the person (FACE-FIND-033)
    try:
        faces = await run_in_threadpool(embed_query_via_worker, st, data)
    except QueryFailed as e:
        faces, why = [], {"reason": QUERY_REASONS.get(str(e), "failed")}
    del data
    handle = "fq_" + secrets.token_urlsafe(12)
    usable = [f for f in faces if f.get("vec")]
    faces = [f for f in faces if not f.get("nobody")]
    until = st.clock.now() + timedelta(seconds=QUERY_TTL_S)
    st.face_queries[handle] = {"faces": usable, "expires": until, "space": space}
    if not usable and not why:
        why = {"reason": "too_small", "found": len(faces)} if faces else {"reason": "no_face"}
    return {
        **why,
        "handle": handle,
        "faces": [{"index": i, "bbox": f["bbox"], "quality_tier": f["quality_tier"]} for i, f in enumerate(usable)],
    }


# ---------------------------------------------------------------- {person} output (FACE-TPL-001)
class ByPersonIn(BaseModel):
    target: dict[str, str]
    path_template: str
    fallback: str = "_未知人物"


def person_plan_sources(c: Any) -> list[str] | None:
    settings = fsettings(c)
    if not settings.get("enabled"):
        raise HTTPException(409, detail={"code": "FACES_DISABLED"})
    selected: list[str] | None = settings.get("sources")
    return selected


@router.post("/faces/plan-by-person")
def plan_by_person(body: ByPersonIn, req: Request) -> dict[str, Any]:
    """A draft copy plan with ``{person}``: one copy per named person in the photo (fan-out), the fallback when
    nobody is named. Approved like any plan (invariant 3)."""
    from opagent_core.path_template import TemplateError, compile_template
    from opagent_core.planner import PlanItem, assign_collisions, plan, summarize
    from opagent_db.schema import job, output_action, output_plan

    from .organize import check_target, template_refused
    from .routes_selection import check_output_roots

    try:
        compile_template(body.path_template.replace("{person}", "x"))
    except TemplateError as e:
        raise template_refused(e) from None
    check_target(body.target.get("sub_path", ""))
    st = _st(req)
    with st.engine.begin() as c:
        permitted = person_plan_sources(c)
        scope = source.c.id.in_(permitted) if permitted is not None else source.c.id.is_not(None)
        rows = c.execute(
            select(
                asset_location.c.asset_id,
                asset_location.c.rel_path,
                asset_location.c.mtime,
                source.c.root_alias,
                source.c.worker_id,
                asset.c.content_hash,
                asset.c.taken_at,
                asset.c.date_source,
            )
            .join(source, source.c.id == asset_location.c.source_id)
            .join(asset, asset.c.id == asset_location.c.asset_id)
            .where(asset_location.c.missing.is_(False), scope)
            .order_by(asset_location.c.asset_id, asset_location.c.rel_path, source.c.id)
        ).all()
        first: dict[str, Any] = {}
        for r in rows:
            first.setdefault(r.asset_id, r)
        owners = {r.worker_id for r in first.values()}
        if len(owners) > 1:
            raise HTTPException(409, detail={"code": "MULTIPLE_WORKERS"})
        wid = next(iter(owners), None)
        if not wid:
            raise HTTPException(409, detail={"code": "PLAN_WORKER_UNAVAILABLE"})
        check_output_roots(c, wid, {r.root_alias for r in first.values()}, {body.target.get("root_alias", "")})
        names: dict[str, list[str]] = {}
        for aid, nm in c.execute(
            select(face.c.asset_id, person.c.display_name)
            .join(person, person.c.id == face.c.person_id)
            .where(person.c.display_name.is_not(None), person.c.status == "named", person.c.merged_into.is_(None))
            .distinct()
        ).all():
            names.setdefault(aid, []).append(nm)
        acts = []
        for aid, r in first.items():
            for nm in sorted(names.get(aid) or [body.fallback]):
                tpl = body.path_template.replace("{person}", F.folder_name(nm))
                try:
                    compile_template(tpl)
                except TemplateError as e:  # e.g. a long name in a long template
                    raise template_refused(e) from None
                acts += [
                    (r, a)
                    for a in plan(
                        [
                            PlanItem(
                                asset_id=aid,
                                src_rel=r.rel_path,
                                content_hash=r.content_hash,
                                taken_at=r.taken_at,
                                taken_at_source=r.date_source,
                                mtime=r.mtime,
                            )
                        ],
                        "by-date",
                        body.target.get("sub_path", "").strip("/"),
                        template=tpl,
                    )
                ]
        planned = assign_collisions([a for _, a in acts])
        src = {a.asset_id: r for r, a in acts}
        jid, pid = uuid7(st.clock), uuid7(st.clock)
        c.execute(
            insert(job).values(
                id=jid,
                workspace_id=DEFAULT_WS,
                kind="organize",
                status="awaiting_approval",
                mode="dry_run",
                plan_id=pid,
                params={
                    "preset": "person",
                    "target": body.target,
                    "path_template": body.path_template,
                    "worker_id": wid,
                },
            )
        )
        c.execute(insert(output_plan).values(id=pid, job_id=jid, status="draft", summary=summarize(planned)))
        if planned:
            c.execute(
                insert(output_action),
                [
                    {
                        "id": uuid7(st.clock),
                        "plan_id": pid,
                        "seq": i,
                        "asset_id": a.asset_id,
                        "action": "copy",
                        "src_alias": src[a.asset_id].root_alias,
                        "src_rel": a.src_rel,
                        "dst_alias": body.target["root_alias"],
                        "dst_rel": a.dst_rel,
                        "src_hash": a.src_hash,
                        "date_source": a.date_source,
                        "conflict": a.conflict,
                    }
                    for i, a in enumerate(planned)
                ],
            )
    return {"plan_id": pid, "job_id": jid, "actions": len(planned)}


# ---------------------------------------------------------------- purge, maintenance, model switch
class PurgeIn(BaseModel):
    confirm: str


@router.post("/faces/purge")
def purge(body: PurgeIn, req: Request) -> dict[str, Any]:
    """Delete every face datum of the workspace in one transaction (07 §6.3; FACE-PRG-001). The Worker then
    removes face thumbnails and destroys the workspace key (crypto-shredding), first thing when it is online."""
    ui_only(req)
    st = _st(req)
    with st.engine.begin() as c:
        name = c.execute(select(workspace.c.name).where(workspace.c.id == DEFAULT_WS)).scalar()
        if body.confirm != name:
            raise HTTPException(422, detail={"code": "CONFIRM_TEXT_MISMATCH", "expected": name})
    return purge_workspace(st, DEFAULT_WS)


def purge_workspace(st: AppState, ws: str) -> dict[str, Any]:
    p = _part(ws)
    with bio_session(st) as c:
        s = _hold(c, ws)  # first: a grouping about to write finishes before the deleting starts, or does not start
        if s.get("next"):
            from .face_model import _end

            _end(st, c, s["next"], download=False)  # both spaces are in the partition dropped below
        emb = c.execute(text("SELECT count(*) FROM bio.face_embedding WHERE workspace_id = :w"), {"w": ws}).scalar()
        protos = c.execute(
            text("SELECT count(*) FROM bio.person_prototype WHERE workspace_id = :w"), {"w": ws}
        ).scalar()
        c.execute(text(f"DROP TABLE IF EXISTS bio.face_embedding_{p}"))
        c.execute(text(f"DROP TABLE IF EXISTS bio.person_prototype_{p}"))
        n_faces = c.execute(select(func.count()).select_from(face).where(face.c.workspace_id == ws)).scalar_one()
        n_persons = c.execute(select(func.count()).select_from(person).where(person.c.workspace_id == ws)).scalar_one()
        assets = [r[0] for r in c.execute(select(face.c.asset_id).where(face.c.workspace_id == ws).distinct()).all()]
        c.execute(
            delete(face_assignment).where(
                face_assignment.c.face_id.in_(select(face.c.id).where(face.c.workspace_id == ws))
            )
        )
        c.execute(delete(face).where(face.c.workspace_id == ws))
        c.execute(delete(person_link).where(person_link.c.workspace_id == ws))
        c.execute(update(person).where(person.c.workspace_id == ws).values(merged_into=None))
        c.execute(delete(person).where(person.c.workspace_id == ws))
        c.execute(delete(face_cluster_run).where(face_cluster_run.c.workspace_id == ws))
        c.execute(
            update(search_doc)
            .where(search_doc.c.workspace_id == ws)
            .values(person_ids=None, person_ids_suggested=None, face_count=None)
        )
        for aid in assets:
            c.execute(insert(index_outbox).values(asset_id=aid))
        write_setting(c, ws, "faces", {"enabled": False, "prompt_dismissed": True})
        _drain(c)  # after faces are off: the index then records "no face data", not "nobody"
        c.execute(
            insert(face_consent).values(
                id=uuid7(st.clock),
                workspace_id=ws,
                user_id="local",
                action="purge",
                consent_text_version="-",
                at=st.clock.now(),
            )
        )
        report: dict[str, Any] = {
            "id": uuid7(st.clock),
            "workspace": ws,
            "at": st.clock.now().isoformat(),
            "faces": int(n_faces),
            "embeddings": int(emb or 0),
            "prototypes": int(protos or 0),
            "persons": int(n_persons),
            "locations": ["database:bio", "database:face", "worker:faces"],
            "worker_tasks": [],
        }
        workers = [r[0] for r in c.execute(text("SELECT id FROM worker")).all()]
        report["worker_tasks"] = [uuid7(st.clock) for _ in workers]
        report["sha256"] = report_hash(report)  # SEC-FACE-001: the report itself is tamper-evident
        c.execute(
            insert(audit_log).values(actor="user:local", action="faces.purge", target=ws, outcome="ok", details=report)
        )
        for wid, tid in zip(workers, report["worker_tasks"], strict=True):  # pending until the worker is back (PRG-003)
            c.execute(
                insert(worker_task).values(
                    id=tid, kind="face_purge", worker_id=wid, lane="control", payload={"workspace_id": ws}
                )
            )
    return {**report, "worker_pending": True}


def report_hash(report: dict[str, Any]) -> str:
    import hashlib
    import json

    body = {k: v for k, v in report.items() if k != "sha256"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class VerifyIn(BaseModel):
    report_id: str


@router.post("/faces/purge/verify")
def verify_purge(body: VerifyIn, req: Request) -> dict[str, Any]:
    """Re-check a deletion report (09b SEC-FACE-001): its hash, that no face datum from before it exists in the
    database or the ``bio`` schema, and that every worker confirmed destroying its key and face crops."""
    from datetime import datetime

    st = _st(req)
    with st.engine.begin() as c:
        row = c.execute(
            select(audit_log.c.details).where(
                audit_log.c.action == "faces.purge", audit_log.c.details["id"].astext == body.report_id
            )
        ).first()
        if row is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        rep = dict(row.details)
        at = datetime.fromisoformat(rep["at"])
        ws = rep["workspace"]
        left = c.execute(
            select(func.count()).select_from(face).where(face.c.workspace_id == ws, face.c.created_at <= at)
        ).scalar_one()
        left += c.execute(
            select(func.count()).select_from(person).where(person.c.workspace_id == ws, person.c.created_at <= at)
        ).scalar_one()
        tasks = c.execute(
            select(worker_task.c.status, worker_task.c.result).where(
                worker_task.c.id.in_(rep.get("worker_tasks") or ["-"])
            )
        ).all()
    with bio_session(st) as c:
        bio_left = (
            c.execute(
                text("SELECT count(*) FROM bio.face_embedding WHERE workspace_id = :w AND created_at <= :at"),
                {"w": ws, "at": at},
            ).scalar()
            + c.execute(  # prototypes of people that no longer exist
                text(
                    "SELECT count(*) FROM bio.person_prototype pp WHERE pp.workspace_id = :w"
                    " AND NOT EXISTS (SELECT 1 FROM person p WHERE p.id = pp.person_id)"
                ),
                {"w": ws},
            ).scalar()
        )
    worker_ok = len(tasks) == len(rep.get("worker_tasks") or []) > 0 and all(
        t.status == "done" and bool((t.result or {}).get("key_destroyed")) and (t.result or {}).get("vault_removed")
        for t in tasks
    )
    checks = [
        {"id": "report_hash", "ok": rep.get("sha256") == report_hash(rep)},
        {"id": "database", "ok": left == 0, "remaining": int(left)},
        {"id": "bio_schema", "ok": bio_left == 0, "remaining": int(bio_left or 0)},
        {"id": "worker", "ok": worker_ok, "workers": len(tasks)},
    ]
    return {"report": rep, "verified": all(c["ok"] for c in checks), "checks": checks}


@router.post("/faces/maintenance")
def maintenance(req: Request) -> dict[str, Any]:
    """Data minimisation (07 §6.2 F8): faces of photos gone 30 days; face spaces retired 7 days ago."""
    st = _st(req)
    now = st.clock.now()
    with st.engine.begin() as c:
        alive = select(asset_location.c.asset_id).where(
            (asset_location.c.missing.is_(False)) | (asset_location.c.last_seen_at > now - VANISHED_AFTER)
        )
        gone = [r[0] for r in c.execute(select(face.c.id).where(face.c.asset_id.notin_(alive))).all()]
        c.execute(delete(face).where(face.c.id.in_(gone or ["-"])))
    with bio_session(st) as c:
        c.execute(text("DELETE FROM bio.face_embedding WHERE face_id = ANY(:f)"), {"f": gone or ["-"]})
    from .face_model import delete_retired

    return {"deleted_faces": len(gone), "deleted_spaces": delete_retired(st)}


class MigrationIn(BaseModel):
    fingerprint: str


@router.post("/faces/space-migrations")
def start_migration(body: MigrationIn, req: Request) -> dict[str, Any]:
    """Blue-green model switch (07 §2.8): a new face space fills while the old one keeps answering."""
    st = _st(req)
    with st.engine.begin() as c:
        sid = _space(c, body.fingerprint)
        c.execute(update(embedding_space).where(embedding_space.c.id == sid).values(status="building"))
    return {"id": str(sid)}


class ReembedIn(BaseModel):
    migration_id: str
    face_id: str
    vec: list[float]


@worker_router.post("/faces/reembed")
def reembed(body: ReembedIn, req: Request) -> dict[str, Any]:
    if not body.migration_id.isdigit():
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    with bio_session(_st(req)) as c:
        if not _hold(c, DEFAULT_WS).get("enabled"):
            raise HTTPException(409, detail={"code": "FACES_DISABLED"})
        c.execute(
            text(
                "INSERT INTO bio.face_embedding(workspace_id, face_id, space_id, vec) SELECT :w, f.id, :s, CAST(:v AS"
                " vector) FROM face f JOIN embedding_space s ON s.id = :s AND s.status = 'building' WHERE f.id = :f"
                " AND EXISTS (SELECT 1 FROM bio.face_embedding e WHERE e.workspace_id = :w AND e.face_id = f.id)"
                " ON CONFLICT DO NOTHING"
            ),
            {"w": DEFAULT_WS, "f": body.face_id, "s": int(body.migration_id), "v": str(body.vec)},
        )
    return {"ok": True}


@router.post("/faces/space-migrations/{mid}/complete")
def complete_migration(mid: str, req: Request) -> dict[str, Any]:
    """Human decisions carry over unchanged (they reference faces, not vectors); then switch atomically and
    retire the old space, deleted after 7 days by maintenance."""
    st = _st(req)
    if not mid.isdigit():
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    new = int(mid)
    with st.engine.begin() as c:
        s = _hold(c, DEFAULT_WS)
        old = s.get("space_id")
        from .face_model import activate

        activate(st, c, s, new)
    return {"space_id": new, "retired": old}


# ---------------------------------------------------------------- search_doc fields (07 §3.3)
def person_fields(c: Any, asset_id: str) -> dict[str, Any]:
    if not fsettings(c).get("enabled"):
        return {"person_ids": None, "person_ids_suggested": None, "face_count": None}
    rows = c.execute(
        select(face.c.person_id, face.c.state, face.c.quality_tier, face_assignment.c.person_id.label("sug"))
        .outerjoin(
            face_assignment,
            and_(
                face_assignment.c.face_id == face.c.id,
                face_assignment.c.superseded_at.is_(None),
                face_assignment.c.kind == "suggested",
            ),
        )
        .where(face.c.asset_id == asset_id)
    ).all()
    live = {
        r[0]
        for r in c.execute(
            select(person.c.id).where(person.c.status != "ignored", person.c.merged_into.is_(None))
        ).all()
    }
    return {
        "person_ids": sorted({r.person_id for r in rows if r.state in ("auto", "confirmed") and r.person_id in live}),
        "person_ids_suggested": sorted({r.sug for r in rows if r.sug and r.sug in live}),
        "face_count": sum(1 for r in rows if r.quality_tier >= 1),
    }
