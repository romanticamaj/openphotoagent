"""Two real PostgreSQL transactions must never fork a draft or touch a closed one (ADR-0066).

No Worker, user media, approval credentials or execution. All actions are fictitious moves so that even the
pre-fix tests can only reach the confirmation guard. The isolated test transitions rows to model a competing writer.
"""

from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from opagent_db.schema import automation, job, job_item, output_action, output_plan, review
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M
from sqlalchemy import insert, select, text, update

pytestmark = pytest.mark.integration
BASE = "/api/v1/output-plans"
FIRST = "first"
JID = "demo-job"


@pytest.fixture
def draft(embedded_pg, tmp_path):
    m = M(embedded_pg.dsn, tmp_path, clock=FakeClock())
    ids = [m.add(f"{i}.jpg", category="other", thumb=False) for i in range(2)]
    m.index()
    params = {
        "source_id": m.src,
        "preset": "by-content-12",
        "action": "move",
        "target": {"root_alias": "sorted", "sub_path": ""},
    }
    with m.eng.begin() as c:
        c.execute(
            insert(job).values(
                id=JID,
                workspace_id="default",
                kind="organize",
                status="awaiting_approval",
                plan_id=FIRST,
                params=params,
            )
        )
        c.execute(insert(output_plan).values(id=FIRST, job_id=JID, status="draft", summary={"move": 2}))
        for i, aid in enumerate(ids):
            rid = c.execute(text("select id from result where asset_id=:a"), {"a": aid}).scalar_one()
            c.execute(
                insert(job_item).values(
                    id=f"item{i}",
                    job_id=JID,
                    asset_id=aid,
                    root_alias="photos",
                    rel=f"{i}.jpg",
                    status="done",
                    result_id=rid,
                )
            )
            c.execute(
                insert(review).values(
                    id=f"review{i}",
                    job_id=JID,
                    asset_id=aid,
                    result_id=rid,
                    status="pending",
                    reason="low_confidence",
                    suggested={"category": "other"},
                )
            )
            c.execute(
                insert(output_action).values(
                    id=f"action{i}",
                    plan_id=FIRST,
                    seq=i,
                    asset_id=aid,
                    action="move",
                    src_alias="photos",
                    src_rel=f"{i}.jpg",
                    dst_alias="sorted",
                    dst_rel=f"其他/{i}.jpg",
                    src_hash=f"fake{i}",
                )
            )
    try:
        yield m
    finally:
        assert m.sql("select count(*) from worker_task where kind in ('apply','undo')").scalar_one() == 0
        m.eng.dispose()
        m.client.close()
        m.client.app.state.opa.engine.dispose()


def _post(m, path, **body):
    return m.client.post(path, json=body, headers=m.ui)


def _correct(m, i):
    return _post(m, f"/api/v1/reviews/review{i}", action="correct", category="pets")


def _hold(c):
    c.execute(select(output_plan.c.id).where(output_plan.c.id == FIRST).with_for_update()).all()
    c.execute(select(output_action.c.id).where(output_action.c.plan_id == FIRST).with_for_update()).all()


def _wait_for_contenders(c, count):
    # Synchronise on actual row contention, never on elapsed time or a guessed delay. pg_locks is not a
    # transaction-level statistics snapshot. Restrict observation to this test's private database.
    waiting = text("""
        SELECT count(DISTINCT pid) FROM pg_locks
        WHERE NOT granted AND pid IN (
            SELECT pid FROM pg_locks WHERE relation='output_plan'::regclass
              AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
        )
    """)
    for _ in range(3000):
        if c.execute(waiting).scalar_one() >= count:
            return
    pytest.fail("competing requests did not reach the locked plan")


@pytest.mark.tc("REV-015")
def test_two_corrections_rebuild_one_current_draft(draft):
    m = draft
    with ThreadPoolExecutor(2) as pool:
        with m.eng.begin() as c:
            _hold(c)
            futures = [pool.submit(_correct, m, i) for i in range(2)]
            _wait_for_contenders(c, 2)
        assert [f.result(timeout=10).status_code for f in futures] == [200, 200]
    current = m.sql("select plan_id from job where id=:j", j=JID).scalar_one()
    assert current != FIRST
    assert m.sql("select id from output_plan where status='draft'").scalars().all() == [current]
    assert m.sql("select count(*) from output_plan where status='superseded'").scalar_one() == 2
    assert m.sql("select dst_rel from output_action where plan_id=:p order by seq", p=current).scalars().all() == [
        "動物/2025/0.jpg",
        "動物/2025/1.jpg",
    ]  # by-content-12 uses {category}/{taken_at:%Y}/{stem}{ext}
    assert m.sql("select count(*) from review where status='corrected'").scalar_one() == 2


