"""What an AI assistant met when it used the MCP server for real (05 §3): answers that are true about what was
applied, validation that says what to send instead, and nothing that fails as a 500."""

import pytest
from fastapi.testclient import TestClient
from opagent_mcp.tools import BY_NAME
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M

TARGET = {"source": "sorted"}


@pytest.fixture
def m(embedded_pg, tmp_path):
    x = M(embedded_pg.dsn, tmp_path, clock=FakeClock())
    x.ids = [x.add(f"2025/trip/{i}.jpg", caption="海邊", tags=("scene.beach",), category="travel") for i in range(3)]
    x.index()
    yield x
    x.eng.dispose()


def _err(m, pat, tool, args, **headers):
    out = m.call(pat, tool, args, **headers)["result"]
    assert out["isError"], out
    return out["structuredContent"]


def _propose(template, action="copy"):
    return {"scope": {"filters": {}}, "action": action, "target": TARGET, "path_template": template}


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-030")
def test_tool_030_verify_photos_results_have_no_uri(m, monkeypatch):
    import opagent_api.mcp_tools as t

    monkeypatch.setattr(
        t,
        "_vlm",
        lambda ctx, mode, ids, text: {
            "results": [{"asset_id": i, "verdict": "yes", "score": 0.9, "reason": "海邊"} for i in ids]
        },
    )
    pat = m.token(["photos:read", "photos:describe"])
    quiet = TestClient(m.client.app, base_url="http://127.0.0.1:8080", raise_server_exceptions=False)
    body = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": "verify_photos", "arguments": {"photo_ids": m.ids[:2], "condition": "有海"}},
    }
    r = quiet.post("/mcp/v1/rpc", json=body, headers={"Authorization": f"Bearer {pat}"})
    assert r.status_code == 200, r.text
    res = r.json()["result"]
    assert res["isError"] is False and [x["id"] for x in res["structuredContent"]["results"]] == m.ids[:2]
    assert not [c for c in res["content"] if c["type"] == "resource_link"]
    found = m.call(pat, "search_photos", {"limit": 2})["result"]  # results that have a uri still get their link
    assert len([c for c in found["content"] if c["type"] == "resource_link"]) == 2


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-031")
def test_tool_031_search_names_every_condition_it_did_not_apply(m):
    pat = m.token()
    plain = m.ok(pat, "search_photos", {"filters": {"review_state": "any", "media_kind": "any"}})
    assert plain["degraded"] == []
    assert m.ok(pat, "search_photos", {"filters": {"duplicates": "include"}})["degraded"] == []
    for name, value in (("media_kind", "screenshot"), ("media_kind", "raw"), ("duplicates", "only")):
        out = m.ok(pat, "search_photos", {"filters": {name: value}})
        assert out["degraded"] == [name], (name, out["degraded"])
    out = m.ok(pat, "search_photos", {"similar_to": m.ids[0], "filters": {"camera": "X100", "favorite": True}})
    assert set(out["degraded"]) == {"camera", "favorite", "similar_to"}
    text = m.call(pat, "search_photos", {"filters": {"media_kind": "raw"}})["result"]["content"][0]["text"]
    assert "media_kind" in text


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-032")
def test_tool_032_count_says_which_conditions_it_ignored(m):
    pat = m.token()
    exact = m.ok(pat, "count_photos", {"filters": {"tags_any": ["scene.beach"]}})
    assert exact == {"count": 3, "basis": "tag", "degraded": []}
    ignored = {"camera": "X100", "favorite": True, "rating_min": 4, "place": {"city": "Tainan"}}
    out = m.ok(pat, "count_photos", {"filters": ignored})
    assert out["count"] == 3 and set(out["degraded"]) == set(ignored)
    # review_state is applied since MCP-TOOL-052: nobody corrected any of these, and nothing was ignored
    assert m.ok(pat, "count_photos", {"filters": {"review_state": "corrected"}}) | {"basis": ""} == {
        "count": 0,
        "basis": "",
        "degraded": [],
    }
    for name, value in (("media_kind", "raw"), ("duplicates", "only")):
        assert m.ok(pat, "count_photos", {"filters": {name: value}})["degraded"] == [name]
    same = m.ok(pat, "search_photos", {"filters": ignored})["degraded"]
    assert sorted(same) == sorted(out["degraded"])
    assert "degraded" in BY_NAME["count_photos"].definition()["outputSchema"]["properties"]


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-033")
def test_tool_033_a_plan_or_job_is_not_built_from_an_ignored_condition(m):
    pat = m.token(["photos:read", "organize:propose", "jobs:run"])
    args = {**_propose("{stem}{ext}"), "scope": {"filters": {"favorite": True}}}
    sc = _err(m, pat, "propose_organize", args)
    assert sc["code"] == "FILTER_NOT_SUPPORTED" and sc["unsupported"] == ["favorite"]
    assert m.sql("select count(*) from output_plan").scalar() == 0
    ok = m.ok(pat, "propose_organize", {**args, "scope": {"filters": {"tags_any": ["scene.beach"]}}})
    assert ok["summary"]["actions"] == 3


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-034")
def test_tool_034_path_template_must_name_the_file(m):
    pat = m.token(["photos:read", "organize:propose"])
    for bad in ("{date:YYYY}/{date:MM}", "{date:YYYY}/{stem}", "{stem}{ext}/{date:YYYY}", "%Y/%m/{stem}{ext}"):
        sc = _err(m, pat, "propose_organize", _propose(bad))
        assert sc["code"] == "TEMPLATE_INVALID", (bad, sc)
        assert "{stem}{ext}" in sc["example"] and "{stem}" in sc["hint"] and "{ext}" in sc["hint"], sc
    assert m.sql("select count(*) from output_plan").scalar() == 0
    ok = m.ok(pat, "propose_organize", _propose("{date:YYYY}/{date:MM}/{stem}{ext}"))
    to = ok["sample_actions"][0]["to"]["path"]["text"]
    assert to.endswith(".jpg") and to.count("/") == 2
    assert m.ok(pat, "propose_organize", _propose("{taken_at:%Y}/{stem}{ext}"))["plan_id"]  # % inside a variable


