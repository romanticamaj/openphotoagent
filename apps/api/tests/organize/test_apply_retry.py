"""What was not organised can be tried again: as a new plan a person approves, never by itself (ORG-058, invariant 3)."""

import pytest

from .test_apply_breaks import _idle, _photos, _ready, _sql

UI = {"X-OPA-UI": "1"}


def _blocked(pg, tree, tmp):
    """One of four files cannot be written: a file stands where its folder has to be."""
    client, w, jid, pid = _ready(pg, tree, tmp)
    _sql(pg.dsn, "update output_action set dst_rel='late/x.jpg' where plan_id=:p and seq=1", p=pid)
    (tree.sorted / "late").write_bytes(b"in the way")
    client.post(f"/api/v1/output-plans/{pid}/approve", json={})
    _idle(w)
    plan = client.get(f"/api/v1/output-plans/{pid}").json()
    assert (plan["status"], plan["outcome"]["failed"]) == ("partially_applied", 1)
    return client, w, pid, plan


@pytest.mark.integration
@pytest.mark.security
@pytest.mark.tc("ORG-058")
def test_org_058_the_failed_files_become_a_new_plan_to_approve(embedded_pg, sandbox_tree, tmp_path):
    client, w, pid, plan = _blocked(embedded_pg, sandbox_tree, tmp_path)
    assert plan["retryable"] == 1
    (sandbox_tree.sorted / "late").unlink()
    before = _photos(sandbox_tree)
    r = client.post(f"/api/v1/output-plans/{pid}/retry", headers=UI)
    assert r.status_code == 201 and r.json()["count"] == 1
    new = client.get(f"/api/v1/output-plans/{r.json()['plan_id']}").json()
    failed = next(a for a in plan["actions"] if a["status"] == "failed")
    assert new["status"] == "draft" and new["id"] != pid
    assert [(a["src_rel"], a["dst_rel"], a["action"]) for a in new["actions"]] == [
        (failed["src_rel"], "late/x.jpg", "copy")
    ]
    _idle(w)
    assert _photos(sandbox_tree) == before  # nothing is written before the approval
    # asked again: the same draft, not a second one
    assert client.post(f"/api/v1/output-plans/{pid}/retry", headers=UI).json()["plan_id"] == new["id"]
    assert client.post(f"/api/v1/output-plans/{new['id']}/approve", json={}).status_code == 200
    _idle(w)
    assert client.get(f"/api/v1/output-plans/{new['id']}").json()["status"] == "applied"
    assert (sandbox_tree.sorted / "late" / "x.jpg").exists()
    # done by the other plan: this one leads there and does not offer it again
    old = client.get(f"/api/v1/output-plans/{pid}").json()
    assert old["retried"] == {"plan_id": new["id"], "status": "applied"} and "retryable" not in old
    assert client.post(f"/api/v1/output-plans/{pid}/retry", headers=UI).json()["code"] == "NOTHING_TO_RETRY"
    # each plan undoes its own files only
    assert client.post(f"/api/v1/output-plans/{new['id']}/undo").status_code == 200
    _idle(w)
    assert _photos(sandbox_tree) == before
    assert client.get(f"/api/v1/output-plans/{pid}").json()["status"] == "partially_applied"


@pytest.mark.integration
@pytest.mark.tc("ORG-058")
def test_org_058_not_from_outside_and_not_when_nothing_is_left(embedded_pg, sandbox_tree, tmp_path):
    client, w, pid, _plan = _blocked(embedded_pg, sandbox_tree, tmp_path)
    assert client.post(f"/api/v1/output-plans/{pid}/retry").status_code == 403
    _sql(embedded_pg.dsn, "update output_action set error='PLAN_STALE', status='skipped' where error is not null")
    assert client.get(f"/api/v1/output-plans/{pid}").json().get("retryable") is None  # the photo changed: scan first
    r = client.post(f"/api/v1/output-plans/{pid}/retry", headers=UI)
    assert r.status_code == 409 and r.json()["code"] == "NOTHING_TO_RETRY"


@pytest.mark.integration
@pytest.mark.tc("ORG-058")
def test_org_058_a_draft_has_nothing_to_retry(embedded_pg, sandbox_tree, tmp_path):
    client, _w, _jid, pid = _ready(embedded_pg, sandbox_tree, tmp_path)
    r = client.post(f"/api/v1/output-plans/{pid}/retry", headers=UI)
    assert r.status_code == 409
