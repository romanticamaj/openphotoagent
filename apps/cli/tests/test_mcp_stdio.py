"""``opagent mcp`` and the local token (09b §3.7 MCP-TRN, MCP-PAT)."""

import io
import json
import os
import socket
import subprocess
import sys
import threading
from pathlib import Path

import pytest
import uvicorn
from opagent_api.app import create_app
from opagent_testing.mcp_harness import M
from opagent_testing.perms import assert_owner_only


def _free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Live:
    """The API on a real port, like the desktop sidecar, with ``run/api.json`` written for ``opagent mcp``."""

    def __init__(self, dsn, home: Path):
        self.dsn, self.home = dsn, home
        self.server = None

    def start(self):
        self.port = _free_port()
        cfg = uvicorn.Config(create_app(dsn=self.dsn), host="127.0.0.1", port=self.port, log_level="error")
        self.server = uvicorn.Server(cfg)
        self.thread = threading.Thread(target=self.server.run, daemon=True)
        self.thread.start()
        while not self.server.started:
            self.thread.join(0.02)
        (self.home / "run").mkdir(parents=True, exist_ok=True)
        (self.home / "run" / "api.json").write_text(
            json.dumps({"port": self.port, "pid": os.getpid()}), encoding="utf-8"
        )

    def stop(self):
        self.server.should_exit = True
        self.thread.join(10)


@pytest.fixture
def live(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path)
    m.add("2025/a.jpg", caption="貓", tags=("animal.cat",))
    m.index()
    pat = m.token()
    lv = Live(embedded_pg.dsn, tmp_path / "home")
    lv.start()
    yield lv, pat
    lv.stop()
    m.eng.dispose()


def _session(home, pat, lines, *extra):
    env = {**os.environ, "OPAGENT_HOME": str(home), "OPAGENT_TOKEN": pat}
    env.pop("OPAGENT_SERVER", None)
    p = subprocess.run(
        [sys.executable, "-m", "opagent_cli", "mcp", *extra],
        input="".join(json.dumps(x) + "\n" for x in lines),
        capture_output=True,
        encoding="utf-8",
        env=env,
        timeout=60,
    )
    assert p.returncode == 0, p.stderr
    return [json.loads(x) for x in p.stdout.splitlines() if x.strip()]


INIT = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {"protocolVersion": "2025-11-25", "clientInfo": {"name": "Claude Desktop", "version": "1"}},
}
LIST = {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}


@pytest.mark.integration
@pytest.mark.tc("MCP-TRN-009")
def test_codex_real_stdio_reads_its_own_scoped_profile_only(live, monkeypatch):
    import tomllib

    from opagent_api import mcp_clients
    from opagent_mcp import credstore

    lv, _ = live
    monkeypatch.setattr(credstore, "_keyring", lambda: None)
    monkeypatch.setattr(mcp_clients.shutil, "which", lambda _: None)
    monkeypatch.delenv("OPAGENT_CLI_PATH", raising=False)
    monkeypatch.setenv("OPAGENT_CLIENT_CONFIG_HOME", str(lv.home / "clients"))
    agent = create_app(dsn=lv.dsn, home=lv.home)
    from fastapi.testclient import TestClient

    test = TestClient(agent, base_url="http://127.0.0.1:8080")
    ui = {"X-OPA-UI": "1"}
    token = test.post("/api/v1/mcp/clients/codex/connect", headers=ui, json={"scopes": ["videos:read"]})
    assert token.status_code == 201
    tid = token.json()["id"]
    p = test.get("/api/v1/mcp/clients/codex/proposal", headers=ui, params={"connection_id": tid})
    entry = tomllib.loads(p.json()["snippet"])["mcp_servers"]["openphotoagent"]
    env = {
        **os.environ,
        "OPAGENT_TOKEN": "unrelated-test-token",
        "OPAGENT_SERVER": "http://127.0.0.1:1",
        "PYTHON_KEYRING_BACKEND": "keyring.backends.fail.Keyring",
    }
    call = {
        "jsonrpc": "2.0",
        "method": "tools/call",
        "params": {"name": "search_videos", "arguments": {"query": "海邊"}},
        "id": 3,
    }

    def invoke(messages):
        proc = subprocess.run(
            [entry["command"], *entry["args"]],
            env=env,
            cwd=lv.home,
            input="".join(json.dumps(msg) + "\n" for msg in messages),
            capture_output=True,
            encoding="utf-8",
            timeout=60,
        )
        assert proc.returncode == 0, proc.stderr
        assert "opagent_pat_" not in proc.stdout + proc.stderr
        return [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]

    init, tools, results = invoke([INIT, LIST, call])
    assert init["result"]["serverInfo"]["name"] == "openphotoagent"
    assert [t["name"] for t in tools["result"]["tools"]] == ["search_videos"]
    assert results["result"]["structuredContent"]["total"] == 0
    assert test.delete("/api/v1/mcp/tokens/" + tid, headers=ui).status_code == 200
    assert invoke([LIST])[0]["error"]["code"] == -32001
    agent.state.opa.engine.dispose()


