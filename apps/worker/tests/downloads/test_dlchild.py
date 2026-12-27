"""Download child process (ADR-0007): progress over a pipe, and no orphan when the worker dies (DESK-006)."""

import os
import sys
import threading
import time
from types import SimpleNamespace

import pytest
from opagent_testing.hfserver import HfFile, HfServer
from opagent_worker.dlchild import ChildDownload

REPO = "org/model"


@pytest.mark.integration
@pytest.mark.tc("DL-029")
def test_close_waits_for_a_slow_download_to_release_its_part_and_keeps_resume_state(tmp_path):
    from opagent_worker.agent import WorkerAgent

    item = HfFile("download.bin", 4 * 1024 * 1024)
    server = HfServer(REPO, [item], rate_bps=300_000).start()
    posted = []

    class Client:
        def post(self, path, json=None):
            posted.append(path)
            return SimpleNamespace(status_code=200, json=lambda: {})

    w = WorkerAgent(Client(), roots=[], home=tmp_path / "w", download_sources=[server.url])
    w.download_reserve_floor = 0
    files = [{"repo": REPO, "revision": "main", "path": item.path, "size": item.size, "sha256": item.sha256}]
    task = {"id": "slow", "kind": "download", "payload": {"op_id": "op1", "files": files}}
    w._dl_thread = supervisor = threading.Thread(target=w._run_task, args=(task, True), daemon=True)
    supervisor.start()
    try:
        part = w.models_root / ".downloads" / "op1" / f"{item.sha256}.part"
        deadline = time.monotonic() + 30  # noqa: TID251 - wait for our test child to open the file
        while (not part.exists() or not server.gets()) and time.monotonic() < deadline:  # noqa: TID251
            time.sleep(0.03)  # noqa: TID251
        child = w._active_child
        assert child is not None and child.proc.is_alive() and part.exists()
        w.close()
        assert not supervisor.is_alive() and not child.proc.is_alive() and w._active_child is None
        assert not any(path.endswith("/complete") for path in posted)
        assert part.with_suffix(".part.json").exists()
        part.rename(part.with_suffix(".closed"))
    finally:
        if supervisor.is_alive() and w._active_child:
            w._active_child.send("pause")
        supervisor.join(10)
        server.stop()
        w.close()


@pytest.mark.integration
@pytest.mark.tc("DESK-006", "DL-014")
def test_desk_006_download_child_leaves_with_the_worker_and_keeps_parts(tmp_path):
    srv = HfServer(REPO, [HfFile("big.bin", 40 * 1024 * 1024, seed=1)], rate_bps=2 * 1024 * 1024).start()
    try:
        f = srv.files[0]
        files = [{"repo": REPO, "revision": "main", "path": f.path, "size": f.size, "sha256": f.sha256}]
        c = ChildDownload(tmp_path / "models", [srv.url], "op1", files, reserve_floor=0)  # subject: exit, not disk
        seen = None
        deadline = time.monotonic() + 60  # noqa: TID251 - waiting on a real process
        while seen is None and time.monotonic() < deadline:  # noqa: TID251
            ev = c.next_event()
            if ev and ev[0] == "progress" and ev[1]["done_bytes"] > 0:
                seen = ev[1]
        assert seen is not None and seen["total_bytes"] == f.size  # progress arrives from the child
        c._ctl_w.close()  # what the OS does to the pipe when the worker is killed
        t0 = time.monotonic()  # noqa: TID251
        c.proc.join(10)
        assert not c.proc.is_alive() and time.monotonic() - t0 <= 5  # noqa: TID251
        assert list((tmp_path / "models").rglob("*.part")), "partial data is kept for the next worker to resume"
    finally:
        srv.stop()


@pytest.mark.integration
@pytest.mark.tc("DESK-006")
def test_desk_006_stopping_the_worker_drops_its_download_child_without_reporting(tmp_path):
    """Regression (ADR-0007): a stopped worker must not leave a download running that later reports into whatever
    runs next; it is dropped like a crash (parts kept) and the restart recovery resumes it (DL-014)."""
    import threading

    from opagent_worker.agent import WorkerAgent

    srv = HfServer(REPO, [HfFile("big.bin", 40 * 1024 * 1024, seed=2)], rate_bps=2 * 1024 * 1024).start()
    posted: list[str] = []

    class Client:
        def post(self, url, json=None):
            posted.append(url)

            class R:
                status_code = 200

                @staticmethod
                def json():
                    return {}

            return R()

    try:
        f = srv.files[0]
        w = WorkerAgent(
            Client(), roots=[], home=tmp_path / "w", models_root=tmp_path / "models", download_sources=[srv.url]
        )
        w.download_reserve_floor = 0
        files = [{"repo": REPO, "revision": "main", "path": f.path, "size": f.size, "sha256": f.sha256}]
        task = {"id": "t1", "kind": "download", "payload": {"op_id": "op1", "files": files}}
        th = threading.Thread(target=w._run_task, args=(task, True), daemon=True)
        th.start()
        deadline = time.monotonic() + 30  # noqa: TID251
        while not any("/progress" in u for u in posted) and time.monotonic() < deadline:  # noqa: TID251
            time.sleep(0.05)  # noqa: TID251
        child = w._active_child
        assert child is not None and child.proc.is_alive()
        w.stop_downloads()
        th.join(5)
        assert not th.is_alive() and not child.proc.is_alive()
        assert not any(u.endswith("/complete") for u in posted)  # nothing reported after the stop
        assert list((tmp_path / "models").rglob("*.part"))
    finally:
        srv.stop()