@pytest.mark.security
@pytest.mark.tc("REV-016")
@pytest.mark.parametrize("closed", ["applying", "discarded"])
@pytest.mark.parametrize("bulk", [False, True])
def test_a_late_review_cannot_change_a_closed_plan(draft, closed, bulk):
    m = draft
    before = m.sql("select * from output_action order by seq").all()
    with ThreadPoolExecutor(1) as pool:
        with m.eng.begin() as c:
            _hold(c)
            if bulk:
                request = pool.submit(_post, m, f"/api/v1/jobs/{JID}/reviews/skip-rest")
            else:
                request = pool.submit(_correct, m, 0)
            _wait_for_contenders(c, 1)
            if closed == "applying":
                c.execute(update(output_plan).where(output_plan.c.id == FIRST).values(status="applying"))
                c.execute(update(job).where(job.c.id == JID).values(status="applying"))
            else:
                c.execute(
                    text("update job set status='completed', params=params||'{\"outcome\":\"discarded\"}'::jsonb")
                )
        assert request.result(timeout=10).status_code == 200
    assert m.sql("select * from output_action order by seq").all() == before
    assert m.sql("select plan_id from job where id=:j", j=JID).scalar_one() == FIRST
    assert m.sql("select status from output_plan").scalar_one() == ("draft" if closed == "discarded" else "applying")
    assert m.sql("select count(*) from review where status!='pending'").scalar_one() == (2 if bulk else 1)


def _other_plan(m):
    m.sql("insert into output_plan(id,job_id,status,summary) values('other',:j,'draft','{}')", j=JID)


def _no_longer_actionable(m):
    for action in ("approve", "discard"):
        r = _post(m, f"{BASE}/{FIRST}/{action}")
        assert r.status_code == 409 and r.json()["code"] == "PLAN_NOT_DRAFT", r.text
    assert m.client.get(f"{BASE}/{FIRST}", headers=m.ui).json()["status"] == "superseded"
    assert m.sql("select status from job where id=:j", j=JID).scalar_one() == "awaiting_approval"


@pytest.mark.security
@pytest.mark.tc("REV-017")
def test_stale_draft_rejected_even_if_old_row_is_marked_draft(draft):
    m = draft
    _other_plan(m)
    m.sql("update job set plan_id='other' where id=:j", j=JID)
    _no_longer_actionable(m)
    assert m.client.get(f"{BASE}/other", headers=m.ui).json()["status"] == "draft"


@pytest.mark.security
@pytest.mark.tc("REV-018")
def test_missing_legacy_pointer_only_safe_for_a_unique_plan(draft):
    m = draft
    m.sql("update job set plan_id=NULL where id=:j", j=JID)
    r = _post(m, f"{BASE}/{FIRST}/approve")
    assert r.status_code == 409 and r.json()["code"] == "MOVE_NOT_CONFIRMED"
    _other_plan(m)
    _no_longer_actionable(m)


@pytest.mark.security
@pytest.mark.tc("REV-019")
def test_watch_cannot_finish_an_applying_job_and_retries_new_files(draft, sandbox_tree):
    from opagent_core.watch import Debouncer
    from opagent_worker.watcher import WatchManager, _Watch

    m = draft
    with m.eng.begin() as c:
        params = c.execute(select(job.c.params).where(job.c.id == JID)).scalar_one()
        c.execute(update(job).where(job.c.id == JID).values(params={**params, "origin": "watch"}))
        rule = {"preset": "by-date", "target": {"root_alias": "sorted", "sub_path": ""}}
        c.execute(
            insert(automation).values(
                id="auto",
                workspace_id="default",
                source_id=m.src,
                name="demo",
                enabled=True,
                trigger={"kind": "watch"},
                steps=[{"organize": rule}],
            )
        )
    debounce = Debouncer(debounce_s=1, stable_s=0)
    manager = WatchManager(SimpleNamespace(client=m.client), clock=lambda: 0)
    manager._watches[m.src] = _Watch(m.src, sandbox_tree.photos, "poll", "local", debounce, 30)
    for name in ("new-a.jpg", "new-b.jpg"):
        (sandbox_tree.photos / name).write_bytes(b"synthetic")
        debounce.event(name, now=0)
    with ThreadPoolExecutor(1) as pool:
        with m.eng.begin() as c:
            _hold(c)
            attempt = pool.submit(manager.tick, 1)
            _wait_for_contenders(c, 1)
            c.execute(update(output_plan).where(output_plan.c.id == FIRST).values(status="applying"))
            c.execute(update(job).where(job.c.id == JID).values(status="applying"))
        assert attempt.result(timeout=10) == 0
    assert manager.pending() == 2
    assert m.sql("select status from job where id=:j", j=JID).scalar_one() == "applying"
    assert m.sql("select status from output_plan where id=:p", p=FIRST).scalar_one() == "applying"
    m.sql("update output_plan set status='applied' where id=:p", p=FIRST)
    m.sql("update job set status='completed' where id=:j", j=JID)
    assert manager.tick(2) == 2 and manager.pending() == 0
    assert m.sql("select count(*) from worker_task where kind='scan'").scalar_one() == 1