@pytest.mark.integration
@pytest.mark.tc("MCP-TRN-001")
def test_trn_001_finds_the_new_port_after_a_restart(live):
    lv, pat = live
    first = _session(lv.home, pat, [INIT, LIST])
    assert first[1]["result"]["tools"]
    lv.stop()
    lv.start()  # the app comes back on another port; the client config is unchanged
    again = _session(lv.home, pat, [INIT, LIST])
    assert again[1]["result"]["tools"] == first[1]["result"]["tools"]


@pytest.mark.security
@pytest.mark.tc("MCP-TRN-002")
def test_trn_002_stdio_is_a_thin_client():
    code = (  # run the real entry point (empty stdin ends the session), then look at what got imported
        "import io, sys; sys.stdin = io.StringIO('');"
        "from opagent_cli.main import main; main(['mcp', '--home', '/nonexistent']);"
        "bad=[m for m in sys.modules if m.split('.')[0] in "
        "('sqlalchemy','psycopg','opagent_db','opagent_worker','opagent_fs','opagent_inference','PIL','opagent_api')];"
        "print(','.join(bad))"
    )
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, encoding="utf-8", timeout=60)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == ""


@pytest.mark.contract
@pytest.mark.tc("MCP-TRN-003", "MCP-TRN-004")
def test_trn_003_004_both_protocol_versions_and_stable_lists(live):
    lv, pat = live
    for v in ("2026-07-28", "2025-11-25"):
        init = {**INIT, "params": {**INIT["params"], "protocolVersion": v}}
        disc = {"jsonrpc": "2.0", "id": 3, "method": "server/discover", "params": {"protocolVersion": v}}
        call = {
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {"name": "list_tags", "arguments": {}, "protocolVersion": v},
        }
        out = _session(lv.home, pat, [init, LIST, disc, call, LIST])
        assert out[0]["result"]["protocolVersion"] == v
        assert v in out[2]["result"]["supportedVersions"]
        assert out[3]["result"]["isError"] is False
        assert json.dumps(out[1]["result"]).encode() == json.dumps(out[4]["result"]).encode()


@pytest.mark.contract
@pytest.mark.tc("MCP-TRN-005")
def test_trn_005_errors_carry_codes_and_labels_not_fix_ids(embedded_pg, tmp_path, monkeypatch):
    import opagent_api.mcp_tools as t

    m = M(embedded_pg.dsn, tmp_path)
    pat = m.token()

    def boom(ctx, args):
        raise t.ToolError("SEARCH_INDEX_INCOMPLETE", "索引尚未完成")

    monkeypatch.setattr(t, "search_photos", boom)
    res = m.call(pat, "search_photos", {"query": "貓"})["result"]
    sc = res["structuredContent"]
    assert res["isError"] and sc["code"] == "SEARCH_INDEX_INCOMPLETE"
    assert sc["fixes"] and all(set(f) == {"label"} for f in sc["fixes"])
    assert "fix_id" not in json.dumps(res) and "SEARCH_INDEX_INCOMPLETE." not in json.dumps(res)
    m.eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("MCP-TRN-001")
