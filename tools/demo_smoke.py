"""Offline mixed-media QA. Run from the repository with Python 3.12, FFmpeg and OPAGENT_PG_BIN.

Only the pinned sample library is accepted. No external API or supplied database is used by this CLI.
--serve SECONDS exposes an allowlisted read-only view on a random loopback port.
--model-dir ROOT enables the registry-pinned local SigLIP2 CPU adapter. No model download or GPU.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import io
import json
import os
import re
import socket
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING or __package__:
    from .make_demo import SAMPLES, make_demo
else:
    from make_demo import SAMPLES, make_demo

API = "/api/v1"
UI = {"X-OPA-UI": "1"}
LOOPBACK = "127.0.0.1"
WEB = Path(__file__).resolve().parents[1] / "apps/web/dist"
MONTHS = {"2025-04": 4, "2025-08": 4, "2025-12": 4}


@dataclass
class Session:
    app: Any
    report: dict[str, Any]


def api(client: Any, path: str, method: str = "GET", body: Any = None, **params: Any) -> Any:
    response = client.request(method, API + path, json=body, headers=UI, params=params)
    if not response.is_success:
        raise RuntimeError(f"{method} {path}: HTTP {response.status_code}")
    return response.json()


def derived(client: Any, path: str, **params: Any) -> bytes:
    from PIL import Image

    response = client.get(API + path, params=params, headers=UI)
    assert response.status_code == 200 and response.headers.get("content-type") == "image/webp"
    with Image.open(io.BytesIO(response.content), formats=["WEBP"]) as preview:
        preview.load()
        assert 0 < max(preview.size) <= 1024 and not preview.getexif()
    return hashlib.sha256(response.content).digest()


def drain(worker: Any) -> None:
    for _ in range(32):
        if not worker.run_once():
            return
    raise RuntimeError("Unexpected task loop in synthetic demo")


def inspect_photos(client: Any, worker: Any, source: str, stats: dict[str, Any]) -> dict[str, str]:
    api(client, f"/sources/{source}/scan", "POST")
    drain(worker)
    months = {b["month"]: b["count"] for b in api(client, "/timeline/buckets")["buckets"]}
    assert months == MONTHS, months
    names, thumbs = {}, set()
    for month in months:
        for asset in api(client, f"/timeline/buckets/{month}")["assets"]:
            aid = asset["id"]
            (loc,) = api(client, f"/assets/{aid}")["locations"]
            assert loc["source_id"] == source and not loc["missing"] and loc["rel_path"].endswith(".jpg")
            names[aid] = loc["rel_path"]
            thumbs.add(derived(client, f"/assets/{aid}/media", variant="t256"))
    assert len(names) == len(thumbs) == 12
    stats.update(photos=len(names), thumbnails=len(thumbs), months=months)
    return names


def inspect_videos(client: Any, worker: Any, source: str, stats: dict[str, Any]) -> None:
    operation = api(client, f"/sources/{source}/videos/index", "POST")["operation_id"]
    drain(worker)
    result = api(client, f"/operations/{operation}")
    assert result["status"] == "succeeded" and result["progress"]["done"] == result["progress"]["total"] == 3
    listing = api(client, "/videos", source_id=source)
    assert listing["total"] == listing["previewed"] == listing["indexed"] == 3
    frames = set()
    for clip in listing["items"]:
        assert clip["source_id"] == source and clip["duration_ms"] == 6000 and clip["frames_ms"] == SAMPLES
        for at in SAMPLES:
            frames.add(derived(client, f"/videos/{clip['id']}/frames/{at}"))
    assert len(frames) == 9
    august = api(client, "/videos", source_id=source, visual=False, **{"from": "2025-08-01", "to": "2025-09-01"})
    assert [clip["name"] for clip in august["items"]] == ["Coast.mp4"]
    created = api(client, "/videos", source_id=source, visual=False, date_basis="created")
    dates = {clip["name"]: clip["created_at"][:7] for clip in created["items"]}
    assert dates == {"Coast.mp4": "2024-08", "Morning.mp4": "2024-04"}, dates
    assert all(clip["date_source"] == "created" and clip["created_source"] == "container" for clip in created["items"])
    preferred = api(client, "/videos", source_id=source, visual=False, date_basis="best")
    assert [(clip["name"], clip["date_source"]) for clip in preferred["items"]] == [
        ("Colours.mp4", "modified"),
        ("Coast.mp4", "created"),
        ("Morning.mp4", "created"),
    ]
    stats["created_months"] = dates
    stats.update(videos=listing["total"], frames=len(frames), embedded_videos=listing["current_embedded"])


@contextmanager
def running(worker: Any) -> Iterator[None]:
    stop = threading.Event()

    def poll() -> None:
        while not stop.wait(0.1):
            worker.run_once()

    with ThreadPoolExecutor(max_workers=1) as pool:
        task = pool.submit(poll)
        try:
            yield
        finally:
            stop.set()
            task.result(timeout=15)


@contextmanager
def library(
    dsn: str, root: Path, *, videos: bool, models: Path | None = None, dist: Path | None = None
) -> Iterator[Session]:
    from fastapi.testclient import TestClient
    from opagent_api.app import create_app
    from opagent_worker.agent import WorkerAgent

    class SampleWorker(WorkerAgent):
        def hw_summary(self) -> dict[str, Any]:
            return {}  # no hardware enumeration in a portable demo

        def doctor_report(self) -> dict[str, Any]:
            return {}  # no real settings, network diagnostics or credentials

        def checksums(self) -> dict[str, str]:
            values = {}
            for entry in [*manifest["photos"], *manifest["videos"]]:
                relative = entry["file"].removeprefix("Library/")
                with self.sb.resolve("demo", relative).real.open("rb") as stream:
                    values[relative] = hashlib.file_digest(stream, "sha256").hexdigest()
            return values

    home, sample = root / "worker", root / "sample"
    manifest = make_demo(sample, "on" if videos else "off", showcase=dist is not None)
    roots = [{"alias": "demo", "path": str(sample / "Library"), "mode": "ro"}]
    app = create_app(dsn, home=home, thumbs_dir=home / "thumbs", static_dir=str(dist) if dist else None)
    stats: dict[str, Any] = {"videos": 0, "model": None}
    try:
        with TestClient(app, base_url="http://127.0.0.1:8042") as client:
            worker = SampleWorker(client, roots, home, worker_id="local", download_sources=["http://127.0.0.1:1"])
            try:
                before = worker.checksums()
                if models is not None:
                    worker.embedder = cpu_model(models)
                    worker.warm_embedder()
                    stats["model"] = worker.embedder.describe().model_fingerprint
                worker.register()
                source = api(client, "/sources", "POST", {"root_alias": "demo", "sub_path": ""})["id"]
                names = inspect_photos(client, worker, source, stats)
                assert set(names.values()) == {f for f in before if f.endswith(".jpg")}
                print("DEMO-PHOTOS 12 photos and 12 unique previews", flush=True)
                if videos:
                    inspect_videos(client, worker, source, stats)
                    print("DEMO-VIDEOS 3 clips and 9 unique frames", flush=True)
                if models is not None:
                    api(client, "/search-index/reindex", "POST")
                    drain(worker)
                    assert api(client, "/search-index")["searchable"] == 12
                    stats["category_top2"] = rank_categories(worker, names, client)
                    stats["quick_suggestions"] = quick_report(worker, names, client)
                assert len(api(client, "/sources")) == 1
                assert worker.checksums() == before
                stats["unchanged"] = True
                with running(worker):
                    if models is not None:
                        stats["searches"] = natural_search(client, names, videos)
                    # Measure model retrieval on the untouched library before adding the lesson.
                    if dist is not None:
                        stats["example_categories"] = seed_lesson(client, names)
                    yield Session(app, stats)
                assert worker.checksums() == before and not any((sample / "Sorted").iterdir())
            finally:
                worker.close()
                if worker.embedder is not None:
                    asyncio.run(worker.embedder.unload())
    finally:
        app.state.opa.engine.dispose()


def allowed(host: str, scope: dict[str, Any]) -> bool:
    """Only public sample data and compiled web assets. The raw API is in-process only."""
    if scope["type"] != "http":
        return False
    pairs = scope["headers"]
    headers = dict(pairs)
    if len([k for k, _ in pairs if k == b"host"]) != 1 or headers.get(b"host") != host.encode():
        return False
    if headers.get(b"origin", ("http://" + host).encode()) != ("http://" + host).encode():
        return False
    if headers.get(b"sec-fetch-site", b"none") not in (b"same-origin", b"none"):
        return False
    path = scope["path"]
    if ".." in path or "\\" in path:
        return False
    if scope["method"] == "POST":
        return headers.get(b"x-opa-ui") == b"1" and path in (
            API + "/search",
            API + "/search/visual-suggestions",
            API + "/preflight",
        )
    if scope["method"] != "GET":
        return False
    if path in (API + "/roots", API + "/ask/suggestions"):
        return headers.get(b"x-opa-ui") == b"1" and headers.get(b"sec-fetch-site") == b"same-origin"
    if not path.startswith(API + "/"):
        return bool(
            re.fullmatch(
                r"/(?:index\.html|videos|search|explore|albums|organize|review|import|"
                r"assets/[a-zA-Z0-9_.-]+\.(?:js|css|webp|svg|png|jpg|woff2?|json))?",
                path,
            )
        )
    return bool(
        re.fullmatch(
            r"(?:timeline/buckets(?:/\d{4}-\d{2})?|assets/[0-9a-f-]{36}(?:/media)?|videos(?:/[0-9a-f-]{36}/frames/\d+)?|"
            r"sources|search-index|operations|analysis/status|albums|explore|presets/[a-z0-9-]+|faces/settings|"
            r"capabilities|reviews|events|memories/on-this-day|approvals|"
            r"assistant-settings|search/caption-index|workers|onboarding/recommendation|models)",
            path[len(API) + 1 :],
        )
    )


def weight_ok(root: Path, path: Path, size: int, sha: str) -> bool:
    try:
        local = path.resolve(strict=True)
        if not local.is_relative_to(root.resolve(strict=True)) or not local.is_file() or local.stat().st_size != size:
            return False
        with local.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest() == sha
    except OSError:
        return False


def cpu_model(root: Path) -> Any:
    import onnxruntime as ort
    from opagent_adapters.ort_embed import OrtEmbedAdapter
    from opagent_registry.loader import load_registry
    from opagent_worker.backends import _files, _fingerprint, siglip_tokenizer

    class DemoCpu(OrtEmbedAdapter):
        def _session(self, model: str | bytes) -> Any:
            opts = ort.SessionOptions()
            opts.intra_op_num_threads, opts.inter_op_num_threads = 4, 1
            if "DmlExecutionProvider" in ort.get_available_providers():
                # Known fp16 fusion failure in the DirectML build, including on its CPU path (M0-S4).
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
            for which in ("intra", "inter"):
                opts.add_session_config_entry(f"session.{which}_op.allow_spinning", "0")
            try:
                session = ort.InferenceSession(model, sess_options=opts, providers=self.providers)
            except Exception:
                # Same CPU graph fallback as OrtEmbedAdapter for DirectML-packaged ORT (M0-S4).
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
                session = ort.InferenceSession(model, sess_options=opts, providers=self.providers)
            assert session.get_providers() == ["CPUExecutionProvider"]
            return session

        async def run_batch(self, req: Any) -> list[Any]:
            output = []
            for n in range(0, len(req.items), self.max_batch):
                output.extend(await super().run_batch(replace(req, items=req.items[n : n + self.max_batch])))
            return output

    model = load_registry().models["siglip2-so400m-384"]
    variant = "onnx-fp16-cpu"
    if (
        model.status != "valid"
        or model.source != "builtin"
        or model.pin_state[variant] != "pinned"
        or model.spec.variant(variant).trust_remote_code
    ):
        raise ValueError("SigLIP2 needs a pinned built-in ONNX CPU manifest")
    files = _files(root, model, variant)
    if files is None or set(files) != {"vision", "text", "tokenizer"}:
        raise ValueError("Pinned SigLIP2 weights are absent. No files were downloaded.")
    for pin in model.pinned_files(variant):
        if not pin.role or not pin.size or not pin.sha256 or not weight_ok(root, files[pin.role], pin.size, pin.sha256):
            raise ValueError("Unexpected local SigLIP2 weight. Aborting before inference.")
    print("DEMO-MODEL pinned SigLIP2 verified, loading CPU only", flush=True)
    return DemoCpu(
        str(files["vision"]),
        str(files["text"]),
        1152,
        providers=["CPUExecutionProvider"],
        tokenizer=siglip_tokenizer(files["tokenizer"]),
        fingerprint=_fingerprint(model, variant),
        max_batch=2,
    )


def seed_lesson(client: Any, names: dict[str, str]) -> dict[str, int]:
    """Hand-picked categories for the temporary read-only walkthrough, independent of inference."""
    lessons = {
        "01-coastal-train.jpg": "transport",
        "02-orange-grove.jpg": "plants",
        "03-surf.jpg": "landscape",
        "04-red-car.jpg": "transport",
        "05-coffee.jpg": "food",
        "06-mountain-sunrise.jpg": "landscape",
        "07-window-cat.jpg": "pets",
        "08-lanterns.jpg": "travel",
        "09-cherry-blossom.jpg": "plants",
        "10-sailboat.jpg": "transport",
        "11-noodles.jpg": "food",
        "12-forest-trail.jpg": "landscape",
    }
    if set(names.values()) != lessons.keys() or len(names) != len(lessons):
        raise ValueError("Only the twelve bundled lesson photos may receive example labels")
    for aid, name in names.items():
        api(client, f"/assets/{aid}/labels", "PATCH", {"category": lessons[name]})
    result = api(client, "/search", "POST", {"limit": 1, "facets": ["category"], "collapse_duplicates": False})
    counts: dict[str, int] = result["facets"]["category"]
    assert sum(counts.values()) == 12
    return counts


def quick_report(worker: Any, names: dict[str, str], client: Any) -> list[dict[str, Any]]:
    """Use exactly the Worker's suggestion logic and the shipped taxonomy, with no label writes."""
    from opagent_api.organize import task_config_for
    from opagent_worker.quick_suggest import score_vectors

    task = task_config_for("by-content-12", None)
    assert task
    vectors = {
        aid: worker._cascade.image_cache[api(client, f"/assets/{aid}")["content_hash"]]
        for aid in sorted(names, key=lambda key: names[key])
    }
    rows = asyncio.run(score_vectors(worker.embedder, vectors, task))
    assert [row["asset_id"] for row in rows] == list(vectors)
    return [
        {
            "photo": names[row["asset_id"]],
            **{k: row[k] for k in ("category", "candidates", "score", "margin", "uncertain")},
        }
        for row in rows
    ]


