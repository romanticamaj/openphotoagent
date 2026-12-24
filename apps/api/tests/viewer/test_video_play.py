"""Playing a local video from its copy in the derived cache (ADR-0089). The API never opens an original."""

import json
import os
from datetime import UTC, datetime
from pathlib import Path

import pytest
from opagent_core.video import play_key
from opagent_testing.clock import FakeClock
from opagent_testing.mcp_harness import M

pytestmark = pytest.mark.integration
API, WORKER = "/api/v1", "/worker-api/v1"
VID = "90000000-0000-4000-8000-000000000011"
MOVIE = bytes(range(256)) * 40
ROW = {
    "rel": "旅程/看海.mov",
    "size_bytes": 8192,
    "modified_at": "2025-06-01T02:03:04+08:00",
    "file_identity": "a" * 64,
}
KEY = play_key("photos", **ROW)


def register(m, boot="boot", enabled=True):
    body = {
        "worker_id": "w1",
        "boot_id": boot,
        "video_play_v1": enabled,
        "roots": [{"alias": "photos", "mode": "ro"}, {"alias": "inbox", "mode": "rw"}],
    }
    r = m.client.post(f"{WORKER}/register", json=body)
    assert r.status_code == 200, r.text


@pytest.fixture(params=[None])
def m(embedded_pg, tmp_path, request):
    lib = M(embedded_pg.dsn, tmp_path, clock=FakeClock(datetime(2026, 1, 2, tzinfo=UTC)), launch_token=request.param)
    lib.clock = lib.client.app.state.opa.clock
    lib.client.headers.update({k: v for k, v in lib.ui.items() if k == "Authorization"})
    register(lib)
    lib.sql(
        "insert into video(id,source_id,rel_path,name,size_bytes,modified_at,duration_ms,frames_ms,generation,"
        "file_identity) values(:id,:s,:rel,'看海.mov',8192,:mod,20000,ARRAY[900],'g',:f)",
        id=VID,
        s=lib.src,
        rel=ROW["rel"],
        mod=ROW["modified_at"],
        f=ROW["file_identity"],
    )
    yield lib
    lib.client.close()
    lib.eng.dispose()
    lib.client.app.state.opa.engine.dispose()


def state(m, vid=VID):
    r = m.client.get(f"{API}/videos/{vid}/playback", headers=m.ui)
    assert r.status_code == 200, r.text
    return r.json()


def start(m, status=202):
    r = m.client.post(f"{API}/videos/{VID}/playback", headers=m.ui)
    assert r.status_code == status, r.text
    return r.json()


def lease(m, boot="boot", status=200):
    r = m.client.post(
        f"{WORKER}/lease", json={"worker_id": "w1", "boot_id": boot, "only_kinds": ["video_play"], "wait_s": 0}
    )
    assert r.status_code == status, r.text
    return r.json() if status == 200 else None


def progress(m, task, done):
    body = {"progress": {"done": done, "total": 20_000, "unit": "ms", "mode": "convert"}}
    return m.client.post(f"{WORKER}/tasks/{task['id']}/progress", json=body).json()


def finish(m, task, **result):
    r = m.client.post(f"{WORKER}/tasks/{task['id']}/complete", json={"ok": True, "result": result})
    assert r.status_code == 200, r.text
    return r.json()["status"]


def put(m, key=KEY, data=MOVIE):
    f = m.thumbs / "videos" / f"{key}.mp4"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(data)
    return f


