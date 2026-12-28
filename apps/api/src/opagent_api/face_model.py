"""Which face model is in use, and changing it (07 §2.8, ADR-0085).

A model's vectors live in its own ``embedding_space`` and are never compared with another's. Choosing another model
starts a switch: its weights are downloaded if need be, then the worker embeds every stored face again into the new
space while the old one goes on answering, and once nothing is missing the new space takes over in one transaction.
What a person decided refers to faces, not to vectors, so it stays. The old space is kept seven days: going back
computes nothing but the photos added since.

State is in the workspace's ``faces`` settings, so it survives a restart: ``space_id`` (in use), ``model`` (chosen
before there was a space), ``next`` (a switch under way) and ``previous``. Everything here that writes holds that row
(``faces._hold``): turning faces off and a purge happen wholly before or wholly after.
"""

from __future__ import annotations

import functools
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from opagent_core import faces as F
from opagent_core.ids import uuid7
from opagent_db.schema import (
    embedding_space,
    face,
    face_consent,
    installation,
    license_acceptance,
    operation,
    worker,
    worker_task,
)
from pydantic import BaseModel, Field
from sqlalchemy import delete, insert, select, text, update

from . import faces as fc
from . import security
from .approvals import ui_only
from .operations import ensure_operation, observe_progress, set_op_status
from .state import DEFAULT_WS, AppState

router = APIRouter()
worker_router = APIRouter()
DEFAULT_MODEL = "auraface-v1"
OP = "face.reembed"
RUNS = ("queued", "running", "waiting")  # the worker may go on
OVER = ("succeeded", "failed", "cancelled")
LONG_AGO = datetime(2000, 1, 1, tzinfo=UTC)


def _st(req: Request) -> AppState:
    return req.app.state.opa  # type: ignore[no-any-return]


def may_control(c: Any, req: Request, op: Any, *, tray: bool = False) -> None:
    """Pausing or cancelling a switch takes what starting one does (PUT /faces/model): the app itself, and where there
    are roles the one that manages faces. Cancelling deletes what was computed (FACE-MDL-013)."""
    if op.type != OP and op.id != (fc.fsettings(c).get("next") or {}).get("operation_id"):
        return  # some other model's download
    st = _st(req)
    if st.multi_user:
        from .multiuser import require_role

        require_role(req, "face:admin")
    if tray and security.is_launch_bearer(st, req.headers.get("authorization", "")):
        return  # 「全部繼續」 in the tray has the launch token alone
    ui_only(req)


# ---------------------------------------------------------------- spaces and their thresholds
@functools.lru_cache(maxsize=8)
def _registry(registry_dir: Path | None) -> Any:
    """The built-in catalogue, which is also all the worker reads face models from. It does not change while the app
    runs, and the settings are polled."""
    from opagent_registry.loader import load_registry

    return load_registry(registry_dir)


@functools.lru_cache(maxsize=8)
def _catalogue(registry_dir: Path | None) -> dict[str, dict[str, float]]:
    """Each face model's own thresholds."""
    return {
        m.key: {k: float(v) for k, v in (m.spec.defaults.get("thresholds") or {}).items() if k in F.THRESHOLDS}
        for m in _registry(registry_dir).face_choices()
    }


def model_thresholds(st: AppState, model_id: str) -> dict[str, float]:
    return {**F.THRESHOLDS, **_catalogue(st.registry_dir).get(model_id, {})}


def thresholds(st: AppState, space: int | None) -> dict[str, float]:
    """The thresholds of a space: its model's in the catalogue; for a model that is not there, those stored with it."""
    with st.engine.begin() as c:
        row = c.execute(
            select(embedding_space.c.fingerprint, embedding_space.c.thresholds).where(embedding_space.c.id == space)
        ).first()
    if row is None:
        return dict(F.THRESHOLDS)
    model = F.model_of(row.fingerprint)
    if model in _catalogue(st.registry_dir):
        return model_thresholds(st, model)
    stored = {k: float(v) for k, v in (row.thresholds or {}).items() if k in F.THRESHOLDS}
    return {**F.THRESHOLDS, **stored}


def fingerprint_of(c: Any, space: int | None) -> str | None:
    fp: str | None = c.execute(select(embedding_space.c.fingerprint).where(embedding_space.c.id == space)).scalar()
    return fp