def rank_categories(worker: Any, names: dict[str, str], client: Any) -> dict[str, list[str]]:
    """Ranking only. Use the Worker's cached photo vectors and its zero-shot scoring, with no label writes."""
    from opagent_inference.cascade import ClassDef, Taxonomy, _scores

    classes = ("列車", "橘子", "海浪", "汽車", "咖啡", "日出", "貓", "燈籠", "櫻花", "帆船", "麵食", "森林")
    taxonomy = Taxonomy([ClassDef(name, name) for name in classes])
    cascade = worker._cascade
    text = asyncio.run(cascade._text_vectors(taxonomy))
    results = {}
    for aid, name in sorted(names.items(), key=lambda pair: pair[1]):
        image = cascade.image_cache[api(client, f"/assets/{aid}")["content_hash"]]
        scores = _scores(image, taxonomy, text)
        results[name] = sorted(scores, key=scores.__getitem__, reverse=True)[:2]
    assert len(results) == 12
    return results


def natural_search(client: Any, names: dict[str, str], videos: bool) -> dict[str, Any]:
    """No Chinese prompt appears in the generated paths. A missing semantic hit stays missing."""
    results = {}
    for query, expected, video, at in (
        ("貓", "07-window-cat.jpg", "Morning.mp4", 3000),
        ("列車", "01-coastal-train.jpg", "Coast.mp4", 3000),
        ("咖啡", "05-coffee.jpg", "Morning.mp4", 600),
        ("帆船", "10-sailboat.jpg", "Coast.mp4", 5400),
        ("燈籠", "08-lanterns.jpg", "Morning.mp4", 5400),
        ("海浪", "03-surf.jpg", "Coast.mp4", 600),
    ):
        photos = api(client, "/search", "POST", {"q": query, "plan": True, "lang": "zh-TW"})
        ranked = [names[item["asset_id"]] for item in photos["items"]]
        rank = next((i for i, name in enumerate(ranked, start=1) if Path(name).name == expected), None)
        row: dict[str, Any] = {"photos": ranked[:3], "photo_rank": rank}
        if videos:
            matched = api(client, "/videos", q=query)
            assert matched["visual_status"] == "available" and matched["current_embedded"] == 3
            assert all(item["match"] == "visual" and item["matched_at_ms"] in SAMPLES for item in matched["items"])
            row["videos_ms"] = [[item["name"], item["matched_at_ms"]] for item in matched["items"]]
            assert row["videos_ms"][:1] == [[video, at]], (query, row["videos_ms"])
        results[query] = row
    return results


