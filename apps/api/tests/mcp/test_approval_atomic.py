"""ADR-0066: an MCP proposal is only an invitation to review.

Disposable PostgreSQL and invented plans exclusively. No application credential or library is read.
Only the read-only downgrade test uses an isolated filesystem executor, on synthetic bytes under tmp_path.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest
from opagent_api.mcp_tools import plan_hash
from opagent_db.schema import approval, job, mcp_token, output_action, output_plan
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M
from sqlalchemy import insert, select, text, update
from sqlalchemy.exc import IntegrityError

pytestmark = [pytest.mark.integration, pytest.mark.security]
DIRECT = "/api/v1/output-plans/p"
DECISION = "/api/v1/approvals/a/decision"


@pytest.fixture
def proposal(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path, clock=FakeClock())
    aid = m.add("synthetic.jpg", thumb=False)
    with m.eng.begin() as c:
        c.execute(
            insert(mcp_token).values(
                id="t", seq=1, name="Demo", token_hash="fake", prefix="fake", scopes=["organize:propose"]
            )
        )
        c.execute(
            insert(job).values(
                id="j",
                workspace_id="default",
                kind="organize",
                status="awaiting_approval",
                plan_id="p",
                params={"worker_id": "w1"},
            )
        )
        c.execute(insert(output_plan).values(id="p", job_id="j", status="draft", summary={"copy": 1}))
        c.execute(
            insert(output_action).values(
                id="act",
                plan_id="p",
                seq=0,
                asset_id=aid,
                action="copy",
                src_alias="photos",
                src_rel="synthetic.jpg",
                dst_alias="sorted",
                dst_rel="new.jpg",
                src_hash="fake",
            )
        )
        params = {
            "origin": "mcp",
            "token_id": "t",
            "client": "Demo",
            "worker_id": "w1",
            "proposal_hash": plan_hash(c, "p"),
        }
        c.execute(update(job).where(job.c.id == "j").values(params=params))
    try:
        yield m
    finally:
        m.client.close()
        m.eng.dispose()
        m.client.app.state.opa.engine.dispose()


def _request(m, kind="apply", status="pending"):
    now = m.client.app.state.opa.clock.now()
    with m.eng.begin() as c:
        if kind == "undo":
            c.execute(update(output_plan).values(status="applied"))
            c.execute(update(job).values(status="completed"))
        c.execute(
            insert(approval).values(
                id="a",
                plan_id="p",
                kind=kind,
                plan_hash=plan_hash(c, "p"),
                token_id="t",
                client_name="Demo",
                status=status,
                created_at=now,
                expires_at=now + timedelta(minutes=30),
            )
        )


def _decide(m, decision="approve"):
    return m.client.post(DECISION, json={"decision": decision}, headers=m.ui)


def _untouched(m, kind="apply"):
    assert m.sql("select count(*) from worker_task").scalar_one() == 0
    assert m.sql("select status from job").scalar_one() == ("awaiting_approval" if kind == "apply" else "completed")
    assert m.sql("select status from output_plan").scalar_one() == ("draft" if kind == "apply" else "applied")


@pytest.mark.tc("ORG-046")
def test_read_only_move_is_visible_before_decision_and_only_a_copy_can_be_undone(proposal, tmp_path):
    import blake3
    from opagent_worker.agent import WorkerAgent

    m = proposal
    photos, sorted_dir = tmp_path / "ro-source", tmp_path / "rw-target"
    photos.mkdir()
    sorted_dir.mkdir()
    original, target = photos / "synthetic.jpg", sorted_dir / "new.jpg"
    data = b"isolated synthetic test"
    original.write_bytes(data)
    mtime = original.stat().st_mtime_ns
    with m.eng.begin() as c:
        c.execute(update(output_action).values(action="move", src_hash=blake3.blake3(data).hexdigest()))
        params = c.execute(select(job.c.params)).scalar_one()
        c.execute(
            update(job).values(
                params={**params, "action": "move", "worker_id": "w1", "proposal_hash": plan_hash(c, "p")}
            )
        )
    _request(m)
    body = m.client.get(DIRECT, headers=m.ui).json()
    assert body.get("read_only_moves") == 1
    assert body["actions"][0]["action"] == "move"
    r = _decide(m)
    assert r.status_code == 409 and r.json()["code"] == "MOVE_NOT_CONFIRMED"
    _untouched(m)
    r = m.client.post(DECISION, json={"decision": "approve", "move_confirmed": True}, headers=m.ui)
    assert r.status_code == 200
    task = m.sql("select payload from worker_task where kind='apply' and worker_id='w1'").scalar_one()
    roots = [
        {"alias": "photos", "path": str(photos), "mode": "ro"},
        {"alias": "sorted", "path": str(sorted_dir), "mode": "rw"},
    ]
    worker = WorkerAgent(m.client, roots, home=tmp_path / "offline-worker", worker_id="w1")
    try:
        executed = worker._do_apply(task)
        assert executed["results"][0]["downgraded"] is True
        assert target.read_bytes() == original.read_bytes() == data
        assert not (photos / ".opagent-trash").exists()
        assert worker._do_undo({"plan_id": "p"})["results"][0]["status"] == "undone"
        assert not target.exists()
        assert original.read_bytes() == data and original.stat().st_mtime_ns == mtime
    finally:
        worker.close()


@pytest.mark.tc("ORG-040")
@pytest.mark.parametrize(
    "case,code",
    [("ok", None), ("revoked", "TOKEN_REVOKED"), ("edited", "PLAN_STALE"), ("pending", "APPROVAL_REQUIRED")],
)
def test_draft_opened_from_activity_checks_proposal_without_exposing_credentials(proposal, case, code):
    m = proposal
    if case == "revoked":
        m.sql("update mcp_token set revoked_at=created_at")
    elif case == "edited":
        m.sql("update output_action set dst_rel='different.jpg'")
    elif case == "pending":
        _request(m)
    r = m.client.get(DIRECT, headers=m.ui)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body.get("origin") == "mcp"
    assert body.get("approval_blocker") == code
    assert "token_id" not in r.text and "proposal_hash" not in r.text and "client" not in r.text
    _untouched(m)
    assert m.sql("select count(*) from audit_log where action='proposal.apply'").scalar_one() == 0


@pytest.mark.tc("ORG-041")
@pytest.mark.parametrize(
    "op,formal",
    [
        ("symlink", False),
        ("hardlink", True),
        ("sidecar_xmp", True),
        ("sidecar_json", False),
        ("write_xmp", False),
        ("empty", True),
    ],
)
def test_old_proposals_cannot_be_approved_as_a_different_operation(proposal, op, formal):
    m = proposal
    with m.eng.begin() as c:
        if op == "empty":
            c.execute(output_action.delete())
        else:
            c.execute(update(output_action).values(action=op))
        params = c.execute(select(job.c.params)).scalar_one()
        c.execute(update(job).values(params={**params, "action": op, "proposal_hash": plan_hash(c, "p")}))
    if formal:
        _request(m)
    r = _decide(m) if formal else m.client.post(f"{DIRECT}/approve", headers=m.ui)
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "ACTION_UNSUPPORTED"
    _untouched(m)
    if formal:
        assert m.sql("select status from approval").scalar_one() == "pending"
    assert m.sql("select count(*) from audit_log where action='proposal.apply'").scalar_one() == 0


def _wait_for_plan(c):
    # Wait until the other transaction really needs this plan row. No sleep or wall-clock assumptions.
    query = text("""
        SELECT count(*) FROM pg_locks WHERE NOT granted AND pid IN (
          SELECT pid FROM pg_locks WHERE relation='output_plan'::regclass
            AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
        )
    """)
    for _ in range(3000):
        if c.execute(query).scalar_one():
            return
    pytest.fail("the decision never reached the held plan row")


@pytest.mark.tc("MCP-APPR-009")
@pytest.mark.parametrize("case", ["missing_ui", "pat", "no_hash", "changed", "revoked", "missing_grant"])
def test_direct_proposals_require_ui_and_unchanged_hashed_actions(proposal, case):
    m = proposal
    headers = dict(m.ui)
    if case == "missing_ui":
        headers = {}
    elif case == "pat":
        headers["Authorization"] = "Bearer opagent_pat_synthetic"
    elif case == "no_hash":
        m.sql("update job set params=params-'proposal_hash'")
    elif case == "changed":
        m.sql("update output_action set dst_rel='different.jpg'")
    elif case == "revoked":
        m.sql("update mcp_token set revoked_at=created_at")
    elif case == "missing_grant":
        m.sql("update job set params=params-'token_id'")
    r = m.client.post(f"{DIRECT}/approve", headers=headers)
    assert r.status_code == (403 if case in ("missing_ui", "pat") else 409), r.text
    if case in ("no_hash", "changed"):
        assert r.json()["code"] == "PLAN_STALE" and r.json()["fixes"]
    if case in ("revoked", "missing_grant"):
        assert r.json()["code"] == "TOKEN_REVOKED"
    _untouched(m)


@pytest.mark.tc("MCP-APPR-009")
def test_intact_direct_proposal_is_audited_and_move_still_needs_confirmation(proposal):
    m = proposal
    with m.eng.begin() as c:
        c.execute(update(output_action).values(action="move"))
        params = c.execute(select(job.c.params)).scalar_one()
        c.execute(update(job).values(params={**params, "proposal_hash": plan_hash(c, "p")}))
    r = m.client.post(f"{DIRECT}/approve", headers=m.ui)
    assert r.status_code == 409 and r.json()["code"] == "MOVE_NOT_CONFIRMED"
    _untouched(m)
    r = m.client.post(f"{DIRECT}/approve", json={"move_confirmed": True}, headers=m.ui)
    assert r.status_code == 200
    assert m.sql("select count(*) from worker_task where kind='apply'").scalar_one() == 1
    assert (
        m.sql(
            "select count(*) from audit_log where actor='user' and target='p' and action='proposal.apply'"
        ).scalar_one()
        == 1
    )


@pytest.mark.tc("MCP-APPR-010")
@pytest.mark.parametrize(
    "kind,status",
    [
        ("apply", "pending"),
        ("apply", "rejected"),
        ("apply", "expired"),
        ("apply", "stale"),
        ("undo", "pending"),
        ("undo", "rejected"),
    ],
)
def test_existing_decision_cannot_be_bypassed_using_direct_plan_route(proposal, kind, status):
    m = proposal
    _request(m, kind, status)
    r = m.client.post(f"{DIRECT}/{'approve' if kind == 'apply' else 'undo'}", headers=m.ui)
    assert r.status_code == 409 and r.json()["code"] == "APPROVAL_REQUIRED", r.text
    _untouched(m, kind)
    assert m.sql("select status from approval").scalar_one() == status


@pytest.mark.tc("MCP-APPR-011")
@pytest.mark.parametrize(
    "event,error,status",
    [
        ("change", "PLAN_STALE", "stale"),
        ("expiry", "APPROVAL_EXPIRED", "expired"),
        ("revoke", "TOKEN_REVOKED", "stale"),
    ],
)
def test_recheck_after_waiting_on_plan_lock(proposal, event, error, status):
    m = proposal
    _request(m)
    with ThreadPoolExecutor(1) as pool:
        with m.eng.begin() as c:
            c.execute(select(output_plan).with_for_update()).all()
            future = pool.submit(_decide, m)
            _wait_for_plan(c)
            if event == "expiry":
                m.client.app.state.opa.clock.advance(1801)
            elif event == "revoke":
                c.execute(update(mcp_token).values(revoked_at=m.client.app.state.opa.clock.now()))
            else:
                c.execute(update(output_action).values(dst_rel="changed-under-lock.jpg"))
        r = future.result(timeout=10)
    assert r.status_code == 409 and r.json()["code"] == error, r.text
    assert m.sql("select status from approval").scalar_one() == status
    _untouched(m)


@pytest.mark.tc("MCP-APPR-012")
@pytest.mark.parametrize("kind", ["apply", "undo"])
def test_audit_failure_cannot_leave_work_queued(proposal, kind):
    m = proposal
    _request(m, kind)
    m.sql("alter table audit_log add constraint fail_test_audit check (target != 'p')")
    with pytest.raises(IntegrityError):
        _decide(m)
    assert m.sql("select status from approval").scalar_one() == "pending"
    _untouched(m, kind)


@pytest.mark.tc("MCP-APPR-013")
def test_only_one_concurrent_decision_can_commit(proposal):
    m = proposal
    _request(m)
    with ThreadPoolExecutor(2) as pool:
        with m.eng.begin() as c:
            c.execute(select(output_plan).with_for_update()).all()
            accept = pool.submit(_decide, m)
            _wait_for_plan(c)
            refuse = pool.submit(_decide, m, "reject")
            # The competing transaction must either block or commit before the first is allowed to continue.
            for _ in range(3000):
                if (
                    c.execute(
                        text("""
                    SELECT count(*) FROM pg_locks WHERE NOT granted AND pid IN (
                      SELECT pid FROM pg_locks WHERE database=(SELECT oid FROM pg_database WHERE datname=current_database())
                    )
                """)
                    ).scalar_one()
                    >= 2
                    or refuse.done()
                ):
                    break
            else:
                pytest.fail("the second decision never reached the contested row")
        responses = [f.result(timeout=10) for f in (accept, refuse)]
    assert sorted(r.status_code for r in responses) == [200, 409]
    assert next(r for r in responses if r.status_code == 409).json()["code"] == "APPROVAL_NOT_PENDING"
    status = m.sql("select status from approval").scalar_one()
    assert status in ("approved", "rejected")
    assert m.sql("select count(*) from audit_log where target='p'").scalar_one() == 1
    assert m.sql("select count(*) from worker_task").scalar_one() == int(status == "approved")


def _capacity(m, free):
    # A second output root and the model volume cannot cover a shortage on 'sorted'.
    data = {"models": 99999999, "output:inbox": 99999999}
    if free is not None:
        data["output:sorted"] = free
    import json

    m.sql("update worker set disk_free=cast(:data as jsonb) where id='w1'", data=json.dumps(data))
    m.sql("update asset set size_bytes=1024")


def _volume_report(m, groups):
    data = {"worker_id": "w1", "disk_free": {"output:sorted": 1500, "output:inbox": 1700}}
    if groups is not None:
        data["output_volumes"] = groups
    assert m.client.post("/worker-api/v1/heartbeat", json=data).is_success


@pytest.mark.tc("ORG-SPACE-006")
def test_two_destinations_share_the_smaller_free_capacity_in_one_plan(proposal):
    m = proposal
    _capacity(m, 1500)
    _volume_report(m, {"sorted": 1, "inbox": 1})
    m.sql("""insert into output_action(id,plan_id,seq,asset_id,action,src_alias,src_rel,dst_alias,dst_rel,src_hash)
             select 'other','p',1,asset_id,'copy',src_alias,src_rel,'inbox','other.jpg','fake'
             from output_action where id='act'""")
    rows = m.client.get(DIRECT, headers=m.ui).json()["output_space"]
    assert [r["root"] for r in rows] == ["inbox", "sorted"]
    assert all(r["insufficient"] for r in rows)
    assert all(r["free_bytes"] == 1500 and r["shared_required_bytes"] == 2048 for r in rows)
    assert all(r["required_bytes"] == 1024 for r in rows)
    params = {"worker_id": "w1", "plan_id": "p"}
    pre = m.client.post("/api/v1/preflight", headers=m.ui, json={"action": "output.apply", "params": params}).json()
    assert any(b["code"] == "DISK_INSUFFICIENT_OUTPUT" and b["params"]["req"] == 2048 for b in pre["blockers"])
    for groups in ({"sorted": 1, "inbox": 2}, None):
        _volume_report(m, groups)
        rows = m.client.get(DIRECT, headers=m.ui).json()["output_space"]
        assert all(not r["insufficient"] and "shared_required_bytes" not in r for r in rows)


@pytest.mark.tc("ORG-SPACE-007")
def test_reserved_bytes_on_sibling_root_block_approval_without_leaking_the_sibling(proposal):
    m = proposal
    _capacity(m, 1500)
    _volume_report(m, {"sorted": 1, "inbox": 1})
    m.sql("""insert into job (id, workspace_id, kind, status, params)
             values ('prior', 'default', 'organize', 'applying', '{}')""")
    m.sql("insert into output_plan (id,job_id,status,summary) values ('prior-p','prior','applying','{}')")
    m.sql("""insert into output_action(id,plan_id,seq,asset_id,action,src_alias,src_rel,dst_alias,dst_rel,src_hash)
             select 'other','prior-p',1,asset_id,'copy',src_alias,src_rel,'inbox','earlier.jpg','fake'
             from output_action where id='act'""")
    m.sql("""insert into worker_task(id,kind,status,worker_id,job_id,payload)
             values ('reserved','apply','leased','w1','prior','{"plan_id":"prior-p"}')""")
    result = m.client.post(DIRECT + "/approve", headers=m.ui, json={})
    assert result.status_code == 409, result.text
    assert "inbox" not in result.text and "earlier.jpg" not in result.text
    blocker = result.json()["blockers"][0]
    assert blocker["code"] == "DISK_INSUFFICIENT_OUTPUT"
    assert blocker["details"]["queued_bytes"] == 1024
    assert m.sql("select count(*) from worker_task where job_id='j'").scalar_one() == 0
    _volume_report(m, {"sorted": 2, "inbox": 1})
    assert m.client.post(DIRECT + "/approve", headers=m.ui, json={}).is_success


@pytest.mark.tc("ORG-SPACE-002")
@pytest.mark.parametrize("op", ["copy", "move"])
@pytest.mark.parametrize("free", [None, 0, 2048])
def test_plan_shows_output_bytes_for_its_worker_and_root(proposal, op, free):
    m = proposal
    _capacity(m, free)
    m.sql("update output_action set action=:op", op=op)
    plan = m.client.get(DIRECT, headers=m.ui).json()
    assert plan.get("output_space") == [
        {
            "root": "sorted",
            "required_bytes": 1024,
            "queued_bytes": 0,
            "free_bytes": free,
            "insufficient": free is not None and free < 1024,
        }
    ]


@pytest.mark.tc("ORG-SPACE-002")
def test_trash_is_not_billed_as_a_media_copy(proposal):
    m = proposal
    _capacity(m, 0)
    m.sql("update output_action set action='trash'")
    assert m.client.get(DIRECT, headers=m.ui).json().get("output_space") == []


@pytest.mark.tc("ORG-SPACE-003")
@pytest.mark.parametrize("formal", [True, False])
def test_capacity_is_rechecked_in_the_decision_transaction(proposal, formal):
    m = proposal
    _capacity(m, 2048)
    if formal:
        _request(m)
    assert m.client.get(DIRECT, headers=m.ui).status_code == 200
    _capacity(m, 512)
    r = _decide(m) if formal else m.client.post(DIRECT + "/approve", headers=m.ui, json={})
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "PREFLIGHT_BLOCKED"
    block = r.json()["blockers"][0]
    assert block["code"] == "DISK_INSUFFICIENT_OUTPUT"
    assert block["details"]["free_bytes"] == 512
    assert block["fixes"][0]["primary"]
    _untouched(m)
    if formal:
        assert m.sql("select status from approval").scalar_one() == "pending"
        assert _decide(m, "reject").status_code == 200


@pytest.mark.tc("ORG-SPACE-003")
@pytest.mark.parametrize("state", ["pending", "queued", "leased"])
def test_preflight_and_enforcement_reserve_queued_output_only_for_the_same_worker_and_root(proposal, state):
    m = proposal
    _capacity(m, 1500)
    m.sql("""insert into job (id, workspace_id, kind, status, params)
             values ('prior', 'default', 'organize', 'applying', '{}')""")
    m.sql("insert into output_plan (id,job_id,status,summary) values ('prior-p','prior','applying','{}')")
    m.sql("""insert into output_action(id,plan_id,seq,asset_id,action,src_alias,src_rel,dst_alias,dst_rel,src_hash)
             select 'other','prior-p',1,asset_id,'copy',src_alias,src_rel,'sorted','earlier.jpg','fake'
             from output_action where id='act'""")
    m.sql(
        """insert into worker_task(id,kind,status,worker_id,job_id,payload)
             values ('reserved','apply',:state,'w1','prior','{"plan_id":"prior-p"}')""",
        state=state,
    )
    detail = m.client.get(DIRECT, headers=m.ui).json()
    assert detail.get("output_space") == [
        {"root": "sorted", "required_bytes": 1024, "queued_bytes": 1024, "free_bytes": 1500, "insufficient": True}
    ]
    params = {"worker_id": "w1", "plan_id": "p"}
    pre = m.client.post("/api/v1/preflight", headers=m.ui, json={"action": "output.apply", "params": params}).json()
    assert "DISK_INSUFFICIENT_OUTPUT" in [x["code"] for x in pre["blockers"]]
    assert m.client.post(DIRECT + "/approve", headers=m.ui, json={}).status_code == 409
    assert m.sql("select count(*) from worker_task where job_id='j'").scalar_one() == 0
    m.sql("update output_action set dst_alias='inbox' where id='other'")
    fresh = m.client.post(
        "/api/v1/preflight",
        headers=m.ui,
        json={"action": "output.apply", "params": params, "fingerprint": pre["fingerprint"]},
    ).json()
    assert not fresh["cached"] and fresh["fingerprint"] != pre["fingerprint"]
    assert "DISK_INSUFFICIENT_OUTPUT" not in [x["code"] for x in fresh["blockers"]]
    assert m.client.get(DIRECT, headers=m.ui).json()["output_space"][0]["queued_bytes"] == 0
    m.sql("update output_action set dst_alias='sorted' where id='other'")
    m.sql("update worker_task set status='done' where id='reserved'")
    assert m.client.get(DIRECT, headers=m.ui).json()["output_space"][0]["insufficient"] is False
    assert m.client.post(DIRECT + "/approve", headers=m.ui, json={}).status_code == 200


@pytest.mark.tc("ORG-SPACE-003")
def test_two_approvals_compete_for_the_same_capacity(proposal):
    from threading import Barrier

    m = proposal
    _capacity(m, 1500)
    m.sql("""insert into job (id, workspace_id, kind, status, params)
             values ('other-job', 'default', 'organize', 'awaiting_approval', '{"worker_id":"w1"}')""")
    m.sql("""insert into output_plan (id,job_id,status,summary)
             values ('other-p','other-job','draft','{"copy": 1}')""")
    m.sql("""insert into output_action(id,plan_id,seq,asset_id,action,src_alias,src_rel,dst_alias,dst_rel,src_hash)
             select 'other','other-p',1,asset_id,'copy',src_alias,src_rel,'sorted','other.jpg','fake'
             from output_action where id='act'""")
    barrier = Barrier(2)

    def approve(pid):
        barrier.wait(timeout=10)
        return m.client.post(f"/api/v1/output-plans/{pid}/approve", headers=m.ui, json={})

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(approve, ["p", "other-p"]))
    assert sorted(r.status_code for r in responses) == [200, 409]
    assert next(r for r in responses if r.status_code == 409).json()["blockers"][0]["code"] == (
        "DISK_INSUFFICIENT_OUTPUT"
    )
    assert m.sql("select count(*) from worker_task where kind='apply'").scalar_one() == 1
    assert m.sql("select count(*) from output_plan where status='draft'").scalar_one() == 1