@pytest.mark.tc("VID-PLAY-010")
def test_playing_is_an_operation_with_an_estimate_progress_and_elapsed_time(m):
    before = state(m)
    assert (before["status"], before["url"], before["operation"]) == ("none", None, None)
    assert 0 < before["estimate_s"] <= 20  # said before anything starts
    oid = start(m)["operation"]["id"]
    assert start(m)["operation"]["id"] == oid  # pressed twice: one piece of work
    task = lease(m)
    p = task["payload"]
    assert {k: p[k] for k in ROW} == ROW and p["key"] == KEY
    assert (p["root_alias"], p["local_only"], p["boot_id"], p["duration_ms"]) == ("photos", True, "boot", 20_000)
    assert progress(m, task, 0)["status"] == "ok"
    m.clock.advance(10)
    progress(m, task, 5_000)
    now = state(m)
    assert now["status"] == "preparing" and now["operation"]["type"] == "video.play"
    assert now["operation"]["progress"]["done"] == 5_000 and now["operation"]["active_ms"] == 10_000
    assert now["operation"]["eta"]["state"]
    put(m)
    assert finish(m, task, status="done", mode="convert", size_bytes=len(MOVIE)) == "ok"
    done = state(m)
    assert done["status"] == "ready" and done["url"].startswith(f"{API}/videos/playback/")
    assert start(m)["status"] == "ready" and lease(m, status=204) is None  # nothing is made a second time


@pytest.mark.tc("VID-PLAY-011")
def test_the_copy_is_served_in_ranges_and_watching_it_keeps_it(m):
    f = put(m)
    os.utime(f, (1000, 1000))
    url = state(m)["url"]
    whole = m.client.get(url)
    assert whole.status_code == 200 and whole.content == MOVIE and whole.headers["content-type"] == "video/mp4"
    assert whole.headers["accept-ranges"] == "bytes" and "no-store" in whole.headers["cache-control"]
    assert whole.headers["x-content-type-options"] == "nosniff"
    part = m.client.get(url, headers={"Range": "bytes=100-199"})
    assert part.status_code == 206 and part.content == MOVIE[100:200]
    assert part.headers["content-range"] == f"bytes 100-199/{len(MOVIE)}"
    assert m.client.get(url, headers={"Range": f"bytes={len(MOVIE)}-"}).status_code == 416
    assert f.stat().st_mtime == pytest.approx(m.clock.now().timestamp(), abs=1)  # the Worker removes the oldest first


@pytest.mark.security
@pytest.mark.tc("VID-PLAY-012")
@pytest.mark.parametrize("m", ["synthetic-test-session"], indirect=True)
def test_only_the_app_gets_an_address_and_the_address_opens_that_one_copy(m):
    put(m)
    other = put(m, "b" * 64, b"other")
    url = f"{API}/videos/{VID}/playback"
    assert m.client.get(url).status_code == 403
    assert m.client.post(url).status_code == 403
    assert m.client.get(url, headers={**m.ui, "Authorization": "Bearer opagent_pat_x"}).status_code in (401, 403)
    address = state(m)["url"]
    # <video> sends no headers of its own: the address is the credential, for this copy only and for reading only
    bare = {"Authorization": ""}
    assert m.client.get(address, headers=bare).status_code == 200
    assert m.client.post(address, headers=bare).status_code == 401
    assert m.client.get(f"{API}/videos", headers=bare).status_code == 401
    assert m.client.get(address, headers={**bare, "Host": "evil.example"}).status_code == 403
    for bad in ("x" * 43, KEY, "b" * 64, address.rsplit("/", 1)[-1] + "x", "..%2F" + other.name):
        assert m.client.get(f"{API}/videos/playback/{bad}", headers=bare).status_code in (401, 404), bad
    assert KEY not in address and VID not in address
    m.clock.advance(7 * 3600)
    assert m.client.get(address, headers=bare).status_code == 401  # nobody watched for hours
    m.client.app.state.opa.multi_user = True
    try:
        assert m.client.get(url, headers=m.ui).status_code == 403
    finally:
        m.client.app.state.opa.multi_user = False


@pytest.mark.security
@pytest.mark.tc("VID-PLAY-013")
def test_a_link_or_a_folder_in_place_of_the_copy_is_not_served(m, tmp_path):
    f = put(m)
    url = state(m)["url"]
    f.unlink()
    assert m.client.get(url).status_code == 404
    secret = tmp_path / "secret.mp4"
    secret.write_bytes(b"private")
    try:
        f.symlink_to(secret)
    except OSError:  # Windows without the privilege: a folder stands in its place instead
        f.mkdir()
    assert m.client.get(url).status_code == 404
    assert state(m)["status"] == "none"


