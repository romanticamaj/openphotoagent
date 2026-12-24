"""Local scoped assistant connections. No test may read or write actual client or keyring settings."""

import json
import tomllib

import pytest
from opagent_api import mcp_clients
from opagent_mcp import credstore
from opagent_testing.mcp_harness import M

CLIENTS = "/api/v1/mcp/clients"


@pytest.fixture
def lib(embedded_pg, tmp_path, monkeypatch):
    monkeypatch.setenv("OPAGENT_CLIENT_CONFIG_HOME", str(tmp_path / "clients"))
    monkeypatch.setenv("APPDATA", str(tmp_path / "other roaming profile"))
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / "other codex profile"))
    monkeypatch.setenv("OPAGENT_CLI_PATH", str(tmp_path / "桌面 程式" / "opagent.exe"))
    monkeypatch.delenv("OPAGENT_TOKEN", raising=False)
    monkeypatch.setattr(credstore, "_keyring", lambda: None)
    m = M(embedded_pg.dsn, tmp_path)
    m.home = tmp_path / "影片 與相片"
    m.client.app.state.opa.home = m.home
    yield m
    m.eng.dispose()
    m.client.app.state.opa.engine.dispose()


def connect(m, client="codex", scopes=None):
    body = {"scopes": scopes or ["photos:read"], "folders": [{"source": "photos", "path": "Summer"}]}
    r = m.client.post(f"{CLIENTS}/{client}/connect", json=body, headers=m.ui)
    assert r.status_code == 201, r.text
    assert "token" not in r.json() and "opagent_pat_" not in r.text
    return r.json()


def proposal(m, client, token_id):
    r = m.client.get(f"{CLIENTS}/{client}/proposal", params={"connection_id": token_id}, headers=m.ui)
    assert r.status_code == 200, r.text
    assert "opagent_pat_" not in r.text
    return r.json()


@pytest.mark.security
@pytest.mark.tc("MCP-PAT-008")
def test_codex_toml_is_parseable_without_reading_or_overwriting_private_config(lib, tmp_path):
    cfg = tmp_path / "other codex profile/config.toml"
    cfg.parent.mkdir()
    cfg.write_text('unrelated = "hidden-value"\n', encoding="utf-8")
    tok = connect(lib, scopes=["videos:read"])
    p = proposal(lib, "codex", tok["id"])
    assert "hidden-value" not in json.dumps(p)
    args = tomllib.loads(p["snippet"])["mcp_servers"]["openphotoagent"]
    assert args == p["after"]
    assert args["command"] == str(tmp_path / "桌面 程式" / "opagent.exe")
    assert args["args"] == ["mcp", "--home", str(lib.home), "--profile", "opa-client-" + tok["id"]]
    assert p["manual"] and p["before"] is None
    r = lib.client.post(f"{CLIENTS}/codex/install", params={"connection_id": tok["id"]}, headers=lib.ui)
    assert r.status_code == 409 and r.json()["code"] == "MCP_MANUAL_CONFIG"
    assert cfg.read_text(encoding="utf-8") == 'unrelated = "hidden-value"\n'
    assert not list(cfg.parent.glob("*.opagent*"))


@pytest.mark.security
@pytest.mark.tc("MCP-PAT-009")
def test_distinct_grants_even_for_the_same_client_and_scoped_proposal(lib):
    old = connect(lib, "cursor")
    new = connect(lib, "cursor", ["videos:read"])
    assert not credstore.load(lib.home)
    grants = []
    for tok, tool in ((old, "search_photos"), (new, "search_videos")):
        p = proposal(lib, "cursor", tok["id"])
        assert p["after"]["args"][-2:] == ["--profile", "opa-client-" + tok["id"]]
        pat = credstore.load(lib.home, p["after"]["args"][-1])
        assert pat and tool in [t["name"] for t in lib.list_tools(pat)]
        assert tok["folders"] == [{"source": "photos", "path": "Summer"}]
        grants.append(pat)
    assert grants[0] != grants[1]
    params = {"connection_id": old["id"]}
    assert lib.client.get(f"{CLIENTS}/cursor/proposal", params=params).status_code == 403
    assert lib.client.get(f"{CLIENTS}/claude-code/proposal", params=params, headers=lib.ui).status_code == 404
    assert lib.client.delete("/api/v1/mcp/tokens/" + old["id"], headers=lib.ui).status_code == 200
    assert lib.client.get(f"{CLIENTS}/cursor/proposal", params=params, headers=lib.ui).status_code == 404
    assert lib.client.post(f"{CLIENTS}/cursor/install", params=params, headers=lib.ui).status_code == 404
    assert lib.rpc(grants[0], "tools/list").status_code == 401
    assert lib.rpc(grants[1], "tools/list").status_code == 200