def find_space(c: Any, fingerprint: str) -> int | None:
    """The space of the same embedder: the detector in front of it does not change what its vectors mean."""
    rows = c.execute(
        select(embedding_space.c.id, embedding_space.c.fingerprint)
        .where(embedding_space.c.modality == "face")
        .order_by(embedding_space.c.id)
    ).all()
    return next((r.id for r in rows if F.embedder_of(r.fingerprint) == F.embedder_of(fingerprint)), None)


def space_for(st: AppState, c: Any, s: dict[str, Any], fingerprint: str) -> tuple[int, int]:
    """(the space in use, the space of the vectors that come with ``fingerprint``). They differ when the worker has
    not heard of a switch yet: its vectors are kept apart, and those faces embedded again (``_missing``)."""
    active = s.get("space_id")
    if active is None:
        want = s.get("model")
        fp = (
            _registry(st.registry_dir).face_fingerprint(want) if want and want != F.model_of(fingerprint) else None
        ) or fingerprint
        active = find_space(c, fp) or fc._space(c, fp)
        c.execute(update(embedding_space).where(embedding_space.c.id == active).values(status="active"))
        fc._put(c, DEFAULT_WS, {"space_id": active})
    if F.embedder_of(fingerprint_of(c, active) or "") == F.embedder_of(fingerprint):
        return active, active
    other = find_space(c, fingerprint)
    if other is None:
        other = fc._space(c, fingerprint)
        c.execute(
            update(embedding_space)
            .where(embedding_space.c.id == other)
            .values(status="retired", created_at=st.clock.now())
        )
    return active, other


# ---------------------------------------------------------------- what is still to be embedded
# A face with a vector in another space (or one another model called nobody) and none in :t. Never one whose biometric
# data someone deleted, one this model already had its try at, or one in a folder faces are not on for.
MISSING = """
 FROM face f JOIN asset_location l ON l.asset_id = f.asset_id AND NOT l.missing JOIN source s ON s.id = l.source_id
 WHERE f.workspace_id = :ws AND f.quality_tier >= 1 AND f.asset_id > :after
 AND (CAST(:src AS text[]) IS NULL OR l.source_id = ANY(CAST(:src AS text[])))
 AND NOT s.root_alias = ANY(CAST(:off AS text[]))
 AND NOT EXISTS (SELECT 1 FROM bio.face_embedding e WHERE e.workspace_id = :ws AND e.face_id = f.id AND e.space_id = :t)
 AND NOT coalesce(f.quality->'no_vec_in', '[]') @> to_jsonb(CAST(:t AS int))
 AND NOT coalesce((f.quality->>'biometrics_deleted')::boolean, false)
 AND (jsonb_array_length(coalesce(f.quality->'no_vec_in', '[]')) > 0
  OR EXISTS (SELECT 1 FROM bio.face_embedding e WHERE e.workspace_id = :ws AND e.face_id = f.id))
"""
MISSING_PAGE = text(
    "SELECT f.id, f.bbox, f.asset_id, l.rel_path, s.root_alias" + MISSING + " ORDER BY f.asset_id, f.id LIMIT :n"
)
MISSING_COUNT = text("SELECT count(DISTINCT f.id)" + MISSING)
MISSING_WORK = text("SELECT count(DISTINCT f.asset_id), count(DISTINCT f.id)" + MISSING)
DONE_COUNT = text(
    "SELECT count(*) FROM face f WHERE f.workspace_id = :ws AND (coalesce(f.quality->'no_vec_in', '[]') @>"
    " to_jsonb(CAST(:t AS int)) OR EXISTS (SELECT 1 FROM bio.face_embedding e WHERE e.workspace_id = :ws"
    " AND e.face_id = f.id AND e.space_id = :t))"
)


def _q(s: dict[str, Any], target: int, after: str = "", offline: list[str] | None = None) -> dict[str, Any]:
    return {"ws": DEFAULT_WS, "t": target, "src": s.get("sources"), "after": after, "off": offline or []}


# ---------------------------------------------------------------- the switch
def _op(c: Any, oid: str | None) -> Any:
    return c.execute(select(operation).where(operation.c.id == oid)).first()


def _wait(st: AppState, c: Any, op: Any, reason: str) -> None:
    if (op.status, op.waiting_reason) != ("waiting", reason):
        set_op_status(c, st.clock, op.id, "running", only_from=RUNS)
        set_op_status(c, st.clock, op.id, "waiting", reason, only_from=RUNS)


