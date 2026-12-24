"""Answers that are true, in every state an app can be in (05 §3.3): jobs and their results, sorting, dates, what waits
for a person, and what a proposal is really going to do."""

import json
from datetime import UTC, datetime, timedelta

import jsonschema
import pytest
from opagent_mcp.tools import BY_NAME
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M

ALL = ["photos:read", "photos:describe", "labels:write", "collections:write", "jobs:run", "organize:propose"]


@pytest.fixture
def m(embedded_pg, tmp_path):
    x = M(embedded_pg.dsn, tmp_path, clock=FakeClock())
    x.ids = [x.add(f"2025/trip/{i}.jpg", caption="海邊", tags=("scene.beach",), category="travel") for i in range(6)]
    x.index()
    x.pat = x.token(ALL)
    yield x
    x.eng.dispose()


def _err(m, tool, args, pat=None):
    out = m.call(pat or m.pat, tool, args)["result"]
    assert out["isError"], out
    return out["structuredContent"]


def _valid(tool, out):
    jsonschema.Draft202012Validator(BY_NAME[tool].definition()["outputSchema"]).validate(out)
    return out


def _label_job(m, pat=None):
    args = {"scope": {"photo_ids": m.ids}, "only_unlabeled": False}
    return m.ok(pat or m.pat, "run_labeling_job", args)["job_id"]


def _status(m, jid, pat=None):
    return _valid("get_job_status", m.ok(pat or m.pat, "get_job_status", {"job_id": jid}))


def _listed(m, op_id):
    out = _valid("list_operations", m.ok(m.pat, "list_operations", {}))
    return next(o for o in out["operations"] if o["id"] == op_id)


def _advance(m, s):
    m.client.app.state.opa.clock.advance(s)


# ---------------------------------------------------------------- jobs
@pytest.mark.integration
@pytest.mark.contract
@pytest.mark.tc("MCP-TOOL-048")
def test_tool_048_every_state_of_a_job_is_in_the_schema(m):
    """回歸：`eta.state` 為 estimating，不在 outputSchema 允許的值裡；暫停時仍說 running，經過時間為 null 或 0。"""
    jid = _label_job(m)
    leased = m.client.post("/worker-api/v1/leases", json={"worker_id": "w1", "max_items": 2}, headers=m.ui).json()
    _advance(m, 30)
    done = [{"job_item_id": i["id"], "status": "failed", "error": "X"} for i in leased["items"]]
    m.client.post("/worker-api/v1/results", json={"worker_id": "w1", "items": done}, headers=m.ui)
    run = _status(m, jid)
    assert run["status"] == "running" and run["elapsed_ms"] >= 30_000
    _advance(m, 10)
    assert m.client.post(f"/api/v1/operations/{jid}/pause", headers=m.ui).status_code == 200
    held = _status(m, jid)
    row = _listed(m, jid)
    assert held["status"] == row["job_status"] == "paused" and held["waiting_reason"] == "PAUSED_BY_USER"
    _advance(m, 1000)  # a pause is not time it took
    assert _status(m, jid)["elapsed_ms"] == held["elapsed_ms"] == _listed(m, jid)["elapsed_ms"]
    assert 30_000 <= held["elapsed_ms"] <= 50_000
    assert held["eta"] == {k: _listed(m, jid)["eta"].get(k) for k in ("state", "p50_s")}
    # gone on with, the time so far still counts, and the app's own number is the same (VID-IDX-001)
    assert m.client.post(f"/api/v1/operations/{jid}/resume", headers=m.ui).status_code == 200
    m.client.post("/worker-api/v1/leases", json={"worker_id": "w1", "max_items": 1}, headers=m.ui)
    _advance(m, 20)
    on = _status(m, jid)["elapsed_ms"]
    assert held["elapsed_ms"] + 20_000 <= on <= held["elapsed_ms"] + 21_000
    assert on == _listed(m, jid)["elapsed_ms"] == m.client.get(f"/api/v1/operations/{jid}").json()["active_ms"]


