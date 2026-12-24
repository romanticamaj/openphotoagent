"""Model activation happens between tasks, never in the background download supervisor."""

import threading
from types import SimpleNamespace

import pytest
from opagent_worker.agent import WorkerAgent
from opagent_worker.backends import LocalBackends


class Adapter:
    def __init__(self, name):
        self.name = name
        self.closed = False

    def describe(self):
        return SimpleNamespace(model_fingerprint=self.name, task_types=("caption", "tag"))

    def close(self):
        self.closed = True


DOWNLOAD = {"id": "downloading", "kind": "download", "payload": {}}


class Client:
    def __init__(self):
        self.sent = []
        self.lease = None

    def post(self, path, json):
        self.sent.append((path, json))
        if path.endswith("/lease") and self.lease:
            task = self.lease()
            return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: task)
        return SimpleNamespace(status_code=204, raise_for_status=lambda: None, json=lambda: {})


def worker(tmp_path, status="done"):
    w = WorkerAgent(Client(), roots=[], home=tmp_path, worker_id="desktop")
    w.hw_summary = lambda: {}
    w.doctor_report = lambda: {}
    w._download_in_child = lambda payload, task_id: {"status": status}
    return w


@pytest.mark.unit
@pytest.mark.tc("INF-LOCAL-008")
def test_download_thread_does_not_interrupt_current_adapter_or_replace_its_version(tmp_path):
    w = worker(tmp_path)
    w.backend = active = Adapter("chosen@q4:123")
    w.embedder = embedder = Adapter("search@fp16:456")
    w._cascade = cascade = object()
    calls = []

    def build():
        calls.append(threading.current_thread())
        return LocalBackends(vlm=Adapter("bigger@q8:789"), embedder=Adapter("new@fp16:abc"))

    w.backend_factory = build
    transfer = threading.Thread(target=w._run_task, args=(DOWNLOAD, True))
    transfer.start()
    transfer.join(2)
    assert not transfer.is_alive() and not calls and not active.closed
    w.run_once()
    assert calls == [threading.current_thread()]
    assert w.backend is active and not active.closed and w.embedder is embedder
    assert w._cascade is cascade
    w.run_once()
    assert len(calls) == 1


@pytest.mark.unit
@pytest.mark.tc("INF-LOCAL-008")
def test_first_embedder_is_ready_for_the_index_task_returned_by_a_waiting_lease(tmp_path):
    w = worker(tmp_path)
    incoming = Adapter("search@fp16:123")
    w.backend_factory = lambda: LocalBackends(embedder=incoming)
    seen = []

    def during_lease():
        w._run_task(DOWNLOAD, True)
        seen.append(w.embedder)
        return {"id": "first-index", "kind": "embed_assets", "payload": {}}

    w.client.lease = during_lease
    w._do_embed_assets = lambda payload, task_id: seen.append(w.embedder) or {}
    assert w.run_once()
    assert seen == [None, incoming]
    assert any(path.endswith("/register") and body["models"]["embed"] == incoming.name for path, body in w.client.sent)


@pytest.mark.unit
@pytest.mark.tc("INF-LOCAL-009")
@pytest.mark.parametrize("status", ["paused", "cancelled", "failed"])
def test_only_successful_downloads_can_make_a_backend_eligible(tmp_path, status):
    w = worker(tmp_path, status)
    calls = []
    w.backend_factory = lambda: calls.append(1) or LocalBackends(vlm=Adapter("unverified@q4"))
    w._run_task(DOWNLOAD, True)
    w.run_once()
    assert not calls and w.backend is None
