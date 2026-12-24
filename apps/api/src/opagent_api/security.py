"""Desktop API protection (08 §1.3; DESK-011/013/016).

With a launch token from the shell (it arrives on stdin, never in the environment or argv):
* every ``/api/v1`` and ``/worker-api`` request needs ``Authorization: Bearer <token>`` — or, for the browser opened
  from the tray, the HttpOnly session cookie obtained with a one-time handoff code;
* ``Host`` must name the loopback interface and ``Origin`` (when present) must be the app's own — this defeats DNS
  rebinding, where an attacker's hostname resolves to 127.0.0.1.

Without one (``opagent api``, ``opagent dev``, the Docker all-in-one) there is no credential, but the CLI still asks
for the Host/Origin check by passing ``allowed_hosts`` (ADR-0082). A LAN password enforces login either way.
"""

from __future__ import annotations

import hmac
import secrets
from datetime import timedelta
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from pydantic import BaseModel
from starlette.types import ASGIApp, Message, Receive, Scope, Send

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "[::1]", "::1"}
APP_ORIGINS = {"tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"}
HANDOFF_TTL = timedelta(seconds=30)
COOKIE = "opagent_session"
PROTECTED = ("/api/v1", "/worker-api")
LOGIN_PATH = "/api/v1/auth/login"
LOGIN_MAX_FAILURES = 5
LOGIN_WINDOW = timedelta(minutes=1)
router = APIRouter()


def hash_password(password: str) -> str:
    from argon2 import PasswordHasher

    return PasswordHasher().hash(password)


def parse_allowed_hosts(value: str | None) -> tuple[str, ...]:
    """``OPAGENT_ALLOWED_HOSTS``: comma-separated host names a reverse proxy answers on. Names only — a port or a
    scheme is dropped, and there is no wildcard (that would switch the check off)."""
    out: list[str] = []
    for raw in (value or "").split(","):
        item = raw.strip().lower()
        if "://" in item:
            item = urlsplit(item).hostname or ""
        elif not item.startswith("["):
            item = item.rsplit(":", 1)[0] if item.count(":") == 1 else item
        if item and "*" not in item and item not in out:
            out.append(item)
    return tuple(out)


def approval_trust(st: Any) -> str:
    """What stands between a local program and a file-change decision (ADR-0082)."""
    if st.multi_user or st.lan_password_hash is not None:
        return "login"
    return "launch-token" if st.launch_token else "local-processes"


PAT_PREFIX = "opagent_pat_"


def bearer(authorization: str) -> str | None:
    """The credential of a ``Bearer`` header, or ``None``. The scheme is case-insensitive and any white space may
    stand between the two (RFC 9110 §11.4); every reader of the header goes through here (MCP-PAT-012)."""
    parts = authorization.split()
    return parts[1] if len(parts) == 2 and parts[0].casefold() == "bearer" else None


def carries_pat(authorization: str) -> bool:
    """A personal access token anywhere in the header, whatever scheme or spacing it is written with."""
    return PAT_PREFIX in authorization.casefold()


def is_launch_bearer(st: Any, authorization: str) -> bool:
    token = getattr(st, "launch_token", None)  # some callers hand in a partial state
    cred = bearer(authorization)
    if not token or cred is None:
        return False
    return hmac.compare_digest(cred.encode(), str(token).encode())


def _host_ok(host: str, extra: frozenset[str] = frozenset()) -> bool:
    name = host.rsplit(":", 1)[0] if not host.startswith("[") else host.split("]")[0] + "]"
    return name.lower() in LOOPBACK_HOSTS or name.lower() in extra


def _origin_ok(origin: str, host: str = "", lan: bool = False, extra: frozenset[str] = frozenset()) -> bool:
    if origin in APP_ORIGINS:
        return True
    u = urlsplit(origin)
    if u.scheme not in ("http", "https"):
        return False
    if (u.hostname or "") in LOOPBACK_HOSTS or (u.hostname or "").lower() in extra:
        return True
    return lan and bool(host) and u.netloc.lower() == host.lower()  # LAN mode: same-origin pages only