def test_readonly_flag_hides_write_tools(live):
    from fastapi.testclient import TestClient

    lv, _ = live
    c = TestClient(create_app(dsn=lv.dsn), base_url="http://127.0.0.1:8080")
    pat = c.post(
        "/api/v1/mcp/tokens", json={"name": "rw", "scopes": ["photos:read", "labels:write"]}, headers={"X-OPA-UI": "1"}
    ).json()["token"]
    out = _session(lv.home, pat, [INIT, LIST], "--readonly")
    names = {t["name"] for t in out[1]["result"]["tools"]}
    assert "update_labels" not in names and "search_photos" in names
    call = {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "update_labels", "arguments": {}}}
    assert _session(lv.home, pat, [INIT, call], "--readonly")[1]["error"]["code"] == -32601


@pytest.mark.security
@pytest.mark.tc("MCP-PAT-001")
def test_pat_001_keyring_first_file_fallback(tmp_path, monkeypatch):
    import keyring
    from keyring.backend import KeyringBackend
    from opagent_mcp import credstore

    class Mem(KeyringBackend):
        priority = 1
        store: dict = {}

        def set_password(self, s, u, p):
            self.store[(s, u)] = p

        def get_password(self, s, u):
            return self.store.get((s, u))

        def delete_password(self, s, u):
            self.store.pop((s, u), None)

    monkeypatch.delenv("OPAGENT_TOKEN", raising=False)
    prev = keyring.get_keyring()
    try:
        keyring.set_keyring(Mem())
        r = credstore.save("opagent_pat_secret", tmp_path)
        assert r["store"] == "keyring" and credstore.load(tmp_path) == "opagent_pat_secret"
        assert not list(tmp_path.rglob("*mcp-pat*"))
        from keyring.backends.fail import Keyring as Fail

        keyring.set_keyring(Fail())
        r = credstore.save("opagent_pat_other", tmp_path)
        assert r == {"store": "file", "warning": "KEYRING_UNAVAILABLE", "path": r["path"]}
        assert_owner_only(r["path"], 0o600)
        assert credstore.load(tmp_path) == "opagent_pat_other"
    finally:
        keyring.set_keyring(prev)


@pytest.mark.unit
@pytest.mark.tc("MCP-PAT-003")
def test_pat_003_client_config_uses_an_absolute_path(tmp_path, monkeypatch):
    from opagent_api import mcp_clients

    exe = tmp_path / "Program Files" / "OpenPhotoAgent" / "bin" / "opagent"
    monkeypatch.setenv("OPAGENT_CLI_PATH", str(exe))
    monkeypatch.setenv("OPAGENT_CLIENT_CONFIG_HOME", str(tmp_path / "home"))
    for client in mcp_clients.CLIENTS:
        p = mcp_clients.proposal(client)
        assert Path(p["after"]["command"]).is_absolute() and p["after"]["command"] == str(exe)
        assert p["after"]["args"] == ["mcp"] and "token" not in json.dumps(p["content"]).lower()


@pytest.mark.unit
@pytest.mark.tc("MCP-TRN-003")
def test_stdin_loop_handles_garbage():
    from opagent_cli.mcp_stdio import Relay, serve

    out = io.StringIO()
    serve(Relay(Path("/nonexistent"), "opagent_pat_x", server="http://127.0.0.1:9"), io.StringIO("not json\n"), out)
    assert json.loads(out.getvalue())["error"]["code"] == -32700


