"""People decide on agent requests here (05 §3.6). Only the app's own UI can reach these routes: the desktop launch
token or browser session (``DesktopGuard``), plus the ``X-OPA-UI`` header a cross-site page cannot send without a
CORS preflight, and a browser that names another site in ``Origin`` or ``Sec-Fetch-Site`` is refused (DESK-066);
a PAT is never a UI credential (MCP-APPR-002). Where there is no launch token and no login, none of this is a
credential: any local program can send these headers (ADR-0082).
"""

from __future__ import annotations

from datetime import UTC
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from opagent_db.schema import approval, audit_log, job, mcp_token, output_action, output_plan
from opagent_mcp.sanitize import plain
from pydantic import BaseModel
from sqlalchemy import func, insert, select, update

from .state import AppState

router = APIRouter()


def _st(req: Request) -> AppState:
    return req.app.state.opa  # type: ignore[no-any-return]


def ui_only(req: Request) -> None:
    from .security import browser_request_ok, carries_pat

    if carries_pat(req.headers.get("authorization", "")):
        raise HTTPException(403, detail={"code": "UI_SESSION_REQUIRED"})
    if req.headers.get("x-opa-ui") != "1" or not browser_request_ok(req.app.state.opa, req.headers):
        raise HTTPException(403, detail={"code": "CSRF_CHECK_FAILED"})


def _aware(ts: Any) -> Any:
    return ts if ts is None or ts.tzinfo else ts.replace(tzinfo=UTC)


def _active_grants(c: Any, *ids: Any, lock: bool = False) -> bool:
    """A deleted or revoked grant cannot issue a late approval. Hold it through the enqueue transaction."""
    if not ids or not all(isinstance(i, str) and i for i in ids):
        return False
    stmt = select(mcp_token.c.id).where(mcp_token.c.id.in_(ids), mcp_token.c.revoked_at.is_(None))
    if lock:
        stmt = stmt.order_by(mcp_token.c.id).with_for_update(read=True)
    return set(c.execute(stmt).scalars()) == set(ids)


def _lock_actions(c: Any, plan_id: str) -> None:
    # The parent plan lock excludes new actions through the FK. Protect existing rows through hash + enqueue.
    c.execute(
        select(output_action.c.id)
        .where(output_action.c.plan_id == plan_id)
        .order_by(output_action.c.seq)
        .with_for_update(read=True)
    ).all()


def _stale() -> HTTPException:
    return HTTPException(
        409,
        detail={
            "code": "PLAN_STALE",
            "detail": "原提案缺少可驗證的內容或已變更。請讓 AI 重新提出計畫，再檢視內容。",
            "fixes": [{"id": "new_proposal", "type": "open_docs", "target": "mcp/propose_organize"}],
        },
    )


def direct_blocker(c: Any, p: Any, j: Any, kind: str, *, lock: bool = False) -> str | None:
    """Explain unavailable controls when reading. Always recheck under lock before scheduling."""
    from .mcp_tools import plan_hash

    params = j.params or {}
    exists = c.execute(
        select(approval.c.id).where(approval.c.plan_id == p.id, approval.c.kind == kind).limit(1)
    ).first()
    if exists:
        return "APPROVAL_REQUIRED"
    origin = params.get("origin")
    if origin in ("mcp", "assistant") and kind == "apply" and p.status == "draft":
        if origin == "mcp" and not _active_grants(c, params.get("token_id"), lock=lock):
            return "TOKEN_REVOKED"
        if lock:
            _lock_actions(c, p.id)
        if params.get("proposal_hash") != plan_hash(c, p.id):
            return "PLAN_STALE"
    return None


