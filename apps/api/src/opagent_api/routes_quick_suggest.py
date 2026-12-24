"""Explicit, bounded suggestions. The only route to a saved category is an ordinary human correction."""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from opagent_core.config_hash import config_hash
from opagent_core.decide import EPS, Policy
from opagent_db.schema import asset, asset_location, source, worker, worker_task
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from . import organize, routes_public, video_index
from .state import DEFAULT_WS, AppState

router = APIRouter()


def discard_interrupted(st: AppState) -> None:
    # The local desktop has one control plane. After a restart no request can consume a former reply.
    with st.engine.begin() as c:
        c.execute(worker_task.delete().where(worker_task.c.kind == "quick_suggest"))


class QuickRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    asset_ids: list[str] = Field(min_length=1, max_length=24)
    lang: Literal["zh-TW", "en"] = "zh-TW"


def _ready(st: AppState, w: Any) -> bool:
    caps = w.capabilities or {}
    return bool(
        caps.get("deployment") == "desktop"
        and caps.get("quick_suggest") is True
        and caps.get("boot_id")
        and (caps.get("models") or {}).get("embed")
        and w.last_heartbeat_at
        and st.clock.now() - w.last_heartbeat_at <= timedelta(seconds=90)
    )


@router.get("/quick-suggestions")
def available(req: Request) -> dict[str, bool]:
    st = video_index.local_ui(req)
    with st.engine.begin() as c:
        return {"available": any(_ready(st, w) for w in c.execute(select(worker)))}


def _stale() -> HTTPException:
    return HTTPException(409, detail={"code": "QUICK_STALE"})


def _score(value: Any) -> float:
    if type(value) not in (int, float) or not 0 <= value <= 1:
        raise _stale()
    return float(value)


def _scope(st: AppState, ids: list[str]) -> tuple[str, dict[str, Any]]:
    with st.engine.begin() as c:
        rows = c.execute(
            select(asset.c.id, asset.c.content_hash, asset_location.c.rel_path, source.c.worker_id, source.c.root_alias)
            .select_from(asset.join(asset_location).join(source))
            .where(asset.c.id.in_(ids), asset_location.c.missing.is_(False), source.c.workspace_id == DEFAULT_WS)
            .order_by(source.c.id, asset_location.c.rel_path)
        ).all()
        owners = {r.worker_id for r in rows}
        if len(owners) != 1 or {r.id for r in rows} != set(ids):
            raise _stale()
        w = c.execute(select(worker).where(worker.c.id == owners.pop())).first()
        if w is None or not _ready(st, w):
            raise HTTPException(409, detail={"code": "QUICK_UNAVAILABLE"})
        roots = {root["alias"] for root in w.roots}
        items: dict[str, Any] = {}
        for r in rows:
            if r.root_alias not in roots:
                raise _stale()
            items.setdefault(
                r.id,
                {"asset_id": r.id, "root_alias": r.root_alias, "rel": r.rel_path, "content_hash": r.content_hash},
            )
        return w.id, {
            "local_only": True,
            "boot_id": w.capabilities["boot_id"],
            "embed_fp": w.capabilities["models"]["embed"],
            "items": [items[aid] for aid in ids],
        }


@router.post("/quick-suggestions")
def suggest(body: QuickRequest, req: Request) -> dict[str, Any]:
    st = video_index.local_ui(req)
    ids = body.asset_ids
    if len(ids) != len(set(ids)):
        raise HTTPException(422, detail={"code": "QUICK_DUPLICATES"})
    wid, scope = _scope(st, ids)
    tc = organize.task_config_for("by-content-12", None)
    assert tc is not None
    try:
        reply = routes_public.worker_rpc(
            st, wid, "quick_suggest", {**scope, "task_config": tc}, timeout_s=60.0, transient=True
        )
    except HTTPException as exc:
        if exc.status_code == 409:
            raise _stale() from None
        raise
    if _scope(st, ids) != (wid, scope):
        raise _stale()
    cats = organize.preset("by-content-12").categories
    valid = {cat["key"] for cat in cats if cat["key"] != "other"}
    rows = reply.get("items") if isinstance(reply, dict) else None
    expected = f"quick-v1-{scope['embed_fp']}-{config_hash(tc)}"
    if not isinstance(rows, list) or len(rows) != len(ids):
        raise _stale()
    result = []
    for aid, row in zip(ids, rows, strict=True):
        if not isinstance(row, dict) or row.get("asset_id") != aid or row.get("fingerprint") != expected:
            raise _stale()
        choices = row.get("candidates")
        score, margin = _score(row.get("score")), _score(row.get("margin"))
        if (
            not isinstance(choices, list)
            or len(choices) > 2
            or not all(isinstance(k, str) and k in valid for k in choices)
        ):
            raise _stale()
        certain = (
            len(choices) == 2
            and choices[0] != choices[1]
            and score + EPS >= Policy().tau_high_no_examples
            and margin + EPS >= Policy().margin
            and row.get("uncertain") is False
            and row.get("category") == choices[0]
        )
        result.append(
            {
                "asset_id": aid,
                "category": choices[0] if certain else None,
                "candidates": choices,
                "uncertain": not certain,
            }
        )
    return {"items": result, "categories": [{"key": c["key"], "name": c[body.lang]} for c in cats]}