def _progress(c: Any, st: AppState, oid: str, done: int, total: int) -> None:
    had = c.execute(select(operation.c.progress).where(operation.c.id == oid)).scalar() or {}
    p = {"done": min(done, total), "total": total, "unit": "items", "before": had.get("before", min(done, total))}
    c.execute(update(operation).where(operation.c.id == oid).values(progress=p, updated_at=st.clock.now()))
    if total:
        observe_progress(c, st.clock, oid, p)


def _reembed(st: AppState, c: Any, model_id: str) -> str:
    """The download is done, or was not needed: get ready for the worker's questions. ``c`` holds the settings."""
    s = fc.fsettings(c)
    fp = _registry(st.registry_dir).face_fingerprint(model_id)
    if fp is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    sid = find_space(c, fp) or fc._space(c, fp)
    row = c.execute(select(embedding_space).where(embedding_space.c.id == sid)).one()
    back = row.created_at if row.status == "retired" and s.get("previous", {}).get("space_id") == sid else None
    c.execute(update(embedding_space).where(embedding_space.c.id == sid).values(status="building"))
    again = c.execute(  # what could not be read last time gets another try
        text(
            "UPDATE face SET quality = jsonb_set(quality, '{no_vec_in}', (SELECT coalesce(jsonb_agg(x), '[]')"
            " FROM jsonb_array_elements(quality->'no_vec_in') x WHERE x <> to_jsonb(CAST(:t AS int))))"
            " WHERE workspace_id = :ws AND quality->'no_vec_in' @> to_jsonb(CAST(:t AS int))"
        ),
        {"ws": DEFAULT_WS, "t": sid},
    ).rowcount
    oid = uuid7(st.clock)
    ensure_operation(c, st.clock, oid, OP, {"kind": "face_model", "id": model_id})
    set_op_status(c, st.clock, oid, "running")
    if not s.get("enabled"):
        set_op_status(c, st.clock, oid, "waiting", "FACES_DISABLED")
    with fc.bio_session(st) as b:
        left = int(b.execute(MISSING_COUNT, _q(s, sid)).scalar_one())
        done = int(b.execute(DONE_COUNT, _q(s, sid)).scalar_one())
    left, done = left + again, done - again  # this other connection still saw them as tried
    _progress(c, st, oid, done, done + left)
    nxt = {"model": model_id, "phase": "reembedding", "operation_id": oid, "space_id": sid}
    fc._put(c, DEFAULT_WS, {"next": {**nxt, "retired_at": back.isoformat() if back else None}})
    return oid


def _finish(st: AppState) -> bool:
    """Take the new space into use if no face is missing from it."""
    with fc.bio_session(st) as c:
        s = fc._hold(c, DEFAULT_WS)
        nxt = s.get("next") or {}
        if not s.get("enabled") or nxt.get("phase") != "reembedding":
            return False
        if c.execute(MISSING_COUNT, _q(s, nxt["space_id"])).scalar_one():
            return False
        activate(st, c, s, nxt["space_id"])
        done = int(c.execute(DONE_COUNT, _q(s, nxt["space_id"])).scalar_one())
        _progress(c, st, nxt["operation_id"], done, done)
        set_op_status(c, st.clock, nxt["operation_id"], "running")
        set_op_status(c, st.clock, nxt["operation_id"], "succeeded")
    return True


def activate(st: AppState, c: Any, s: dict[str, Any], new: int) -> None:
    """The one moment of the switch. People, names, yes and no refer to faces and stay as they are; what nobody
    decided is grouped again at the worker's next question (``regroup``)."""
    old = s.get("space_id")
    now = st.clock.now()
    c.execute(update(embedding_space).where(embedding_space.c.id == new).values(status="active"))
    put: dict[str, Any] = {"space_id": new, "next": None, "regroup": True, "model": None}
    if old and old != new:
        c.execute(update(embedding_space).where(embedding_space.c.id == old).values(status="retired", created_at=now))
        put["previous"] = {"id": F.model_of(fingerprint_of(c, old) or ""), "space_id": old}
    c.execute(update(face).where(face.c.workspace_id == DEFAULT_WS).values(space_id=new))
    fc._put(c, DEFAULT_WS, put)
    st.face_queries.clear()  # photos dropped before: vectors of the other model


