"""MCP plan request guards. Only disposable PostgreSQL and invented actions. No Worker attached."""

import hashlib
import json
from concurrent.futures import ThreadPoolExecutor

import pytest
from opagent_api.mcp_tools import plan_hash
from opagent_db.schema import job, mcp_token, output_action, output_plan
from opagent_testing.mcp_harness import M
from sqlalchemy import select, text, update

pytestmark = [pytest.mark.integration, pytest.mark.security]


@pytest.fixture
def proposal(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path)
    try:
        m.add("album/a.jpg", thumb=False)
        m.add("album/b.jpg", thumb=False)
        m.index()
        m.settings(allow_apply_requests=True)
        pat = m.token(
            ["organize:propose"], folders=[{"source": "photos", "path": "album"}, {"source": "sorted", "path": "Trip"}]
        )
        tid = m.last_token["id"]
        m.sql("update mcp_token set scopes=array_append(scopes,'organize:apply') where id=:tid", tid=tid)
        plan = m.ok(
            pat,
            "propose_organize",
            {
                "scope": {"filters": {}},
                "action": "copy",
                "target": {"source": "sorted", "path": "Trip"},
                "path_template": "{stem}{ext}",
            },
        )
        assert plan["summary"]["total"] == 2
        yield m, pat, tid, plan["plan_id"]
    finally:
        m.client.close()
        m.eng.dispose()
        m.client.app.state.opa.engine.dispose()


def _old_snapshot(c, pid):
    # The previous format sealed all actions but omitted the machine interpreting their root aliases.
    rows = c.execute(
        select(
            output_action.c.seq,
            output_action.c.id,
            output_action.c.asset_id,
            output_action.c.payload,
            output_action.c.action,
            output_action.c.src_alias,
            output_action.c.src_rel,
            output_action.c.dst_alias,
            output_action.c.dst_rel,
            output_action.c.src_hash,
        )
        .where(output_action.c.plan_id == pid)
        .order_by(output_action.c.seq)
    ).all()
    return hashlib.sha256(json.dumps([list(r) for r in rows], sort_keys=True, default=str).encode()).hexdigest()


def _no_work(m):
    assert m.sql("select count(*) from worker_task where kind in ('apply','undo')").scalar_one() == 0


@pytest.mark.tc("MCP-PROP-008")
@pytest.mark.parametrize("case", ["worker", "unbound", "legacy"])
def test_proposal_and_formal_request_bind_worker_identity(proposal, case):
    m, pat, _, pid = proposal
    original = m.ok(pat, "apply_organize", {"plan_id": pid})["approval_id"]
    with m.eng.begin() as c:
        params = dict(c.execute(select(job.c.params).where(job.c.plan_id == pid)).scalar_one())
        assert params["worker_id"] == "w1"
        if case == "worker":
            params["worker_id"] = "other"
        elif case == "unbound":
            params.pop("worker_id")
        else:
            params["proposal_hash"] = _old_snapshot(c, pid)
        c.execute(update(job).where(job.c.plan_id == pid).values(params=params))
        assert plan_hash(c, pid) != params["proposal_hash"]
    r = m.call(pat, "apply_organize", {"plan_id": pid})["result"]
    assert r.get("isError") and r["structuredContent"]["code"] == "PLAN_STALE"
    assert m.sql("select status from approval where id=:aid", aid=original).scalar_one() == "stale"
    assert m.sql("select count(*) from approval").scalar_one() == 1
    _no_work(m)


def _wait_for_plan(c):
    # Wait for a true blocked row, not a fixed delay between two requests.
    for _ in range(3000):
        if c.execute(
            text("""
            select count(*) from pg_locks where not granted and pid in (
                select pid from pg_locks where relation='output_plan'::regclass
                  and database=(select oid from pg_database where datname=current_database())
            )
        """)
        ).scalar_one():
            return
    pytest.fail("request did not reach the plan lock")


def _during_lock(proposal, change, kind):
    m, pat, tid, pid = proposal
    if kind == "undo":
        m.sql("update output_plan set status='applied' where id=:pid", pid=pid)
        m.sql("update job set status='completed' where plan_id=:pid", pid=pid)
    with ThreadPoolExecutor(max_workers=1) as pool:
        with m.eng.begin() as c:
            c.execute(select(output_plan.c.id).where(output_plan.c.id == pid).with_for_update()).one()
            waiting = pool.submit(m.call, pat, f"{kind}_organize", {"plan_id": pid})
            _wait_for_plan(c)
            change(c, tid, pid)
        result = waiting.result(timeout=15)["result"]
    assert result.get("isError") and result["structuredContent"]["code"] == "NOT_FOUND", result
    assert "summary" not in result["structuredContent"] and "approval_id" not in result["structuredContent"]
    assert "outside" not in str(result)
    assert m.sql("select count(*) from approval").scalar_one() == 0
    _no_work(m)


@pytest.mark.tc("MCP-PROP-009")
@pytest.mark.parametrize("kind,field", [("apply", "src_rel"), ("apply", "dst_rel"), ("undo", "dst_rel")])
def test_scope_is_checked_for_every_locked_action_including_unseen_pages(proposal, kind, field):
    def change(c, _tid, pid):
        c.execute(
            update(output_action)
            .where(output_action.c.plan_id == pid, output_action.c.seq == 1)
            .values({field: "outside/b.jpg"})
        )

    _during_lock(proposal, change, kind)


@pytest.mark.tc("MCP-PROP-010")
@pytest.mark.parametrize("case", ["narrow", "revoke", "drop_apply"])
def test_access_change_while_request_waits_cannot_create_a_request(proposal, case):
    def change(c, tid, _pid):
        if case == "narrow":
            op = update(mcp_token).values(folder_scopes=[{"source": "photos", "path": "album"}])
        elif case == "revoke":
            op = update(mcp_token).values(revoked_at=mcp_token.c.created_at)
        else:
            op = update(mcp_token).values(scopes=["organize:propose"])
        c.execute(op.where(mcp_token.c.id == tid))

    _during_lock(proposal, change, "apply")
