"""Expiry, owner and capability gates of a local video copy (ADR-0079)."""

import pytest
from opagent_db.schema import worker_task
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M
from sqlalchemy import insert

BASE = "/worker-api/v1"
KINDS = ["video_copy_prepare", "apply", "undo"]
pytestmark = [pytest.mark.integration, pytest.mark.security]


@pytest.fixture
def lib(embedded_pg, tmp_path):
    clock = FakeClock()
    m = M(embedded_pg.dsn, tmp_path, clock=clock)
    m.clock = clock
    yield m
    m.eng.dispose()


def register(m, wid="w1", boot="app", copy=True, replay=True):
    data = {
        "worker_id": wid,
        "boot_id": boot,
        "roots": [{"alias": "photos"}, {"alias": "sorted", "mode": "rw"}],
        "output_replay": replay,
    }
    if copy is not None:
        data["video_copy_v1"] = copy
    res = m.client.post(f"{BASE}/register", json=data)
    assert res.status_code == 200, res.text


def enqueue(m, kind, *, tid="task", owner="w1", extra=None):
    payload = {"local_only": True, "video_copy": True, "plan_id": "p", **(extra or {})}
    if kind == "video_copy_prepare":
        payload.update(boot_id="app", items=[{"video_id": "v", "generation": "g"}])
    with m.eng.begin() as c:
        c.execute(insert(worker_task).values(id=tid, kind=kind, worker_id=owner, payload=payload, status="pending"))


def lease(m, kind, wid="w1", boot="app"):
    return m.client.post(f"{BASE}/lease", json={"worker_id": wid, "boot_id": boot, "only_kinds": [kind]})


def progress(m, tid):
    res = m.client.post(f"{BASE}/tasks/{tid}/progress", json={})
    assert res.status_code == 200, res.text
    return res.json()["status"]


@pytest.mark.tc("VID-LEASE-001")
def test_optional_video_capability_is_not_inferred_from_replay(lib):
    register(lib, copy=None)
    assert not lib.sql("select capabilities from worker where id='w1'").scalar_one().get("video_copy_v1")
    register(lib)
    assert lib.sql("select capabilities from worker where id='w1'").scalar_one().get("video_copy_v1") is True


@pytest.mark.tc("VID-LEASE-002")
@pytest.mark.parametrize("kind", KINDS)
def test_lease_requires_capable_registered_owner_and_current_boot(lib, kind):
    enqueue(lib, kind)
    register(lib, copy=None)
    assert lease(lib, kind).status_code == 204
    register(lib, replay=False)
    assert lease(lib, kind).status_code == 204
    register(lib, wid="other")
    assert lease(lib, kind, wid="other").status_code == 204
    register(lib)
    assert lease(lib, kind, boot="wrong").status_code == 204
    assert lease(lib, kind).status_code == 200


@pytest.mark.tc("VID-LEASE-002")
@pytest.mark.parametrize("kind", KINDS)
def test_missing_owner_or_local_flag_never_routes_to_an_available_worker(lib, kind):
    register(lib)
    enqueue(lib, kind, tid="orphan", owner=None)
    enqueue(lib, kind, tid="malformed", extra={"local_only": False})
    assert lease(lib, kind).status_code == 204


@pytest.mark.tc("VID-LEASE-003")
@pytest.mark.parametrize("kind", KINDS)
def test_expired_lease_cannot_renew_or_finish_before_the_sweep(lib, kind):
    register(lib)
    enqueue(lib, kind)
    task = lease(lib, kind).json()
    lib.clock.advance(97)
    assert progress(lib, task["id"]) == "ok"
    lib.clock.advance(120)
    assert progress(lib, task["id"]) == "ignored"
    end = lib.client.post(f"{BASE}/tasks/{task['id']}/complete", json={"ok": False, "result": {}})
    assert end.json() == {"status": "ignored"}
    assert lib.sql("select status from worker_task where id='task'").scalar_one() == "leased"


@pytest.mark.tc("VID-LEASE-004")
@pytest.mark.parametrize("kind", KINDS)
def test_reboot_invalidates_current_writer_and_fences_a_replay(lib, kind):
    register(lib)
    enqueue(lib, kind)
    old = lease(lib, kind).json()
    register(lib, boot="next")
    assert progress(lib, old["id"]) == "ignored"
    lib.clock.advance(121)
    assert lib.client.post(f"{BASE}/sweep").is_success
    register(lib, wid="other")
    assert lease(lib, kind, wid="other").status_code == 204
    new = lease(lib, kind, boot="next").json()
    assert old["id"] != new["id"] and new["id"].startswith("task~")
    assert lib.sql("select count(*) from operation where id='task'").scalar_one() == 1
    if kind == "video_copy_prepare":
        assert new["payload"]["boot_id"] == "next"
        assert new["payload"]["items"] == old["payload"]["items"]
    assert progress(lib, old["id"]) == "ignored"
    assert progress(lib, new["id"]) == "ok"
    register(lib, boot="next", copy=False)
    assert progress(lib, new["id"]) == "ignored"