@pytest.mark.security
@pytest.mark.tc("MCP-PAT-010")
def test_client_home_boundary_config_redaction_and_backup(lib, tmp_path):
    path = mcp_clients.config_path("claude-desktop", "win32")
    assert path.is_relative_to(tmp_path / "clients")
    p = mcp_clients.config_path("cursor")
    p.parent.mkdir(parents=True)
    raw = {
        "mcpServers": {
            "other": {"command": "untouched"},
            "openphotoagent": {"env": {"X": "prior-key"}, "args": ["prior-value"]},
        }
    }
    p.write_text(json.dumps(raw), encoding="utf-8")
    token = connect(lib, "cursor")
    view = proposal(lib, "cursor", token["id"])
    assert view["before"] and "prior-" not in json.dumps(view)
    result = lib.client.post(f"{CLIENTS}/cursor/install", params={"connection_id": token["id"]}, headers=lib.ui)
    assert result.status_code == 200
    assert json.loads(p.read_text(encoding="utf-8")) == {
        "mcpServers": {"other": {"command": "untouched"}, "openphotoagent": view["after"]}
    }
    assert json.loads(p.with_name(p.name + ".opagent-backup").read_text(encoding="utf-8")) == raw


@pytest.mark.security
@pytest.mark.tc("MCP-PAT-010")
def test_failed_credential_storage_does_not_leave_a_live_token(lib, monkeypatch):
    def failure(*args, **kwargs):
        raise PermissionError("unavailable")

    monkeypatch.setattr(credstore, "save", failure)
    # Let the HTTP assertion capture an unhandled server failure too.
    lib.client._transport.raise_server_exceptions = False
    r = lib.client.post(f"{CLIENTS}/cursor/connect", json={}, headers=lib.ui)
    assert r.status_code == 503
    assert lib.sql("select count(*) from mcp_token where revoked_at is null").scalar() == 0


@pytest.mark.security
@pytest.mark.tc("MCP-PAT-009")
def test_remote_lan_browser_cannot_configure_a_desktop_client_or_grant_video_access(lib):
    from fastapi.testclient import TestClient

    lan = TestClient(lib.client.app, base_url="http://127.0.0.1:8080", client=("192.0.2.4", 40119))
    for client in ("cursor", "codex"):
        assert lan.post(f"{CLIENTS}/{client}/connect", headers=lib.ui, json={}).status_code == 403
        assert lan.get(f"{CLIENTS}/{client}/proposal", headers=lib.ui).status_code == 403
        assert lan.post(f"{CLIENTS}/{client}/install", headers=lib.ui).status_code == 403
    body = {"name": "test", "scopes": ["videos:read"]}
    assert lan.post("/api/v1/mcp/tokens", headers=lib.ui, json=body).status_code == 403
    assert lib.sql("select count(*) from mcp_token").scalar() == 0


@pytest.mark.security
@pytest.mark.tc("MCP-PAT-011")
def test_rejects_ambiguous_or_absolute_folder_grants(lib):
    for path in ("/", "/Summer", "C:/Summer", "../Summer", "a//b", "a/./b", "NUL.txt", "a/../b", "x\\y", "a\x00b"):
        r = lib.client.post(
            "/api/v1/mcp/tokens", json={"name": "x", "folders": [{"source": "photos", "path": path}]}, headers=lib.ui
        )
        assert r.status_code == 422, path
    assert lib.sql("select count(*) from mcp_token").scalar() == 0