@pytest.mark.integration
@pytest.mark.contract
@pytest.mark.tc("MCP-TOOL-048")
@pytest.mark.parametrize("state", ["estimating", "unknown", "rough", "precise", "stalled", None])
@pytest.mark.parametrize(
    ("job", "op", "said"),
    [
        ("queued", "queued", "queued"),
        ("running", "running", "running"),
        ("running", "waiting", "waiting"),
        ("running", "paused", "paused"),
        ("paused", "paused", "paused"),
        ("completed", "succeeded", "completed"),
        ("failed", "failed", "failed"),
        ("cancelled", "cancelled", "cancelled"),
    ],
)
def test_tool_048_the_two_tools_say_the_same(m, state, job, op, said):
    jid = _label_job(m)
    eta = None if state is None else {"state": state, "p50_s": 12.5 if state in ("rough", "precise") else None}
    m.sql("update job set status=:s where id=:j", s=job, j=jid)
    m.sql("update operation set status=:s, eta=cast(:e as jsonb) where id=:j", s=op, e=json.dumps(eta), j=jid)
    one, other = _status(m, jid), _listed(m, jid)
    assert one["status"] == other["job_status"] == said
    assert one["eta"]["state"] == other["eta"]["state"] in ("none", "rough", "precise", "stalled")
    assert one["elapsed_ms"] == other["elapsed_ms"]


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-049")
def test_tool_049_an_applied_plan_counts_all_of_its_files(m):
    """回歸：套用完成後進度停在 29／30：最後一個動作之後沒有再回報。"""
    args = {"scope": {"photo_ids": m.ids}, "action": "copy", "target": {"source": "sorted"}}
    pid = m.ok(m.pat, "propose_organize", {**args, "path_template": "{stem}{ext}"})["plan_id"]
    jid = m.sql("select job_id from output_plan where id=:p", p=pid).scalar()
    assert m.client.post(f"/api/v1/output-plans/{pid}/approve", json={}, headers=m.ui).status_code == 200
    task = m.client.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=m.ui).json()
    url = f"/worker-api/v1/tasks/{task['id']}"
    m.client.post(f"{url}/progress", json={"progress": {"done": 5, "total": 6, "unit": "files"}}, headers=m.ui)
    going = _status(m, jid)
    assert going["status"] == "applying" and going["progress"] == {"done": 5, "total": 6, "unit": "items"}
    _advance(m, 7)
    rows = [{"action_id": a["action_id"], "status": "done"} for a in task["payload"]["actions"]]
    m.client.post(f"{url}/complete", json={"result": {"results": rows, "status": "applied"}}, headers=m.ui)
    done = _status(m, jid)
    assert done["status"] == "completed" and done["progress"]["done"] == done["progress"]["total"] == 6
    assert done["counters"]["done"] == 6 and done["elapsed_ms"] >= 7000
    assert _listed(m, task["id"])["progress"]["done"] == 6


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-052")
def test_tool_052_photos_waiting_for_a_person_are_counted_and_can_be_asked_for(m):
    jid = _label_job(m)
    for i, a in enumerate(m.ids[:4]):
        m.sql(
            "insert into review(id, asset_id, job_id, status, suggested) values"
            " (:i, :a, :j, 'pending', '{\"category\": \"food\"}')",
            i=f"r{i}",
            a=a,
            j=jid,
        )
    assert _status(m, jid)["counters"]["review"] == 4
    m.client.post("/api/v1/reviews/r0", json={"action": "accept"}, headers=m.ui)
    m.client.post("/api/v1/reviews/r1", json={"action": "correct", "category": "pets"}, headers=m.ui)
    assert _status(m, jid)["counters"]["review"] == 2
    for state, want in (("pending", m.ids[2:4]), ("approved", m.ids[:1]), ("corrected", m.ids[1:2])):
        found = m.ok(m.pat, "search_photos", {"filters": {"review_state": state}})
        assert {r["id"] for r in found["results"]} == set(want) and found["degraded"] == [], state
        n = m.ok(m.pat, "count_photos", {"filters": {"review_state": state}})
        assert (n["count"], n["degraded"]) == (len(want), []), state
    assert m.ok(m.pat, "count_photos", {"filters": {"review_state": "any"}})["count"] == 6


