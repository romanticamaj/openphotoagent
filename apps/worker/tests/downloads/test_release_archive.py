"""One model out of a GitHub release zip (09b DL-031..033): pinned member, bounded and exact, resumable, the zip gone
afterwards. The archives are made here from random bytes; no real weights."""

import asyncio
import hashlib
import io
import random
import threading
import zipfile
from http.server import BaseHTTPRequestHandler
from pathlib import Path

import pytest
from opagent_testing.clock import AutoClock
from opagent_testing.quiet_http import QuietHTTPServer
from opagent_worker.downloads import CancelToken, DlFile, Downloader, DownloadError

ASSET = "org/repo/releases/download/v1/pack.zip"
GOOD = random.Random(1).randbytes(300_000)


def archive(members, compression=zipfile.ZIP_DEFLATED):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression) as z:
        for name, data in members:
            z.writestr(name, data)
    return buf.getvalue()


class Release:
    """github.com: 302 to its storage host, which serves ranges."""

    def __init__(self, data):
        self.data, self.requests, self.stop_after = data, [], None
        srv = self

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def do_GET(self):
                srv.requests.append((self.path, dict(self.headers)))
                if self.path == "/" + ASSET:
                    self.send_response(302)
                    self.send_header("Location", "/storage/x")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if self.path != "/storage/x":
                    self.send_error(404)
                    return
                rng = self.headers.get("Range")
                start = int(rng[6:].split("-")[0]) if rng else 0
                body = srv.data[start:]
                self.send_response(206 if rng else 200)
                self.send_header("ETag", '"v1"')
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.httpd = QuietHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"


@pytest.fixture
def release():
    made = []

    def make(data):
        made.append(Release(data))
        return made[-1]

    yield make
    for r in made:
        r.httpd.shutdown()
        r.httpd.server_close()


def ref(data, member="w.onnx", good=GOOD):
    sha = hashlib.sha256(good).hexdigest()
    return DlFile("org/repo", "c" * 40, "w.onnx", len(good), sha, asset=ASSET, member=member, asset_size=len(data))


def mk(rel, root, **kw):
    kw = {"disk_free": lambda _p: 10**12, "clock": AutoClock(), "hf_token": "hf_secret", **kw}
    return Downloader(Path(root), sources=["http://127.0.0.1:9"], archive_base=rel.url, reserve_floor=0, **kw)


def left(root):
    return sorted(p.relative_to(root).as_posix() for p in Path(root).rglob("*") if p.is_file())


@pytest.mark.integration
@pytest.mark.tc("DL-031")
def test_dl_031_only_the_named_member_is_kept(release, tmp_path):
    data = archive([("genderage.onnx", b"no"), ("w.onnx", GOOD), ("../evil.onnx", b"no"), ("sub/w.onnx", b"no")])
    rel, f, events = release(data), ref(data), []
    d = mk(rel, tmp_path / "m", on_progress=events.append)
    res = asyncio.run(d.download("op", [f], CancelToken()))
    assert res.status == "done" and res.installed == [
        {"path": "w.onnx", "sha256": f.sha256, "size": f.size, "repo": f.repo, "revision": f.revision}
    ]
    assert d._snapshot(f).read_bytes() == GOOD and d.installed_state([f]) == "installed"
    names = left(tmp_path)
    assert all(n.endswith((f.sha256, "/w.onnx")) for n in names) and len(names) <= 2  # no zip, nothing else
    # what is downloaded is the zip: the bar and the time left are about those bytes
    assert events[0]["total_bytes"] == len(data) and events[-1]["done_bytes"] == len(data)
    assert not any("Authorization" in h for _p, h in rel.requests)  # the Hugging Face token stays with Hugging Face
    n = len(rel.requests)
    assert asyncio.run(d.download("again", [f], CancelToken())).status == "done" and len(rel.requests) == n