@pytest.mark.unit
@pytest.mark.tc("MCP-TRN-008")
def test_trn_008_stdio_is_utf8_whatever_the_code_page():
    """回歸: on Windows stdout defaulted to cp1252 and the first Chinese caption killed `opagent mcp`."""
    code = "from opagent_cli.mcp_stdio import utf8_stdio; utf8_stdio(); print('貓')"
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONUTF8", "PYTHONIOENCODING")}
    r = subprocess.run(
        [sys.executable, "-X", "utf8=0", "-c", code], capture_output=True, env={**env, "PYTHONIOENCODING": "cp1252"}
    )
    assert r.returncode == 0, r.stderr
    assert r.stdout == "貓\n".encode()


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-TRN-010")
def test_localized_mcp_client_can_go_from_video_search_to_a_scoped_photo_draft(embedded_pg, tmp_path, monkeypatch):
    """Launch the exact generated command. No real client config, credentials or files are involved."""
    import tomllib

    from opagent_api import mcp_clients
    from opagent_mcp import credstore

    home = tmp_path / "示範"
    monkeypatch.setenv("OPAGENT_CLIENT_CONFIG_HOME", str(tmp_path / "clients"))
    monkeypatch.delenv("OPAGENT_CLI_PATH", raising=False)
    monkeypatch.setattr(credstore, "_keyring", lambda: None)
    monkeypatch.setattr(mcp_clients.shutil, "which", lambda _: None)
    m = M(embedded_pg.dsn, tmp_path)
    m.client.app.state.opa.home = home
    lv = Live(embedded_pg.dsn, home)
    lv.start()
    try:
        included = m.add("春遊/sea.jpg", caption="海邊")
        excluded = m.add("夏天/sea.jpg", caption="海邊")
        m.index()
        for vid, rel in (("v1", "春遊/海邊.mp4"), ("v2", "夏天/海邊旅行.mp4")):
            m.sql(
                "insert into video(id,source_id,rel_path,name,size_bytes,modified_at,frames_ms,generation)"
                " values(:v,:s,:p,:n,1000,'2025-04-19T10:15:00Z',ARRAY[]::integer[],'demo')",
                v=vid,
                s=m.src,
                p=rel,
                n=rel.split("/")[-1],
            )
        api = "/api/v1/mcp"
        target = {"source": "sorted", "path": "旅行"}
        request = {
            "scopes": ["photos:read", "videos:read", "organize:propose"],
            "folders": [{"source": "photos", "path": "春遊"}],
            "outputs": [target],
        }
        grant = m.client.post(api + "/clients/codex/connect", json=request, headers=m.ui)
        assert grant.status_code == 201
        tid = grant.json()["id"]
        cfg = m.client.get(api + "/clients/codex/proposal", params={"connection_id": tid}, headers=m.ui).json()
        entry = tomllib.loads(cfg["snippet"])["mcp_servers"]["openphotoagent"]
        command = [entry["command"], *entry["args"]]

        def call(rid, name, **args):
            params = {"name": name, "arguments": args}
            return {"jsonrpc": "2.0", "id": rid, "method": "tools/call", "params": params}

        def invoke(*messages, readonly=False):
            client = {"name": "相簿小助手", "version": "1.0"}
            init = {**INIT, "params": {**INIT["params"], "clientInfo": client}}
            result = subprocess.run(
                command + (["--readonly"] if readonly else []),
                input="".join(json.dumps(m) + "\n" for m in (init, LIST, *messages)),
                cwd=home,
                capture_output=True,
                encoding="utf-8",
                timeout=60,
                env={**os.environ, "PYTHON_KEYRING_BACKEND": "keyring.backends.fail.Keyring"},
            )
            assert result.returncode == 0, result.stderr
            assert "opagent_pat_" not in result.stdout + result.stderr
            return [json.loads(line) for line in result.stdout.splitlines() if line]

        query = call(3, "search_videos", query="海邊", visual=False)
        search = call(4, "search_photos", query="海邊", parse_query=False)
        _, methods, videos, photos = invoke(query, search)
        names = {tool["name"] for tool in methods["result"]["tools"]}
        assert "propose_organize" in names and "apply_organize" not in names
        assert [v["id"] for v in videos["result"]["structuredContent"]["videos"]] == ["v1"]
        ids = [p["id"] for p in photos["result"]["structuredContent"]["results"]]
        assert ids == [included] and excluded not in ids
        draft = call(
            5, "propose_organize", action="copy", scope={"photo_ids": ids}, target=target, path_template="{stem}{ext}"
        )
        assert invoke(draft, readonly=True)[-1]["error"]["code"] == -32601
        assert m.sql("select count(*) from output_plan").scalar() == 0
        plan = invoke(draft)[-1]["result"]["structuredContent"]
        assert plan["approval_required"] is True
        check = call(6, "get_organize_plan", plan_id=plan["plan_id"])
        [action] = invoke(check)[-1]["result"]["structuredContent"]["actions"]
        assert action["to"]["path"]["text"] == "旅行/sea.jpg"
        [item] = m.client.get(api + "/proposals", headers=m.ui).json()
        assert item["id"] == plan["plan_id"] and item["state"] == "draft"
        assert m.sql("select count(*) from approval").scalar() == 0
        assert m.client.delete(api + "/tokens/" + tid, headers=m.ui).status_code == 200
        assert invoke(query)[-1]["error"]["code"] == -32001
    finally:
        lv.stop()
        m.client.close()
        m.eng.dispose()
        m.client.app.state.opa.engine.dispose()