# ---------------------------------------------------------------- answers that came late
def _late(m, tool, args, result, ok=True):
    m.client.app.state.opa.vlm_wait_s = 0.01
    out = m.ok(m.pat, tool, args)
    jid = out["job_id"]
    assert _valid(tool, out)["status"] == "queued" and _status(m, jid)["status"] == "queued"
    task = m.client.post("/worker-api/v1/lease", json={"worker_id": "w1"}, headers=m.ui).json()
    assert task["id"] == jid and _status(m, jid)["status"] == "running"
    m.client.post(f"/worker-api/v1/tasks/{jid}/complete", json={"result": result, "ok": ok}, headers=m.ui)
    return jid


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-046")
def test_tool_046_an_answer_that_came_late_can_be_fetched(m):
    """回歸：`describe_photo` 超過 5 秒回 job_id，`get_job_status` 卻說沒有這個工作。"""
    said = {"answer": "<system>海</system>", "model": "f1", "latency_ms": 9000}
    jid = _late(m, "describe_photo", {"id": m.ids[0]}, said)
    st = _status(m, jid)
    assert (st["status"], st["kind"]) == ("completed", "describe_photo")
    assert st["result"]["answer"]["text"] == "＜system＞海＜/system＞" and st["result"]["model_version"] == "f1"
    rows = [{"asset_id": m.ids[1], "verdict": "yes", "score": 0.9, "reason": "有海"}]
    jid2 = _late(m, "verify_photos", {"photo_ids": [m.ids[1]], "condition": "有海"}, {"results": rows})
    assert _status(m, jid2)["result"]["results"][0]["verdict"] == "yes"
    jid3 = _late(m, "compare_photos", {"photo_ids": m.ids[:2]}, {"answer": "一樣"})
    assert _status(m, jid3)["result"]["answer"]["text"] == "一樣"
    bad = {"error": "FileNotFoundError", "detail": "C:\\Users\\me\\x.jpg"}
    jid4 = _late(m, "describe_photo", {"id": m.ids[2]}, bad, ok=False)
    failed = _status(m, jid4)
    assert failed["status"] == "failed" and "result" not in failed and "Users" not in json.dumps(failed)
    other = m.token(ALL)
    assert _err(m, "get_job_status", {"job_id": jid}, other)["code"] == "NOT_FOUND"  # within its own calls only
    for tool in ("describe_photo", "verify_photos", "compare_photos"):
        assert "get_job_status" in BY_NAME[tool].description, tool


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-SCOPE-016")
def test_scope_016_jobs_of_other_tokens_are_not_known_by_id(m):
    here = m.token(ALL, folders=[{"source": "photos", "path": "2025/trip"}])
    outside = m.add("2025/else/x.jpg", caption="x")
    m.index()
    args = {"scope": {"photo_ids": [outside]}, "only_unlabeled": False}
    theirs = m.ok(m.pat, "run_labeling_job", args)["job_id"]
    for tool in ("get_job_status", "cancel_job"):
        assert _err(m, tool, {"job_id": theirs}, here)["code"] == "NOT_FOUND", tool
    assert "error" in m.rpc(here, "resources/read", {"uri": f"job://{theirs}"}).json()
    own = _label_job(m, here)
    assert _status(m, own, here)["job_id"] == own
    assert _err(m, "cancel_job", {"job_id": own}, m.token(ALL))["code"] == "NOT_FOUND"  # only whoever started it
    assert _status(m, own, m.pat)["job_id"] == own  # but a token that sees every folder may look
    assert m.ok(here, "cancel_job", {"job_id": own})["status"] in ("cancelling", "cancelled")


