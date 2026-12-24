"""``opagent mcp``: the stdio MCP server an AI client starts (05 §3.1, §3.10; MCP-TRN-001/002).

A thin relay: each JSON-RPC line from stdin is POSTed to the running app's ``/mcp/v1/rpc`` with the local PAT,
and the answer is written back as one line. It opens no database connection, reads no photo and never talks to
the worker; everything is decided by the API. The app's port can change between launches, so the address is
read from ``<data dir>/run/api.json`` again whenever a request cannot connect.

Local options can only narrow what the token allows: ``--readonly`` hides every tool that is not read-only.
"""

from __future__ import annotations

import io
import json
import os
import sys
from pathlib import Path
from typing import IO, Any

import httpx

READONLY_OK = None  # filled from tools/list annotations


def _server(home: Path, explicit: str | None, local_only: bool = False) -> str | None:
    if explicit and not local_only:
        return explicit.rstrip("/")
    env = None if local_only else os.environ.get("OPAGENT_SERVER")
    if env:
        return env.rstrip("/")
    run = home / "run" / "api.json"
    try:
        info = json.loads(run.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return f"http://127.0.0.1:{int(info['port'])}"


def _err(rid: Any, code: int, msg: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": msg}}


class Relay:
    def __init__(
        self,
        home: Path,
        token: str | None,
        server: str | None = None,
        readonly: bool = False,
        *,
        local_only: bool = False,
    ) -> None:
        self.local_only = local_only
        self.home, self.token, self.explicit, self.readonly = home, token, server, readonly
        self.client_info: dict[str, Any] | None = None
        self.readonly_tools: set[str] = set()
        self.protocol: str | None = None  # agreed at initialize; this process is the session (MCP-TRN-015)
        self.http = httpx.Client(timeout=120, trust_env=not local_only)

    def _post(self, msg: dict[str, Any]) -> httpx.Response | None:
        headers = {"Authorization": f"Bearer {self.token}", "X-OPA-Transport": "stdio"}
        if self.protocol:
            headers["MCP-Protocol-Version"] = self.protocol
        # handle() forwards clientInfo in UTF-8 JSON. A second copy in an HTTP header would
        # break clients with non-ASCII names and interpret their text as header syntax.
        for _attempt in range(2):  # a restarted app has a new port: look it up again once
            base = _server(self.home, self.explicit, self.local_only)
            if base is None:
                return None
            try:
                return self.http.post(f"{base}/mcp/v1/rpc", json=msg, headers=headers)
            except httpx.TransportError:
                continue
        return None

    def handle(self, msg: dict[str, Any]) -> dict[str, Any] | None:
        rid = msg.get("id")
        if not self.token:
            return _err(
                rid, -32001, "沒有 OpenPhotoAgent 存取權杖：請在 app 的「連接 AI 助手」建立，或執行 opagent login"
            )
        method = msg.get("method")
        params = dict(msg.get("params") or {})
        if method == "initialize":
            self.client_info = params.get("clientInfo") or None
        if self.client_info:
            meta = dict(params.get("_meta") or {})
            meta.setdefault("io.modelcontextprotocol/clientInfo", self.client_info)
            params["_meta"] = meta
            msg = {**msg, "params": params}
        if self.readonly and method == "tools/call" and params.get("name") not in self.readonly_tools:
            self.handle({"jsonrpc": "2.0", "id": "_ro", "method": "tools/list"})
            if params.get("name") not in self.readonly_tools:
                return _err(rid, -32601, f"tool not found: {params.get('name')}")
        r = self._post(msg)
        if r is None:
            return None if "id" not in msg else _err(rid, -32002, "OpenPhotoAgent 沒有在執行：請先開啟 app")
        if r.status_code == 401:
            return _err(rid, -32001, "存取權杖無效或已撤銷：請在 app 的「連接 AI 助手」重新建立")
        if r.status_code == 202 or "id" not in msg:
            return None
        # One failed request must not end the session: whatever is not a JSON-RPC answer becomes an error for this
        # id, and the next line is read as usual (MCP-TRN-014). The body is not passed on.
        try:
            out = r.json() if r.status_code < 500 else None
        except ValueError:
            out = None
        if not isinstance(out, dict) or not ("result" in out or "error" in out):
            said = out.get("message") if isinstance(out, dict) else None  # e.g. 403: MCP is switched off in the app
            why = str(said)[:200] if isinstance(said, str) and r.status_code < 500 else "這次呼叫沒有完成，可以再試一次"
            return _err(rid, -32603, f"OpenPhotoAgent 回應錯誤（HTTP {r.status_code}）：{why}")
        if method == "initialize" and isinstance(out.get("result"), dict):
            agreed = out["result"].get("protocolVersion")
            self.protocol = agreed if isinstance(agreed, str) else None
        if method == "tools/list" and "result" in out:
            tools = out["result"].get("tools") or []
            self.readonly_tools = {t["name"] for t in tools if (t.get("annotations") or {}).get("readOnlyHint")}
            if self.readonly:
                out["result"]["tools"] = [t for t in tools if t["name"] in self.readonly_tools]
        return dict(out)


def utf8_stdio() -> None:
    """JSON-RPC over stdio is UTF-8 whatever the console's code page: cp1252 could not print a Chinese caption."""
    for stream in (sys.stdin, sys.stdout):
        if isinstance(stream, io.TextIOWrapper):  # a test can swap in a StringIO
            stream.reconfigure(encoding="utf-8", newline="\n")


def serve(relay: Relay, stdin: IO[str] = sys.stdin, stdout: IO[str] = sys.stdout) -> None:
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            stdout.write(json.dumps(_err(None, -32700, "parse error")) + "\n")
            stdout.flush()
            continue
        out = relay.handle(msg) if isinstance(msg, dict) else _err(None, -32600, "invalid request")
        if out is not None:
            stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
            stdout.flush()