def call_off(st: AppState, *, download: bool = True) -> None:
    """End a switch and stay with the model in use. What the new space held is deleted at once, unless it is the one
    to go back to, which stays as it was."""
    with fc.bio_session(st) as c:
        nxt = fc._hold(c, DEFAULT_WS).get("next")
        if not nxt:
            return
        _end(st, c, nxt, download=download)
        fc._put(c, DEFAULT_WS, {"next": None})


def _end(st: AppState, c: Any, nxt: dict[str, Any], *, download: bool = True) -> None:
    oid = nxt["operation_id"]
    if nxt["phase"] == "downloading":
        if download and (op := _op(c, oid)) is not None and op.status not in OVER:
            leased = c.execute(select(worker_task.c.status).where(worker_task.c.id == oid)).scalar() == "leased"
            set_op_status(c, st.clock, oid, "cancelling" if leased and op.status == "running" else "cancelled")
            if not leased and op.status != "queued":
                from .routes_models import drop_parts

                drop_parts(c, st, oid)
        return
    keep = nxt.get("retired_at")
    c.execute(
        update(embedding_space)
        .where(embedding_space.c.id == nxt["space_id"])
        .values(status="retired", created_at=datetime.fromisoformat(keep) if keep else LONG_AGO)
    )
    if not keep:
        c.execute(
            text("DELETE FROM bio.face_embedding WHERE workspace_id = :w AND space_id = :s"),
            {"w": DEFAULT_WS, "s": nxt["space_id"]},
        )
    for step in ("cancelling", "cancelled"):
        set_op_status(c, st.clock, oid, step)


def on_operation(st: AppState, op_id: str) -> None:
    """Someone pressed cancel on the switch or its download in 活動."""
    with st.engine.begin() as c:
        nxt = fc.fsettings(c).get("next") or {}
        op = _op(c, op_id)
    if nxt.get("operation_id") == op_id and op is not None and op.status in ("cancelling", "cancelled"):
        call_off(st, download=False)


def on_download(st: AppState, c: Any, t: Any, result: dict[str, Any], ok: bool) -> None:
    """The weights are here: go on to the switch, whoever is looking. Or they are not coming: stay as we are."""
    if (fc.fsettings(c).get("next") or {}).get("operation_id") != t.id:
        return
    status = result.get("status") if ok else "failed"
    nxt = fc._hold(c, DEFAULT_WS).get("next") or {}
    if nxt.get("operation_id") != t.id or status == "paused":
        return
    if status == "done":
        _reembed(st, c, nxt["model"])
    else:
        fc._put(c, DEFAULT_WS, {"next": None})


# ---------------------------------------------------------------- choosing
class ModelIn(BaseModel):
    model_id: str = Field(max_length=100)
    accept_license: bool = False


def _problem(code: str, p: dict[str, Any]) -> HTTPException:
    keep = {k: v for k, v in p.items() if k != "code"}
    return HTTPException(409, detail={"code": code, **keep})


def _worker(c: Any) -> Any:
    return c.execute(select(worker).order_by(worker.c.last_heartbeat_at.desc().nulls_last()).limit(1)).first()


def _accepted(c: Any, m: Any) -> bool:
    from .routes_models import license_hash

    if not m.spec.license.requires_acceptance:
        return True
    q = select(license_acceptance.c.license_hash).where(
        license_acceptance.c.model_id == m.key, license_acceptance.c.revoked_at.is_(None)
    )
    return license_hash(m) in c.execute(q).scalars().all()


def _installed(c: Any, w: Any, key: str) -> bool:
    q = select(installation.c.id).where(
        installation.c.worker_id == (w.id if w is not None else None),
        installation.c.kind == "model",
        installation.c.key == key,
        installation.c.status == "installed",
    )
    return c.execute(q).first() is not None


def _record_consent(st: AppState, c: Any, m: Any) -> None:
    from .routes_models import license_hash

    c.execute(delete(license_acceptance).where(license_acceptance.c.model_id == m.key))
    lic = m.spec.license
    c.execute(
        insert(license_acceptance).values(
            workspace_id=DEFAULT_WS, model_id=m.key, license_id=lic.spdx, license_hash=license_hash(m)
        )
    )
    c.execute(
        insert(face_consent).values(
            id=uuid7(st.clock),
            workspace_id=DEFAULT_WS,
            user_id="local",
            action="model_accept",
            consent_text_version="-",
            weights_license=lic.spdx,
            at=st.clock.now(),
        )
    )