def offline(event: str, args: tuple[Any, ...]) -> None:
    if event in ("socket.connect", "socket.bind", "socket.sendto"):
        target = args[1]
        if isinstance(target, tuple) and target[0] not in (LOOPBACK, "::1", "localhost"):
            raise PermissionError("Offline demo allows loopback only")
    elif event == "socket.getaddrinfo" and args[0] not in (None, LOOPBACK, "::1", "localhost"):
        raise PermissionError("Offline demo disables external name resolution")


def serve(app: Any, root: Path, seconds: int, ready: Callable[[str, Path], None]) -> None:
    import uvicorn
    from starlette.responses import HTMLResponse, PlainTextResponse

    async def boundary(scope: Any, receive: Any, send: Any) -> None:
        if not allowed(host, scope):
            return await PlainTextResponse("Read-only local sample", status_code=403)(scope, receive, send)
        if scope["path"] == API + "/preflight":
            # The search bar asks only for this action. No arbitrary preflight targets or source parameters.
            from starlette.requests import Request

            request = Request(scope, receive)
            size = request.headers.get("content-length", "")
            if not size.isdigit() or len(size) > 3 or int(size) > 128:
                return await PlainTextResponse("Search preflight only", status_code=403)(scope, receive, send)
            try:
                data = await request.json()
            except (ValueError, UnicodeError):
                data = None
            if data != {"action": "search", "params": {}}:
                return await PlainTextResponse("Search preflight only", status_code=403)(scope, receive, send)

            async def replay() -> dict[str, Any]:
                return {"type": "http.request", "body": await request.body(), "more_body": False}

            receive = replay
        # Ignore any cookies from a different loopback process. No external session or launch token exists here.
        scope["headers"] = [(k, v) for k, v in scope["headers"] if k not in (b"authorization", b"cookie")]

        async def secure(message: Any) -> None:
            if message["type"] == "http.response.start":
                message["headers"].extend(
                    [
                        (
                            b"content-security-policy",
                            b"default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; "
                            b"style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
                        ),
                        (b"referrer-policy", b"no-referrer"),
                        (b"cross-origin-resource-policy", b"same-origin"),
                        (b"x-content-type-options", b"nosniff"),
                    ]
                )
            await send(message)

        # The demo's allowlist remains authoritative. Mark only the temporary HTML response,
        # never the installed app, dist, a query string, a cookie or a persisted setting.
        if not scope["path"].startswith((API + "/", "/assets/")):
            html = (WEB / "index.html").read_text(encoding="utf-8")
            html, marked = re.subn(r"<html(?=[\s>])", '<html data-opa-demo="readonly"', html, count=1)
            if not marked:
                return await PlainTextResponse("Invalid demo shell", status_code=503)(scope, receive, secure)
            return await HTMLResponse(html, headers={"Cache-Control": "no-store"})(scope, receive, secure)
        await app(scope, receive, secure)

    stop = root / "STOP"
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock, ThreadPoolExecutor(max_workers=1) as pool:
        sock.bind((LOOPBACK, 0))
        port = sock.getsockname()[1]
        host = f"{LOOPBACK}:{port}"
        server = uvicorn.Server(
            uvicorn.Config(
                boundary,
                host=LOOPBACK,
                port=port,
                log_level="error",
                lifespan="off",
                ws="none",
                proxy_headers=False,
                access_log=False,
                timeout_graceful_shutdown=5,
            )
        )
        task = pool.submit(server.run, sockets=[sock])
        try:
            deadline = time.monotonic() + 10
            while not server.started and not task.done() and time.monotonic() < deadline:
                time.sleep(0.02)
            if not server.started:
                raise RuntimeError("Local demo failed to start")
            ready(f"http://{host}/", stop)
            deadline = time.monotonic() + seconds
            while not stop.exists() and not task.done() and time.monotonic() < deadline:
                time.sleep(0.2)
        finally:
            server.should_exit = True
            task.result(timeout=12)