@pytest.mark.integration
@pytest.mark.tc("MCP-RATE-006")
def test_rate_006_a_rejected_proposal_does_not_use_the_hourly_budget(m):
    pat = m.token(["photos:read", "organize:propose"])
    for _ in range(12):
        assert _err(m, pat, "propose_organize", _propose("{date:YYYY}/{date:MM}"))["code"] == "TEMPLATE_INVALID"
    outs = [m.call(pat, "propose_organize", _propose("{stem}{ext}"))["result"] for _ in range(11)]
    assert [o["isError"] for o in outs[:10]] == [False] * 10
    last = outs[10]["structuredContent"]
    assert last["code"] == "RATE_LIMITED" and last["retry_after_s"] >= 1
    assert m.calls()[-1].status == "rate_limited"
    assert m.sql("select count(*) from output_plan").scalar() == 10  # the refused one left nothing behind


def _with_apply(m):
    m.settings(allow_apply_requests=True)
    pat = m.token(["photos:read", "organize:propose"])
    m.sql("update mcp_token set scopes = array_append(scopes, 'organize:apply') where id = :i", i=m.last_token["id"])
    return pat


def _decide(m, approval_id):
    r = m.client.post(f"/api/v1/approvals/{approval_id}/decision", json={"decision": "approve"}, headers=m.ui)
    assert r.status_code == 200, r.text


@pytest.mark.integration
@pytest.mark.tc("MCP-APPR-014")
def test_appr_014_status_follows_the_plan_after_approval(m):
    pat = _with_apply(m)
    pid = m.ok(pat, "propose_organize", _propose("{stem}{ext}"))["plan_id"]
    _decide(m, m.ok(pat, "apply_organize", {"plan_id": pid})["approval_id"])
    assert m.ok(pat, "apply_organize", {"plan_id": pid})["status"] == "applying"
    m.sql("update output_plan set status='applied' where id=:p", p=pid)
    m.sql("update job set status='completed' where plan_id=:p", p=pid)
    assert m.ok(pat, "apply_organize", {"plan_id": pid})["status"] == "applied"
    _decide(m, m.ok(pat, "undo_organize", {"plan_id": pid})["approval_id"])
    assert m.ok(pat, "undo_organize", {"plan_id": pid})["status"] == "undoing"
    m.sql("update output_plan set status='undone' where id=:p", p=pid)
    done = m.ok(pat, "undo_organize", {"plan_id": pid})
    assert done["status"] == "undone" and done["approval_url"] is None
    assert m.ok(pat, "apply_organize", {"plan_id": pid})["status"] == "undone"
    assert m.ok(pat, "get_organize_plan", {"plan_id": pid})["status"] == "undone"


