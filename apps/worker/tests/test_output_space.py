"""Desktop disk budgets contain only approved output aliases, never root paths."""

import os
import shutil
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest
from opagent_worker.agent import WorkerAgent


@pytest.mark.unit
@pytest.mark.tc("ORG-SPACE-005")
def test_volume_groups_only_expose_writable_aliases_and_report_local_numbers(tmp_path, sandbox_tree, monkeypatch):
    extra = tmp_path / "private-name"
    extra.mkdir()
    roots = [*sandbox_tree.roots, {"alias": "second", "path": str(extra), "mode": "rw"}]
    w = WorkerAgent(None, roots=roots, home=tmp_path / "worker", worker_id="desktop", hw_profile="rtx5070ti-win11")
    report = w.doctor_report()
    assert report.get("output_volumes") == {"sorted": 1, "second": 1}
    assert str(tmp_path) not in str(report["output_volumes"])
    assert set(report["disk_free"]) == {"models", "output:sorted", "output:second"}
    monkeypatch.setattr(shutil, "disk_usage", lambda path: (_ for _ in ()).throw(OSError("offline")))
    w.doctor_env["disk"] = {"models_free": 2 * 1024**3 + 100}
    assert w._disk_report()["output_volumes"] == {}


@pytest.mark.unit
@pytest.mark.tc("ORG-SPACE-001")
def test_only_registered_writable_output_aliases_have_current_capacity(tmp_path, sandbox_tree, monkeypatch):
    roots = [*sandbox_tree.roots, {"alias": "offline", "path": str(tmp_path / "missing"), "mode": "rw"}]
    w = WorkerAgent(None, roots=roots, home=tmp_path / "worker", worker_id="desktop", hw_profile="rtx5070ti-win11")
    w.doctor_env["disk"] = {"models_free": 2 * 1024**3 + 100}
    calls = []

    def disk(path):
        path = Path(path)
        calls.append(path)
        if path == sandbox_tree.sorted:
            return SimpleNamespace(free=12345)
        if path == w.home:
            return SimpleNamespace(free=98765)
        raise AssertionError("an unregistered or read-only volume must not be probed")

    monkeypatch.setattr(shutil, "disk_usage", disk)
    report = w.doctor_report()
    assert report["disk_free"] == {"models": 100, "output:sorted": 12345}
    assert set(calls) == {w.home, sandbox_tree.sorted}
    assert str(tmp_path) not in str(report["disk_free"])
    monkeypatch.setattr(shutil, "disk_usage", lambda path: (_ for _ in ()).throw(OSError("offline")))
    assert w._model_budget() == {"models": 100}


@pytest.mark.unit
@pytest.mark.tc("ORG-SPACE-001")
def test_stalled_output_probe_is_bounded_and_never_reused_or_duplicated(tmp_path, sandbox_tree, monkeypatch):
    extra = tmp_path / "share"
    extra.mkdir()
    roots = [{"alias": "slow", "path": str(extra), "mode": "rw"}, *sandbox_tree.roots]
    w = WorkerAgent(None, roots=roots, home=tmp_path / "worker", worker_id="desktop")
    w.doctor_env["disk"] = {"models_free": 2 * 1024**3 + 123}
    release, entered = threading.Event(), threading.Event()
    slow = []
    reports = []

    def disk(path):
        if Path(path) == extra:
            slow.append(path)
            entered.set()
            release.wait(5)
            return SimpleNamespace(free=999)
        assert Path(path) == sandbox_tree.sorted
        return SimpleNamespace(free=456)

    monkeypatch.setattr(shutil, "disk_usage", disk)
    probe = threading.Thread(target=lambda: reports.extend([w._model_budget(), w._model_budget()]), daemon=True)
    probe.start()
    try:
        probe.join(2)
        assert not probe.is_alive()
        assert entered.is_set() and len(slow) == 1
        assert reports == [{"models": 123, "output:sorted": 456}] * 2
    finally:
        release.set()
        probe.join(2)
    assert all("output:slow" not in report for report in reports)


@pytest.mark.unit
@pytest.mark.tc("ORG-SPACE-001")
def test_register_does_not_wait_for_a_stalled_share_permission_check(tmp_path, sandbox_tree, monkeypatch):
    w = WorkerAgent(
        None, roots=sandbox_tree.roots, home=tmp_path / "worker", worker_id="desktop", hw_profile="rtx5070ti-win11"
    )
    original = os.access
    release, entered = threading.Event(), threading.Event()

    def access(path, flags, *args, **kwargs):
        if Path(path) == sandbox_tree.sorted:
            entered.set()
            release.wait(5)
            return False
        return original(path, flags, *args, **kwargs)

    monkeypatch.setattr(os, "access", access)
    reports = []
    probe = threading.Thread(target=lambda: reports.append(w.doctor_report()), daemon=True)
    probe.start()
    try:
        assert entered.wait(2)
        probe.join(1)
        assert not probe.is_alive()
        assert "output:sorted" not in reports[0]["disk_free"]
    finally:
        release.set()
        probe.join(2)
