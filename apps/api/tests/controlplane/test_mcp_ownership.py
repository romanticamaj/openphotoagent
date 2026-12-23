"""MCP-OWN: isolate each workspace member's PATs and call history (ADR-0077)."""

import pytest
from opagent_api.multiuser import create_user
from opagent_db.schema import mcp_call_log, mcp_token, oauth_grant
from opagent_testing.mcp_harness import M
from sqlalchemy import insert, update

TOKENS = "/api/v1/mcp/tokens"
CALLS = "/api/v1/mcp/calls"
PW = "correct horse battery"


def token_for(client, name):
    response = client.post(TOKENS, json={"name": name, "folders": [{"source": "photos", "path": name}]})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def call_rows(c, *ids):
    c.execute(
        insert(mcp_call_log),
        [
            {"token_id": tid, "method": "tools/call", "tool": "list_tags", "status": "ok", "media_count": 2}
            for tid in ids
        ],
    )


def history(client, **params):
    response = client.get(CALLS, params=params)
    assert response.status_code == 200
    return [r["token_id"] for r in response.json()]


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-OWN-001")
def test_viewer_and_editor_only_see_their_own_grants(cp_app, as_role):
    viewer, editor, manager = as_role("ws_viewer"), as_role("ws_editor"), as_role("ws_admin")
    a, b, legacy = token_for(viewer, "one"), token_for(editor, "two"), token_for(manager, "legacy")
    with cp_app.state.opa.engine.begin() as c:
        c.execute(update(mcp_token).where(mcp_token.c.id == legacy).values(owner_user_id=None))
        call_rows(c, a, b, b)
    for member, mine, other, name, count in ((viewer, a, b, "one", 1), (editor, b, a, "two", 2)):
        rows = member.get(TOKENS).json()
        assert [row["id"] for row in rows] == [mine]
        assert rows[0]["folders"] == [{"source": "photos", "path": name}]
        assert rows[0]["calls"] == count and rows[0]["images_returned"] == count * 2
        assert "token" not in rows[0] and "token_hash" not in rows[0]
        hidden = member.delete(f"{TOKENS}/{other}")
        absent = member.delete(f"{TOKENS}/nonexistent")
        assert hidden.status_code == absent.status_code == 404 and hidden.json() == absent.json()
    assert [row["id"] for row in manager.get(TOKENS).json()] == [a, b, legacy]
    assert manager.delete(f"{TOKENS}/{legacy}").status_code == 200


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-OWN-002")
def test_filter_calls_before_limit_and_keep_history_after_revocation(cp_app, as_role):
    viewer, editor, manager = as_role("ws_viewer"), as_role("ws_editor"), as_role("ws_admin")
    a, b = token_for(viewer, "a"), token_for(editor, "b")
    with cp_app.state.opa.engine.begin() as c:
        call_rows(c, a, a, b, None)
    assert viewer.delete(f"{TOKENS}/{a}").status_code == 200
    assert history(viewer, limit=1) == [a]
    assert history(viewer, token_id=b) == history(viewer, token_id="absent") == []
    assert history(viewer, token_id=a) == [a, a]
    assert history(editor) == [b]
    assert history(manager) == [None, b, a, a]
    assert history(manager, token_id=b) == [b]


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-OWN-002")
def test_desktop_history_keeps_ownerless_grants(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path)
    try:
        m.token()
        tid = m.last_token["id"]
        with m.eng.begin() as c:
            call_rows(c, tid, None)
        assert history(m.client) == [None, tid]
        assert [row["id"] for row in m.client.get(TOKENS).json()] == [tid]
    finally:
        m.eng.dispose()


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-OWN-003")
def test_oauth_call_log_resolves_owner_in_control_database_and_workspace(cp_app, login_as):
    st = cp_app.state.opa
    ws = login_as("admin@example.invalid").post("/api/v1/workspaces", json={"name": "Other"}).json()["id"]
    uid = create_user(st, "first@example.invalid", PW, role="ws_viewer", ws=ws)
    other = create_user(st, "other@example.invalid", PW, role="ws_admin", ws=ws)
    member, manager = login_as("first@example.invalid"), login_as("other@example.invalid")
    for client in (member, manager):
        client.headers["X-OPA-Workspace"] = ws
    with st.engine.begin() as c:
        for grant, owner, workspace in (("my", uid, ws), ("wrong", uid, "default"), ("theirs", other, ws)):
            c.execute(
                insert(oauth_grant).values(
                    id=grant,
                    user_id=owner,
                    client_id="https://client.example.invalid",
                    workspace_id=workspace,
                    scopes=["photos:read"],
                    resource="https://testserver/mcp",
                    created_at=st.clock.now(),
                    revoked_at=st.clock.now() if grant == "my" else None,
                )
            )
    with st.ws_state(ws).engine.begin() as c:
        call_rows(c, "oauth:my", "oauth:theirs", "oauth:wrong", "oauth:unknown")
    assert history(member) == ["oauth:my"]
    assert history(member, token_id="oauth:theirs") == history(member, token_id="oauth:unknown") == []
    assert history(manager) == ["oauth:unknown", "oauth:wrong", "oauth:theirs", "oauth:my"]