def guard_direct(c: Any, req: Request, p: Any, j: Any, kind: str) -> None:
    """The regular plan page cannot sidestep a formal decision (ADR-0066). No permission is granted to a PAT."""
    from .security import carries_pat

    params = j.params or {}
    proposal = params.get("origin") in ("mcp", "assistant")
    if proposal or carries_pat(req.headers.get("authorization", "")):
        ui_only(req)
    blocker = direct_blocker(c, p, j, kind, lock=True)
    if blocker == "APPROVAL_REQUIRED":
        raise HTTPException(409, detail={"code": "APPROVAL_REQUIRED", "detail": "請在原申請中檢視核准狀態。"})
    if blocker == "PLAN_STALE":
        raise _stale()
    if blocker:
        raise HTTPException(409, detail={"code": blocker})
    if not proposal:
        return
    # Undo without a separate request remains available to the person even after revoking the proposing token.
    c.execute(
        insert(audit_log).values(
            actor="user",
            action=f"proposal.{kind}",
            target=p.id,
            outcome="ok",
            details={"token_id": params.get("token_id"), "client": params.get("client")},
        )
    )


def _view(c: Any, st: AppState, a: Any) -> dict[str, Any]:
    from .mcp_tools import plan_hash

    status = a.status
    if status == "pending" and _aware(a.expires_at) <= st.clock.now():
        status = "expired"
    elif status == "pending":
        link = c.execute(
            select(output_plan.c.status, job.c.params, job.c.plan_id, job.c.status.label("job_status"))
            .join(job, job.c.id == output_plan.c.job_id)
            .where(output_plan.c.id == a.plan_id)
        ).one()
        params = link.params or {}
        if params.get("origin") == "assistant":
            raise HTTPException(409, detail={"code": "PLAN_STALE"})
        grants = [a.token_id]
        if a.kind == "apply" and params.get("origin") == "mcp":
            grants.append(params.get("token_id"))
            if params.get("proposal_hash") != a.plan_hash or link.plan_id != a.plan_id:
                status = "stale"
        if (
            not _active_grants(c, *grants)
            or plan_hash(c, a.plan_id) != a.plan_hash
            or (a.kind == "apply" and (link.status != "draft" or link.job_status != "awaiting_approval"))
            or (
                a.kind == "undo"
                and (
                    link.status not in ("applied", "partially_applied")
                    or link.job_status != "completed"
                    or link.plan_id not in (None, a.plan_id)
                )
            )
        ):
            status = "stale"
    counts = dict(
        c.execute(
            select(output_action.c.action, func.count())
            .where(output_action.c.plan_id == a.plan_id)
            .group_by(output_action.c.action)
        ).all()
    )
    tok = c.execute(
        select(mcp_token.c.id, mcp_token.c.name, mcp_token.c.seq).where(mcp_token.c.id == a.token_id)
    ).first()
    return {
        "id": a.id,
        "plan_id": a.plan_id,
        "kind": a.kind,
        "status": status,
        # the grant is what the person made and named; ``client`` is what the program calls itself (MCP-APPR-016)
        "client": plain(a.client_name, 100),
        "grant": {"id": tok.id, "name": plain(tok.name, 100), "number": tok.seq} if tok else None,
        "requested_at": _aware(a.created_at).isoformat(),
        "expires_at": _aware(a.expires_at).isoformat(),
        "decided_at": _aware(a.decided_at).isoformat() if a.decided_at else None,
        "note": plain(a.note),
        "counts": {k: int(v) for k, v in counts.items()},
    }


@router.get("/approvals")
def list_approvals(req: Request, status: str = "pending") -> list[dict[str, Any]]:
    st = _st(req)
    with st.engine.begin() as c:
        rows = c.execute(select(approval).order_by(approval.c.created_at.desc()).limit(200)).all()
        out = [_view(c, st, a) for a in rows]
    return [a for a in out if status == "all" or a["status"] == status]


@router.get("/approvals/{approval_id}")
def get_approval(approval_id: str, req: Request) -> dict[str, Any]:
    st = _st(req)
    with st.engine.begin() as c:
        a = c.execute(select(approval).where(approval.c.id == approval_id)).first()
        if a is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        return _view(c, st, a)


