"""Read grants never grow when an assistant may suggest output folders."""

import pytest
from opagent_mcp import credstore
from opagent_testing.mcp_harness import M

pytestmark = [pytest.mark.integration, pytest.mark.security]
READ = [{"source": "inbox", "path": "旅行"}]
WRITE = [{"source": "inbox", "path": "整理"}]
SCOPES = ["photos:read", "photos:media", "videos:read", "labels:write", "organize:propose"]
TARGET = {"source": "inbox", "path": "整理/海邊"}
ARGS = {"scope": {"filters": {}}, "action": "copy", "target": TARGET, "path_template": "{stem}{ext}"}


@pytest.fixture
def library(embedded_pg, tmp_path, monkeypatch):
    monkeypatch.setattr(credstore, "_keyring", lambda: None)
    m = M(embedded_pg.dsn, tmp_path)
    m.client.app.state.opa.home = tmp_path / "home"
    try:
        m.one = m.add("旅行/sea.jpg", source=m.inbox)
        m.two = m.add("整理/family.jpg", source=m.inbox)
        m.index()
        for vid, path in (("a", "旅行/public.mp4"), ("b", "整理/private.mp4")):
            m.sql(
                "insert into video(id,source_id,rel_path,name,size_bytes,modified_at,frames_ms,generation) "
                "values(:v,:s,:p,:n,1024,'2025-04-19T01:02:03+08:00',ARRAY[]::integer[],'demo')",
                v=vid,
                s=m.inbox,
                p=path,
                n=path.split("/")[-1],
            )
        yield m
    finally:
        m.client.close()
        m.eng.dispose()
        m.client.app.state.opa.engine.dispose()


def code(m, pat, tool, args):
    return m.call(pat, tool, args)["result"]["structuredContent"]["code"]


@pytest.mark.tc("MCP-FOLD-007")
@pytest.mark.parametrize("output", [WRITE, [{"source": "inbox", "path": ""}]])
def test_output_alone_is_never_a_read_or_label_grant(library, output):
    m = library
    pat = m.token(SCOPES, folders=READ, outputs=output)
    assert m.last_token["folders"] == READ
    assert m.last_token.get("outputs") == output
    source, target = m.ok(pat, "list_folders")["folders"]
    assert source["path"]["text"] == "旅行" and source["asset_count"] == 1
    assert target["kind"] == "output" and target["writable"]
    assert (target["path"]["text"] if target["path"] else "") == output[0]["path"]
    assert code(m, pat, "get_photo", {"id": m.two}) == "NOT_FOUND"
    assert code(m, pat, "update_labels", {"id": m.two, "add_tags": ["no"]}) == "NOT_FOUND"
    assert [item["id"] for item in m.ok(pat, "search_videos")["videos"]] == ["a"]
    draft = m.ok(pat, "propose_organize", ARGS)
    assert draft["summary"]["total"] == 1
    result = m.ok(pat, "get_organize_plan", {"plan_id": draft["plan_id"]})
    assert result["actions"][0]["to"]["path"]["text"] == "整理/海邊/sea.jpg"
    assert m.sql("select count(*) from approval").scalar() == 0


@pytest.mark.tc("MCP-FOLD-008")
def test_output_excludes_writable_input_and_unrelated_plans(library):
    m = library
    pat = m.token(SCOPES, folders=READ, outputs=WRITE)
    for target in [*READ, {"source": "inbox", "path": "整理2"}, {"source": "sorted"}]:
        assert code(m, pat, "propose_organize", {**ARGS, "target": target}) == "TARGET_NOT_WRITABLE"
    assert code(m, pat, "propose_organize", {**ARGS, "action": "trash"}) == "TARGET_NOT_WRITABLE"
    assert m.sql("select count(*) from output_plan").scalar() == 0
    other = m.token(SCOPES, folders=READ)
    draft = m.ok(other, "propose_organize", {**ARGS, "target": READ[0]})
    assert code(m, pat, "get_organize_plan", {"plan_id": draft["plan_id"]}) == "NOT_FOUND"


@pytest.mark.tc("MCP-FOLD-009")
def test_output_scope_is_separately_validated_on_connect(library):
    m = library
    endpoint = "/api/v1/mcp/clients/codex/connect"
    body = {"scopes": SCOPES, "folders": READ, "outputs": WRITE}
    for edit in (
        {"outputs": [{"source": "inbox", "path": "../bad"}]},
        {"outputs": []},
        {"folders": []},
        {"scopes": ["photos:read"]},
    ):
        r = m.client.post(endpoint, json={**body, **edit}, headers=m.ui)
        assert r.status_code == 422, r.text
    assert not m.sql("select id from mcp_token").all()
    response = m.client.post(endpoint, json=body, headers=m.ui)
    assert response.status_code == 201 and "token" not in response.json()
    [grant] = m.client.get("/api/v1/mcp/tokens", headers=m.ui).json()
    assert grant["folders"] == READ and grant["outputs"] == WRITE