def _preflight(st: AppState, c: Any, key: str, worker_id: str | None, download: bool) -> None:
    from .preflight import DOWNLOAD_FAILURE_CODES, run_preflight

    res = run_preflight(c, st, "model.download", {"variant": key, "worker_id": worker_id})
    for b in res["blockers"]:
        if b["code"] in DOWNLOAD_FAILURE_CODES and b.get("params") == {"model": key}:
            continue  # how the last download ended: asking again is the retry
        if download or b["code"].startswith("WORKER_"):
            raise _problem(b["code"], b)


@router.put("/faces/model", status_code=202)
def choose_model(body: ModelIn, req: Request) -> dict[str, Any]:
    """Use another face model: licence, download, and every face embedded again, one after another without the page
    (ADR-0085). The model in use now calls a switch off; asking again while it runs is the same switch."""
    from opagent_doctor.codes import problem

    ui_only(req)
    st = _st(req)
    m = next((x for x in _registry(st.registry_dir).face_choices() if x.key == body.model_id), None)
    if m is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    key = f"{m.key}@{m.spec.variants[0].id}"
    with st.engine.begin() as c:
        if not fc.fsettings(c).get("enabled"):
            raise HTTPException(409, detail={"code": "FACES_DISABLED"})
        if body.accept_license and not _accepted(c, m):
            _record_consent(st, c, m)  # its own transaction: before any request, and kept if what follows cannot start
    with st.engine.begin() as c:
        s = fc._hold(c, DEFAULT_WS)
        nxt = s.get("next") or {}
        current = _current(c, s)
        if nxt.get("model") == m.key:
            return {"operation_id": nxt["operation_id"]}
        if current != m.key and not _accepted(c, m):
            raise _problem("FACE_MODEL_LICENSE_REQUIRED", problem("LICENSE_CONSENT_REQUIRED", {"model": m.key}))
    if nxt:
        call_off(st)
    if current == m.key:
        return {"operation_id": None}
    with st.engine.begin() as c:
        s = fc._hold(c, DEFAULT_WS)
        if s.get("next"):  # asked twice at once
            return {"operation_id": s["next"]["operation_id"]}
        w = _worker(c)
        here = _installed(c, w, key)
        back = (s.get("previous") or {}).get("id") == m.key and _until(st, c, s) is not None
        if not back or not here:
            _preflight(st, c, key, w.id if w is not None else None, download=not here)
        if here:
            oid = _reembed(st, c, m.key)
        else:
            from .routes_models import _queue_download, pending_downloads

            pending, _ = pending_downloads(c, w.id)  # already on its way from the models page
            oid = pending.get(key) or _queue_download(c, st, w.id, m, m.spec.variants[0].id)
            fc._put(c, DEFAULT_WS, {"next": {"model": m.key, "phase": "downloading", "operation_id": oid}})
    if here:
        _finish(st)  # going back: nothing is missing
    return {"operation_id": oid}


def _current(c: Any, s: dict[str, Any]) -> str:
    fp = fingerprint_of(c, s.get("space_id"))
    return F.model_of(fp) if fp else str(s.get("model") or DEFAULT_MODEL)


def _until(st: AppState, c: Any, s: dict[str, Any]) -> datetime | None:
    """How long the model before this one can be had back without computing."""
    row = c.execute(
        select(embedding_space.c.status, embedding_space.c.created_at).where(
            embedding_space.c.id == (s.get("previous") or {}).get("space_id")
        )
    ).first()
    if row is None or row.status != "retired":
        return None
    until: datetime = row.created_at.astimezone(UTC) + fc.SPACE_RETAIN
    return until if until > st.clock.now() else None


PHOTO_S = (0.2, 1.5)  # reading a photo and embedding its faces: 0.2 to 0.5 s on a 9900X, a laptop takes longer
MEASURED = (0.7, 1.5)  # around this computer's own rate: photos differ, and it only works while nobody needs it
ESTIMATE_FOR_S = 60.0


