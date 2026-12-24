"""「連接 AI 助手」 (04 §3.10; 05 §3.2, §3.5, §3.8): tokens, MCP settings and the call log, for the app's UI only.

A new token gets ``photos:read`` unless the person ticks more; ``organize:apply`` is never issued to an MCP token
(CLAUDE.md §3). The token value is shown once; only its SHA-256 is stored.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request
from opagent_core.ids import uuid7
from opagent_core.path_template import sanitize_segment
from opagent_db.schema import mcp_call_log, mcp_token, workspace
from opagent_mcp.sanitize import plain
from opagent_mcp.scopes import ALL_SCOPES, DEFAULT_SCOPES, Settings
from pydantic import BaseModel, Field
from sqlalchemy import func, insert, select, update

from .approvals import ui_only
from .db import write_setting
from .mcp_server import hash_pat, new_pat, root_owners
from .state import DEFAULT_WS, AppState

router = APIRouter()
NEVER_ISSUED = {"organize:apply"}
MEDIA_POLICIES = ("none", "thumb_256", "thumb_512", "thumb_1024")


def _st(req: Request) -> AppState:
    return req.app.state.opa  # type: ignore[no-any-return]


def _local_ui(req: Request) -> AppState:
    ui_only(req)
    if (
        _st(req).multi_user
        or req.client is None
        or req.client.host not in ("127.0.0.1", "::1", "localhost", "testclient")
    ):
        raise HTTPException(403, detail={"code": "LOCAL_ONLY"})
    return _st(req)


def valid_grant(alias: str, path: str) -> bool:
    """ACL prefixes must already be canonical. Never rewrite one path into another or into the entire root."""
    parts = [alias, *(path.split("/") if path else [])]
    return all(part and sanitize_segment(part, limit=255) == part for part in parts)


class Folder(BaseModel):
    source: str
    path: str = ""


class TokenIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    client: str | None = Field(default=None, max_length=100)
    scopes: list[str] = Field(default_factory=lambda: list(DEFAULT_SCOPES))
    folders: list[Folder] = Field(default_factory=list)
    outputs: list[Folder] | None = None
    media_policy: str | None = None


def _token_view(r: Any) -> dict[str, Any]:
    return {
        "id": r.id,
        "number": r.seq,
        "name": r.name,
        "client": r.client,
        "prefix": r.prefix,
        "scopes": list(r.scopes or []),
        "folders": [Folder(**f).model_dump() for f in r.folder_scopes or []],
        "outputs": [Folder(**f).model_dump() for f in r.output_scopes] if r.output_scopes is not None else None,
        "media_policy": r.media_policy,
        "created_at": r.created_at.isoformat() if r.created_at else None,
        "last_used_at": r.last_used_at.isoformat() if r.last_used_at else None,
        "revoked": r.revoked_at is not None,
    }


@router.post("/mcp/tokens", status_code=201)
def create_token(body: TokenIn, req: Request) -> dict[str, Any]:
    ui_only(req)
    st = _st(req)
    scopes = set(body.scopes)
    if "videos:read" in scopes:
        _local_ui(req)
    unknown = scopes - set(ALL_SCOPES)
    if unknown:
        raise HTTPException(422, detail={"code": "SCOPE_UNKNOWN", "scopes": sorted(unknown)})
    if scopes & NEVER_ISSUED:
        raise HTTPException(422, detail={"code": "SCOPE_NEVER_ISSUED", "scopes": sorted(scopes & NEVER_ISSUED)})
    # Preserve photo defaults for existing requests. A video-only grant cannot implicitly read photos.
    if scopes != {"videos:read"} and "photos:read" not in scopes:
        scopes.add("photos:read")
    owner = None
    if st.multi_user:  # the control plane: a member can only hand out what their role allows (MU-RBAC-001)
        from .multiuser import _perms
        from .permissions import capped_scopes

        u = req.state.opa_user
        if set(capped_scopes(scopes, _perms(req))) != scopes:
            raise HTTPException(403, detail={"code": "FORBIDDEN_ROLE"})
        owner = u["id"]
    if body.outputs is not None and (not body.outputs or not body.folders or "organize:propose" not in scopes):
        raise HTTPException(422, detail={"code": "SCOPE_INVALID"})
    for f in [*body.folders, *(body.outputs or [])]:
        # These are ACL prefixes, not filesystem access. Do not turn '/' or a malformed path into a root grant.
        if not valid_grant(f.source, f.path):
            raise HTTPException(422, detail={"code": "PATH_INVALID"})
    if body.media_policy is not None and body.media_policy not in MEDIA_POLICIES:
        raise HTTPException(422, detail={"code": "MEDIA_POLICY_UNKNOWN"})
    pat = new_pat()
    tid = uuid7(st.clock)
    with st.engine.begin() as c:
        registered = root_owners(c) if body.folders else {}

        def bind(folder: Folder) -> dict[str, str]:
            owners = registered.get(folder.source, set())
            if len(owners) > 1:
                raise HTTPException(409, detail={"code": "MCP_ROOT_AMBIGUOUS"})
            return {**folder.model_dump(), "_worker": next(iter(owners), "")}

        seq = (c.execute(select(func.max(mcp_token.c.seq))).scalar() or 0) + 1
        c.execute(
            insert(mcp_token).values(
                id=tid,
                seq=seq,
                name=body.name,
                client=body.client,
                token_hash=hash_pat(pat),
                prefix=pat[:16],
                scopes=[s for s in ALL_SCOPES if s in scopes],
                folder_scopes=[bind(f) for f in body.folders],
                output_scopes=[bind(f) for f in body.outputs] if body.outputs else None,
                media_policy=body.media_policy,
                owner_user_id=owner,
                created_at=st.clock.now(),
            )
        )
        row = c.execute(select(mcp_token).where(mcp_token.c.id == tid)).one()
    return {**_token_view(row), "token": pat}


def _token_owner(req: Request) -> str | None:
    """Only desktop and workspace MCP managers may read or revoke other people's grants."""
    if not _st(req).multi_user:
        return None
    from .multiuser import _perms

    if "mcp:manage" in _perms(req):
        return None
    uid = (getattr(req.state, "opa_user", None) or {}).get("id")
    if not isinstance(uid, str) or not uid:
        raise HTTPException(403, detail={"code": "FORBIDDEN_ROLE"})
    return uid