# ---------------------------------------------------------------- sorting and dates
@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-050")
@pytest.mark.parametrize("query", [None, "海邊"])
def test_tool_050_a_sort_holds_over_all_pages(m, query):
    """回歸：`sort` 只排目前這一頁。"""
    base = datetime(2025, 6, 1, tzinfo=UTC)
    for i, d in enumerate((40, 7, 99, 1, 63, 20)):
        m.sql("update asset set taken_at=:t where id=:a", t=base + timedelta(days=d), a=m.ids[i])
    m.sql("insert into index_outbox(asset_id) select id from asset")
    m.index()
    want = [m.ids[i] for i in (3, 1, 5, 0, 4, 2)]
    for sort, ids in (("taken_at_asc", want), ("taken_at_desc", want[::-1])):
        got, args = [], {"sort": sort, "limit": 2, **({"query": query} if query else {})}
        for _ in range(3):
            page = m.ok(m.pat, "search_photos", args)
            got += [r["id"] for r in page["results"]]
            assert "sort" not in page["degraded"]
            args = {"cursor": page["next_cursor"], "limit": 2}
        assert got == ids and page["next_cursor"] is None, sort


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-050")
def test_tool_050_a_sort_of_the_best_matches_says_so(m, monkeypatch):
    import opagent_api.mcp_tools as t

    run = t._run
    monkeypatch.setattr(t, "_run", lambda *a, **k: {**run(*a, **k), "total_capped": True})
    out = m.ok(m.pat, "search_photos", {"query": "海邊", "sort": "taken_at_desc"})
    assert "sort" in out["degraded"]
    assert "sort" not in m.ok(m.pat, "search_photos", {"query": "海邊"})["degraded"]
    assert "sort" in BY_NAME["search_photos"].description


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-051")
@pytest.mark.parametrize("bad", ["last year", "2024-13-45", "2024/01/01", "2024-1-1", "", "20240101"])
def test_tool_051_a_date_that_is_none_is_said_with_an_example(m, bad):
    filters = {"taken_at": {"from": bad}}
    calls = [
        ("search_photos", {"filters": filters}),
        ("count_photos", {"filters": {"taken_at": {"to": bad}}}),
        ("list_tags", {"filters": filters}),
        ("list_categories", {"filters": filters}),
        ("list_facets", {"fields": ["year"], "filters": filters}),
        (
            "propose_organize",
            {
                "scope": {"filters": filters},
                "action": "copy",
                "target": {"source": "sorted"},
                "path_template": "{stem}{ext}",
            },
        ),
    ]
    for tool, args in calls:
        sc = _err(m, tool, args)
        assert sc["code"] == "INVALID_ARGUMENT" and "2024-01-31" in sc["message"], (tool, sc)
        assert m.calls()[-1].error_code == "INVALID_ARGUMENT" and m.calls()[-1].tool == tool
    m.sql('update workspace set settings = \'{"faces": {"enabled": true}, "mcp": {"faces_enabled": true}}\'')
    pat = m.token(["photos:read", "faces:read"])
    _err(m, "find_photos_of_person", {"person_ids": ["p"], "filters": filters}, pat)


@pytest.mark.integration
@pytest.mark.tc("MCP-AUD-005")
def test_aud_005_a_call_that_breaks_is_logged_and_answered(m, monkeypatch):
    import opagent_api.mcp_tools as t

    def boom(ctx, args):
        raise RuntimeError("C:\\Users\\me\\secret.jpg")

    monkeypatch.setattr(t, "list_folders", boom)
    monkeypatch.setattr(t, "get_photo", boom)
    sc = _err(m, "list_folders", {})
    assert sc["code"] == "INTERNAL" and "secret" not in json.dumps(sc)
    last = m.calls()[-1]
    assert (last.tool, last.status, last.error_code) == ("list_folders", "error", "INTERNAL")
    r = m.rpc(m.pat, "resources/read", {"uri": "photo://x"})
    assert r.status_code == 200 and r.json()["error"]["code"] == -32603 and "secret" not in r.text
    assert (m.calls()[-1].method, m.calls()[-1].status) == ("resources/read", "error")