def _relay_with(handler):
    import httpx
    from opagent_cli.mcp_stdio import Relay

    relay = Relay(Path("/nonexistent"), "opagent_pat_x", server="http://127.0.0.1:9")
    relay.http = httpx.Client(transport=httpx.MockTransport(handler))
    return relay


@pytest.mark.unit
@pytest.mark.tc("MCP-TRN-014")
def test_trn_014_a_server_failure_is_an_error_for_that_request_only():
    import httpx
    from opagent_cli.mcp_stdio import serve

    def handler(request):
        rid = json.loads(request.content)["id"]
        if rid == 1:
            return httpx.Response(500, text="Internal Server Error")
        if rid == 2:
            return httpx.Response(200, text="<html>not json</html>")
        if rid == 3:
            return httpx.Response(503, json={"code": "STARTING"})
        if rid == 4:
            return httpx.Response(200, json=["not", "an", "object"])
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": rid, "result": {}})

    lines = "".join(json.dumps({"jsonrpc": "2.0", "id": i, "method": "ping"}) + "\n" for i in range(1, 6))
    out = io.StringIO()
    serve(_relay_with(handler), io.StringIO(lines), out)
    got = [json.loads(x) for x in out.getvalue().splitlines()]
    assert [g["id"] for g in got] == [1, 2, 3, 4, 5]
    assert [g["error"]["code"] for g in got[:4]] == [-32603] * 4
    assert "Internal Server Error" not in json.dumps(got) and "html" not in json.dumps(got)
    assert got[4] == {"jsonrpc": "2.0", "id": 5, "result": {}}


@pytest.mark.unit
@pytest.mark.tc("MCP-TRN-015")
def test_trn_015_relay_sends_the_version_agreed_at_initialize():
    import httpx

    seen = []

    def handler(request):
        msg = json.loads(request.content)
        seen.append(request.headers.get("mcp-protocol-version"))
        result = {"protocolVersion": "2026-07-28"} if msg["method"] == "initialize" else {}
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": msg["id"], "result": result})

    relay = _relay_with(handler)
    relay.handle({"jsonrpc": "2.0", "id": 1, "method": "ping"})
    init = {"jsonrpc": "2.0", "id": 2, "method": "initialize", "params": {"protocolVersion": "2026-07-28"}}
    relay.handle(init)
    relay.handle({"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
    assert seen == [None, None, "2026-07-28"]


@pytest.mark.integration
@pytest.mark.tc("MCP-TRN-017")
def test_the_official_client_understands_every_answer(live):
    """The official SDK, not our own reading of the protocol: it also checks each answer against the tool's schema."""
    import asyncio

    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    lv, pat = live
    env = {**os.environ, "OPAGENT_HOME": str(lv.home), "OPAGENT_TOKEN": pat}
    env.pop("OPAGENT_SERVER", None)
    cmd = StdioServerParameters(command=sys.executable, args=["-m", "opagent_cli", "mcp"], env=env)

    async def talk():
        async with stdio_client(cmd) as (read, write), ClientSession(read, write) as s:
            hello = await s.initialize()
            tools = [t.name for t in (await s.list_tools()).tools]
            calls = [("search_photos", {"query": "貓"}), ("list_operations", {}), ("search_photos", {"nonsense": 1})]
            return hello, tools, [await s.call_tool(name, args) for name, args in calls]

    hello, tools, (found, operations, wrong) = asyncio.run(asyncio.wait_for(talk(), 60))
    assert hello.server_info.name == "openphotoagent" and "search_photos" in tools
    assert not [t for t in tools if "apply" in t or "approve" in t or "undo" in t]  # invariant 5
    assert not found.is_error and found.structured_content and "1" in found.content[0].text
    assert not operations.is_error
    assert wrong.is_error and "nonsense" in wrong.content[0].text  # told, not a broken connection