def _estimate(st: AppState, c: Any, s: dict[str, Any], model_id: str) -> dict[str, int] | None:
    """What changing to this model would compute, before it starts (invariant 9, FACE-MDL-014): the photos with a face
    that has no vector of it, and a range of seconds. The download is not in it. Counted at most once a minute: the
    settings are polled, and this reads every face."""
    import math
    import statistics

    from opagent_db.schema import perf_observation

    fp = _registry(st.registry_dir).face_fingerprint(model_id)
    space = find_space(c, fp) if fp else None
    key, now = (model_id, space, s.get("space_id"), str(s.get("sources"))), st.clock.monotonic()
    if key in st.face_estimates and now - st.face_estimates[key][0] < ESTIMATE_FOR_S:
        told: dict[str, int] | None = st.face_estimates[key][1]
        return told
    with fc.bio_session(st) as b:
        photos, faces = b.execute(MISSING_WORK, _q(s, space if space is not None else -1)).one()
    rates = (
        select(perf_observation.c.items_per_s)
        .where(perf_observation.c.op_type == OP, perf_observation.c.items_per_s > 0)
        .order_by(perf_observation.c.id.desc())
        .limit(3)
    )
    seen = c.execute(rates).scalars().all()
    each, (least, most) = (faces / statistics.median(seen), MEASURED) if seen else (photos, PHOTO_S)
    low = math.floor(each * least)
    told = {"photos": int(photos), "low_s": low, "high_s": max(math.ceil(each * most), low + 1)} if photos else None
    if len(st.face_estimates) > 20:
        st.face_estimates.clear()
    st.face_estimates[key] = (now, told)
    return told


def _source(v: Any) -> str:
    """Where its file comes from, to be read by a person: the site and the project on it."""
    f = v.files[0]
    return f"github.com/{f.archive.github}" if f.archive else f"huggingface.co/{f.repo}"


def describe(st: AppState, c: Any, s: dict[str, Any]) -> dict[str, Any]:
    """The ``model`` part of ``GET /faces/settings``."""
    from opagent_registry.schema import download_size

    models = _registry(st.registry_dir).face_choices()
    w, current, until = _worker(c), _current(c, s), _until(st, c, s)
    mine = next((m for m in models if m.key == current), None)
    nxt, switching = s.get("next"), None
    if nxt and (op := _op(c, nxt["operation_id"])) is not None:
        p = op.progress or {}
        total = p.get("total")
        if nxt["phase"] == "downloading" and not total:
            total = next(
                (download_size(m.pinned_files(m.spec.variants[0].id)) for m in models if m.key == nxt["model"]), 0
            )
        switching = {
            "operation_id": op.id,
            "phase": nxt["phase"],
            "done": int(p.get("done") or 0),
            "total": int(total or 0),
            "paused": op.status in ("pausing", "paused"),
        }
    choices = []
    running = (nxt or {}).get("model") if (nxt or {}).get("phase") == "reembedding" else None  # has its own ETA
    for m in models:
        told = s.get("enabled") and m.key not in (current, running)
        v = m.spec.variants[0]
        size = download_size(m.pinned_files(v.id))
        choices.append(
            {
                "id": m.key,
                "name": m.spec.display_name,
                "model_name": m.spec.display_name.partition("（")[0].strip(),
                "source": _source(v),
                "license": m.spec.license.spdx,
                "license_url": m.spec.license.url,
                "estimate": _estimate(st, c, s, m.key) if told else None,
                "installed": _installed(c, w, f"{m.key}@{v.id}"),
                "accepted": _accepted(c, m),
                "size_bytes": size if size is not None else int(v.vram_gb.weights * 1e9),
            }
        )
    return {
        "id": current,
        "name": mine.spec.display_name if mine else current,
        "license": mine.spec.license.spdx if mine else None,
        "choices": choices,
        "previous": {"id": s["previous"]["id"], "until": until.isoformat()} if until else None,
        "switching": switching,
    }


# ---------------------------------------------------------------- the worker's side
@worker_router.get("/faces/model")
def worker_model(req: Request) -> dict[str, Any]:
    """Which embedder to use: only ever the chosen one, whatever else is on the disk."""
    with _st(req).engine.begin() as c:
        s = fc.fsettings(c)
        nxt = s.get("next") or {}
        fp = fingerprint_of(c, s.get("space_id"))
        target = fingerprint_of(c, nxt.get("space_id")) if nxt.get("phase") == "reembedding" else None
        return {
            "model": F.model_of(fp) if fp else s.get("model"),
            "fingerprint": fp,
            "next": {"model": nxt["model"], "fingerprint": target} if target and s.get("enabled") else None,
        }