@pytest.mark.integration
@pytest.mark.tc("MCP-APPR-015")
def test_appr_015_approval_link_points_at_the_address_that_answered(m):
    pat = _with_apply(m)
    pid = m.ok(pat, "propose_organize", _propose("{stem}{ext}"))["plan_id"]
    out = m.ok(pat, "apply_organize", {"plan_id": pid})
    assert out["approval_url"] == f"http://127.0.0.1:8080/approvals/{out['approval_id']}"
    # a name that is not this machine is never echoed into a link a person is asked to open
    far = m.ok(pat, "apply_organize", {"plan_id": pid}, host="evil.example:8080")
    assert "evil.example" not in far["approval_url"]
    m.client.app.state.opa.public_url = "https://photos.example"
    m.client.app.state.opa.public_url_set = True
    set_ = m.ok(pat, "apply_organize", {"plan_id": pid})
    assert set_["approval_url"] == f"https://photos.example/approvals/{out['approval_id']}"


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-035")
def test_tool_035_update_labels_needs_a_real_change(m):
    pat = m.token(["photos:read", "labels:write"])
    sc = _err(m, pat, "update_labels", {"id": m.ids[0], "category": "no-such-category"})
    assert sc["code"] == "CATEGORY_UNKNOWN" and "list_categories" in sc["message"]
    assert _err(m, pat, "update_labels", {"id": m.ids[0], "note": "nothing else"})["code"] == "NO_CHANGE"
    assert _err(m, pat, "update_labels", {"id": m.ids[0], "category": "travel"})["code"] == "NO_CHANGE"
    assert _err(m, pat, "update_labels", {"id": m.ids[0], "add_tags": ["scene.beach"]})["code"] == "NO_CHANGE"
    assert m.sql("select count(*) from review").scalar() == 0
    keys = {c["key"] for c in m.ok(pat, "list_categories", {})["categories"]}
    assert {"travel", "food", "other"} <= keys  # every key that can be given, used yet or not
    out = m.ok(pat, "update_labels", {"id": m.ids[0], "category": "food"})
    assert out["updated"] == 1 and len(out["review_ids"]) == 1
    assert m.ok(pat, "get_photo", {"id": m.ids[0], "thumbnail_size": 0})["labels"]["category"] == "food"


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-036")
def test_tool_036_a_corrected_caption_is_what_get_photo_returns(m):
    pat = m.token(["photos:read", "labels:write"])
    assert m.ok(pat, "update_labels", {"id": m.ids[0], "caption": "台南安平的夕陽"})["updated"] == 1
    got = m.ok(pat, "get_photo", {"id": m.ids[0], "thumbnail_size": 0})
    assert got["photo"]["caption"]["text"] == "台南安平的夕陽" and got["labels"]["source"] == "review"
    assert got["labels"]["category"] == "travel"  # the other fields stay
    assert m.ok(pat, "count_photos", {"query": "安平", "filters": {}})["count"] == 1  # and it is searchable
    assert _err(m, pat, "update_labels", {"id": m.ids[0], "caption": "台南安平的夕陽"})["code"] == "NO_CHANGE"


@pytest.mark.security
@pytest.mark.tc("MCP-FOLD-016")
def test_fold_016_filter_folders_take_only_relative_paths(m):
    pat = m.token(["photos:read", "jobs:run"])
    for path in ("/home/me/photos", "C:/Users/me/Pictures", "C:\\Users\\me", "2025/../..", "//server/share"):
        folders = {"folders": [{"source": "photos", "path": path}]}
        for tool, args in (
            ("search_photos", {"filters": folders}),
            ("count_photos", {"filters": folders}),
            ("list_tags", {"filters": folders}),
            ("run_labeling_job", {"scope": folders}),
        ):
            assert _err(m, pat, tool, args)["code"] == "PATH_INVALID", (tool, path)
    inside = m.ok(pat, "count_photos", {"filters": {"folders": [{"source": "photos", "path": "2025/trip"}]}})
    assert inside["count"] == 3
    assert m.ok(pat, "count_photos", {"filters": {"folders": [{"source": "photos", "path": "2025/"}]}})["count"] == 3