def browser_request_ok(st: Any, headers: Any) -> bool:
    """For routes only a person in the app may call (``ui_only``). A browser says where a request comes from; a page
    on another site is refused whatever else it sends. The launch token is exempt: only the app window has it, and
    that window is cross-origin by design (``http://tauri.localhost`` → 127.0.0.1)."""
    if is_launch_bearer(st, headers.get("authorization", "")):
        return True
    if headers.get("sec-fetch-site", "none").lower() not in ("same-origin", "none"):
        return False
    origin = headers.get("origin")
    if origin is None or getattr(st, "multi_user", False):  # the control plane has a proxy and its own CSRF token
        return True
    lan = getattr(st, "lan_password_hash", None) is not None
    return _origin_ok(origin, headers.get("host", ""), lan, getattr(st, "allowed_hosts", None) or frozenset())


class PatGuard:
    """A PAT is an AI client's credential and never the person's: no state-changing ``/api/v1`` request may carry one,
    in any run mode and next to any session (invariant 5, MCP-PAT-012). MCP has its own endpoints. One place, by
    method, so that a new route a person presses is covered without anyone remembering it."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] == "http"
            and scope.get("method") not in ("GET", "HEAD", "OPTIONS")
            and str(scope.get("path", "")).startswith("/api/")
            and any(k.lower() == b"authorization" and carries_pat(v.decode("latin-1")) for k, v in scope["headers"])
        ):
            return await _deny(scope, receive, send, 403, "UI_SESSION_REQUIRED")
        return await self.app(scope, receive, send)


class DesktopGuard:
    """Host and Origin are checked in every single-user mode the CLI starts (ADR-0082); credentials are asked for
    when there is one to ask for: the launch token, or the LAN password."""

    def __init__(self, app: ASGIApp, state: Any) -> None:
        self.app, self.state = app, state

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        st = self.state
        lan = st.lan_password_hash is not None
        guarded = bool(st.launch_token) or lan  # a LAN bind asks for a login even with no shell behind it
        checked = guarded or (st.allowed_hosts is not None and not st.multi_user)
        if scope["type"] not in ("http", "websocket") or not checked:
            return await self.app(scope, receive, send)
        headers = {k.decode().lower(): v.decode() for k, v in scope.get("headers", [])}
        extra = st.allowed_hosts or frozenset()
        host = headers.get("host", "")
        if not (lan or _host_ok(host, extra)) or (
            "origin" in headers and not _origin_ok(headers["origin"], host, lan, extra)
        ):
            return await _deny(scope, receive, send, 403, "HOST_NOT_ALLOWED")
        if not guarded:
            return await self.app(scope, receive, send)
        origin = headers.get("origin", "")
        if origin in APP_ORIGINS:  # the window is the one cross-origin caller: http://tauri.localhost -> 127.0.0.1
            if scope["type"] == "http" and scope["method"] == "OPTIONS" and "access-control-request-method" in headers:
                return await _preflight(origin, headers, scope, receive, send)
            send = _with_cors(send, origin)
        path = scope.get("path", "")
        if lan and path == LOGIN_PATH:
            return await self.app(scope, receive, send)  # the one unauthenticated call in LAN mode
        if path.startswith(PROTECTED) and not (self._authorized(headers, path) or self._watching(scope, path)):
            return await _deny(scope, receive, send, 401, "AUTH_REQUIRED")
        return await self.app(scope, receive, send)

    def _watching(self, scope: Scope, path: str) -> bool:
        """A ``<video>`` cannot send the launch token. The page that has it was given this address (ADR-0089)."""
        from .video_play import ticket_ok

        return scope.get("method") in ("GET", "HEAD") and ticket_ok(self.state, path)

    def _authorized(self, headers: dict[str, str], path: str) -> bool:
        if is_launch_bearer(self.state, headers.get("authorization", "")):
            return True
        if path.startswith("/api/v1"):  # browser sessions never reach the worker channel
            for part in headers.get("cookie", "").split(";"):
                k, _, v = part.strip().partition("=")
                if k == COOKIE and v in self.state.sessions:
                    return True
        return False


def _with_cors(send: Send, origin: str) -> Send:
    """No credentials: the window authenticates with the launch token, which a page on another origin does not have."""

    async def wrapped(message: Message) -> None:
        if message["type"] == "http.response.start":
            extra = [(b"access-control-allow-origin", origin.encode()), (b"vary", b"Origin")]
            message = {**message, "headers": [*message.get("headers", []), *extra]}
        await send(message)

    return wrapped


async def _preflight(origin: str, headers: dict[str, str], scope: Scope, receive: Receive, send: Send) -> None:
    allow = {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": headers.get("access-control-request-headers", ""),
        "Access-Control-Max-Age": "600",
        "Vary": "Origin",
    }
    await Response(status_code=204, headers=allow)(scope, receive, send)


async def _deny(scope: Scope, receive: Receive, send: Send, status: int, code: str) -> None:
    body = {"type": "about:blank", "title": code, "status": status, "code": code}
    await JSONResponse(body, status_code=status, media_type="application/problem+json")(scope, receive, send)


@router.post("/api/v1/auth/handoff")
def new_handoff(req: Request) -> dict[str, Any]:
    """Tray "open in browser": a one-time code valid for 30 s (the shell asks with its launch token)."""
    st = req.app.state.opa
    if not is_launch_bearer(st, req.headers.get("authorization", "")):
        raise HTTPException(401, detail={"code": "AUTH_REQUIRED"})  # a browser session cannot mint new codes
    code = secrets.token_urlsafe(24)
    st.handoffs[code] = st.clock.now() + HANDOFF_TTL
    return {"code": code, "expires_in_s": int(HANDOFF_TTL.total_seconds())}


class LoginIn(BaseModel):
    password: str
    email: str | None = None  # the control plane (multi-user); desktop LAN mode has one password


@router.post(LOGIN_PATH)
def login(body: LoginIn, req: Request) -> JSONResponse:
    """LAN mode only (08 §1.3): password login → HttpOnly session cookie. 5 failures a minute per client → 429."""
    st = req.app.state.opa
    if st.multi_user:
        from .multiuser import password_login

        return _limited(st, req, lambda: password_login(st, body.email or "", body.password))
    if st.lan_password_hash is None:
        raise HTTPException(404, detail={"code": "NOT_FOUND"})
    return _limited(st, req, lambda: _lan_login(st, body.password))


def _lan_login(st: Any, password: str) -> JSONResponse:
    from argon2 import PasswordHasher
    from argon2.exceptions import InvalidHashError, VerificationError

    try:
        PasswordHasher().verify(st.lan_password_hash, password)
    except (VerificationError, InvalidHashError):
        raise HTTPException(401, detail={"code": "LOGIN_FAILED"}) from None
    sid = secrets.token_urlsafe(32)
    st.sessions.add(sid)
    r = JSONResponse({"ok": True})
    r.set_cookie(COOKIE, sid, httponly=True, samesite="strict", path="/")
    return r


def _limited(st: Any, req: Request, attempt: Any) -> JSONResponse:
    """5 failed logins a minute per client → 429, for the LAN password and control-plane accounts alike."""
    who = req.client.host if req.client else "?"
    now = st.clock.now()
    recent = [t for t in st.login_failures.get(who, []) if now - t < LOGIN_WINDOW]
    st.login_failures[who] = recent
    if len(recent) >= LOGIN_MAX_FAILURES:
        raise HTTPException(429, detail={"code": "LOGIN_RATE_LIMITED"})
    try:
        r = attempt()
    except HTTPException:
        recent.append(now)
        raise
    st.login_failures.pop(who, None)
    return r  # type: ignore[no-any-return]


@router.get("/auth/handoff")
def use_handoff(code: str, req: Request) -> RedirectResponse:
    st = req.app.state.opa
    exp = st.handoffs.pop(code, None)
    if exp is None or st.clock.now() > exp:
        raise HTTPException(401, detail={"code": "HANDOFF_INVALID"})
    sid = secrets.token_urlsafe(32)
    st.sessions.add(sid)
    r = RedirectResponse("/", status_code=303)
    r.set_cookie(COOKIE, sid, httponly=True, samesite="strict", path="/")
    return r