@worker_router.get("/faces/missing")
def missing(req: Request, after: str = "", limit: int = 32, offline: str = "", can: str = "") -> dict[str, Any]:
    """Faces to embed again: for a switch, else the few a worker embedded with a model no longer in use. By photo, in
    order; an empty page from the start means done. ``offline``: folders that cannot be reached now; their faces are
    waited for, never given up. ``can``: the models this worker has."""
    st = _st(req)
    none: dict[str, Any] = {"space_id": None, "model": None, "fingerprint": None, "items": [], "next": ""}
    away = [x for x in offline.split(",") if x]
    with st.engine.begin() as c:
        s = fc.fsettings(c)
        nxt = s.get("next") if (s.get("next") or {}).get("phase") == "reembedding" else None
        target = nxt["space_id"] if nxt else s.get("space_id")
        if not s.get("enabled") or target is None:
            return none
        fp = fingerprint_of(c, target) or ""
        if nxt:
            op = _op(c, nxt["operation_id"])
            if op is None or op.status not in RUNS:
                return none  # paused
            if nxt["model"] not in can.split(","):
                _wait(st, c, op, "MODEL_NOT_INSTALLED")
                return none
        else:
            others = select(embedding_space.c.id).where(
                embedding_space.c.modality == "face",
                embedding_space.c.id != target,
                embedding_space.c.created_at > st.clock.now() - fc.SPACE_RETAIN,  # older ones hold nothing any more
            )
            if c.execute(others.limit(1)).first() is None:
                return none
    with fc.bio_session(st) as c:
        rows = c.execute(MISSING_PAGE, {**_q(s, target, after, away), "n": max(1, min(limit, 64)) * 4}).all()
        waiting = bool(away) and not rows and not after and c.execute(MISSING_COUNT, _q(s, target)).scalar_one() > 0
    if nxt:
        with st.engine.begin() as c:
            if waiting:
                _wait(st, c, _op(c, nxt["operation_id"]), "SOURCE_OFFLINE")
            elif rows:
                set_op_status(c, st.clock, nxt["operation_id"], "running", only_from=RUNS)
        if not rows and not after and not waiting:
            _finish(st)
    photos: dict[str, dict[str, Any]] = {}
    for r in rows:
        if r.asset_id not in photos and len(photos) == limit:
            break
        it = photos.setdefault(
            r.asset_id, {"asset_id": r.asset_id, "root_alias": r.root_alias, "rel": r.rel_path, "faces": []}
        )
        if not any(x["face_id"] == r.id for x in it["faces"]):  # the same photo in two folders
            it["faces"].append({"face_id": r.id, "bbox": list(r.bbox)})
    items = list(photos.values())
    if len(items) > 1 and len(rows) == max(1, min(limit, 64)) * 4 and items[-1]["asset_id"] == rows[-1].asset_id:
        items.pop()  # its other faces may be on the next page
    return {
        "space_id": target,
        "model": F.model_of(fp),
        "fingerprint": fp,
        "items": items,
        "next": items[-1]["asset_id"] if items else "",
    }


class VectorIn(BaseModel):
    face_id: str
    vec: list[float] | None = None  # none: this model sees nobody there, or the photo no longer shows it


class VectorsIn(BaseModel):
    space_id: int
    fingerprint: str
    items: list[VectorIn] = Field(max_length=5000)


