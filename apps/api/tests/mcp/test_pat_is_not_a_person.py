"""A personal access token never stands for the person: the routes someone presses refuse it in every mode, however
the header is written; and what a token may cost is counted for every way of asking."""

import threading

import pytest
from opagent_api import security
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M

PRESSED = [
    ("POST", "/api/v1/approvals/x/decision"),
    ("POST", "/api/v1/output-plans/x/approve"),
    ("POST", "/api/v1/output-plans/x/undo"),
    ("POST", "/api/v1/output-plans/x/undo/retry"),
    ("POST", "/api/v1/output-plans/x/discard"),
    ("POST", "/api/v1/reviews/confirm"),
    ("POST", "/api/v1/reviews/reopen"),
    ("POST", "/api/v1/reviews/waiting"),
    ("POST", "/api/v1/reviews/x"),
    ("POST", "/api/v1/jobs/x/reviews/skip-rest"),
    ("POST", "/api/v1/mcp/tokens"),
    ("PUT", "/api/v1/mcp/settings"),
    ("POST", "/api/v1/operations/x/resume"),
    ("POST", "/api/v1/operations/x/pause"),
    ("POST", "/api/v1/operations/x/cancel"),
    ("POST", "/api/v1/operations/resume-all"),
    ("POST", "/api/v1/jobs/x/cancel"),
]


@pytest.fixture
def m(embedded_pg, tmp_path):
    x = M(embedded_pg.dsn, tmp_path, clock=FakeClock())
    x.ids = [x.add(f"2025/trip/{i}.jpg", caption="海邊", tags=("scene.beach",), category="travel") for i in range(3)]
    x.index()
    yield x
    x.eng.dispose()


@pytest.mark.unit
@pytest.mark.tc("MCP-PAT-012")
def test_pat_012_one_reading_of_the_header():
    assert hasattr(security, "bearer") and hasattr(security, "carries_pat")
    bearer, carries_pat = security.bearer, security.carries_pat
    for h in ("Bearer t0k", "bearer t0k", "BEARER  t0k", "Bearer\tt0k", "  Bearer t0k  "):
        assert bearer(h) == "t0k", h
    for h in ("", "Bearer", "Bearer ", "Basic t0k", "Bearert0k", "t0k", "Bearer a b"):
        assert bearer(h) is None, h
    for h in ("Bearer opagent_pat_x", "bearer  opagent_pat_x", "Bearer\topagent_pat_x", "Token OPAGENT_PAT_x"):
        assert carries_pat(h), h
    assert not carries_pat("Bearer launch-token") and not carries_pat("")


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-PAT-012")
def test_pat_012_no_pressed_route_takes_a_pat(m):
    pat = m.token()
    for scheme in ("Bearer ", "bearer  ", "BEARER   ", "Bearer\t"):
        for method, path in PRESSED:
            r = m.client.request(method, path, json={}, headers={**m.ui, "Authorization": scheme + pat})
            assert r.status_code == 403, (scheme, path, r.status_code, r.text)
            assert r.json()["code"] == "UI_SESSION_REQUIRED", (scheme, path)
    r = m.client.post(  # two headers: whichever one a handler would read
        "/api/v1/operations/resume-all",
        json={},
        headers=[("X-OPA-UI", "1"), ("Authorization", "Bearer other"), ("Authorization", f"Bearer {pat}")],
    )
    assert r.status_code == 403
    assert m.client.post("/api/v1/operations/resume-all", json={}, headers=m.ui).status_code == 200
    assert m.rpc(pat, "tools/list").status_code == 200  # its own door stays open


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("MCP-PAT-012")
def test_pat_012_a_session_does_not_help(embedded_pg, tmp_path):
    x = M(embedded_pg.dsn, tmp_path, launch_token="launch-secret")
    pat = x.token()
    code = x.client.post("/api/v1/auth/handoff", headers=x.ui).json()["code"]
    assert x.client.get(f"/auth/handoff?code={code}", follow_redirects=False).status_code == 303
    head = {"X-OPA-UI": "1"}
    assert x.client.post("/api/v1/operations/resume-all", json={}, headers=head).status_code == 200
    r = x.client.post("/api/v1/operations/resume-all", json={}, headers={**head, "Authorization": f"Bearer  {pat}"})
    assert r.status_code == 403 and r.json()["code"] == "UI_SESSION_REQUIRED"
    x.eng.dispose()


@pytest.mark.integration
@pytest.mark.tc("MCP-RATE-007")
def test_rate_007_resources_read_is_an_ordinary_read(m):
    pat = m.token()
    uri = {"uri": f"photo://{m.ids[0]}"}
    codes = [m.rpc(pat, "resources/read", uri).json() for _ in range(151)]
    assert all("result" in c for c in codes[:150])
    err = codes[150]["error"]
    assert err["data"]["code"] == "RATE_LIMITED" and err["data"]["retry_after_s"] >= 1
    assert m.calls()[-1].status == "rate_limited"
    out = m.call(pat, "search_photos", {})["result"]  # one budget, whichever way it is asked
    assert out["isError"] and out["structuredContent"]["code"] == "RATE_LIMITED"


