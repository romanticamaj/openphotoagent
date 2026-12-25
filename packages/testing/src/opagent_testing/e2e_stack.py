"""All-in-one stack for Playwright journeys (09 §2 layer E): embedded PG + API serving the web build + an in-process
Worker on FakeBackend, a recorded HF server holding pinned fixture weights, and a synthesized hardware profile.

    python -m opagent_testing.e2e_stack --port 47811 --base /tmp/opagent-e2e-x --web-dist apps/web/dist

Test-only control endpoints live under ``/__e2e`` and exist only in this harness (never in ``create_app``):

* ``POST /__e2e/reset`` ``{"hw": "rtx5070ti-win11", "photos": "trip", "net": "on", "library": false,
  "organize": null, "models": "ready"}`` — wipes the DB, the photo tree and the worker home, re-registers a
  worker with that hardware profile; ``library`` scans the photos root, ``organize`` runs a by-content job
  until its plan is ready; ``videos`` writes synthetic clips to ``photos/clips`` (needs ffmpeg) with a model that
  can index them;
  ``models: "none"`` starts without models and attaches each fake model once its download is installed (onboarding).
* ``GET /__e2e/tree`` — paths of the photo roots (also written to ``<web>/e2e/.run/tree.json``).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import uvicorn
from fastapi import FastAPI

from .hfserver import HfFile, HfServer

REPO = Path(__file__).resolve().parents[4]
FIX = REPO / "fixtures" / "photos"
SIGLIP_REPO = "onnx-community/siglip2-so400m-patch14-384-ONNX"
QWEN_REPO = "Qwen/Qwen3-VL-8B-Instruct-GGUF"
REV = "0123456789abcdef0123456789abcdef01234567"
# small stand-ins for the pinned weights; sizes are what the recorded server really serves
SIGLIP = [("onnx/vision_model_fp16.onnx", 600_000), ("onnx/text_model_fp16.onnx", 400_000), ("tokenizer.json", 20_000)]
QWEN = [("Qwen3VL-8B-Instruct-Q4_K_M.gguf", 6_000_000), ("mmproj-Qwen3VL-8B-Instruct-F16.gguf", 1_000_000)]
DEAD = "http://127.0.0.1:9"  # discard port: connection refused → NET_UNREACHABLE


def _files(spec: list[tuple[str, int]], seed0: int) -> list[HfFile]:
    return [HfFile(p, n, seed=seed0 + i) for i, (p, n) in enumerate(spec)]


# Raw doctor facts the worker would otherwise read from the machine running the suite. Pages and snapshots must
# look the same on every host (VIS-005): the e2e home is a scratch dir, its free space says nothing about the app.
HOST_FACTS: dict[str, Any] = {"disk": {"models_free": 500 * 1024**3}}


def ready_models(photos: str, registry: Path, vlm_p: float) -> tuple[Any, Any]:
    """Construct the same deterministic pair in the Playwright and disposable API stacks."""
    from opagent_inference.fake import FakeBackend

    if photos == "library":
        from .e2e_scenes import models

        return models(FIX, registry, vlm_p)
    return FakeBackend(vlm_p=vlm_p, vectors="semantic"), FakeBackend(scores="mixed", vectors="semantic")


def pin_host_facts(worker: Any) -> None:
    worker.doctor_env = {**worker.doctor_env, **HOST_FACTS}


class _Gone:
    """The client of a worker whose process is no more."""

    def __getattr__(self, _name: str) -> Any:
        def fail(*_a: Any, **_k: Any) -> Any:
            raise httpx.ConnectError("process gone")

        return fail


class Stack:
    def __init__(self, base: Path, port: int, web_dist: str | None, rate_bps: float) -> None:
        from opagent_db.embedded import EmbeddedPg
        from opagent_registry.loader import BUILTIN_DIR

        self.base, self.port = base, port
        self.home = base / "home"
        self.photos = base / "roots" / "photos"
        self.sorted = base / "roots" / "sorted"
        self.thumbs = self.home / "worker" / "thumbs"
        siglip, qwen = _files(SIGLIP, 0), _files(QWEN, 10)
        self.default_rate_bps = rate_bps
        self.hf = HfServer(SIGLIP_REPO, siglip, more={QWEN_REPO: qwen}, rate_bps=rate_bps).start()
        # the optional face model comes in a release zip (ADR-0085); random bytes here, never its weights
        kids = HfFile("w600k_r50.onnx", 1_000_000, seed=40)
        kids_zip = self.hf.release("deepinsight/insightface/releases/download/v0.7/buffalo_l.zip", kids)
        self.registry = base / "registry"
        if self.registry.exists():
            shutil.rmtree(self.registry)
        shutil.copytree(BUILTIN_DIR, self.registry)
        pins = [
            {
                "model": "siglip2-so400m-384",
                "variant": "onnx-fp16",
                "revision": REV,
                "files": [{"path": f.path, "size": f.size, "sha256": f.sha256, "lfs_oid": f.sha256} for f in siglip],
            },
            {
                "model": "qwen3-vl-8b-instruct",
                "variant": "q4_k_m",
                "revision": REV,
                "files": [{"path": f.path, "size": f.size, "sha256": f.sha256, "lfs_oid": f.sha256} for f in qwen],
            },
            {
                "model": "insightface-buffalo-l",
                "variant": "onnx-fp32",
                "revision": REV,
                "files": [{"path": kids.path, "size": kids.size, "sha256": kids.sha256, "archive_size": kids_zip.size}],
            },
        ]
        (self.registry / "pins.lock").write_text(json.dumps({"schema_version": 1, "pins": pins}), encoding="utf-8")
        self.pg = EmbeddedPg(self.home / "pg")
        self.dsn = self.pg.start()
        from opagent_db.schema import create_all

        create_all(self.dsn)
        self.web_dist = web_dist
        self.worker: Any = None
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._retired: list[Any] = []
        self.app = self._app()

    # ---- app ---------------------------------------------------------------
    def _app(self) -> FastAPI:
        from opagent_api.app import create_app

        ctl = FastAPI()

        @ctl.post("/reset")
        def reset(body: dict[str, Any] | None = None) -> dict[str, Any]:
            return self.reset(**(body or {}))

        @ctl.get("/tree")
        def tree() -> dict[str, str]:
            return self.tree()

        @ctl.get("/ready")
        def ready() -> Any:
            from fastapi.responses import Response

            return {"ready": True} if self.worker is not None else Response(status_code=503)

        @ctl.get("/stats")
        def stats() -> dict[str, int]:
            w = self.worker
            vlm = len(w.backend.requests()) if w is not None and w.backend is not None else 0
            emb = len(w.embedder.requests()) if w is not None and w.embedder is not None else 0
            return {"vlm_requests": vlm, "embed_requests": emb}

        @ctl.post("/slow")
        def slow(body: dict[str, float]) -> dict[str, bool]:
            """Make a step observable: VLM latency per item, pause between file actions while applying."""
            if "vlm_latency_s" in body and self.worker.backend is not None:
                self.worker.backend.latency_s = float(body["vlm_latency_s"])
                # the worker reports its measured speed, as after a load benchmark (06 §5.9 basis=observed)
                self.worker.client.post(
                    "/worker-api/v1/observations",
                    json={
                        "worker_id": "local",
                        "kind": "items_per_s",
                        "key": "vlm",
                        "value": 1 / max(float(body["vlm_latency_s"]), 1e-3),
                    },
                )
            if "apply_throttle_s" in body:
                self.worker.apply_throttle_s = float(body["apply_throttle_s"])
            return {"ok": True}

        @ctl.post("/slow-downloads")
        def slow_downloads(body: dict[str, float]) -> dict[str, bool]:
            self.hf.rate_bps = float(body.get("rate_bps", 200_000))
            return {"ok": True}

        @ctl.post("/attach-models")
        def attach_models() -> dict[str, bool]:
            from opagent_inference.fake import FakeBackend

            self.worker.backend = self.worker.backend or FakeBackend(vlm_p=0.9, vectors="semantic")
            self.worker.embedder = self.worker.embedder or FakeBackend(scores="mixed", vectors="semantic")
            self.worker.register()
            return {"ok": True}

        @ctl.post("/restart")
        def restart() -> dict[str, bool]:
            """Close and reopen the app: the old worker process dies mid-work (its connection is cut), a new
            process with the same identity registers (new boot id) and recovers (OP-006)."""
            return self.restart()

        @ctl.post("/move-into-sorted")
        def move_into_sorted() -> dict[str, str]:
            """Photos in a writable root (sorted/inbox) so a move can be planned (E2E-B-005)."""
            inbox = self.sorted / "inbox"
            inbox.mkdir(parents=True, exist_ok=True)
            for f in sorted((self.photos / "trip").glob("*.jpg")):
                shutil.copy2(f, inbox / f.name)
            return {"inbox": str(inbox)}

        @ctl.post("/dup-library")
        def dup_library() -> dict[str, str]:
            """Each trip photo at two places in a writable root (sorted/dups/a, sorted/dups/b), scanned: 20 exact
            duplicate groups to clean up (TRASH-005)."""
            dups = self.sorted / "dups"
            for sub in ("a", "b"):
                (dups / sub).mkdir(parents=True, exist_ok=True)
                for f in sorted((self.photos / "trip").glob("*.jpg")):
                    shutil.copy2(f, dups / sub / f.name)
            client = httpx.Client(base_url=f"http://127.0.0.1:{self.port}", timeout=30)
            src = client.post("/api/v1/sources", json={"root_alias": "sorted", "sub_path": "dups"}).json()["id"]
            client.post(f"/api/v1/sources/{src}/scan").raise_for_status()
            self._wait(client, lambda: self._scan_done(src), 60)
            return {"dups": str(dups), "source_id": src}

        @ctl.post("/big-move-plan")
        def big_move_plan(body: dict[str, int]) -> dict[str, str]:
            return self._big_move_plan(int(body.get("n", 10_001)))

        @ctl.post("/drop-embeddings")
        def drop_embeddings(body: dict[str, float]) -> dict[str, int]:
            """Index partly built (E2E-S-003): keep only a fraction of the image vectors."""
            from opagent_db.schema import engine_for
            from sqlalchemy import text

            eng = engine_for(self.dsn)
            with eng.begin() as c:
                total = c.execute(text("SELECT count(*) FROM search_doc")).scalar_one()
                keep = int(total * float(body.get("keep", 0.5)))
                c.execute(
                    text(
                        "DELETE FROM asset_embedding WHERE asset_id NOT IN "
                        "(SELECT asset_id FROM asset_embedding ORDER BY asset_id LIMIT :k)"
                    ),
                    {"k": keep},
                )
                have = c.execute(text("SELECT count(*) FROM asset_embedding")).scalar_one()
                spaces = c.execute(text("SELECT space_id, count(*) FROM asset_embedding GROUP BY 1 ORDER BY 1")).all()
            eng.dispose()
            if len(spaces) > 1:
                # the page counts one space and this counts them all. Seen once in CI (4 shown, 12 kept) and never
                # reproduced: say which spaces there were, instead of failing later on a number
                raise RuntimeError(f"drop-embeddings: vectors in more than one space (id, rows): {spaces}")
            return {"searchable": int(have), "total": int(total)}

        @ctl.post("/bulk-library")
        def bulk_library(body: dict[str, Any]) -> dict[str, int]:
            """Thousands of indexed photos sharing a tag (E2E-SEL-001): rows only, no files or thumbnails."""
            from opagent_db.schema import engine_for
            from sqlalchemy import text

            n, tag = int(body.get("n", 1000)), str(body.get("tag", "beach"))
            th = body.get("thumbhash")  # perf cases: every tile gets a real placeholder (VIEW-003)
            eng = engine_for(self.dsn)
            with eng.begin() as c:
                c.execute(
                    text(
                        "INSERT INTO asset(id, workspace_id, content_hash, size_bytes, taken_at, local_at, width, "
                        "height, thumbhash, exif) SELECT 'bulk'||g, 'default', 'bulkhash'||g, 1, "
                        "timestamptz '2022-01-01Z' + g * interval '1 hour', timestamp '2022-01-01' + g * interval "
                        "'1 hour', CASE WHEN g % 3 = 0 THEN 3000 ELSE 4000 END, "
                        "CASE WHEN g % 3 = 0 THEN 4000 ELSE 3000 END, "
                        ":th, '{}' FROM generate_series(1, :n) g"
                    ),
                    {"n": n, "th": th},
                )
                c.execute(
                    text(
                        "INSERT INTO search_doc(asset_id, workspace_id, caption, tags, tag_labels, category, taken_at, "
                        "taken_year, scope_keys, body, tsv) SELECT 'bulk'||g, 'default', 'a ' || :t || ' photo', "
                        "ARRAY[:t], to_jsonb(ARRAY[:t]), 'travel', "
                        "timestamptz '2022-01-01Z' + g * interval '1 hour', 2022, "
                        "ARRAY[]::text[], :t, setweight(array_to_tsvector(ARRAY[:t]), 'A') "
                        "FROM generate_series(1, :n) g"
                    ),
                    {"n": n, "t": tag},
                )
            eng.dispose()
            return {"inserted": n}

        @ctl.post("/gps-library")
        def gps_library() -> dict[str, int]:
            return self.gps_library()

        @ctl.post("/face-library")
        def face_library(body: dict[str, Any] | None = None) -> dict[str, Any]:
            """Faces on, 2 people × 8 photos through the worker ingestion route (FakeFaceBackend), grouped; the first
            group named 小明 and a few low-margin faces left as suggestions for review."""
            return self.face_library(**(body or {}))

        @ctl.post("/find-person-library")
        def find_person_library(body: dict[str, bool] | None = None) -> dict[str, Any]:
            """Photos of two people on disk, scanned, with a face backend on the worker; faces stay off until the test
            turns them on. ``assets``: file name -> asset id; ``queries``: where the photos to search with are.
            ``many``: more photos of the two."""
            from opagent_db.schema import engine_for
            from sqlalchemy import text

            from . import e2e_faces

            backend = e2e_faces.ByContent()
            queries = self.base / "queries"
            e2e_faces.write(self.photos / "people", queries, backend, **(body or {}))
            client = httpx.Client(base_url=f"http://127.0.0.1:{self.port}", timeout=30)
            src = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": "people"}).json()["id"]
            client.post(f"/api/v1/sources/{src}/scan").raise_for_status()
            self._wait(client, lambda: self._scan_done(src), 60)
            self.worker.face_backend = self.worker._face_default = backend
            # the other model is there to be used once it is chosen and its download is in (FACE-UI-093)
            reg = self.app.state.opa.registry()
            other = e2e_faces.Kids(backend)
            for key, fake in (("auraface-v1", backend), ("insightface-buffalo-l", other)):
                fake.fingerprint = reg.face_fingerprint(key)
                self.worker.face_models[key] = fake
            eng = engine_for(self.dsn)
            with eng.begin() as c:
                rows = c.execute(text("SELECT rel_path, asset_id FROM asset_location")).all()
                c.execute(  # the usual face model is on the disk, as on any machine that has found faces
                    text(
                        "INSERT INTO installation(id, worker_id, kind, key, status)"
                        " VALUES ('e2e-auraface', 'local', 'model', 'auraface-v1@onnx-fp32', 'installed')"
                    )
                )
            eng.dispose()
            return {"assets": {r.rel_path.rsplit("/", 1)[-1]: r.asset_id for r in rows}, "queries": str(queries)}

        @ctl.get("/faces-found")
        def faces_found() -> dict[str, int]:
            from opagent_db.schema import engine_for
            from sqlalchemy import text

            eng = engine_for(self.dsn)
            with eng.connect() as c:
                n = c.execute(text("SELECT count(*) FROM face")).scalar_one()
            eng.dispose()
            return {"faces": int(n)}

        @ctl.get("/client-config")
        def client_config(client: str) -> dict[str, Any]:
            """Where the connect wizard will write (a sandboxed home with an existing config, MCP-PAT-002)."""
            from opagent_api import mcp_clients

            return {"path": str(mcp_clients.config_path(client))}

        @ctl.post("/mcp-apply-grant")
        def mcp_apply_grant(body: dict[str, Any]) -> dict[str, Any]:
            """organize:apply is never issued by the UI (CLAUDE.md §3); a v0.5 OAuth grant could hold it."""
            from opagent_db.schema import engine_for, mcp_token
            from sqlalchemy import func, update

            eng = engine_for(self.dsn)
            with eng.begin() as c:
                c.execute(
                    update(mcp_token)
                    .where(mcp_token.c.id == body["token_id"])
                    .values(scopes=func.array_append(mcp_token.c.scopes, "organize:apply"))
                )
            eng.dispose()
            return {"ok": True}

        @ctl.get("/hf")
        def hf() -> dict[str, Any]:
            return {"url": self.hf.url, "gets": len(self.hf.gets())}

        from starlette.routing import Mount

        app = create_app(
            dsn=self.dsn,
            static_dir=self.web_dist,
            registry_dir=self.registry,
            thumbs_dir=self.thumbs,
            home=self.home / "data",
        )
        app.router.routes.insert(0, Mount("/__e2e", app=ctl))  # before the SPA catch-all mount
        return app

    def tree(self) -> dict[str, str]:
        return {"base": str(self.base), "photos": str(self.photos), "sorted": str(self.sorted)}

    # ---- scenario ----------------------------------------------------------
    JOIN_S = 15.0

    def _stop_worker(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(self.JOIN_S)
            if self._thread.is_alive():
                # in the middle of a slow batch (16 photos at 6 s each): it went on storing vectors in the scenarios
                # after this one, and their search answered from those few (E2E-S-002, E2E-S-003)
                self.worker.client = _Gone()
        self._stop = threading.Event()
        self._thread = None
        for w in [*self._retired, self.worker]:
            if w is not None:
                w.close()
        self._retired = []

    def _wipe_db(self) -> None:
        from opagent_db.schema import engine_for, metadata
        from sqlalchemy import text
        from sqlalchemy.exc import OperationalError

        eng = engine_for(self.dsn)
        names = ", ".join(f'"{t.name}"' for t in metadata.sorted_tables)
        for attempt in range(5):  # a request left over from the previous test may hold a lock: PG picks one victim
            try:
                with eng.begin() as c:
                    c.execute(text(f"TRUNCATE {names} RESTART IDENTITY CASCADE"))
                break
            except OperationalError as e:
                if "deadlock" not in str(e) or attempt == 4:
                    raise
                time.sleep(0.2 * (attempt + 1))  # noqa: TID251 - test harness only
        eng.dispose()
        self.app.state.opa.ensure_workspace()

    def gps_library(self) -> dict[str, int]:
        """20 photos with GPS in four places (Tokyo, Taipei, Paris, New York) plus 2 without (MAP-001/002)."""
        import io

        from PIL import Image

        places = [(35.68, 139.76), (25.03, 121.56), (48.86, 2.35), (40.71, -74.0)]
        d = self.photos / "geo"
        d.mkdir(parents=True, exist_ok=True)

        def dms(v: float) -> tuple[float, float, float]:
            v = abs(v)
            deg = int(v)
            mins = int((v - deg) * 60)
            return (float(deg), float(mins), round(((v - deg) * 60 - mins) * 60, 2))

        for i in range(22):
            im = Image.new("RGB", (64, 48), ((i * 40) % 255, 120, 200))
            ex = Image.Exif()
            if i < 20:
                lat, lon = places[i % 4]
                lat, lon = lat + i * 0.001, lon + i * 0.001
                ex[0x8825] = {1: "N" if lat >= 0 else "S", 2: dms(lat), 3: "E" if lon >= 0 else "W", 4: dms(lon)}
            buf = io.BytesIO()
            im.save(buf, "JPEG", exif=ex)
            (d / f"geo_{i:02d}.jpg").write_bytes(buf.getvalue())
        client = httpx.Client(base_url=f"http://127.0.0.1:{self.port}", timeout=30)
        src = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": "geo"}).json()["id"]
        client.post(f"/api/v1/sources/{src}/scan").raise_for_status()
        self._wait(client, lambda: self._scan_done(src), 60)
        return {"with_gps": 20, "without": 2}

    def face_library(self, named: bool = True, enable: bool = True) -> dict[str, Any]:
        from opagent_db.schema import engine_for
        from opagent_inference.fake_faces import FakeFaceBackend
        from sqlalchemy import text

        client = httpx.Client(base_url=f"http://127.0.0.1:{self.port}", timeout=30, headers={"X-OPA-UI": "1"})
        if enable:
            client.post("/api/v1/faces/enable", json={"consent": True, "consent_text_version": "faces-v1"})
        eng = engine_for(self.dsn)
        fb = FakeFaceBackend()
        src = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": ""}).json()["id"]
        n = 0
        for p in (1, 2):
            for i in range(8):
                n += 1
                aid, rel = f"fa{n:04d}", f"people/{p}/IMG_{i}_p{p}.jpg"
                with eng.begin() as c:
                    c.execute(
                        text(
                            "insert into asset(id, workspace_id, content_hash, size_bytes) "
                            "values (:a,'default',:h,1) on conflict do nothing"
                        ),
                        {"a": aid, "h": "fh" + aid},
                    )
                    c.execute(
                        text(
                            "insert into asset_location(id, asset_id, source_id, rel_path, missing) "
                            "values (:a,:a,:s,:r,false) on conflict do nothing"
                        ),
                        {"a": aid, "s": src, "r": rel},
                    )
                faces = [{k: v for k, v in f.items() if k != "person_hint"} for f in fb.detect(rel)]
                client.post(
                    "/worker-api/v1/faces",
                    json={"worker_id": "local", "asset_id": aid, "fingerprint": fb.fingerprint, "faces": faces},
                )
        client.post("/api/v1/faces/cluster")
        people = client.get("/api/v1/people").json()["people"]
        out: dict[str, Any] = {"people": [p["id"] for p in people]}
        if named and people:
            client.post(f"/api/v1/people/{people[0]['id']}/name", json={"name": "小明"})
            # three faces of person 1 come back as low-margin suggestions for 「這是不是小明？」
            with eng.begin() as c:
                fids = [
                    r[0]
                    for r in c.execute(
                        text("select id from face where person_id=:p order by id limit 3"), {"p": people[0]["id"]}
                    )
                ]
            for i, fid in enumerate(fids):
                with eng.begin() as c:
                    c.execute(
                        text(
                            "update face_assignment set superseded_at=now() where face_id=:f and superseded_at is null"
                        ),
                        {"f": fid},
                    )
                    c.execute(
                        text(
                            "insert into face_assignment(id, face_id, person_id, kind, confidence, method, "
                            "actor) values (:i,:f,:p,'suggested',:s,'online_knn','system')"
                        ),
                        {"i": f"sg{i}", "f": fid, "p": people[0]["id"], "s": 0.5 + i / 100},
                    )
                    c.execute(text("update face set state='suggested', person_id=null where id=:f"), {"f": fid})
            out["suggestions"] = fids
        eng.dispose()
        client.close()
        return out

    def _client_configs(self) -> None:
        """AI client config files live in a sandboxed home; Claude Desktop already has another server configured."""
        from opagent_api import mcp_clients

        home = self.base / "client-home"
        _clear(home)
        os.environ["OPAGENT_CLIENT_CONFIG_HOME"] = str(home)
        os.environ["PYTHON_KEYRING_BACKEND"] = "keyring.backends.fail.Keyring"  # never the developer's keyring
        os.environ["OPAGENT_CLI_PATH"] = str(self.base / "app" / "bin" / "opagent")
        p = mcp_clients.config_path("claude-desktop")
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(
            json.dumps({"mcpServers": {"other": {"command": "/usr/bin/other-server"}}}, indent=2) + "\n",
            encoding="utf-8",
        )
        (self.home / "data" / "secrets").mkdir(parents=True, exist_ok=True)
        shutil.rmtree(self.home / "data" / "secrets")

    def _photos(self, which: str) -> None:
        for d in (self.photos, self.sorted):
            _clear(d)
            d.mkdir(parents=True)
        (self.photos / "other").mkdir()
        if which in ("trip", "library"):
            (self.photos / "trip").mkdir()
            for f in sorted((FIX / "basic").glob("*.jpg")):
                shutil.copy2(f, self.photos / "trip" / f.name)
        if which == "library":
            for f in sorted((FIX / "no-exif").glob("*.jpg")):
                shutil.copy2(f, self.photos / "other" / f.name)
        run = Path(self.web_dist).parent / "e2e" / ".run" if self.web_dist else self.base / ".run"
        run.mkdir(parents=True, exist_ok=True)
        (run / "tree.json").write_text(json.dumps(self.tree()), encoding="utf-8")

    def reset(
        self,
        hw: str = "rtx5070ti-win11",
        photos: str = "trip",
        net: str = "on",
        library: bool = False,
        organize: str | None = None,
        vlm_p: float = 0.9,
        models: str = "ready",
        videos: bool = False,
    ) -> dict[str, Any]:
        from opagent_inference.fake import FakeBackend
        from opagent_worker.agent import WorkerAgent

        self._stop_worker()
        self._wipe_db()
        self.hf.rate_bps = self.default_rate_bps  # a previous test may have slowed the model host (slow-downloads)
        self._photos(photos)
        self._client_configs()
        wh = self.home / "worker"
        _clear(wh)
        client = httpx.Client(base_url=f"http://127.0.0.1:{self.port}", timeout=30)
        roots = [
            {"alias": "photos", "path": str(self.photos), "mode": "ro"},
            {"alias": "sorted", "path": str(self.sorted), "mode": "rw"},
        ]
        scene_library = photos == "library" and organize == "by-content-12" and models == "ready"
        registry = self.registry
        if scene_library:
            registry = self.registry.with_name("scene-registry")
            shutil.copytree(self.registry, registry, dirs_exist_ok=True)
        if videos:
            registry = self.registry.with_name("video-registry")
            shutil.copytree(self.registry, registry, dirs_exist_ok=True)
        self.app.state.opa.registry_dir = registry
        backend, embedder = (
            ready_models("library" if scene_library else "trip", registry, vlm_p) if models == "ready" else (None, None)
        )
        if videos:
            from . import e2e_videos

            e2e_videos.write_clips(self.photos / "clips")
            embedder = e2e_videos.encoder(registry) if models == "ready" else None
        self.worker = WorkerAgent(
            client,
            roots=roots,
            home=wh,
            backend=backend,
            embedder=embedder,
            worker_id="local",
            hw_profile=hw,
            models_root=wh / "models",
            download_sources=[self.hf.url if net == "on" else DEAD],
        )
        self.worker.archive_base = self.hf.url if net == "on" else DEAD
        # stand-in models are a few MB: do not make the suite depend on the host's spare gigabytes (06 §2.5 reserve)
        self.worker.download_reserve_floor = 0
        pin_host_facts(self.worker)
        if models == "ready":  # caption text models for R2 (ADR-0014); semantic fakes, cross-lingual keywords
            self.worker.text_embedders = {
                "qwen3-embedding-0.6b": FakeBackend(vectors="semantic"),
                "multilingual-e5-small": FakeBackend(vectors="semantic", seed=7),
            }
        self.worker.register()
        self._thread = threading.Thread(target=self.worker.run_forever, args=(self._stop,), daemon=True)
        self._thread.start()
        if models == "none":  # onboarding: the fake models "load" once their downloads are installed
            threading.Thread(target=self._attach_on_install, args=(self.worker, self._stop, vlm_p), daemon=True).start()
        out: dict[str, Any] = {"worker_id": "local", **self.tree()}
        if library or organize:
            src = client.post("/api/v1/sources", json={"root_alias": "photos", "sub_path": ""}).json()["id"]
            r = client.post(f"/api/v1/sources/{src}/scan")
            r.raise_for_status()
            self._wait(client, lambda: client.get("/api/v1/timeline/buckets").json()["buckets"], 60)
            self._wait(client, lambda: self._scan_done(src), 60)
            out["source_id"] = src
            if organize:
                j = client.post(
                    "/api/v1/jobs",
                    json={
                        "kind": "organize",
                        "preset": organize,
                        "source_id": src,
                        "target": {"root_alias": "sorted", "sub_path": ""},
                    },
                ).json()
                self._wait(
                    client,
                    lambda: (
                        client.get(f"/api/v1/jobs/{j['id']}").json()["status"] in ("awaiting_approval", "completed")
                    ),
                    120,
                )
                out["job_id"] = j["id"]
        return out

    def _attach_on_install(self, w: Any, stop: threading.Event, vlm_p: float) -> None:
        from opagent_db.schema import engine_for, installation
        from opagent_inference.fake import FakeBackend
        from sqlalchemy import select

        eng = engine_for(self.dsn)
        while not stop.wait(0.2):
            with eng.connect() as c:
                keys = {k for (k,) in c.execute(select(installation.c.key).where(installation.c.status == "installed"))}
            changed = False
            if w.embedder is None and any(k.startswith("siglip2") for k in keys):
                w.embedder, changed = FakeBackend(scores="mixed", vectors="semantic"), True
            if w.backend is None and any(k.startswith("qwen3-vl") for k in keys):
                w.backend, changed = FakeBackend(vlm_p=vlm_p, vectors="semantic"), True
            if changed:
                w.register()
            if w.embedder is not None and w.backend is not None:
                return

    def restart(self) -> dict[str, bool]:
        from opagent_worker.agent import WorkerAgent

        old = self.worker
        self._retired.append(old)  # its files stay open until the next reset, like a dying process's handles
        old.client = _Gone()
        self._stop.set()
        self._stop = threading.Event()
        client = httpx.Client(base_url=f"http://127.0.0.1:{self.port}", timeout=30)
        self.worker = WorkerAgent(
            client,
            roots=[{"alias": r.alias, "path": str(r.path), "mode": r.mode} for r in old.roots],
            home=old.home,
            backend=old.backend,
            embedder=old.embedder,
            worker_id=old.worker_id,
            hw_profile=old.hw_profile,
            models_root=old.models_root,
            download_sources=old.download_sources,
        )
        # stand-in models are a few MB: do not make the suite depend on the host's spare gigabytes (06 §2.5 reserve)
        self.worker.download_reserve_floor = 0
        pin_host_facts(self.worker)
        self.worker.text_embedders = old.text_embedders
        self.worker.register()
        self._thread = threading.Thread(target=self.worker.run_forever, args=(self._stop,), daemon=True)
        self._thread.start()
        return {"ok": True}

    def _big_move_plan(self, n: int) -> dict[str, str]:
        """A draft plan with ``n`` move actions (never applied): the > 10,000-move confirmation (E2E-B-005)."""
        import uuid

        from opagent_db.schema import asset, engine_for, job, output_action, output_plan, source
        from sqlalchemy import insert

        eng = engine_for(self.dsn)
        jid, pid, sid = (uuid.uuid4().hex for _ in range(3))
        with eng.begin() as c:
            c.execute(
                insert(source).values(
                    id=sid,
                    workspace_id="default",
                    worker_id="local",
                    root_alias="sorted",
                    sub_path="big",
                    include=["**/*.jpg"],
                    exclude=[],
                )
            )
            c.execute(
                insert(job).values(
                    id=jid,
                    workspace_id="default",
                    kind="organize",
                    status="awaiting_approval",
                    mode="dry_run",
                    plan_id=pid,
                    params={
                        "source_id": sid,
                        "preset": "by-date",
                        "action": "move",
                        "target": {"root_alias": "sorted", "sub_path": ""},
                    },
                )
            )
            c.execute(
                insert(output_plan).values(
                    id=pid, job_id=jid, status="draft", summary={"copy": 0, "move": n, "folders": 1, "total": n}
                )
            )
            c.execute(
                insert(asset),
                [
                    {"id": f"big{i}", "workspace_id": "default", "content_hash": f"bighash{i}", "size_bytes": 1}
                    for i in range(n)
                ],
            )
            c.execute(
                insert(output_action),
                [
                    {
                        "id": f"{pid}-{i}",
                        "plan_id": pid,
                        "seq": i,
                        "asset_id": f"big{i}",
                        "action": "move",
                        "src_alias": "sorted",
                        "src_rel": f"big/{i}.jpg",
                        "dst_alias": "sorted",
                        "dst_rel": f"2024/{i}.jpg",
                        "src_hash": f"bighash{i}",
                    }
                    for i in range(n)
                ],
            )
        eng.dispose()
        return {"plan_id": pid, "job_id": jid}

    def _scan_done(self, src: str) -> bool:
        from opagent_db.schema import engine_for, worker_task
        from sqlalchemy import select

        eng = engine_for(self.dsn)
        with eng.connect() as c:
            st = c.execute(
                select(worker_task.c.status).where(
                    worker_task.c.kind == "scan", worker_task.c.payload["source_id"].astext == src
                )
            ).scalar()
        return st == "done"

    @staticmethod
    def _wait(client: httpx.Client, cond: Any, timeout: float) -> None:
        t0 = time.monotonic()  # noqa: TID251 - test harness wall clock
        while time.monotonic() - t0 < timeout:  # noqa: TID251
            if cond():
                return
            time.sleep(0.1)  # noqa: TID251
        raise TimeoutError("e2e stack: condition not reached")

    def close(self) -> None:
        self._stop_worker()
        self.hf.stop()
        self.pg.stop()


def reclaim(base: Path) -> None:
    """Start from an empty base: a previous run killed with SIGKILL may have left its postmaster and files."""
    from opagent_db.embedded import find_pg_bin

    for pid_file in base.glob("**/postmaster.pid"):
        data = pid_file.parent
        prefix = ["runuser", "-u", "postgres", "--"] if hasattr(os, "geteuid") and os.geteuid() == 0 else []
        subprocess.run(
            [*prefix, str(find_pg_bin() / "pg_ctl"), "-D", str(data), "-m", "immediate", "stop"],
            capture_output=True,
            check=False,
        )
    if base.exists():
        for child in base.iterdir():
            if child.is_dir():
                shutil.rmtree(child, ignore_errors=True)
            else:
                child.unlink(missing_ok=True)
    base.mkdir(parents=True, exist_ok=True)


def _clear(path: Path, sleep: Any = time.sleep) -> None:  # noqa: TID251 - test harness only
    """Remove what the last scenario left. On Windows a file that is still being sent cannot go yet: wait up to about
    ten seconds, then fail as before (VIS-009)."""
    for attempt in range(20):
        try:
            if path.exists():
                shutil.rmtree(path)
            return
        except PermissionError:
            if attempt == 19:
                raise
            sleep(0.05 * (attempt + 1))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=47811)
    ap.add_argument("--base", required=True)
    ap.add_argument("--web-dist")
    ap.add_argument("--rate-bps", type=float, default=1_500_000)
    a = ap.parse_args()
    reclaim(Path(a.base))
    st = Stack(Path(a.base), a.port, a.web_dist, a.rate_bps)
    server = uvicorn.Server(uvicorn.Config(st.app, host="127.0.0.1", port=a.port, log_level="warning"))

    def first_reset() -> None:
        time.sleep(1.0)  # noqa: TID251 - let uvicorn bind before the worker registers over HTTP
        st.reset()

    def orphan_watch() -> None:
        # Playwright may SIGKILL the node launcher; then nobody would stop PG or delete the base directory
        parent = os.getppid()
        while not server.should_exit:
            if os.getppid() != parent:
                server.should_exit = True
                return
            time.sleep(0.5)  # noqa: TID251

    threading.Thread(target=first_reset, daemon=True).start()
    threading.Thread(target=orphan_watch, daemon=True).start()
    try:
        server.run()
    finally:
        st.close()
        shutil.rmtree(a.base, ignore_errors=True)  # PG cluster + photo trees: never left in the temp dir


if __name__ == "__main__":
    main()
