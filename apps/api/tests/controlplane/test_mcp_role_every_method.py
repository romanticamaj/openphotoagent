"""MU-RBAC-004: the owner's role caps every MCP method, not only tools/call."""

import pytest
from fastapi.testclient import TestClient
from opagent_db.schema import app_user, asset, mcp_token, membership, search_doc
from sqlalchemy import insert, select, update

RPC = "/mcp/v1/rpc"


def _rpc(app, pat, method, params=None):
    c = TestClient(app, base_url="https://testserver", headers={"Authorization": f"Bearer {pat}"})
    return c.post(RPC, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}})


@pytest.fixture
def held(cp_app, as_role):
    """An editor's token, and one photo in the library."""
    r = as_role("ws_editor").post(
        "/api/v1/mcp/tokens",
        json={"name": "x", "scopes": ["photos:read", "organize:propose", "jobs:run", "labels:write"]},
    )
    assert r.status_code == 201, r.text
    with cp_app.state.opa.engine.begin() as c:
        uid = c.execute(select(mcp_token.c.owner_user_id).where(mcp_token.c.id == r.json()["id"])).scalar()
        c.execute(insert(asset).values(id="a1", workspace_id="default", content_hash="h1", size_bytes=1))
        c.execute(insert(search_doc).values(asset_id="a1", tags=[]))
    return r.json()["token"], uid


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MU-RBAC-004")
def test_rbac_004_a_deactivated_owner_gets_nothing(cp_app, held):
    pat, uid = held
    assert _rpc(cp_app, pat, "tools/list").json()["result"]["tools"]
    with cp_app.state.opa.engine.begin() as c:
        c.execute(update(app_user).where(app_user.c.id == uid).values(disabled=True))
    for method, params in (
        ("resources/read", {"uri": "photo://a1"}),
        ("resources/read", {"uri": "job://nope"}),
        ("resources/list", {}),
        ("resources/templates/list", {}),
        ("prompts/list", {}),
        ("tools/list", {}),
        ("initialize", {}),
        ("tools/call", {"name": "get_capabilities", "arguments": {}}),
        ("tools/call", {"name": "no_such_tool", "arguments": {}}),
    ):
        r = _rpc(cp_app, pat, method, params)
        assert r.status_code == 403, (method, r.status_code, r.text)
        assert r.json()["error"]["data"]["code"] == "FORBIDDEN_ROLE", method


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MU-RBAC-004")
def test_rbac_004_a_demoted_owner_keeps_only_what_the_role_allows(cp_app, held):
    pat, uid = held
    with cp_app.state.opa.engine.begin() as c:
        c.execute(update(membership).where(membership.c.user_id == uid).values(role="ws_viewer"))
    names = {t["name"] for t in _rpc(cp_app, pat, "tools/list").json()["result"]["tools"]}
    assert "search_photos" in names and not names & {"propose_organize", "run_labeling_job", "update_labels"}
    caps = _rpc(cp_app, pat, "tools/call", {"name": "get_capabilities", "arguments": {}}).json()["result"]
    assert caps["structuredContent"]["scopes"] == ["photos:read"]