def _yields_to_us(pid: int) -> bool:
    """Whether the OS runs this process before ``pid`` when both want the CPU."""
    if sys.platform != "win32":
        return os.getpriority(os.PRIO_PROCESS, pid) > os.getpriority(os.PRIO_PROCESS, 0)
    import ctypes

    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.restype = ctypes.c_void_p
    k.GetPriorityClass.argtypes = k.CloseHandle.argtypes = [ctypes.c_void_p]
    h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    try:
        return k.GetPriorityClass(h) in (0x4000, 0x40)  # below normal, idle
    finally:
        k.CloseHandle(h)


@pytest.mark.integration
@pytest.mark.tc("DL-041")
def test_dl_041_a_download_gives_way_to_the_analysis(tmp_path):
    """Regression (nightly DL-019): with four cores a download took 17 % of the speed of a running job."""
    item = HfFile("big.bin", 4 * 1024 * 1024, seed=3)
    srv = HfServer(REPO, [item], rate_bps=400_000).start()
    files = [{"repo": REPO, "revision": "main", "path": item.path, "size": item.size, "sha256": item.sha256}]
    child = ChildDownload(tmp_path, [srv.url], "op1", files, reserve_floor=0)
    try:
        deadline = time.monotonic() + 30  # noqa: TID251 - wait for our test child to start reading
        while not srv.gets() and time.monotonic() < deadline:  # noqa: TID251
            time.sleep(0.03)  # noqa: TID251
        assert srv.gets() and child.proc.is_alive()
        assert _yields_to_us(child.proc.pid)
    finally:
        child.close()
        srv.stop()


@pytest.mark.unit
@pytest.mark.tc("DL-042")
def test_dl_042_progress_is_reported_twice_a_second_and_the_end_at_once(tmp_path):
    """Regression (nightly DL-019): each report is a request and a transaction, taken from the running analysis."""
    from opagent_testing.clock import FakeClock
    from opagent_worker.agent import WorkerAgent

    posted = []

    class Client:
        def post(self, path, json=None):
            posted.append(json["progress"]["done"])
            return SimpleNamespace(status_code=200, json=lambda: {})

    clock = FakeClock()
    w = WorkerAgent(Client(), roots=[], home=tmp_path / "w", clock=clock)
    try:
        report = w._progress_poster("t", lambda _c: None)
        clock.advance(1)
        for i in range(40):  # ten seconds of events, one each 250 ms, as the child sends them
            report({"done_bytes": i, "total_bytes": 100})
            clock.advance(0.25)
        assert len(posted) == 20
        report({"done_bytes": 99, "total_bytes": 100})
        report({"done_bytes": 100, "total_bytes": 100})
        assert posted[-1] == 100
    finally:
        w.close()


def _suspend(pid: int) -> None:
    if sys.platform != "win32":
        import signal

        os.kill(pid, signal.SIGSTOP)
        return
    import ctypes

    handle = ctypes.windll.kernel32.OpenProcess(0x0800, False, pid)  # PROCESS_SUSPEND_RESUME
    assert handle and ctypes.windll.ntdll.NtSuspendProcess(ctypes.c_void_p(handle)) == 0
    ctypes.windll.kernel32.CloseHandle(ctypes.c_void_p(handle))


@pytest.mark.integration
@pytest.mark.tc("DL-043")
def test_dl_043_a_child_that_does_not_answer_is_ended_and_the_parts_stay(tmp_path):
    """回歸: closing gave up after 8 s and left it running, and every later close waited for it in vain."""
    item = HfFile("download.bin", 4 * 1024 * 1024)
    server = HfServer(REPO, [item], rate_bps=300_000).start()
    files = [{"repo": REPO, "revision": "main", "path": item.path, "size": item.size, "sha256": item.sha256}]
    child = ChildDownload(tmp_path, [server.url], "op1", files, reserve_floor=0)
    part = tmp_path / ".downloads" / "op1" / f"{item.sha256}.part"
    try:
        deadline = time.monotonic() + 30  # noqa: TID251 - wait for our test child to open the file
        while not part.exists() and time.monotonic() < deadline:  # noqa: TID251
            time.sleep(0.03)  # noqa: TID251
        _suspend(child.proc.pid)  # stuck: it hears nothing
        child.close()
        assert not child.proc.is_alive()
        assert part.exists()  # goes on from here next time
        part.rename(part.with_suffix(".closed"))
    finally:
        child.proc.kill()
        server.stop()