def demo_ready(url: str, stop: Path) -> None:
    print(f"DEMO-READY {url}  {url}videos", flush=True)
    print(f"DEMO-STOP {stop.resolve()}", flush=True)


def isolate(root: Path) -> None:
    """CLI process only. PostgreSQL, ONNX and HTTP libraries cannot inherit user credentials or proxies."""
    safe = {
        "PATH",
        "PATHEXT",
        "SYSTEMROOT",
        "WINDIR",
        "SYSTEMDRIVE",
        "COMSPEC",
        "NUMBER_OF_PROCESSORS",
        "PROCESSOR_ARCHITECTURE",
        "PROGRAMFILES",
        "PROGRAMW6432",
        "PROGRAMDATA",
        "ALLUSERSPROFILE",
        "COMMONPROGRAMFILES",
        "OS",
        "OPAGENT_PG_BIN",
        "OPAGENT_PG_OS_USER",
        "LANG",
        "LC_ALL",
    }
    for key in list(os.environ):
        if key not in safe:
            del os.environ[key]
    for key in ("TMP", "TEMP", "TMPDIR", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HF_HOME", "XDG_CACHE_HOME"):
        os.environ[key] = str(root)
    os.environ.update(
        OPAGENT_HOME=str(root / "worker"),
        HF_HUB_OFFLINE="1",
        TRANSFORMERS_OFFLINE="1",
        TOKENIZERS_PARALLELISM="false",
        OMP_NUM_THREADS="4",
        OPENBLAS_NUM_THREADS="1",
        NO_PROXY="127.0.0.1,localhost",
    )
    tempfile.tempdir = str(root)
    sys.addaudithook(offline)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serve", type=int, metavar="SECONDS", help="read-only local demo for 1 to 3600 seconds")
    parser.add_argument("--model-dir", type=Path, help="existing pinned SigLIP2 root, the parent of hf/")
    args = parser.parse_args()
    if not __debug__:
        parser.error("Verification needs Python assertions enabled.")
    if args.serve is not None and not 1 <= args.serve <= 3600:
        parser.error("--serve requires 1 to 3600 seconds")
    if args.serve and not (WEB / "index.html").is_file():
        parser.error("--serve requires an existing apps/web/dist build")
    if args.model_dir:
        if str(args.model_dir).startswith(("//", "\\\\")) or not args.model_dir.is_dir():
            parser.error("--model-dir needs a local OpenPhotoAgent models directory")
        args.model_dir = args.model_dir.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="opa-sample-") as temp:
        root = Path(temp)
        isolate(root)
        from opagent_db.embedded import EmbeddedPg
        from opagent_db.schema import create_all

        pg = EmbeddedPg(root / "pg", desktop=True)
        if pg.prefix:
            root.chmod(
                0o711
            )  # a local unprivileged postgres process must be able to reach its own private subdirectory
        print("DEMO-START private PG + synthetic library", flush=True)
        try:
            create_all(pg.start())
            with library(pg.dsn, root, videos=True, models=args.model_dir, dist=WEB if args.serve else None) as session:
                print("DEMO-INDEX", json.dumps(session.report, ensure_ascii=False), flush=True)
                if args.serve:
                    serve(session.app, root, args.serve, demo_ready)
        finally:
            if (pg.data / "postmaster.pid").exists():
                pg.stop()
    print("DEMO-SMOKE-OK", flush=True)


if __name__ == "__main__":
    main()