@pytest.mark.tc("VID-PLAY-014")
@pytest.mark.parametrize("code", ["VIDEO_NO_SPACE", "VIDEO_UNREADABLE", "C:/private/movie.mp4", None])
def test_a_failure_keeps_its_reason_until_it_is_tried_again(m, code):
    start(m)
    finish(m, lease(m), status="failed", error=code)
    now = state(m)
    expected = code if code and code.startswith("VIDEO") else "VIDEO_PLAY_FAILED"
    assert (now["status"], now["error"]) == ("failed", expected) and "private" not in str(now)
    again = start(m)
    assert again["status"] == "preparing" and again["error"] is None
    # the Worker says done and there is no file: not ready
    finish(m, lease(m), status="done", mode="copy", size_bytes=1)
    assert (state(m)["status"], state(m)["error"]) == ("failed", "VIDEO_PLAY_FAILED")


@pytest.mark.tc("VID-PLAY-015")
def test_it_can_be_cancelled_and_a_restart_does_not_leave_it_running(m):
    oid = start(m)["operation"]["id"]
    assert m.client.post(f"{API}/operations/{oid}/cancel").status_code == 403
    assert m.client.post(f"{API}/operations/{oid}/cancel", headers=m.ui).json()["status"] == "cancelled"
    assert state(m)["status"] == "none" and lease(m, status=204) is None
    oid = start(m)["operation"]["id"]
    task = lease(m)
    assert m.client.post(f"{API}/operations/{oid}/cancel", headers=m.ui).json()["status"] == "cancelling"
    assert progress(m, task, 100)["control"] == "cancel"
    finish(m, task, status="cancelled")
    assert state(m)["status"] == "none"
    start(m)
    lease(m)
    register(m, boot="two")
    now = state(m)
    assert (now["status"], now["error"]) == ("failed", "VIDEO_PLAY_INTERRUPTED")
    assert start(m)["status"] == "preparing" and lease(m, boot="two")["payload"]["boot_id"] == "two"


@pytest.mark.tc("VID-PLAY-016")
def test_what_cannot_start_says_so_before_it_starts(m):
    register(m, enabled=False)
    assert start(m, 409)["code"] == "VIDEO_PLAY_UNSUPPORTED"
    register(m)
    m.sql("update worker set last_heartbeat_at=null")
    assert start(m, 409)["code"] == "WORKER_OFFLINE"
    assert m.client.get(f"{API}/videos/nope/playback", headers=m.ui).status_code == 404
    assert m.sql("select count(*) from worker_task").scalar() == 0


@pytest.mark.tc("VID-PLAY-017")
def test_copies_go_with_the_videos_index_and_a_changed_file_gets_a_new_one(m):
    kept, gone = put(m), put(m, "b" * 64)
    unrelated = m.thumbs / "videos" / "notes.txt"
    unrelated.write_text("x", encoding="utf-8")
    oid = m.client.post(f"{API}/sources/{m.src}/videos/index", headers=m.ui).json()["operation_id"]
    task = m.client.post(f"{WORKER}/lease", json={"worker_id": "w1", "boot_id": "boot"}).json()
    assert task["id"] == oid
    entry = {"duration_ms": 20_000, "frames": [], **ROW}
    gen = task["payload"]["generation"]
    m.client.post(f"{WORKER}/tasks/{oid}/progress", json={"cursor": gen, "entries": [entry]})
    finish(m, task, generation=gen, indexed=1)
    assert kept.exists() and not gone.exists() and unrelated.exists()
    m.sql("update video set size_bytes=9000")
    assert state(m)["status"] == "none"
    task = m.client.post(f"{API}/sources/{m.src}/videos/index", headers=m.ui).json()
    task = m.client.post(f"{WORKER}/lease", json={"worker_id": "w1", "boot_id": "boot"}).json()
    finish(m, task, generation=task["payload"]["generation"], indexed=0)
    assert not kept.exists() and unrelated.exists()


GOLDEN = Path(__file__).resolve().parents[4] / "fixtures" / "golden" / "video-play" / "responses.json"