class DecisionIn(BaseModel):
    decision: str  # approve | reject
    move_confirmed: bool = False
    confirm_text: str | None = None


def decide(
    st: AppState,
    approval_id: str,
    decision: str,
    *,
    actor: str = "user",
    move_confirmed: bool = False,
    confirm_text: str | None = None,
) -> dict[str, Any]:
    from .mcp_tools import plan_hash
    from .routes_public import ApproveIn, _approve_locked, _current_plan, _undo_locked, lock_plan_job

    if decision not in ("approve", "reject"):
        raise HTTPException(422, detail={"code": "INVALID_DECISION"})

    refuse: str | None = None
    with st.engine.begin() as c:
        # Locate only. All decisive reads follow the same lock order as creating a request:
        # plan -> job -> approval -> grants. Read the decision again after waiting, not from a cached view.
        pid = c.execute(select(approval.c.plan_id).where(approval.c.id == approval_id)).scalar()
        if pid is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        p, j = lock_plan_job(c, pid)
        a = c.execute(
            select(approval).where(approval.c.id == approval_id, approval.c.plan_id == pid).with_for_update()
        ).first()
        if a is None:
            raise HTTPException(404, detail={"code": "NOT_FOUND"})
        if a.status != "pending":
            raise HTTPException(409, detail={"code": "APPROVAL_NOT_PENDING", "status": a.status})
        params = j.params or {}
        if params.get("origin") == "assistant":
            raise HTTPException(409, detail={"code": "PLAN_STALE"})
        grants = [a.token_id]
        from_mcp = a.kind == "apply" and params.get("origin") == "mcp"
        if from_mcp:
            grants.append(params.get("token_id"))
        current = (
            a.kind == "apply" and p.status == "draft" and j.status == "awaiting_approval" and _current_plan(c, p, j)
        ) or (
            a.kind == "undo"
            and p.status in ("applied", "partially_applied")
            and j.status == "completed"
            and _current_plan(c, p, j)
        )
        granted = _active_grants(c, *grants, lock=True)
        if current:
            _lock_actions(c, pid)
        if _aware(a.expires_at) <= st.clock.now():
            refuse = "APPROVAL_EXPIRED"
        elif not granted:
            refuse = "TOKEN_REVOKED"
        elif (
            not current
            or plan_hash(c, pid) != a.plan_hash
            or (from_mcp and (params.get("proposal_hash") != a.plan_hash or j.plan_id != pid))
        ):
            refuse = "PLAN_STALE"

        if refuse:
            status = "expired" if refuse == "APPROVAL_EXPIRED" else "stale"
            c.execute(update(approval).where(approval.c.id == a.id).values(status=status))
        else:
            accepted = decision == "approve"
            if accepted and a.kind == "apply":
                _approve_locked(st, c, p, j, ApproveIn(move_confirmed=move_confirmed, confirm_text=confirm_text))
            elif accepted:
                _undo_locked(st, c, p, j, approval_id=a.id)
            status = "approved" if accepted else "rejected"
            c.execute(update(approval).where(approval.c.id == a.id).values(status=status, decided_at=st.clock.now()))
            c.execute(
                insert(audit_log).values(
                    actor=actor,
                    action=f"approval.{a.kind}" if accepted else "approval.reject",
                    target=pid,
                    outcome="ok",
                    details={"approval_id": a.id, "client": a.client_name},
                )
            )
    # A stale or expired request must remain invalidated even though the caller sees a conflict.
    if refuse:
        if refuse == "PLAN_STALE":
            raise _stale()
        raise HTTPException(409, detail={"code": refuse})
    return {"status": status, **({"job_id": j.id} if status == "approved" else {})}


@router.post("/approvals/{approval_id}/decision")
def post_decision(approval_id: str, body: DecisionIn, req: Request) -> dict[str, Any]:
    ui_only(req)
    return decide(
        _st(req),
        approval_id,
        body.decision,
        move_confirmed=body.move_confirmed,
        confirm_text=body.confirm_text,
    )