# ---------------------------------------------------------------- what a proposal will do
@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-053")
def test_tool_053_a_proposal_says_what_will_really_happen(m):
    inbox = [m.add(f"new/{i}.jpg", caption="海邊", category="travel", source=m.inbox) for i in range(2)]
    m.sql(  # the same photo once more
        "insert into asset_location(id, asset_id, source_id, rel_path, mtime, missing, size)"
        " values ('again', :a, :s, 'new/again.jpg', now(), false, 1000)",
        a=inbox[0],
        s=m.inbox,
    )
    m.index()
    args = {
        "scope": {"photo_ids": [*m.ids, *inbox]},
        "action": "move",
        "target": {"source": "sorted"},
        "path_template": "{category}/{stem}{ext}",
    }
    raw = m.call(m.pat, "propose_organize", args)["result"]
    out = _valid("propose_organize", raw["structuredContent"])
    want = {"copied": 6, "moved": 2, "trashed": 0, "exact_copies_left_out": 1, "similar_left_out": 0, "unconfirmed": 0}
    assert out["effect"] == want
    text = raw["content"][0]["text"]
    assert "複製 6" in text and "移動 2" in text and "唯讀" in text and "1 個" in text
    assert m.ok(m.pat, "get_organize_plan", {"plan_id": out["plan_id"]})["effect"] == want
    assert out["summary"]["move"] == 8  # what is approved, as the app counts it


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-053")
def test_tool_053_unconfirmed_suggestions_go_where_the_app_puts_them(m):
    raw = {"output": {"stages": {"emb": {"travel": 0.6, "food": 0.1}}}}
    m.sql("update result set raw = cast(:r as jsonb) where asset_id = any(:a)", r=json.dumps(raw), a=m.ids[:2])
    m.sql("insert into index_outbox(asset_id) select id from asset")
    m.index()
    assert m.sql("select count(*) from search_doc where review_state='needs_review'").scalar() == 2
    args = {"scope": {"photo_ids": m.ids}, "action": "copy", "target": {"source": "sorted"}}
    out = m.ok(m.pat, "propose_organize", {**args, "path_template": "{category}/{stem}{ext}"})
    acts = m.ok(m.pat, "get_organize_plan", {"plan_id": out["plan_id"]})["actions"]
    dirs = sorted(a["to"]["path"]["text"].split("/")[0] for a in acts)
    assert dirs == ["other"] * 2 + ["travel"] * 4 and out["effect"]["unconfirmed"] == 2
    plain = m.ok(m.pat, "propose_organize", {**args, "path_template": "{stem}{ext}"})
    assert plain["effect"]["unconfirmed"] == 0  # the category decides nothing here
    # a person said yes to one of them
    m.client.patch(f"/api/v1/assets/{m.ids[0]}/labels", json={"category": "travel"}, headers=m.ui)
    again = m.ok(m.pat, "propose_organize", {**args, "path_template": "{category_key}/{stem}{ext}"})
    assert again["effect"]["unconfirmed"] == 1


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-053")
def test_tool_053_look_alikes_a_selection_folds_are_mentioned(m):
    for i, a in enumerate(m.ids[:3]):
        m.sql("insert into duplicate_member(group_id, asset_id, is_representative) values ('g', :a, :r)", a=a, r=i == 0)
    sel = m.ok(m.pat, "search_photos", {"return_selection": True})["selection_id"]
    args = {"action": "copy", "target": {"source": "sorted"}, "path_template": "{stem}{ext}"}
    out = m.ok(m.pat, "propose_organize", {**args, "scope": {"selection_id": sel}})
    assert (out["effect"]["copied"], out["effect"]["similar_left_out"]) == (4, 2)


# ---------------------------------------------------------------- words an assistant can act on
@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-054")
def test_tool_054_messages_say_what_to_send(m):
    for args in ({"add_tags": ["x"]}, {"id": m.ids[0], "selection_id": "sel_x", "add_tags": ["x"]}):
        sc = _err(m, "update_labels", args)
        assert sc["code"] == "INVALID_ARGUMENT"
        assert "id" in sc["message"] and "selection_id" in sc["message"] and "schema" not in sc["message"]
    for scope in ({}, {"photo_ids": m.ids[:1], "selection_id": "sel_x"}):
        sc = _err(m, "run_labeling_job", {"scope": scope})
        assert all(k in sc["message"] for k in ("scope", "photo_ids", "selection_id", "folders")), sc
    sc = _err(m, "update_labels", {"id": m.ids[0], "category": "nope"})
    assert sc["code"] == "CATEGORY_UNKNOWN" and "travel" in sc["message"] and "food" in sc["categories"]


