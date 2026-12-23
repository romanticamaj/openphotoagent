"""The AI assistants page exposes proposals to a person. Viewing one must never start file work."""

import pytest
from opagent_api.mcp_tools import plan_hash
from opagent_testing.mcp_harness import M

URL = "/api/v1/mcp/proposals"


@pytest.fixture
def setup(embedded_pg, tmp_path):
    lib = M(embedded_pg.dsn, tmp_path)
    lib.add("scenes/example.jpg", caption="view", tags=("scene.landscape",))
    lib.index()
    pat = lib.token(["organize:propose"], name="Codex")
    body = {
        "scope": {"filters": {}},
        "action": "copy",
        "target": {"source": "sorted", "path": "Trip"},
        "path_template": "{stem}{ext}",
    }
    plan = lib.ok(pat, "propose_organize", body)
    yield lib, pat, plan["plan_id"]
    lib.eng.dispose()
    lib.client.app.state.opa.engine.dispose()


def drafts(m):
    req = m.client.get(URL, headers=m.ui)
    assert req.status_code == 200
    return req.json()


@pytest.mark.integration
@pytest.mark.tc("MCP-PROP-001")
@pytest.mark.parametrize("field", ["payload", "id", "asset_id"])
def test_approval_snapshot_binds_all_executable_fields(setup, field):
    m, _, pid = setup
    with m.eng.begin() as c:
        initial = plan_hash(c, pid)
    if field == "payload":
        m.sql("update output_action set payload=cast(:value as jsonb) where plan_id=:p", value='{"sample":1}', p=pid)
    elif field == "id":
        m.sql("update output_action set id='another-action' where plan_id=:p", p=pid)
    else:
        other = m.add("scenes/another.jpg", caption="a different photo", tags=("scene.landscape",))
        m.sql("update output_action set asset_id=:a where plan_id=:p", a=other, p=pid)
    with m.eng.begin() as c:
        assert initial != plan_hash(c, pid)
    assert drafts(m)[0]["state"] == "stale"


@pytest.mark.integration
@pytest.mark.tc("MCP-PROP-001")
def test_draft_snapshot_and_human_only_discovery(setup):
    m, pat, pid = setup
    with m.eng.begin() as c:
        expected = plan_hash(c, pid)
    assert m.sql("select params->>'proposal_hash' from job where plan_id=:p", p=pid).scalar() == expected
    assert m.client.get(URL).status_code == 403
    assert m.client.get(URL, headers={**m.ui, "Authorization": "Bearer " + pat}).status_code in (401, 403)
    (row,) = drafts(m)
    assert row["id"] == pid and row["grant"] == m.last_token["number"] and row["name"] == "Codex"
    assert row["action"] == "copy" and row["total"] == 1 and row["target"] == "sorted/Trip"
    assert row["approval_id"] is None and row["state"] == "draft"
    assert m.call(pat, "apply_organize", {"plan_id": pid})["error"]["code"] == -32601
    assert m.sql("select count(*) from approval").scalar() == 0
    assert m.sql("select count(*) from worker_task where kind in ('apply','undo')").scalar() == 0


@pytest.mark.security
@pytest.mark.tc("MCP-PROP-002")
def test_changed_proposal_is_not_a_new_approval(setup):
    m, pat, pid = setup
    m.settings(allow_apply_requests=True)
    m.sql("update mcp_token set scopes=array_append(scopes,'organize:apply') where id=:i", i=m.last_token["id"])
    m.sql("update output_action set dst_rel='changed.jpg' where plan_id=:p", p=pid)
    res = m.call(pat, "apply_organize", {"plan_id": pid})["result"]
    assert res["isError"] and res["structuredContent"]["code"] == "PLAN_STALE"
    assert drafts(m)[0]["state"] == "stale"
    assert m.sql("select count(*) from approval").scalar() == 0


@pytest.mark.security
@pytest.mark.tc("MCP-PROP-002")
def test_pending_request_has_only_its_existing_decision_route(setup):
    m, pat, pid = setup
    m.settings(allow_apply_requests=True)
    m.sql("update mcp_token set scopes=array_append(scopes,'organize:apply') where id=:i", i=m.last_token["id"])
    aid = m.ok(pat, "apply_organize", {"plan_id": pid})["approval_id"]
    assert drafts(m)[0]["approval_id"] == aid and drafts(m)[0]["state"] == "pending"
    m.sql("update approval set status='rejected' where id=:i", i=aid)
    assert drafts(m)[0]["state"] == "rejected"
    m.sql("update job set status='completed' where plan_id=:p", p=pid)
    assert drafts(m) == []


@pytest.mark.security
@pytest.mark.tc("MCP-PROP-002")
def test_revoked_grant_cannot_offer_a_live_proposal(setup):
    m, pat, pid = setup
    assert m.client.delete("/api/v1/mcp/tokens/" + m.last_token["id"], headers=m.ui).status_code == 200
    assert drafts(m)[0]["state"] == "revoked"
    assert m.sql("select count(*) from worker_task where kind='apply'").scalar() == 0