@router.get("/mcp/tokens")
def list_tokens(req: Request) -> list[dict[str, Any]]:
    st = _st(req)
    owner = _token_owner(req)
    q = select(mcp_token).order_by(mcp_token.c.seq)
    if owner is not None:
        q = q.where(mcp_token.c.owner_user_id == owner)
    with st.engine.begin() as c:
        rows = c.execute(q).all()
        out = []
        for r in rows:
            v = _token_view(r)
            recent = c.execute(
                select(func.count(), func.coalesce(func.sum(mcp_call_log.c.media_count), 0)).where(
                    mcp_call_log.c.token_id == r.id
                )
            ).one()
            v["calls"], v["images_returned"] = int(recent[0]), int(recent[1])
            out.append(v)
    return out


@router.delete("/mcp/tokens/{token_id}")
def revoke_token(token_id: str, req: Request) -> dict[str, Any]:
    ui_only(req)
    st = _st(req)
    owner = _token_owner(req)
    mine = [mcp_token.c.owner_user_id == owner] if owner is not None else []
    with st.engine.begin() as c:
        n = c.execute(
            update(mcp_token)
            .where(mcp_token.c.id == token_id, mcp_token.c.revoked_at.is_(None), *mine)
            .values(revoked_at=st.clock.now())
        ).rowcount
    if not n:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    return {"revoked": True}