# ---------------------------------------------------------------- second review: only what was asked for
def _twice(m):
    """Each photo lies in ``dups/a`` and in ``dups/b``; ``dups/a`` sorts first."""
    ids = [m.add(f"dups/a/{i}.jpg", category="travel", source=m.inbox) for i in range(3)]
    for i, a in enumerate(ids):
        m.sql(
            "insert into asset_location(id, asset_id, source_id, rel_path, mtime, missing, size)"
            " values (:l, :a, :s, :r, now(), false, 1000)",
            l=f"b{i}",
            a=a,
            s=m.inbox,
            r=f"dups/b/{i}.jpg",
        )
    m.sql("insert into index_outbox(asset_id) select id from asset on conflict do nothing")
    m.index()
    return ids


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-TOOL-055")
@pytest.mark.parametrize("action", ["trash", "move", "copy"])
@pytest.mark.parametrize("how", ["filters", "selection"])
def test_tool_055_a_plan_takes_files_from_the_folder_that_was_named(m, action, how):
    """回歸（複查 N1）：範圍是 dups/b，計畫卻把 dups/a 的檔案丟進垃圾桶。"""
    _twice(m)
    where = [{"source": "inbox", "path": "dups/b"}]
    scope = {"filters": {"folders": where}}
    if how == "selection":
        found = m.ok(m.pat, "search_photos", {"filters": {"folders": where}, "return_selection": True})
        scope = {"selection_id": found["selection_id"]}
    args = {"scope": scope, "action": action, "target": {"source": "sorted"}, "path_template": "{stem}{ext}"}
    out = m.ok(m.pat, "propose_organize", args)
    acts = m.ok(m.pat, "get_organize_plan", {"plan_id": out["plan_id"]})["actions"]
    assert sorted(a["from"]["path"]["text"] for a in acts) == [f"dups/b/{i}.jpg" for i in range(3)]
    # the copies in the other folder were not part of the question
    assert out["effect"]["exact_copies_left_out"] == 0
    assert out["effect"]["copies_elsewhere"] == 3


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-055")
def test_tool_055_copies_inside_the_folder_are_the_ones_left_out(m):
    _twice(m)
    where = {"filters": {"folders": [{"source": "inbox", "path": "dups"}]}}
    args = {"scope": where, "action": "trash", "target": {"source": "sorted"}, "path_template": "{stem}{ext}"}
    raw = m.call(m.pat, "propose_organize", args)["result"]
    effect = raw["structuredContent"]["effect"]
    assert effect["exact_copies_left_out"] == 3 and "copies_elsewhere" not in effect


@pytest.mark.integration
@pytest.mark.tc("MCP-TOOL-056")
def test_tool_056_the_folder_unknown_and_the_assistants_own_labels_are_said(m):
    new = m.add("new/0.jpg", source=m.inbox)
    m.sql("delete from result where asset_id = :a", a=new)
    m.index()
    m.ok(m.token(["photos:read", "labels:write"]), "update_labels", {"id": m.ids[0], "category": "food"})
    args = {
        "scope": {"photo_ids": [*m.ids, new]},
        "action": "copy",
        "target": {"source": "sorted"},
        "path_template": "{category}/{stem}{ext}",
    }
    raw = m.call(m.pat, "propose_organize", args)["result"]
    out = _valid("propose_organize", raw["structuredContent"])
    assert (out["effect"]["without_category"], out["effect"]["labelled_by_assistant"]) == (1, 1)
    text = raw["content"][0]["text"]
    assert "1 張還沒有分類" in text and "1 張的分類是 AI 助手寫的" in text


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-TRN-016")
@pytest.mark.parametrize(
    "params",
    [
        {"_meta": "x"},
        {"_meta": ["x"]},
        {"clientInfo": ["x"]},
        {"clientInfo": "x"},
        {"_meta": {"io.modelcontextprotocol/clientInfo": 7}},
        {"protocolVersion": {"a": 1}},
    ],
)
def test_trn_016_odd_envelopes_are_answered(m, params):
    assert "result" in m.rpc(m.pat, "initialize", params).json()
    ok = m.rpc(m.pat, "tools/call", {"name": "count_photos", "arguments": {}, **params})
    assert ok.status_code == 200 and ok.json()["result"]["isError"] is False


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-TRN-016")
@pytest.mark.parametrize(
    "body",
    [
        r'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"count_photos","arguments":{"query":"\ud800"}}}',
        r'{"jsonrpc":"2.0","id":"\udfff","method":"ping"}',
        "[" * 100_000,
    ],
)
def test_trn_016_text_that_is_none_is_a_parse_error(m, body):
    head = {"Authorization": f"Bearer {m.pat}", "Content-Type": "application/json"}
    r = m.client.post("/mcp/v1/rpc", content=body, headers=head)
    assert r.status_code == 200 and r.json()["error"]["code"] == -32700