def _proposal(action="copy", **opts):
    return {
        "scope": {"filters": {}},
        "action": action,
        "path_template": "{stem}{ext}",
        "target": {"source": "sorted", "path": "Trip"},
        **opts,
    }


def _refused(m, pat, body, code):
    res = m.call(pat, "propose_organize", body)["result"]
    assert res.get("isError") and res["structuredContent"]["code"] == code
    assert m.sql("select count(*) from output_plan").scalar() == 1  # only the original fixture
    assert m.sql("select count(*) from worker_task where kind in ('apply','undo')").scalar() == 0


@pytest.mark.security
@pytest.mark.tc("MCP-PROP-004")
@pytest.mark.parametrize("action", ["symlink", "hardlink", "sidecar_json", "sidecar_xmp"])
def test_reject_actions_without_executable_payloads(setup, action):
    m, pat, _ = setup
    _refused(m, pat, _proposal(action), "ACTION_UNSUPPORTED")


@pytest.mark.security
@pytest.mark.tc("MCP-PROP-004")
def test_never_silently_replace_conflict_policy(setup):
    m, pat, _ = setup
    for policy in ("skip", "overwrite_if_same_hash", "fail"):
        _refused(m, pat, _proposal(conflict_policy=policy), "CONFLICT_POLICY_UNSUPPORTED")


@pytest.mark.security
@pytest.mark.tc("MCP-PROP-005")
@pytest.mark.parametrize("retain_one", [False, True])
def test_selection_changed_since_resolution(setup, monkeypatch, retain_one):
    from opagent_api import mcp_tools

    m, pat, _ = setup
    old = m.sql("select asset_id from asset_location").scalar()
    missing = m.add("new.jpg")
    m.sql("update asset_location set missing=true where asset_id=:a", a=missing)
    monkeypatch.setattr(mcp_tools, "_asset_scope", lambda *a: ([old] if retain_one else []) + [missing])
    _refused(m, pat, _proposal(), "SELECTION_CHANGED")


@pytest.mark.security
@pytest.mark.tc("MCP-PROP-005")
def test_proposal_requires_one_worker_that_owns_the_output(setup):
    m, pat, _ = setup
    aid = m.add("inbox.jpg", source=m.inbox)
    m.index()
    m.sql("""insert into worker(id,name,roots) values('other','w2',jsonb_build_array(
          jsonb_build_object('alias','inbox','mode','rw')))""")
    m.sql("update source set worker_id='other' where id=:sid", sid=m.inbox)
    _refused(m, pat, _proposal(), "MULTIPLE_WORKERS")
    _refused(m, pat, _proposal(scope={"photo_ids": [aid]}), "TARGET_NOT_WRITABLE")


@pytest.mark.security
@pytest.mark.tc("MCP-PROP-006")
def test_trash_in_the_selected_roots_only(setup):
    m, pat, _ = setup
    _refused(m, pat, _proposal("trash"), "FS_NOT_WRITABLE")
    aid = m.add("scenes/drop.jpg", source=m.inbox)
    plan = m.ok(pat, "propose_organize", _proposal("trash", scope={"photo_ids": [aid]}))
    assert plan["summary"]["kind"] == "trash" and plan["summary"]["folders"] == 0
    assert plan["summary"]["target"] == "inbox/.opagent-trash"
    assert plan["sample_actions"][0]["to"]["source"] == "inbox"
    row = next(r for r in drafts(m) if r["id"] == plan["plan_id"])
    assert row["target"] == "inbox/.opagent-trash" and row["action"] == "trash"
    assert m.sql("select count(*) from approval").scalar() == 0


@pytest.mark.security
@pytest.mark.tc("MCP-PROP-007")
@pytest.mark.parametrize(
    "folders",
    [
        [{"source": "photos", "path": "unrelated"}, {"source": "sorted"}],
        [{"source": "photos", "path": "scenes"}, {"source": "sorted", "path": "Other"}],
    ],
)
def test_all_actions_must_be_visible_even_in_conflicts_only(setup, folders):
    m, _, pid = setup
    grant = m.token(["organize:propose"], folders=folders)
    for only in (True, False):
        res = m.call(grant, "get_organize_plan", {"plan_id": pid, "conflicts_only": only})["result"]
        assert res.get("isError") and res["structuredContent"]["code"] == "NOT_FOUND"
        assert "example.jpg" not in str(res) and "summary" not in res["structuredContent"]
    valid = m.token(
        ["organize:propose"], folders=[{"source": "photos", "path": "scenes"}, {"source": "sorted", "path": "Trip"}]
    )
    assert m.ok(valid, "get_organize_plan", {"plan_id": pid, "conflicts_only": True})["actions"] == []
    assert m.ok(valid, "get_organize_plan", {"plan_id": pid})["summary"]["total"] == 1