@pytest.mark.integration
@pytest.mark.tc("MCP-RATE-008")
def test_rate_008_eight_jobs_at_once_start_two(m):
    pat = m.token(["photos:read", "jobs:run"])
    gate, outs = threading.Barrier(8), []

    def go():
        gate.wait()
        outs.append(m.call(pat, "run_labeling_job", {"scope": {"photo_ids": m.ids}, "only_unlabeled": False}))

    ts = [threading.Thread(target=go) for _ in range(8)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    refused = [o["result"]["structuredContent"]["code"] for o in outs if o["result"]["isError"]]
    assert refused == ["MCP_JOB_LIMIT"] * 6
    assert m.sql("select count(*) from job where kind='label' and status='running'").scalar() == 2


def _answers(monkeypatch, ms):
    import opagent_api.mcp_tools as t

    monkeypatch.setattr(
        t,
        "_vlm",
        lambda ctx, mode, ids, text: {
            "answer": "x",
            "results": [{"asset_id": i, "verdict": "yes", "score": 0.9, "reason": "x"} for i in ids],
            "latency_ms": ms,
        },
    )


@pytest.mark.integration
@pytest.mark.tc("MCP-RATE-009")
def test_rate_009_checking_and_comparing_cost_gpu_seconds_too(m, monkeypatch):
    _answers(monkeypatch, 300_001)
    pat = m.token(["photos:read", "photos:describe"])
    m.ok(pat, "verify_photos", {"photo_ids": m.ids, "condition": "有海"})
    m.ok(pat, "compare_photos", {"photo_ids": m.ids})
    assert [c.gpu_ms for c in m.calls()] == [300_001, 300_001]
    out = m.call(pat, "describe_photo", {"id": m.ids[0]})["result"]
    assert out["structuredContent"]["code"] == "GPU_BUDGET_EXCEEDED"


@pytest.mark.integration
@pytest.mark.tc("MCP-RATE-009")
def test_rate_009_an_answer_that_came_later_is_paid_for(m):
    m.client.app.state.opa.vlm_wait_s = 0.01
    pat = m.token(["photos:read", "photos:describe"])
    jid = m.ok(pat, "describe_photo", {"id": m.ids[0]})["job_id"]
    lease = m.client.post("/worker-api/v1/lease", json={"worker_id": "w1"}).json()
    assert lease["id"] == jid
    done = {"result": {"answer": "海", "model": "f", "latency_ms": 600_000}, "ok": True}
    m.client.post(f"/worker-api/v1/tasks/{jid}/complete", json=done)
    out = m.call(pat, "describe_photo", {"id": m.ids[0]})["result"]
    assert out["isError"] and out["structuredContent"]["code"] == "GPU_BUDGET_EXCEEDED"
    other = m.token(["photos:read", "photos:describe"])
    assert m.ok(other, "describe_photo", {"id": m.ids[0]})["status"] == "queued"  # each token pays its own


@pytest.mark.integration
@pytest.mark.tc("MCP-RATE-010")
def test_rate_010_questions_at_once_do_not_overrun_the_budget(m):
    """回歸（複查 N5）：剩 1 秒時同時送 12 個問題，每個都看到還有額度。"""
    m.client.app.state.opa.vlm_wait_s = 0.3
    pat = m.token(["photos:read", "photos:describe"])
    tid = m.sql("select id from mcp_token order by created_at desc, id desc limit 1").scalar()
    m.sql(
        "insert into mcp_call_log(at, token_id, transport, method, status, gpu_ms)"
        " values (now(), :t, 'http', 'tools/call', 'ok', 599000)",
        t=tid,
    )
    gate, outs = threading.Barrier(8), []

    def go(i):
        gate.wait()
        outs.append(m.call(pat, "verify_photos", {"photo_ids": m.ids, "condition": f"有海 {i}"})["result"])

    ts = [threading.Thread(target=go, args=(i,)) for i in range(8)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    refused = [o["structuredContent"]["code"] for o in outs if o["isError"]]
    assert refused == ["GPU_BUDGET_EXCEEDED"] * 7
    assert m.sql("select count(*) from worker_task where kind='vlm_ask'").scalar() == 1


@pytest.mark.integration
@pytest.mark.tc("MCP-RATE-010")
def test_rate_010_waiting_questions_do_not_stand_before_the_person(m):
    m.client.app.state.opa.vlm_wait_s = 0.01
    pat = m.token(["photos:read", "photos:describe"])
    asked = [m.ok(pat, "describe_photo", {"id": a})["job_id"] for a in m.ids[:3]]
    for tid, kind in (("own", "vlm_ask"), ("approved", "apply")):  # later than the questions
        m.sql(
            "insert into worker_task(id, kind, lane, worker_id, payload, status, created_at)"
            " values (:i, :k, 'interactive', 'w1', '{}', 'pending', now() + interval '1 minute')",
            i=tid,
            k=kind,
        )
    head = {"worker_id": "w1", "boot_id": "b"}
    m.client.post("/worker-api/v1/register", json={**head, "roots": [{"alias": "photos", "mode": "ro"}]}, headers=m.ui)
    order = [m.client.post("/worker-api/v1/lease", json=head).json()["id"] for _ in range(5)]
    assert order == ["approved", "own", *asked]