@pytest.mark.security
@pytest.mark.tc("DL-032")
@pytest.mark.parametrize("case", ["other bytes", "missing", "twice", "bigger", "smaller", "not a zip", "cut"])
def test_dl_032_anything_but_the_pinned_member_is_refused(release, tmp_path, case):
    other = bytes(len(GOOD))
    members = {
        "other bytes": [("w.onnx", other)],
        "missing": [("sub/w.onnx", GOOD)],
        "twice": [("w.onnx", GOOD), ("w.onnx", other)],
        "bigger": [("w.onnx", GOOD + bytes(50_000_000))],  # 50 MB of zeros in a few bytes
        "smaller": [("w.onnx", GOOD[:-1])],
    }.get(case, [("w.onnx", GOOD)])
    data = archive(members)
    data = {"not a zip": bytes(1000), "cut": data[: len(data) // 2]}.get(case, data)
    d = mk(release(data), tmp_path)
    res = asyncio.run(d.download("op", [ref(data)], CancelToken()))
    assert (res.status, res.error_code) == ("failed", "DL_CHECKSUM_MISMATCH") and not res.installed
    assert d.installed_state([ref(data)]) == "not_installed"
    assert sum(p.stat().st_size for p in tmp_path.rglob("*") if p.is_file()) < 1_000_000  # nothing big was written


@pytest.mark.security
@pytest.mark.tc("DL-032")
@pytest.mark.parametrize("how", ["ZIP_BZIP2", "ZIP_LZMA"])
def test_dl_032_only_packing_that_unpacks_piece_by_piece(release, tmp_path, how):
    """回歸（安全審查）：bzip2 與 lzma 解壓時不受每次讀取量限制，一小段就能吃掉所有記憶體。"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", getattr(zipfile, how)) as z:
        z.writestr("w.onnx", GOOD)
    d = mk(release(buf.getvalue()), tmp_path)
    res = asyncio.run(d.download("op", [ref(buf.getvalue())], CancelToken()))
    assert (res.status, res.error_code) == ("failed", "DL_CHECKSUM_MISMATCH") and not res.installed


@pytest.mark.integration
@pytest.mark.tc("DL-033")
def test_dl_033_a_paused_archive_goes_on_where_it_stopped(release, tmp_path):
    big = random.Random(2).randbytes(6_000_000)
    data = archive([("w.onnx", big)], zipfile.ZIP_STORED)
    rel, token = release(data), CancelToken()
    f = ref(data, good=big)

    def pause(ev):
        if ev["done_bytes"] >= 2_000_000:
            token.pause()

    assert asyncio.run(mk(rel, tmp_path, on_progress=pause).download("op", [f], token)).status == "paused"
    events = []
    d = mk(rel, tmp_path, on_progress=events.append)
    assert asyncio.run(d.download("op", [f], CancelToken())).status == "done"
    assert events[0]["done_bytes"] >= 2_000_000 and rel.requests[-1][1]["Range"] != "bytes=0-"
    assert d._snapshot(f).read_bytes() == big


@pytest.mark.integration
@pytest.mark.tc("DL-033")
def test_dl_033_room_for_the_zip_and_the_model_before_any_request(release, tmp_path):
    data = archive([("w.onnx", GOOD)])
    rel, f = release(data), ref(data)
    need = int(len(data) * 1.05) + len(GOOD)
    with pytest.raises(DownloadError) as e:
        asyncio.run(mk(rel, tmp_path, disk_free=lambda _p: need - 1).download("op", [f], CancelToken()))
    assert e.value.code == "DISK_INSUFFICIENT_MODELS" and e.value.details["required_bytes"] == need
    assert rel.requests == []


@pytest.mark.security
@pytest.mark.tc("DL-032")
def test_dl_032_the_worker_only_asks_for_a_release_asset():
    raw = {"repo": "o/r", "revision": "c", "path": "w.onnx", "size": 1, "sha256": "a" * 64}
    good = {"asset": ASSET, "member": "w.onnx", "size": 9}
    f = DlFile.of({**raw, "archive": good})
    assert (f.asset, f.member, f.asset_size, f.fetch_size) == (ASSET, "w.onnx", 9, 9)
    assert DlFile.of(raw) == DlFile("o/r", "c", "w.onnx", 1, "a" * 64) and DlFile.of(raw).fetch_size == 1
    for bad in ("https://evil.example/a.zip", "@evil.example/a/releases/download/v/a.zip", "o/r/archive/main.zip"):
        with pytest.raises(DownloadError):
            DlFile.of({**raw, "archive": {**good, "asset": bad}})


class _Api:
    """What the worker posts, and nothing it can be told."""

    def __init__(self):
        self.posted = []

    def post(self, url, json=None, **_kw):
        from types import SimpleNamespace

        self.posted.append((url, json))
        return SimpleNamespace(json=lambda: {}, raise_for_status=lambda: None, status_code=200)


@pytest.mark.integration
@pytest.mark.tc("DL-034")
@pytest.mark.parametrize("way", ["_do_download", "_download_in_child"])
def test_dl_034_a_test_stack_can_stand_in_for_github_from_inside_only(release, tmp_path, monkeypatch, way):
    from opagent_worker.agent import WorkerAgent

    data = archive([("w.onnx", GOOD)])
    rel, f = release(data), ref(data)
    for name in ("OPAGENT_ARCHIVE_BASE", "ARCHIVE_BASE"):
        monkeypatch.setenv(name, "https://evil.example")
    kw = {"roots": [], "worker_id": "w1", "models_root": tmp_path / "m"}
    assert WorkerAgent(_Api(), home=tmp_path / "a", **kw).archive_base == "https://github.com"
    w = WorkerAgent(_Api(), home=tmp_path / "b", archive_base=rel.url, **kw)
    w.download_reserve_floor = 0
    file = {"repo": f.repo, "revision": f.revision, "path": f.path, "size": f.size, "sha256": f.sha256}
    arc = {"asset": ASSET, "member": "w.onnx", "size": len(data), "archive_base": "https://evil.example"}
    task = {"op_id": "op", "variant": "x@y", "archive_base": "https://evil.example"}
    out = getattr(w, way)({**task, "files": [{**file, "archive": arc}]}, "op")
    assert out["status"] == "done" and (tmp_path / "m/hf/models--org--repo/blobs" / f.sha256).read_bytes() == GOOD
    # the pin holds whatever the base is
    bad = {**file, "sha256": "0" * 64, "archive": arc}
    out = getattr(w, way)({**task, "op_id": "op2", "files": [bad]}, "op2")
    assert (out["status"], out["error_code"]) == ("failed", "DL_CHECKSUM_MISMATCH")