def _second_computer(m):
    m.sql("insert into worker(id,name,roots) select 'w2','second',roots from worker where id='w1'")
    m.sql(
        "insert into source(id,workspace_id,worker_id,root_alias,sub_path,include,exclude)"
        " select 'second-source',workspace_id,'w2',root_alias,sub_path,include,exclude from source where id=:s",
        s=m.inbox,
    )
    other = m.add("旅行/private.jpg", source="second-source", thumb=False)
    m.index()
    m.sql(
        "insert into video(id,source_id,rel_path,name,size_bytes,modified_at,frames_ms,generation)"
        " values('other','second-source','旅行/other.mp4','other.mp4',1024,"
        "'2025-04-19T01:02:03+08:00',ARRAY[]::integer[],'demo')"
    )
    return other


@pytest.mark.tc("MCP-FOLD-011")
def test_later_registration_with_the_same_alias_does_not_expand_access(library):
    m = library
    pat = m.token(SCOPES, folders=READ, outputs=WRITE)
    other = _second_computer(m)
    assert code(m, pat, "get_photo", {"id": other}) == "NOT_FOUND"
    assert code(m, pat, "update_labels", {"id": other, "category": "food"}) == "NOT_FOUND"
    assert [v["id"] for v in m.ok(pat, "search_videos")["videos"]] == ["a"]
    [folder] = m.ok(pat, "list_folders", {"kind": "source"})["folders"]
    assert folder["asset_count"] == 1
    plan = m.ok(pat, "propose_organize", ARGS)
    assert plan["summary"]["total"] == 1
    assert m.sql("select params->>'worker_id' from job where plan_id=:p", p=plan["plan_id"]).scalar() == "w1"
    assert m.last_token["folders"] == READ and m.last_token["outputs"] == WRITE


@pytest.mark.tc("MCP-FOLD-012")
def test_ambiguous_desktop_grant_returns_a_specific_reason_before_creating_a_token(library):
    m = library
    _second_computer(m)
    res = m.client.post(
        "/api/v1/mcp/clients/codex/connect",
        json={"scopes": SCOPES, "folders": READ, "outputs": WRITE},
        headers=m.ui,
    )
    assert res.status_code == 409
    assert res.json().get("detail", res.json())["code"] == "MCP_ROOT_AMBIGUOUS"
    assert not m.sql("select id from mcp_token").all()


@pytest.mark.tc("MCP-FOLD-013")
def test_a_different_computer_cannot_inherit_a_grant_or_expose_a_foreign_plan(library):
    m = library
    pat = m.token(SCOPES, folders=READ, outputs=WRITE)
    plan = m.ok(pat, "propose_organize", ARGS)
    _second_computer(m)
    m.sql(
        "update job set params=jsonb_set(params,'{worker_id}',to_jsonb('w2'::text)) where plan_id=:p",
        p=plan["plan_id"],
    )
    assert code(m, pat, "get_organize_plan", {"plan_id": plan["plan_id"]}) == "NOT_FOUND"
    m.sql("update worker set roots='[]' where id='w1'")
    assert not m.ok(pat, "list_folders", {"kind": "output"})["folders"]
    m.sql("update source set worker_id='w2' where id=:id", id=m.inbox)
    assert not m.ok(pat, "search_videos")["videos"]
    assert code(m, pat, "get_photo", {"id": m.one}) == "NOT_FOUND"


@pytest.mark.tc("MCP-FOLD-014")
@pytest.mark.parametrize("state", ["unique", "ambiguous", "unregistered"])
def test_old_grants_are_bound_once_and_never_follow_a_reused_name(library, state):
    m = library
    pat = m.token(SCOPES, folders=READ)
    m.sql(
        "update mcp_token set folder_scopes=(select jsonb_agg(v-'_worker') from jsonb_array_elements(folder_scopes) v)"
    )
    if state == "ambiguous":
        _second_computer(m)
    elif state == "unregistered":
        m.sql("update worker set roots='[]' where id='w1'")
    expected = "w1" if state == "unique" else ""
    videos = m.ok(pat, "search_videos")["videos"]
    assert [v["id"] for v in videos] == (["a"] if expected else [])
    assert m.sql("select folder_scopes->0->>'_worker' from mcp_token").scalar() == expected
    if state == "unique":
        _second_computer(m)
    if state == "unregistered":
        m.sql("""update worker set roots='[{"alias":"inbox","mode":"rw"}]' where id='w1'""")
    elif state == "ambiguous":
        m.sql("update worker set roots='[]' where id='w2'")
    assert [v["id"] for v in m.ok(pat, "search_videos")["videos"]] == (["a"] if expected else [])
    assert m.sql("select folder_scopes->0->>'_worker' from mcp_token").scalar() == expected
    if not expected:
        assert code(m, pat, "get_photo", {"id": m.one}) == "NOT_FOUND"


@pytest.mark.tc("MCP-FOLD-015")
def test_missing_alias_on_new_grant_does_not_enable_a_later_mount(library):
    m = library
    m.sql("update worker set roots='[]' where id='w1'")
    pat = m.token(SCOPES, folders=READ)
    m.sql("""update worker set roots='[{"alias":"inbox","mode":"rw"}]' where id='w1'""")
    assert not m.ok(pat, "search_videos")["videos"]
    assert code(m, pat, "get_photo", {"id": m.one}) == "NOT_FOUND"