@worker_router.post("/faces/vectors")
def put_vectors(body: VectorsIn, req: Request) -> dict[str, Any]:
    """The answers to ``missing``. Taken only while faces are on, into the space being filled or the one in use, from
    the model that space belongs to, and for faces that still have biometric data (FACE-GATE-008, FACE-MDL-006/008)."""
    st = _st(req)
    with fc.bio_session(st) as c:
        s = fc._hold(c, DEFAULT_WS)
        if not s.get("enabled"):
            raise HTTPException(409, detail={"code": "FACES_DISABLED"})
        nxt = s.get("next") if (s.get("next") or {}).get("phase") == "reembedding" else None
        if body.space_id not in (nxt["space_id"] if nxt else None, s.get("space_id")):
            raise HTTPException(409, detail={"code": "FACE_MODEL_CHANGED"})
        if F.embedder_of(fingerprint_of(c, body.space_id) or "") != F.embedder_of(body.fingerprint):
            raise HTTPException(409, detail={"code": "FACE_MODEL_CHANGED"})
        p = {
            "ws": DEFAULT_WS,
            "t": body.space_id,
            "src": s.get("sources"),
            "f": [i.face_id for i in body.items],
            "v": [str(i.vec) if i.vec else None for i in body.items],
        }
        got = c.execute(
            text(
                "WITH n AS (SELECT DISTINCT ON (f) f, v FROM unnest(CAST(:f AS text[]), CAST(:v AS text[])) t(f, v)),"
                " ok AS (SELECT n.f, n.v FROM n JOIN face ON face.id = n.f AND face.workspace_id = :ws"
                "  WHERE NOT coalesce((face.quality->>'biometrics_deleted')::boolean, false)"
                "  AND EXISTS (SELECT 1 FROM asset_location l WHERE l.asset_id = face.asset_id"
                "   AND (CAST(:src AS text[]) IS NULL OR l.source_id = ANY(CAST(:src AS text[]))))"
                "  AND (jsonb_array_length(coalesce(face.quality->'no_vec_in', '[]')) > 0 OR EXISTS (SELECT 1"
                "   FROM bio.face_embedding e WHERE e.workspace_id = :ws AND e.face_id = face.id))),"
                " vecs AS (INSERT INTO bio.face_embedding(workspace_id, face_id, space_id, vec)"
                "  SELECT :ws, f, :t, CAST(v AS vector) FROM ok WHERE v IS NOT NULL ON CONFLICT DO NOTHING"
                "  RETURNING face_id),"
                " none AS (UPDATE face SET quality = jsonb_set(quality, '{no_vec_in}',"
                "   coalesce(quality->'no_vec_in', '[]') || to_jsonb(CAST(:t AS int)))"
                "  FROM ok WHERE face.id = ok.f AND ok.v IS NULL"
                "  AND NOT coalesce(quality->'no_vec_in', '[]') @> to_jsonb(CAST(:t AS int)) RETURNING face.id)"
                " SELECT (SELECT count(*) FROM vecs), (SELECT count(*) FROM none)"
            ),
            p,
        ).one()
        if nxt and body.space_id == nxt["space_id"]:
            pr = _op(c, nxt["operation_id"]).progress or {}
            done = int(pr.get("done") or 0) + got[0] + got[1]
            _progress(c, st, nxt["operation_id"], done, max(int(pr.get("total") or 0), done))
    return {"embedded": int(got[0]), "nobody": int(got[1])}


def arrived(st: AppState, c: Any, s: dict[str, Any], n: int) -> None:
    """New faces came in while a switch runs: they are to be embedded by the new model too."""
    nxt = s.get("next") or {}
    if n and nxt.get("phase") == "reembedding":
        pr = _op(c, nxt["operation_id"]).progress or {}
        _progress(c, st, nxt["operation_id"], int(pr.get("done") or 0), int(pr.get("total") or 0) + n)


def on_disable(st: AppState, c: Any, s: dict[str, Any]) -> None:
    if (s.get("next") or {}).get("phase") == "reembedding":
        set_op_status(c, st.clock, s["next"]["operation_id"], "waiting", "FACES_DISABLED")


def delete_retired(st: AppState) -> int:
    """Face spaces out of use for seven days go, whether faces are on or not (07 §6.2 F8)."""
    with st.engine.begin() as c:
        old = list(
            c.execute(
                select(embedding_space.c.id).where(
                    embedding_space.c.modality == "face",
                    embedding_space.c.status == "retired",
                    embedding_space.c.created_at < st.clock.now() - timedelta(days=fc.SPACE_RETAIN.days),
                )
            ).scalars()
        )
    if old:
        with fc.bio_session(st) as c:
            fc._hold(c, DEFAULT_WS)
            # still retired: a switch back may have started meanwhile
            still = select(embedding_space.c.id).where(
                embedding_space.c.id.in_(old), embedding_space.c.status == "retired"
            )
            old = list(c.execute(still).scalars())
            c.execute(text("DELETE FROM bio.face_embedding WHERE space_id = ANY(:s)"), {"s": old or [-1]})
            for sid in old:
                c.execute(text(f"DROP INDEX IF EXISTS bio.{fc._ann_index(DEFAULT_WS, sid)}"))
    return len(old)