@pytest.mark.tc("VID-PLAY-018")
def test_the_players_tests_use_what_the_api_really_sends(probed):
    """As VID-COPY-017: the browser tests read this file. OPAGENT_UPDATE_GOLDEN=1 after an intended change."""
    m = probed
    m.answer = {"mode": "convert", "work_ms": 20_000, "speed": 4_000}
    seen = {"none": state(m)}
    start(m)
    task = lease(m)
    progress(m, task, 0)
    m.clock.advance(4)
    progress(m, task, 6_000)
    seen["preparing"] = state(m)
    finish(m, task, status="failed", error="VIDEO_ENCODER_MISSING")
    seen["failed"] = state(m)
    put(m)
    seen["ready"] = state(m)
    text = json.dumps(seen, ensure_ascii=False)
    text = text.replace(task["id"], "op-1").replace(seen["ready"]["url"].rsplit("/", 1)[-1], "ticket")
    real = json.loads(text)
    op = real["preparing"]["operation"]  # these depend on the machine's zone and on the database's own clock
    op.update({k: "2026-01-02T00:00:00+00:00" for k, v in op.items() if k.endswith("_at") and v})
    if os.environ.get("OPAGENT_UPDATE_GOLDEN") == "1":
        GOLDEN.parent.mkdir(parents=True, exist_ok=True)
        GOLDEN.write_text(json.dumps(real, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    assert json.loads(GOLDEN.read_text(encoding="utf-8")) == real


@pytest.fixture
def probed(m, monkeypatch):
    """The Worker's answer about a file, without a Worker."""
    from opagent_api import routes_public

    m.answer = {"mode": "convert", "work_ms": 20_000, "speed": 10_000}

    def rpc(st, wid, kind, payload, **kw):
        assert kind == "video_play_probe" and payload["key"] == KEY and kw["timeout_s"] <= 2
        if isinstance(m.answer, Exception):
            raise m.answer
        return m.answer

    monkeypatch.setattr(routes_public, "worker_rpc", rpc)
    m.sql("update worker set capabilities = capabilities || '{\"video_probe_v1\": true}'")
    return m


@pytest.mark.tc("VID-PLAY-020")
def test_copying_and_converting_are_estimated_and_learned_apart(probed):
    m = probed

    before = state(m)
    assert (before["mode"], before["estimate_s"]) == ("convert", 2)
    m.answer = {"mode": "copy", "work_ms": 20_000, "speed": 10_000}
    before = state(m)
    assert (before["mode"], before["estimate_s"]) == ("copy", 1)
    for mode, seconds in (("convert", 8), ("copy", 2)):
        start(m)
        task = lease(m)
        progress(m, task, 0)
        m.clock.advance(seconds)
        made = put(m)
        finish(m, task, status="done", mode=mode, size_bytes=8192, work_ms=20_000)
        made.unlink()
    assert state(m)["estimate_s"] == 2  # 8,192 bytes took two seconds here
    m.answer = {"mode": "convert", "work_ms": 40_000, "speed": 10_000}
    assert state(m)["estimate_s"] == 16  # twice the work of the one that took eight
    from fastapi import HTTPException

    for bad in (HTTPException(504), {"error": "VIDEO_UNREADABLE"}, {"mode": "x"}, {"mode": "convert", "work_ms": "1"}):
        m.answer = bad
        assert state(m)["mode"] is None, bad  # not known: said as such, never a made-up number


@pytest.mark.tc("VID-PLAY-021")
def test_the_list_says_which_videos_can_be_watched_at_once(m):
    def item():
        [row] = m.client.get(f"{API}/videos", headers=m.ui).json()["items"]
        return row

    assert item()["play_ready"] is False
    f = put(m)
    os.utime(f, (1000, 1000))
    assert item()["play_ready"] is True
    assert f.stat().st_mtime == 1000  # listed is not watched
    from opagent_api.routes_videos import search_videos

    assert "play_ready" not in search_videos(m.client.app.state.opa)["items"][0]  # the MCP reader's answer is unchanged