@router.get("/mcp/proposals")
def list_proposals(req: Request) -> list[dict[str, Any]]:
    """A read-only inbox. A pending decision always keeps its original approval ID and expiry."""
    from opagent_db.schema import approval, job, output_plan

    from .approvals import _view
    from .mcp_tools import plan_hash

    st = _local_ui(req)
    pending = (
        select(
            output_plan.c.id,
            output_plan.c.summary,
            job.c.created_at,
            job.c.params,
            mcp_token.c.name,
            mcp_token.c.seq,
            mcp_token.c.revoked_at,
        )
        .select_from(
            output_plan.join(job, job.c.id == output_plan.c.job_id).outerjoin(
                mcp_token, mcp_token.c.id == job.c.params["token_id"].astext
            )
        )
        .where(
            job.c.params["origin"].astext == "mcp",
            job.c.plan_id == output_plan.c.id,
            job.c.status == "awaiting_approval",
            output_plan.c.status == "draft",
        )
        .order_by(job.c.created_at.desc(), output_plan.c.id.desc())
        .limit(50)
    )
    out: list[dict[str, Any]] = []
    with st.engine.begin() as c:
        for row in c.execute(pending).all():
            params = row.params or {}
            dest = params.get("target") or {}
            a = c.execute(
                select(approval)
                .where(approval.c.plan_id == row.id, approval.c.kind == "apply")
                .order_by(approval.c.created_at.desc(), approval.c.id.desc())
                .limit(1)
            ).first()
            if row.revoked_at is not None or row.seq is None:
                state = "revoked"
            elif a:
                state = _view(c, st, a)["status"]
            else:
                state = "draft" if params.get("proposal_hash") == plan_hash(c, row.id) else "stale"
            out.append(
                {
                    "id": row.id,
                    "name": plain(row.name, 100),
                    "grant": row.seq,
                    "created_at": row.created_at.isoformat() if row.created_at else None,
                    "action": params.get("action"),
                    "target": plain(
                        " · ".join(params.get("trash_roots") or [])
                        or "/".join(s for s in (dest.get("root_alias"), dest.get("sub_path")) if s)
                    ),
                    "total": (row.summary or {}).get("total", 0),
                    "state": state,
                    "approval_id": a.id if a is not None else None,
                }
            )
    return out