@pytest.mark.contract
@pytest.mark.tc("MCP-TRN-011")
def test_trn_011_fix_labels_are_sentences_not_keys(m):
    from opagent_api.mcp_tools import fix_labels

    pat = m.token()
    sc = _err(m, pat, "get_photo", {"id": "nope"})
    assert sc["code"] == "NOT_FOUND" and sc["fixes"] == [{"label": "查看資料夾範圍說明"}]
    for code in ("PATH_INVALID", "INVALID_ARGUMENT", "SCOPE_TOO_LARGE", "SELECTION_EMPTY", "TEMPLATE_INVALID"):
        labels = fix_labels(code)
        assert labels, code
        for text in labels:
            assert any("\u4e00" <= ch <= "\u9fff" for ch in text), (code, text)
            assert "/" not in text and "_" not in text, (code, text)


@pytest.mark.integration
@pytest.mark.tc("MCP-TRN-012")
def test_trn_012_no_version_header_means_the_older_protocol(m):
    pat = _with_apply(m)
    init = m.rpc(pat, "initialize").json()["result"]
    assert init["protocolVersion"] == "2025-11-25" and "2026-07-28" in init["supportedVersions"]
    pid = m.ok(pat, "propose_organize", _propose("{stem}{ext}"))["plan_id"]
    raw = m.call(pat, "apply_organize", {"plan_id": pid})["result"]
    assert raw["structuredContent"]["status"] == "approval_pending"
    assert "resultType" not in raw and "inputRequests" not in raw
    new = m.call(pat, "apply_organize", {"plan_id": pid}, mcp_protocol_version="2026-07-28")["result"]
    assert new["resultType"] == "input_required"
    odd = m.call(pat, "apply_organize", {"plan_id": pid}, mcp_protocol_version="1999-01-01")["result"]
    assert odd["structuredContent"]["status"] == "approval_pending"


@pytest.mark.contract
@pytest.mark.tc("MCP-TRN-013")
def test_trn_013_lists_it_advertises_answer(m):
    pat = m.token()
    caps = m.rpc(pat, "initialize").json()["result"]["capabilities"]
    assert "resources" in caps and "prompts" not in caps
    assert m.rpc(pat, "resources/list").json().get("result") == {"resources": []}
    assert m.rpc(pat, "prompts/list").json().get("result") == {"prompts": []}
    assert m.rpc(pat, "resources/templates/list").json()["result"]["resourceTemplates"]
    assert m.rpc(pat, "no/such").json()["error"]["code"] == -32601


@pytest.mark.contract
@pytest.mark.tc("MCP-TOOL-037")
def test_tool_037_descriptions_say_what_an_assistant_needs():
    from opagent_api.mcp_server import INSTRUCTIONS
    from opagent_core.path_template import KNOWN_VARS, compile_template

    d = {name: tool.description for name, tool in BY_NAME.items()}
    p = d["propose_organize"]
    for word in ("{stem}{ext}", "連接 AI 助手", "copy", "move", "trash", "不會改動任何檔案"):
        assert word in p, word
    import re

    example = re.search(r"例：(\S+?)[。；，\s]", p)
    assert example, p
    compile_template(example.group(1))
    assert {v for v in KNOWN_VARS if "{" + v in p} >= {"stem", "ext", "date", "taken_at", "category"}
    for name in ("search_photos", "count_photos"):
        assert "degraded" in d[name], name
    assert "list_tags" in d["search_photos"]
    assert "list_categories" in d["update_labels"] and "至少" in d["update_labels"]
    assert "檔名" in d["search_videos"] and "其他工具" in d["search_videos"]
    assert "get_organize_plan" in INSTRUCTIONS and "連接 AI 助手" in INSTRUCTIONS
    assert "apply_organize" not in INSTRUCTIONS  # a tool no MCP token is ever given
