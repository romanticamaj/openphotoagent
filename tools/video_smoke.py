"""Rehearse local video indexing with generated media and a disposable database (ADR-0059).

In the repository after uv sync --all-packages --frozen, put PostgreSQL with pgvector in OPAGENT_PG_BIN
and ffmpeg + ffprobe with the fd input protocol on PATH. Run uv run python tools/video_smoke.py.
Add --ui for an offline Playwright run against the local dev UI, API, and real Worker. Requires the existing
web dependencies, Node and Playwright Chromium. The driver does not install packages, binaries or models.
Only the test harness's private temporary directory is used. No real library, model download, DSN or API key.
The tiny ONNX encoder checks the plumbing, not the accuracy of a trained model.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

UI = {"X-OPA-UI": "1"}
API = "/api/v1"


def _get(client: Any, path: str, **params: Any) -> dict[str, Any]:
    response = client.get(API + path, headers=UI, params=params)
    assert response.status_code == 200, f"{path} returned {response.status_code}"
    return dict(response.json())


def _query(client: Any, worker: Any, path: str, **params: Any) -> dict[str, Any]:
    """A synchronous Worker RPC needs a separate caller. A finite lease loop avoids a daemon or sleep."""
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(_get, client, path, **params)
        for _ in range(50):
            if pending.done() or worker.run_once(wait_s=0.1):
                break
        assert pending.done() or pending.running()
        return pending.result(timeout=20)


def _index(client: Any, worker: Any, sid: str) -> dict[str, Any]:
    r = client.post(f"{API}/sources/{sid}/videos/index", headers=UI)
    assert r.status_code == 202, f"index returned {r.status_code}"
    oid = r.json()["operation_id"]
    assert worker.run_once()
    op = _get(client, f"/operations/{oid}")
    assert op["status"] == "succeeded", op["status"]
    assert op["progress"]["done"] == op["progress"]["total"] == 2
    return _get(client, "/videos")


def _colour_encoder() -> Any:
    """Synthetic RGB model with known positives and negatives. Actual pixels still pass through ONNX and pgvector."""
    import numpy as np
    import onnx
    from onnx import numpy_helper
    from opagent_adapters.ort_embed import OrtEmbedAdapter
    from opagent_adapters.testing import DIM, SEQ, SIZE, VOCAB, tiny_onnx_models

    vision, text = (onnx.load_from_string(data) for data in tiny_onnx_models())
    # The vision branch computes mean R, G and B. The text branch maps named colours onto the same axes.
    # Unrelated words occupy a fourth orthogonal axis. Neither branch receives file names or timestamps.
    area = SIZE * SIZE
    w = np.zeros((3 * area, DIM), dtype=np.float32)
    for i in range(3):
        w[i * area : (i + 1) * area, i] = 1.0 / area
    for graph, name, values in ((vision, "W", w), (text, "E", np.eye(VOCAB, DIM, dtype=np.float32))):
        param = next(t for t in graph.graph.initializer if t.name == name)
        param.CopyFrom(numpy_helper.from_array(values, name))
        onnx.checker.check_model(graph)

    def tokenize(words: Any) -> Any:
        ids = {"red": 0, "green": 1, "blue": 2}
        return np.array([[ids.get(word.casefold(), 3)] * SEQ for word in words], dtype=np.int64)

    return OrtEmbedAdapter(
        vision.SerializeToString(),
        text.SerializeToString(),
        DIM,
        input_size=SIZE,
        tokenizer=tokenize,
        mean=0.0,
        std=1.0,
    )


def _browser(app: Any, worker: Any, clip: Path, home: Path) -> None:
    import uvicorn

    node = shutil.which("node")
    assert node, "Install Node and the web development dependencies for --ui."
    runner = Path(__file__).with_suffix(".mjs")
    finished = threading.Event()

    def poll() -> None:
        while not finished.wait(0.03):
            worker.run_once()

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock, ThreadPoolExecutor(max_workers=2) as pool:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, lifespan="off", log_level="error"))
        srv = pool.submit(server.run, sockets=[sock])
        loop = pool.submit(poll)
        try:
            deadline = time.monotonic() + 10
            while not server.started and not srv.done() and time.monotonic() < deadline:
                time.sleep(0.02)
            assert server.started, "The disposable API failed to start."
            config = {
                "api": f"http://127.0.0.1:{port}",
                "auth": app.state.opa.launch_token,
                "cache": str(home / "vite"),
                "filename": clip.name,
                "day": datetime.fromtimestamp(clip.stat().st_mtime).date().isoformat(),
            }
            # Pass the one-use test token on stdin. It never appears on process command lines or in URLs.
            subprocess.run([node, str(runner)], input=json.dumps(config).encode(), timeout=120, check=True)
        finally:
            finished.set()
            server.should_exit = True
            loop.result(timeout=15)
            srv.result(timeout=15)


def _copy_roundtrip(app: Any, tree: Any, clip: Path, scratch: Path) -> None:
    """Use only the generated clip and a dedicated test journal. No approval or write API is called."""
    from types import SimpleNamespace

    import blake3
    from opagent_db.schema import video, video_frame
    from opagent_worker.agent import WorkerAgent
    from sqlalchemy import select

    with app.state.opa.engine.begin() as c:
        row = c.execute(select(video).where(video.c.name == clip.name)).one()
        frame_hash = c.scalar(
            select(video_frame.c.content_hash).where(video_frame.c.video_id == row.id, video_frame.c.at_ms == 1500)
        )
    assert row.file_identity and frame_hash
    selection = {
        "video_id": row.id,
        "generation": row.generation,
        "root_alias": "photos",
        "sub_path": clip.parent.name,
        "rel": row.rel_path,
        "size_bytes": row.size_bytes,
        "modified_at": row.modified_at,
        "file_identity": row.file_identity,
        "at_ms": 1500,
        "frame_hash": frame_hash,
    }

    def poll(path: str, json: Any) -> Any:
        assert path.startswith("/worker-api/v1/tasks/") and path.endswith("/progress")
        return SimpleNamespace(status_code=200, json=lambda: {"status": "ok"})

    probe = WorkerAgent(SimpleNamespace(post=poll), tree.roots, scratch, worker_id="w1")
    flags = {"video_copy": True, "local_only": True}
    target = tree.sorted / "test.mp4"
    try:
        result = probe._do_video_copy_prepare(
            {**flags, "boot_id": probe.boot_id, "items": [selection]}, "prepare~private"
        )
        assert result["status"] == "done" and len(result["items"]) == 1
        item = result["items"][0]
        digest = blake3.blake3(clip.read_bytes()).hexdigest()
        assert item["src_hash"] == digest and item["frame_hash"] == frame_hash and item["at_ms"] == 1500
        assert not target.exists()
        action = {
            "action_id": "demo-copy",
            "op": "copy",
            "src_alias": "photos",
            "src_rel": row.rel_path,
            "dst_alias": "sorted",
            "dst_rel": target.name,
            "src_hash": item.pop("src_hash"),
            "payload": {**item, "source_id": row.source_id, "media_kind": "video"},
        }
        plan = {**flags, "plan_id": "demo"}
        report = probe._do_apply({**plan, "actions": [action]}, "apply~private")
        assert report["status"] == "applied" and target.read_bytes() == clip.read_bytes()
        undone = probe._do_undo({**plan, "action_ids": ["demo-copy"]}, "undo~private")
        assert undone["results"] == [{"action_id": "demo-copy", "status": "undone", "error": None}]
        assert not target.exists() and blake3.blake3(clip.read_bytes()).hexdigest() == digest
    finally:
        probe.close()


@pytest.mark.integration
@pytest.mark.tc("VID-PREP-010")
def test_video_demo(embedded_pg: Any, sandbox_tree: Any, tmp_path: Path, clk: Any, monkeypatch: Any) -> None:
    from fastapi.testclient import TestClient
    from opagent_adapters.testing import make_ort
    from opagent_api.app import create_app
    from opagent_worker import videos
    from opagent_worker.agent import WorkerAgent
    from PIL import Image

    tools = videos._decoder()
    assert tools is not None, "Both ffprobe and ffmpeg must support the fd input protocol. Check -protocols."
    root = sandbox_tree.photos / "旅行"
    root.mkdir()
    with_ui = os.environ.get("OPAGENT_VIDEO_UI_SMOKE") == "1"
    clip = root / ("Synthetic-red.mp4" if with_ui else "Synthetic.mp4")
    pattern = "testsrc2=size=640x360:rate=10:duration=3"
    if with_ui:
        pattern = (
            "color=c=red:s=640x360:r=10:d=1[r];color=c=lime:s=640x360:r=10:d=1[g];"
            "color=c=blue:s=640x360:r=10:d=1[b];[r][g][b]concat=n=3:v=1:a=0"
        )
    subprocess.run(
        [
            tools[1],
            "-nostdin",
            "-hide_banner",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            pattern,
            "-c:v",
            "mpeg4",
            "-q:v",
            "5",
            "-metadata",
            "creation_time=2025-08-12T08:00:00Z",
            "-n",
            str(clip),
        ],
        stdin=subprocess.DEVNULL,
        timeout=15,
        check=True,
    )
    # A playlist with a movie extension must never cause a second input to be opened.
    playlist = root / "Playlist.mp4"
    playlist.write_text(f"#EXTM3U\n#EXTINF:3,\n{clip.name}\n", encoding="ascii")
    original = {p: hashlib.sha256(p.read_bytes()).digest() for p in (clip, playlist)}
    home = tmp_path / "work"
    auth = secrets.token_urlsafe(32) if with_ui else None
    app = create_app(dsn=embedded_pg.dsn, clock=clk, thumbs_dir=home / "thumbs", launch_token=auth)
    client = TestClient(
        app, base_url="http://127.0.0.1:8080", headers={"Authorization": f"Bearer {auth}"} if auth else {}
    )
    model = _colour_encoder() if with_ui else make_ort()
    model.fingerprint = "siglip2-so400m-384@tiny-onnx-rgb-smoke" if with_ui else "siglip2-so400m-384@tiny-onnx-smoke"
    worker = WorkerAgent(client, sandbox_tree.roots, home, embedder=model, worker_id="w1", clock=clk)
    try:
        worker.register()
        created = client.post(f"{API}/sources", json={"root_alias": "photos", "sub_path": root.name}, headers=UI)
        assert created.status_code == 201
        sid = created.json()["id"]
        estimate = _query(client, worker, f"/sources/{sid}/videos/estimate")
        assert estimate["expected_files"] == 2 and estimate["ffmpeg"] and estimate["embedding"]
        if with_ui:
            _browser(app, worker, clip, home)
            assert _get(client, "/videos")["indexed"] == 2
        results = _index(client, worker, sid)
        assert results["total"] == 2 and results["previewed"] == results["embedded"] == 1
        item = next(i for i in results["items"] if i["name"] == clip.name)
        bad = next(i for i in results["items"] if i["name"] == playlist.name)
        assert bad["frames_ms"] == [] and bad.get("preview_issue") == "decode_failed"
        assert item["duration_ms"] == 3000 and item["frames_ms"] == [300, 1500, 2700]
        assert (
            datetime.fromisoformat(item["created_at"]).timestamp()
            == datetime.fromisoformat("2025-08-12T08:00:00Z").timestamp()
            and item["created_source"] == "container"
        )
        assert item["rel_path"] == ("旅行/Synthetic-red.mp4" if with_ui else "旅行/Synthetic.mp4")
        hashes = set()
        for t in item["frames_ms"]:
            url = f"{API}/videos/{item['id']}/frames/{t}"
            assert client.get(url).status_code == 403
            frame = client.get(url, headers=UI)
            assert frame.status_code == 200 and frame.headers["content-type"] == "image/webp"
            hashes.add(hashlib.sha256(frame.content).digest())
            with Image.open(io.BytesIO(frame.content)) as im:
                assert im.size == (512, 288) and not im.getexif()
        assert len(hashes) == 3
        _copy_roundtrip(app, sandbox_tree, clip, tmp_path / "copy-probe")
        assert _get(client, "/videos", q="旅行 Synthetic", visual=False)["total"] == 1
        result = _query(client, worker, "/videos", q="海邊")
        assert result["visual_status"] == "available"
        second = _index(client, worker, sid)
        for before, after in zip(results["items"], second["items"], strict=True):
            assert before["worker_id"] == after["worker_id"] == "w1"
            assert before["copy_ready"] is (before["name"] == clip.name)
            assert before["generation"] and after["generation"] and before["generation"] != after["generation"]
            assert {**before, "generation": after["generation"]} == after
        monkeypatch.setattr(shutil, "which", lambda *args, **kwargs: None)
        without_decoder = _index(client, worker, sid)
        assert without_decoder["total"] == 2
        assert _get(client, "/videos", q="Playlist", visual=False)["total"] == 1
        assert all(hashlib.sha256(p.read_bytes()).digest() == digest for p, digest in original.items())
        print(
            "VIDEO-SMOKE-OK",
            json.dumps(
                {
                    "duration_ms": item["duration_ms"],
                    "frames_ms": item["frames_ms"],
                    "distinct_webp": len(hashes),
                    "indexed": results["indexed"],
                    "embedded": results["embedded"],
                    "encoder": "synthetic ONNX RGB" if with_ui else "synthetic ONNX",
                    "renamed_playlist": bad["preview_issue"],
                    "visual_status": result["visual_status"],
                    "metadata_without_ffmpeg": without_decoder["total"],
                    "originals_unchanged": True,
                    "verified_copy_undo": True,
                }
            ),
        )
    finally:
        worker.close()
        client.close()
        app.state.opa.engine.dispose()


if __name__ == "__main__":
    if sys.argv[1:] not in ([], ["--ui"]):
        raise SystemExit("usage: python tools/video_smoke.py [--ui]")
    os.environ["OPAGENT_VIDEO_UI_SMOKE"] = "1" if "--ui" in sys.argv else "0"
    os.environ["OPAGENT_TC_RESULTS"] = ".tc/video-smoke.json"
    raise SystemExit(pytest.main(["-q", "-s", "-p", "no:randomly", "--tb=short", str(Path(__file__).resolve())]))