@router.get("/mcp/calls")
def list_calls(req: Request, token_id: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
    st = _st(req)
    owner = _token_owner(req)
    q = select(mcp_call_log)
    if owner is not None:
        from opagent_db.schema import oauth_grant
        from sqlalchemy import ARRAY, Text, any_, cast

        # PATs live in this workspace; OAuth grants live in the control DB. Revoking either
        # stops future calls, but the grant still identifies whose historical calls these are.
        mine = select(mcp_token.c.id).where(mcp_token.c.owner_user_id == owner)
        grants = select(oauth_grant.c.id).where(oauth_grant.c.user_id == owner, oauth_grant.c.workspace_id == st.ws_id)
        with st.root.engine.begin() as control:
            oauth_ids = ["oauth:" + gid for gid in control.scalars(grants)]
        tid = mcp_call_log.c.token_id
        q = q.where(tid.in_(mine) | (tid == any_(cast(oauth_ids, ARRAY(Text)))))
    if token_id:
        q = q.where(mcp_call_log.c.token_id == token_id)
    q = q.order_by(mcp_call_log.c.id.desc()).limit(max(1, min(limit, 500)))
    with st.engine.begin() as c:
        rows = c.execute(q).all()
    return [
        {
            "at": r.at.isoformat() if r.at else None,
            "token_id": r.token_id,
            "client": r.client_name,
            "tool": r.tool,
            "method": r.method,
            "status": r.status,
            "error_code": r.error_code,
            "media_count": r.media_count,
            "latency_ms": r.latency_ms,
        }
        for r in rows
    ]


class SettingsIn(BaseModel):
    enabled: bool | None = None
    allow_apply_requests: bool | None = None
    faces_enabled: bool | None = None
    media_policy: str | None = None
    exif_free_text: bool | None = None
    auto_approve: dict[str, Any] | None = None


@router.get("/mcp/settings")
def get_settings(req: Request) -> dict[str, Any]:
    st = _st(req)
    with st.engine.begin() as c:
        s = (c.execute(select(workspace.c.settings).where(workspace.c.id == DEFAULT_WS)).scalar() or {}).get(
            "mcp"
        ) or {}
    d = Settings()
    return {k: s.get(k, getattr(d, k)) for k in Settings.__dataclass_fields__} | {"auto_approve": s.get("auto_approve")}


@router.put("/mcp/settings")
def put_settings(body: SettingsIn, req: Request) -> dict[str, Any]:
    from opagent_core.auto_approve import AutoApproveError, validate_auto_approve

    ui_only(req)
    st = _st(req)
    patch = body.model_dump(exclude_none=True)
    if "media_policy" in patch and patch["media_policy"] not in MEDIA_POLICIES:
        raise HTTPException(422, detail={"code": "MEDIA_POLICY_UNKNOWN"})
    if "auto_approve" in patch:
        try:
            patch["auto_approve"] = validate_auto_approve(patch["auto_approve"])
        except AutoApproveError as e:
            raise HTTPException(422, detail={"code": e.code, "actions": e.actions}) from None
    with st.engine.begin() as c:
        write_setting(c, DEFAULT_WS, "mcp", patch, merge=True)
    return get_settings(req)


class ConnectIn(BaseModel):
    scopes: list[str] = Field(default_factory=lambda: list(DEFAULT_SCOPES))
    folders: list[Folder] = Field(default_factory=list)
    outputs: list[Folder] | None = None


def _home(st: AppState) -> Any:
    import os
    from pathlib import Path

    return st.home or Path(os.environ.get("OPAGENT_HOME", Path.home() / ".opagent"))


def _local_client(client: str, req: Request) -> AppState:
    from . import mcp_clients

    _local_ui(req)
    if client not in mcp_clients.CLIENTS:
        raise HTTPException(404, detail={"code": "CLIENT_UNKNOWN"})
    return _st(req)


def _connection_profile(st: AppState, client: str, connection_id: str | None) -> str | None:
    from opagent_mcp.credstore import CLIENT_PROFILE

    # The UI supplies an opaque ID, never a profile name or path. Legacy clients can omit the ID.
    q = select(mcp_token.c.id).where(mcp_token.c.client == client, mcp_token.c.revoked_at.is_(None))
    if connection_id is not None:
        q = q.where(mcp_token.c.id == connection_id)
    with st.engine.begin() as c:
        tid = c.execute(q.order_by(mcp_token.c.seq.desc()).limit(1)).scalar()
    if not tid and connection_id is not None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    return CLIENT_PROFILE + str(tid) if tid else None


@router.post("/mcp/clients/{client}/connect", status_code=201)
def connect_client(client: str, body: ConnectIn, req: Request) -> dict[str, Any]:
    """Wizard step 1: a token for this client, stored in the OS keyring (never shown, never in a config file)."""
    from opagent_mcp import credstore

    from . import mcp_clients

    st = _local_client(client, req)
    grant = TokenIn(name=mcp_clients.CLIENT_NAMES[client], client=client, **body.model_dump())
    out = create_token(grant, req)
    try:
        cred = credstore.save(out.pop("token"), _home(st), profile=credstore.CLIENT_PROFILE + out["id"])
    except Exception:
        # Failure is recoverable by retrying the wizard. Never leave an unused live grant behind.
        revoke_token(out["id"], req)
        raise HTTPException(503, detail={"code": "MCP_STORAGE_UNAVAILABLE"}) from None
    out.pop("prefix", None)  # the wizard shows the grant number, never any part of the PAT
    return {**out, "credential": {"store": cred["store"], "warning": cred["warning"]}}


@router.get("/mcp/clients/{client}/proposal")
def client_proposal(client: str, req: Request, connection_id: str | None = None) -> dict[str, Any]:
    from . import mcp_clients

    st = _local_client(client, req)
    profile = _connection_profile(st, client, connection_id)
    try:
        p = mcp_clients.proposal(client, _home(st), profile)
    except (OSError, TypeError, ValueError, AttributeError):
        raise HTTPException(409, detail={"code": "MCP_CONFIG_UNAVAILABLE"}) from None
    p.pop("content")
    return p


@router.post("/mcp/clients/{client}/install")
def client_install(client: str, req: Request, connection_id: str | None = None) -> dict[str, Any]:
    """Wizard step 2, after the person has seen the change: write only the client's known config file, with a
    backup of the previous one (MCP-PAT-002)."""
    from . import mcp_clients

    st = _local_client(client, req)
    if client == "codex":
        raise HTTPException(409, detail={"code": "MCP_MANUAL_CONFIG"})
    profile = _connection_profile(st, client, connection_id)
    try:
        return mcp_clients.install(client, _home(st), profile)
    except (OSError, TypeError, ValueError, AttributeError):
        raise HTTPException(409, detail={"code": "MCP_CONFIG_UNAVAILABLE"}) from None
