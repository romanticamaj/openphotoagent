"""Worker agent: leases tasks from the API over the Worker protocol and executes them (docs/02 §5.3).

Only the worker touches files (invariant 1); every path goes through SafePath (invariant 2) and every file
change through the journaled executor (invariant 3).
"""

from __future__ import annotations

import hashlib
import logging
import os
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from opagent_core.clock import SystemClock
from opagent_core.operation import NullReporter
from opagent_fs.executor import Action, Executor
from opagent_fs.fsops import RealFs
from opagent_fs.journal import Journal
from opagent_fs.safepath import RootConfig, RootUnavailable, Sandbox, within

from .downloads import GITHUB
from .scanner import HashCache, scan


def _iou(a: list[float], b: list[float]) -> float:
    """Overlap of two [x, y, w, h] boxes (0..1 coordinates)."""
    ax2, ay2, bx2, by2 = a[0] + a[2], a[1] + a[3], b[0] + b[2], b[1] + b[3]
    w = max(0.0, min(ax2, bx2) - max(a[0], b[0]))
    h = max(0.0, min(ay2, by2) - max(a[1], b[1]))
    inter = w * h
    union = a[2] * a[3] + b[2] * b[3] - inter
    return inter / union if union > 0 else 0.0


class _Waiting(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class _Abandoned(Exception):
    """The worker is stopping: the download is dropped like a crash and resumed by the next worker (DL-014)."""


class _InvalidVideoCopy(Exception):
    """Reject a malformed or non-local video copy before writing anything."""


TEXT_EPOCH = "text-2"  # 2: SigLIP2 text is lowercased as upstream does (2026-12-22)
LEFT_NAMED = 500  # files a run left out that its reports name one by one (OUT-EXE-042)
VIDEO_HEARTBEAT_S = 20.0
WATCH_SYNC_S = 15.0
CLUSTER_CHECK_S = 60.0
VLM_IDLE_UNLOAD_S = 600.0  # 03 §4: an idle large slot gives the GPU and RAM back after ten minutes (INF-VRAM-005)
CLUSTER_TIMEOUT_S = 600.0  # 20,000 faces take minutes (07 §7)
_log = logging.getLogger("opagent.worker")
REPORT_EVERY = 4  # photos per results report within a leased batch (ETA-030)
# The only messages the control plane can send (02 §6.3, MU-SEC-004). There is no "run a command" kind; anything
# else is refused and logged, never looked up dynamically.
RPC_KINDS = frozenset(
    {
        "apply",
        "basemap",  # ADR-0037: payload ignored; a pinned, hash-checked tool with fixed arguments; local workers only
        "benchmark",
        "browse",
        "download",
        "embed_assets",
        "embed_captions",
        "embed_image",
        "embed_text",
        "estimate",
        "face_embed_query",
        "face_purge",
        "fix",
        "folder_preview",
        "folder_thumb",
        "hash_sha1",
        "preview",  # a 2048 px preview into the thumbnail cache, on demand (VIEW-035)
        "probe_root",
        "remove",
        "scan",
        "scan_models",
        "select_vlm",
        "thumb_fetch",
        "query_plan",
        "quick_suggest",
        "try_one",
        "undo",
        "video_copy_prepare",
        "video_estimate",
        "video_index",
        "video_play",
        "video_play_probe",
        "vlm_ask",
    }
)


# quick and read-only: a person is waiting on these, so they do not queue behind a scan (IMP-004)
QUICK_KINDS = ("browse", "folder_preview", "folder_thumb", "video_estimate", "video_play_probe")


class _ScanReporter(NullReporter):
    """A scan's count, at most once a second (invariant 9); the last one always goes out."""

    def __init__(self, client: Any, clock: Any, task_id: str) -> None:
        self.client, self.clock, self.task_id = client, clock, task_id
        self.last = -1e9

    def progress(self, done: int, total: int | None = None) -> None:
        now = self.clock.monotonic()
        if now - self.last < 1.0 and done != total:
            return
        self.last = now
        body = {"progress": {"done": done, "total": total, "unit": "files"}}
        self.client.post(f"/worker-api/v1/tasks/{self.task_id}/progress", json=body)


class WorkerAgent:
    def __init__(
        self,
        client: Any,
        roots: list[dict[str, str]],
        home: Path,
        backend: Any = None,
        embedder: Any = None,
        face_backend: Any = None,
        worker_id: str | None = None,
        hw_profile: str | None = None,
        models_root: Path | None = None,
        download_sources: list[str] | None = None,
        name: str = "local",
        clock: Any = None,
        archive_base: str = GITHUB,
    ) -> None:
        self.client = client
        self.roots = [RootConfig(alias=r["alias"], path=r["path"], mode=r.get("mode", "ro")) for r in roots]  # type: ignore[arg-type]
        self.sb = Sandbox(self.roots)
        self.home = Path(home)
        self.home.mkdir(parents=True, exist_ok=True)
        self.backend = backend
        self.bench_backends: dict[str, Any] = {}  # benchmark candidates by name (03 §6); loaded on demand
        self.text_embedders: dict[str, Any] = {}  # caption text models by registry key (R2, ADR-0014)
        self.backend_factory: Any = None  # production: rebuilds the adapters from the models on disk (backends.py)
        self._selection_pending: tuple[str, Any] | None = None
        self._download_ready = threading.Event()
        self.face_backend = face_backend  # detection + embedding run only here, on the decoded image (07 §2.2)
        self.face_models: dict[str, Any] = {}  # every face model on the disk by registry id; used only when chosen
        self._face_default = face_backend
        self._face_choice: str | None = None  # what the API says is in use (ADR-0085)
        self._face_next = False  # a switch to another one is under way
        self._face_synced = -1e9
        self._again_after, self._again_away, self._again_wait = "", set[str](), -1e9
        self._faces: dict[str, tuple[str, list[dict[str, Any]]]] = {}
        self._active_child: Any = None  # the running download child (ADR-0007)
        self._dl_abandon = threading.Event()
        self._dl_lock = threading.Lock()
        self._dl_idle = threading.Event()
        self._dl_idle.set()
        self.download_reserve_floor: int | None = None  # None = 06 §2.5 default (max(2 GB, 2 %)); test harness only
        self._volume_lock = threading.Lock()
        self._volume_probes: set[str] = set()
        self.policy: Any = None  # ResourcePolicy: heavy labelling waits on battery / busy GPU (06 §5)
        self.hw_profile = hw_profile
        self.doctor_env: dict[str, Any] = {}  # raw-fact overrides for the doctor (tests / FakeWorkerLink)
        self.models_root = Path(models_root) if models_root else self.home / "models"
        self.download_sources = download_sources or ["https://huggingface.co"]
        # where release zips come from (ADR-0085). For test stacks, and set in this process only: no payload, registry
        # entry or environment variable changes it, and the size and hash pins hold whatever it is
        self.archive_base = archive_base
        self._outbox().close()  # create it in WAL now, single-threaded, before any loop or RPC thread opens it (Q-029)
        caps = backend.describe().task_types if backend is not None else ()
        self.embedder = embedder if embedder is not None else (backend if "embed" in caps else None)
        self._cascade: Any = None
        self._facts: dict[str, dict[str, Any]] = {}
        self.worker_id = worker_id or self._load_id()
        self.name = name
        self.executor = Executor(self.sb, RealFs(), Journal(self.home / "journal.db"))
        self.tz = SystemClock().now().astimezone().tzinfo
        self.cache = HashCache(self.home / "scan-cache.db")
        self.clock = clock or SystemClock()
        self.waiting: dict[str, tuple[dict[str, Any], float]] = {}
        self._cluster_checked = -1e9
        self._vlm_used = -1e18
        self.page_size = 100  # small enough that a long scan shows photos early (IMP-006)
        self.scan_threads = max(1, min(8, (os.cpu_count() or 2) - 2))
        self.crash_after_pages: int | None = None  # test hook: simulate kill -9 after N reported pages
        self.last_scan_skipped_before_cursor = 0
        self._dl_thread: threading.Thread | None = None
        self.boot_id = uuid.uuid4().hex  # one per process (restart detection, OP-006)
        from .video_play import CACHE_BYTES

        self.play_cache_bytes = CACHE_BYTES  # playable copies of videos (ADR-0089)
        self.play_stop = threading.Event()  # the process is ending: a running conversion ends with it
        self.playing: set[str] = set()
        self._play_threads: list[threading.Thread] = []
        self.apply_throttle_s = 0.0  # test hook (E2E-B-008): pause between file actions
        # remote worker (v0.5): the control plane is elsewhere; egress policy and channel apply (remote.py)
        from .remote import PROTOCOL_VERSION

        self.remote = hasattr(client, "egress")
        self.egress: Any = getattr(client, "egress", None)
        self.channel: Any = None
        self.protocol_version = PROTOCOL_VERSION
        self.welcome: dict[str, Any] | None = None
        self.blocked_reason: str | None = None

    @property
    def cascade_fingerprint(self) -> str:
        """Cache-key fingerprint of the whole cascade (invariant 7): embedder + VLM fingerprints.

        Without a VLM the text scores alone decide, so how text is encoded is part of the key: ``TEXT_EPOCH`` went in
        when SigLIP2 text began to be lowercased (INF-LOCAL-012, INF-CAS-022). The embedder's own fingerprint did not
        change — it names the image vectors, which are as they were — and neither did a cascade with a VLM: its
        answers do not depend on the text vectors (ADR-0083)."""
        import hashlib

        parts = [self.embedder.describe().model_fingerprint if self.embedder else "-"]
        parts.append(self.backend.describe().model_fingerprint if self.backend else "-")
        if self.backend is None and self.embedder is not None:
            parts.append(TEXT_EPOCH)
            from opagent_inference.quick_head import load_quick_head

            head = load_quick_head(getattr(self.embedder.describe(), "quick_head", None))
            if head is not None:  # it decides in the text scores' place (ADR-0087, INF-CAS-026)
                parts.append(head.id)
        return "cascade-" + hashlib.sha256("|".join(parts).encode()).hexdigest()[:16]

    def doctor_report(self) -> dict[str, Any]:
        """Quick doctor checks on this machine (06 §3); results feed preflight via the control plane."""
        import asyncio

        from opagent_doctor.checks import Ctx, run_checks, to_preflight
        from opagent_doctor.probes import collect_env, collect_probes, read_profile

        probes = read_profile(self.hw_profile)["probes"] if self.hw_profile else collect_probes()
        roots = [{"alias": r.alias, "path": str(r.path), "mode": r.mode} for r in self.roots]
        env = collect_env(roots if self.remote else [], str(self.models_root))
        outputs: dict[str, int] = {}
        volumes: dict[str, int] = {}
        if not self.remote:
            outputs, env["roots"], volumes = self._inspect_roots(include_readonly=True)
        env.update(self.doctor_env)
        results = asyncio.run(run_checks(Ctx(probes=probes, env=env, clock=self.clock), group="quick"))
        report: dict[str, Any] = {"doctor": to_preflight(results), "doctor_results": [r.to_dict() for r in results]}
        if not self.remote:
            report["disk_free"] = self._model_budget(env.get("disk"), outputs)
            report["output_volumes"] = volumes
        return report

    def _disk_report(self) -> dict[str, dict[str, int]]:
        outputs, _, volumes = self._inspect_roots()
        return {"disk_free": self._model_budget(outputs=outputs), "output_volumes": volumes}

    def _model_budget(
        self, disk: dict[str, Any] | None = None, outputs: dict[str, int] | None = None
    ) -> dict[str, int]:
        """Model storage has a safety reserve. Output volumes report usable bytes by registered alias only."""
        import shutil

        from .downloads import model_disk_budget

        raw = (disk or self.doctor_env.get("disk") or {}).get("models_free")
        if raw is None:
            root = self.models_root
            while not root.exists() and root != root.parent:
                root = root.parent
            raw = shutil.disk_usage(root).free
        if outputs is None:
            outputs, _, _ = self._inspect_roots()
        return {"models": model_disk_budget(raw, self.download_reserve_floor), **outputs}

    def _inspect_roots(
        self, *, include_readonly: bool = False
    ) -> tuple[dict[str, int], list[dict[str, Any]], dict[str, int]]:
        """Do not let a disconnected share block the UI or start a new stalled probe at every heartbeat."""
        import shutil

        if self.remote:
            return {}, [], {}
        states: dict[str, dict[str, Any]] = {
            r.alias: {"alias": r.alias, "mode": r.mode, "state": "unknown", "writable": None}
            for r in self.sb.roots.values()
            if include_readonly or r.mode == "rw"
        }
        with self._volume_lock:
            aliases = [alias for alias in states if alias not in self._volume_probes]
        if not aliases:
            return {}, list(states.values()), {}
        batch = set(aliases)
        ready = threading.Event()
        found: dict[str, int] = {}
        devices: dict[str, int] = {}

        def probe() -> None:
            while True:
                with self._volume_lock:
                    if not aliases or len(self._volume_probes) >= 8:
                        return
                    alias = aliases.pop()
                    if alias in self._volume_probes:
                        continue
                    self._volume_probes.add(alias)
                free = None
                device = 0
                state, writable = "ENOENT", None
                try:
                    root = self.sb.resolve(alias, "").real
                    state = "ok" if os.access(root, os.R_OK) else "EACCES"
                    writable = os.access(root, os.W_OK)
                    if state == "ok" and writable and self.sb.roots[alias].mode == "rw":
                        free = shutil.disk_usage(root).free
                        device = root.stat().st_dev
                except (OSError, RootUnavailable):
                    pass
                finally:
                    with self._volume_lock:
                        self._volume_probes.discard(alias)
                        states[alias] = {**states[alias], "state": state, "writable": writable}
                        if type(free) is int and free >= 0:
                            found["output:" + alias] = free
                            if device > 0:
                                devices[alias] = device
                        if not aliases and self._volume_probes.isdisjoint(batch):
                            ready.set()

        for _ in range(min(8, len(aliases))):
            threading.Thread(target=probe, daemon=True).start()
        ready.wait(0.15)
        with self._volume_lock:
            # The CP only needs equality within this sample. Never send serials, device IDs or paths.
            groups: dict[int, int] = {}
            volumes = {a: groups.setdefault(devices[a], len(groups) + 1) for a in sorted(devices)}
            return found.copy(), list(states.values()), volumes

    def hw_summary(self) -> dict[str, Any]:
        """Doctor's hardware summary: a recorded/synthesized profile in tests, live probes otherwise."""
        from dataclasses import asdict

        from opagent_doctor.probes import collect_probes, load_profile, summarize

        hw = load_profile(self.hw_profile) if self.hw_profile else summarize(collect_probes())
        return asdict(hw)

    def _load_id(self) -> str:
        f = self.home / "worker_id"
        if f.exists():
            return f.read_text(encoding="utf-8").strip()
        wid = "w-" + uuid.uuid4().hex[:12]
        f.write_text(wid, encoding="utf-8")
        return wid

    def refresh_backends(self, *, fill_missing: bool = False, notify: bool = True) -> None:
        """Install new capabilities between tasks. Downloads never replace an existing assignment."""
        if self.backend_factory is None:
            return

        def fp(b: Any) -> str | None:
            return b.describe().model_fingerprint if b is not None else None

        prior_state = getattr(self.backend_factory, "state", None)
        try:
            new = self.backend_factory()
        except Exception:  # a broken model must cost that model, not the worker and its running download
            _log.exception("cannot load the models on disk")
            return
        if fill_missing:
            if self.backend is not None:
                new.vlm = self.backend
            if self.embedder is not None:
                new.embedder = self.embedder
        faces = getattr(new, "faces", None)

        def name(b: Any) -> str | None:
            return getattr(b, "fingerprint", None)

        found = getattr(new, "face_models", None) or {}
        if found or self.face_models:
            if set(found) - set(self.face_models):
                self._again_wait = -1e9  # perhaps the one a switch is waiting for
            self.face_models = {
                k: self.face_models[k] if name(self.face_models.get(k)) == name(b) else b for k, b in found.items()
            }
            usual = next((b for b in self.face_models.values() if name(b) == name(faces)), faces)
            if not fill_missing or self._face_default is None:
                self._face_default = usual
            self._use_face_model()
        elif (not fill_missing or self.face_backend is None) and fp(faces) != fp(self.face_backend):
            self.face_backend = self._face_default = faces  # the fingerprint travels with each result
        texts = getattr(new, "text_embedders", None) or {}
        for key, emb in texts.items():  # caption text models: build an index once one is on disk (SRCH-R2-006)
            if (not fill_missing or key not in self.text_embedders) and fp(self.text_embedders.get(key)) != fp(emb):
                self.text_embedders[key] = emb
        if fp(new.vlm) == fp(self.backend) and fp(new.embedder) == fp(self.embedder):
            if notify and prior_state != getattr(self.backend_factory, "state", None):
                self.register()
            return
        old = self.backend
        if fp(new.vlm) != fp(old):
            self.backend = new.vlm
            if old is not None and hasattr(old, "close"):
                old.close()
        if fp(new.embedder) != fp(self.embedder):
            self.embedder = new.embedder
        self._cascade = None
        if notify:
            self.register()

    def _accept_download(self) -> None:
        if self._download_ready.is_set():
            self._download_ready.clear()
            self.refresh_backends(fill_missing=True)

    def register(self, *, selection_request: str | None = None) -> None:
        models: dict[str, str] = {}
        report = getattr(self.backend_factory, "report", None)
        selection = getattr(self.backend_factory, "selection", None)
        if self.backend is not None:
            info = self.backend.describe()
            models = {t: info.model_fingerprint for t in info.task_types}
        if self.embedder is not None:  # an embed-only worker (VLM still downloading) can already search
            models["embed"] = self.embedder.describe().model_fingerprint
            if self.backend is not None:
                models["classify"] = self.cascade_fingerprint
        r = self.client.post(
            "/worker-api/v1/register",
            json={
                "worker_id": self.worker_id,
                "name": self.name,
                "boot_id": self.boot_id,
                "output_replay": True,
                "video_copy_v1": not self.remote,
                "video_play_v1": not self.remote,
                "video_probe_v1": not self.remote,
                "app_version": _version(),
                "models": models,
                "quick_suggest": not self.remote and self.embedder is not None,
                **({"model_state": report(self.backend, self.embedder)} if report and not self.remote else {}),
                **({"selection": selection()} if selection and not self.remote else {}),
                **({"selection_request": selection_request} if selection_request else {}),
                "hw": self.hw_summary(),
                **self.doctor_report(),
                "roots": [{"alias": r.alias, "mode": r.mode, **within(r, self.roots)} for r in self.roots],
                "protocol_version": self.protocol_version,
                "deployment": "remote" if self.remote else "desktop",
            },
        )
        if selection_request and r.status_code == 409:
            raise ValueError(r.json().get("code", "MODEL_SELECTION_FAILED"))
        r.raise_for_status()
        self.on_welcome(r.json().get("welcome"))

    def on_welcome(self, w: dict[str, Any] | None) -> None:
        """The CP's terms (02 §5.3): stop taking work when the protocol is too old; adopt the egress policy."""
        if not w:
            return
        self.welcome = w
        self.blocked_reason = None if w.get("status") == "ok" else str(w.get("status"))
        if self.blocked_reason:
            _log.error(
                "control plane says %s (CP protocol %s, ours %s)",
                w.get("status"),
                w.get("protocol"),
                self.protocol_version,
            )
        if self.egress is not None and w.get("egress_policy"):
            self.egress.apply(w["egress_policy"])

    def run_once(self, wait_s: float = 0.0, background_downloads: bool = False) -> bool:
        """Lease and run one task. With ``background_downloads`` (the long-running loop) a download runs on its own
        thread — one at a time (06 §2.4) — so browsing, scans and labelling keep going meanwhile (04 §8.2 W6 ∥ W7)."""
        if self.blocked_reason:  # e.g. upgrade_required: no work until this worker is updated (MU-WORKER-005)
            return False
        if self._selection_pending:
            # Reconnection can only confirm an existing decision or abandon the request.
            self._selection_receipt(activate=False)
            return True
        self._accept_download()
        busy = self._dl_thread is not None and self._dl_thread.is_alive()
        body: dict[str, Any] = {"worker_id": self.worker_id, "wait_s": wait_s, "boot_id": self.boot_id}
        if background_downloads:  # the quick loop hands videos to play to threads of their own (ADR-0089)
            body["exclude_kinds"] = ["video_play", *(["download"] if busy else [])]
        if self.channel is not None:
            from .remote import UpgradeRequired

            try:
                if not self.channel.wait_for_work(wait_s):
                    return False
                leased = self.channel.lease(wait_s, self.boot_id)
            except UpgradeRequired:
                self.blocked_reason = "upgrade_required"
                return False
            if leased is None:
                return False
            task = leased
        else:
            r = self.client.post("/worker-api/v1/lease", json=body)
            if r.status_code == 204:
                return False
            if r.status_code == 426:
                self.blocked_reason = "upgrade_required"
                return False
            r.raise_for_status()
            task = r.json()
        self._accept_download()  # a waiting lease may have received the first index task for the new model
        if background_downloads and task["kind"] == "download":
            # the thread only supervises: the bytes move in a child process (ADR-0007, DL-019)
            with self._dl_lock:
                if self._dl_abandon.is_set():
                    return False
                self._dl_thread = threading.Thread(target=self._run_task, args=(task, True), daemon=True)
                self._dl_thread.start()
            return True
        self._run_task(task)
        return True

    def _run_task(self, task: dict[str, Any], in_child: bool = False) -> None:
        try:
            if task.get("kind") not in RPC_KINDS:
                _log.warning("UNKNOWN_RPC: refused task kind %r", str(task.get("kind"))[:64])
                self.client.post(
                    f"/worker-api/v1/tasks/{task['id']}/complete",
                    json={"result": {"error": "UNKNOWN_RPC"}, "ok": False},
                )
                return
            if self.egress is not None:
                from .remote import EgressDenied

                try:
                    self.egress.task_allowed(task["kind"])
                except EgressDenied:
                    self.client.post(
                        f"/worker-api/v1/tasks/{task['id']}/complete",
                        json={"result": {"error": "EGRESS_POLICY_DENIED"}, "ok": False},
                    )
                    return
            if in_child:
                result = self._download_in_child(task["payload"], task["id"])
            else:
                result = getattr(self, f"_do_{task['kind']}")(task["payload"], task["id"])
            ok = True
        except _Abandoned:
            return  # report nothing: the restart recovery marks it interrupted and resumes it
        except _InvalidVideoCopy:
            result, ok = {"error": "VIDEO_COPY_INVALID"}, False
        except _Waiting as w:  # e.g. SOURCE_OFFLINE: keep the task, retry automatically (SCAN-020)
            waiting = {"waiting_reason": w.reason}
            if task["kind"] == "video_index":
                waiting["cursor"] = task["payload"].get("generation")
            response = self.client.post(f"/worker-api/v1/tasks/{task['id']}/progress", json=waiting)
            if task["kind"] == "video_index" and response.json().get("status") == "ignored":
                self.waiting.pop(task["id"], None)
                return
            if task["kind"] == "video_index" and response.json().get("control") in ("pause", "cancel"):
                outcome = "paused" if response.json()["control"] == "pause" else "cancelled"
                self.waiting.pop(task["id"], None)
                self.client.post(
                    f"/worker-api/v1/tasks/{task['id']}/complete",
                    json={"result": {"status": outcome, "generation": waiting["cursor"]}},
                )
                return
            self.waiting[task["id"]] = (task, self.clock.monotonic())
            return
        except Exception as e:
            from .remote import EgressDenied

            code = "EGRESS_POLICY_DENIED" if isinstance(e, EgressDenied) else type(e).__name__
            result, ok = {"error": code, "detail": str(e)[:500]}, False
        self.waiting.pop(task["id"], None)
        if task["kind"] == "video_index" and "generation" in task["payload"]:
            result = {**result, "generation": task["payload"]["generation"]}
        if task["kind"] in ("video_index", "video_estimate", "video_copy_prepare", "video_play", "quick_suggest") or (
            "video_copy" in task["payload"]
        ):
            result.pop("detail", None)  # a decoder or filesystem error may contain a local path
        if in_child and self._dl_abandon.is_set():
            return
        if task["kind"] == "select_vlm":
            if result.get("_receipt_handled"):
                return
            result.update(selection_worker=self.worker_id, selection_boot=self.boot_id)
        installed = ok and task.get("kind") == "download" and result.get("status") == "done"
        if installed:
            # The API may immediately create an index task. Publish success before it returns the next lease.
            self._download_ready.set()
        self.client.post(f"/worker-api/v1/tasks/{task['id']}/complete", json={"result": result, "ok": ok})
        if installed and not in_child:
            self._accept_download()

    RETRY_WAITING_S = 5.0

    def tick_waiting(self) -> None:
        for tid, (task, since) in list(self.waiting.items()):
            if self.clock.monotonic() - since >= self.RETRY_WAITING_S:
                self.waiting[tid] = (task, self.clock.monotonic())
                self._run_task(task)

    batch_size = 16

    def process_items_once(self) -> int:
        """Lease one batch of job items, run inference (halving the batch on OOM), report results (02 §4.3)."""
        if self._selection_pending:
            return 0
        r = self.client.post(
            "/worker-api/v1/leases",
            json={
                "worker_id": self.worker_id,
                "boot_id": self.boot_id,
                "max_items": self.batch_size,
                "loaded_models": [t for t in getattr(self, "loaded_tasks", [])],
                "paused_reason": self.policy.paused_reason() if self.policy is not None else None,
            },
        )
        if r.status_code == 204:
            return 0
        r.raise_for_status()
        items = r.json()["items"]
        from opagent_fs.crash import crash_point

        # a few photos at a time within the batch: progress and the time left move while the VLM works (ETA-030)
        for i in range(0, len(items), REPORT_EVERY):
            reports = self._infer(items[i : i + REPORT_EVERY])
            crash_point("worker_after_infer")  # chaos: die after inference, before reporting (Q-022)
            self._send_results(reports)
            self._send_faces(reports)
        return len(items)

    def _backlog_cursor(self, fingerprint: str | None = None) -> Path:
        """Per model: a new one starts over. Inside ``faces/``, so a purge removes it with the rest (07 §6.3)."""
        name = hashlib.sha256((fingerprint or self.face_backend.fingerprint).encode()).hexdigest()[:16]
        return self.home / "faces" / f"backlog-{name}.txt"

    def _use_face_model(self) -> None:
        """The chosen face model, or the usual one while nobody chose. One that is chosen and not here is not replaced
        by another: their vectors cannot be compared."""
        if not self.face_models:
            return
        want = self.face_models.get(self._face_choice) if self._face_choice else self._face_default
        old = self.face_backend
        if want is old:
            return
        if want is not None and old is not None and "+" in old.fingerprint:
            detector = old.fingerprint.partition("+")[0]
            was, now = self._backlog_cursor(old.fingerprint), self._backlog_cursor(want.fingerprint)
            if want.fingerprint.startswith(detector + "+") and was.exists() and not now.exists():
                now.write_text(was.read_text(encoding="utf-8"), encoding="utf-8")  # the same detector saw them all
        self.face_backend = want

    def face_sync(self, force: bool = False) -> None:
        """Ask which face model is in use and whether another is being filled, at most every five seconds."""
        now = self.clock.monotonic()
        if (self.face_backend is None and not self.face_models) or (not force and now - self._face_synced < 5):
            return
        self._face_synced = now
        r = self.client.get("/worker-api/v1/faces/model")
        r.raise_for_status()
        said = r.json()
        if said["next"] is not None and not self._face_next:
            self._again_wait = -1e9  # one just started
        self._face_choice, self._face_next = said["model"], said["next"] is not None
        self._use_face_model()

    def _reachable(self, alias: str) -> bool:
        try:
            return bool(os.access(self.sb.resolve(alias, "").real, os.R_OK))
        except (OSError, RootUnavailable):
            return False

    def faces_embed_again_once(self, limit: int = 32) -> int:
        """A page of stored faces for another model (07 §2.8): detect again, match each stored box by overlap, send
        that model's vectors. While a switch runs; otherwise a look once a minute for the few that a worker embedded
        with a model just replaced. A drive that is away is waited for; a photo that cannot be read is not."""
        from opagent_core.faces import embedder_of

        if self.remote or not (self.face_models or self.face_backend):
            return 0
        now = self.clock.monotonic()
        if now < self._again_wait:
            return 0
        from .imaging import open_image, oriented

        q = {"after": self._again_after, "limit": limit, "offline": ",".join(sorted(self._again_away))}
        r = self.client.get("/worker-api/v1/faces/missing", params={**q, "can": ",".join(sorted(self.face_models))})
        r.raise_for_status()
        page = r.json()
        backend = self.face_models.get(page["model"]) or self.face_backend
        ours = backend is not None and embedder_of(backend.fingerprint) == embedder_of(page["fingerprint"] or "")
        if not page["items"] or not ours:
            if self._again_after and ours:
                self._again_after = ""  # once more from the start: a photo may have come back meanwhile
                return 1
            was, self._face_next = self._face_next, False
            if was:
                self.face_sync(force=True)  # it may be complete, paused or called off
            self._again_after, self._again_away = "", set()
            self._again_wait = now + (5.0 if self._face_next else 60.0)
            return 0
        out, seen = [], 0
        for it in page["items"]:
            if it["root_alias"] in self._again_away:
                continue
            try:
                sp = self.sb.resolve(it["root_alias"], it["rel"])
                with open_image(sp.real) as im:
                    found = backend.detect(it["rel"], oriented(im).convert("RGB"))
            except Exception:
                if not self._reachable(it["root_alias"]):
                    self._again_away.add(it["root_alias"])
                    continue
                _log.warning("a photo could not be read for the new face model", exc_info=True)
                found = []
            seen += 1
            for f in it["faces"]:
                best = max(found, key=lambda d: _iou(d["bbox"], f["bbox"]), default=None)
                hit = best is not None and _iou(best["bbox"], f["bbox"]) >= 0.5
                out.append({"face_id": f["face_id"], "vec": best["vec"] if best is not None and hit else None})
        if out:
            body = {"space_id": page["space_id"], "fingerprint": backend.fingerprint, "items": out}
            r = self.client.post("/worker-api/v1/faces/vectors", json=body)
            if r.status_code != 409:  # 409: turned off, purged or called off meanwhile
                r.raise_for_status()
        self._again_after = page["next"]
        return max(seen, 1)

    def faces_cluster_once(self, scanned: int) -> None:
        """Group the faces found so far (07 §2.3): a full batch while the backlog runs, the rest once it is done."""
        if self.face_backend is None or self.remote:
            return
        now = self.clock.monotonic()
        if not scanned and now - self._cluster_checked < CLUSTER_CHECK_S:
            return
        if not scanned:
            self._cluster_checked = now
        self.client.post(
            "/worker-api/v1/faces/cluster-due", json={"min_new": 200 if scanned else 1}, timeout=CLUSTER_TIMEOUT_S
        )

    def faces_backlog_once(self, limit: int = 32) -> int:
        """Photos that never had a face step, one page at a time, when there is nothing else to do."""
        if self.face_backend is None or self.remote:
            return 0
        from .imaging import open_image, oriented

        cursor = self._backlog_cursor()
        after = cursor.read_text(encoding="utf-8").strip() if cursor.exists() else ""
        r = self.client.get("/worker-api/v1/faces/backlog", params={"after": after, "limit": limit})
        r.raise_for_status()
        page = r.json()
        for it in page["items"]:
            try:
                sp = self.sb.resolve(it["root_alias"], it["rel"])
                with open_image(sp.real) as im:
                    faces = self.face_backend.detect(it["rel"], oriented(im).convert("RGB"))
            except Exception:  # a moved or unreadable photo costs that photo, not the scan
                _log.warning("face scan skipped a photo", exc_info=True)
                continue
            self.client.post(
                "/worker-api/v1/faces",
                json={
                    "worker_id": self.worker_id,
                    "asset_id": it["asset_id"],
                    "fingerprint": self.face_backend.fingerprint,
                    "faces": [{k: v for k, v in f.items() if k != "person_hint"} for f in faces],
                },
            )
        cursor.parent.mkdir(parents=True, exist_ok=True)
        cursor.write_text(str(page["next"]), encoding="utf-8")
        return len(page["items"])

    def faces_reembed_once(self, limit: int = 8) -> int:
        """Faces stored too small by an older version that the small-face lane embeds now (ADR-0036): detect again,
        match each stored box by overlap, send its vector, or none when the photo no longer shows it."""
        if self.face_backend is None or self.remote:
            return 0
        from .imaging import open_image, oriented

        r = self.client.get("/worker-api/v1/faces/reembed", params={"limit": limit})
        r.raise_for_status()
        items = r.json()["items"]
        for it in items:
            try:
                sp = self.sb.resolve(it["root_alias"], it["rel"])
                with open_image(sp.real) as im:
                    found = self.face_backend.detect(it["rel"], oriented(im).convert("RGB"))
            except Exception:  # a moved or unreadable photo: each face is tried once
                _log.warning("face re-embed skipped a photo", exc_info=True)
                found = []
            for f in it["faces"]:
                best = max(found, key=lambda d: _iou(d["bbox"], f["bbox"]), default=None)
                hit = best is not None and _iou(best["bbox"], f["bbox"]) >= 0.5 and best.get("vec") is not None
                body = (
                    {
                        "vec": best["vec"],
                        "quality_tier": best["quality_tier"],
                        "fingerprint": self.face_backend.fingerprint,
                    }
                    if best is not None and hit
                    else {"vec": None}
                )
                self.client.post(f"/worker-api/v1/faces/{f['face_id']}/embedding", json=body)
        return len(items)

    def _send_faces(self, reports: list[dict[str, Any]]) -> None:
        from opagent_core.faces import should_run

        if self.face_backend is None:
            return
        for rep in reports:
            got = self._faces.pop(rep.get("job_item_id", ""), None)
            if got is None or rep.get("status") != "ok":
                continue
            if not should_run(category=(rep.get("output") or {}).get("category")):  # e.g. screenshots
                continue
            aid, faces = got
            self.client.post(
                "/worker-api/v1/faces",
                json={
                    "worker_id": self.worker_id,
                    "asset_id": aid,
                    "fingerprint": self.face_backend.fingerprint,
                    "faces": [{k: v for k, v in f.items() if k != "person_hint"} for f in faces],
                },
            )

    def close(self) -> None:
        """Release the download handles before the database files. Windows cannot replace an open file."""
        self.stop_downloads()
        if self._selection_pending:
            self._resolve_selection(False)
        self.executor.journal.close()
        self.cache.close()

    # ---- offline tolerance: results go to a local outbox when the CP is unreachable (02 §4.3, Q-013) ----
    def _outbox(self) -> Any:
        import sqlite3

        db = sqlite3.connect(self.home / "outbox.db")
        db.execute(
            "PRAGMA journal_mode=WAL"
        )  # like scanner/journal: no rollback journal, append while flushing (Q-029)
        db.execute("CREATE TABLE IF NOT EXISTS outbox(k TEXT PRIMARY KEY, body TEXT NOT NULL)")
        return db

    def _send_results(self, reports: list[dict[str, Any]]) -> None:
        import json

        import httpx

        try:
            r = self.client.post("/worker-api/v1/results", json={"worker_id": self.worker_id, "items": reports})
            r.raise_for_status()
        except httpx.HTTPError:
            db = self._outbox()
            with db:
                db.executemany(
                    "INSERT OR REPLACE INTO outbox(k, body) VALUES (?, ?)",
                    [(x["idempotency_key"], json.dumps(x)) for x in reports],
                )
            db.close()

    def outbox_size(self) -> int:
        db = self._outbox()
        n = int(db.execute("SELECT count(*) FROM outbox").fetchone()[0])
        db.close()
        return n

    def flush_outbox(self) -> int:
        import json

        db = self._outbox()
        rows = db.execute("SELECT k, body FROM outbox").fetchall()
        if not rows:
            db.close()
            return 0
        r = self.client.post(
            "/worker-api/v1/results", json={"worker_id": self.worker_id, "items": [json.loads(b) for _, b in rows]}
        )
        r.raise_for_status()
        with db:
            db.executemany("DELETE FROM outbox WHERE k=?", [(k,) for k, _ in rows])
        db.close()
        return len(rows)

    def _prepare(self, it: dict[str, Any]) -> tuple[Any, dict[str, Any] | None]:
        from opagent_inference.types import ImageInput

        from .imaging import open_image, oriented
        from .scanner import content_hash

        try:
            rel = self.egress.resolve(it["rel"]) if self.egress is not None else it["rel"]
            sp = self.sb.resolve(it["root_alias"], rel)
            side = self.backend.describe().preferred_input.max_side if self.backend else 512
            with open_image(sp.real) as im:
                im.load()
                from .imaging import exif_facts

                self._facts[it["id"]] = exif_facts(im, it["rel"])
                pic = oriented(im).convert("RGB")
                if it.get("faces") and self.face_backend is not None:  # same decode as the VLM (FACE-DET-004)
                    self._faces[it["id"]] = (it["asset_id"], self.face_backend.detect(it["rel"], pic))
                pic.thumbnail((side, side))
                import io

                buf = io.BytesIO()
                pic.save(buf, "JPEG", quality=90)
            return ImageInput(item_id=it["id"], content_hash=content_hash(sp.real), data=buf.getvalue()), None
        except Exception:
            return None, self._fail(it, "DECODE_FAILED", retryable=False)

    def _fail(self, it: dict[str, Any], code: str, retryable: bool) -> dict[str, Any]:
        return {
            "job_item_id": it["id"],
            "attempt": it["attempt"],
            "status": "failed",
            "error_code": code,
            "retryable": retryable,
            "idempotency_key": f"{it['id']}:{it['attempt']}",
        }

    def _infer(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        import asyncio

        from opagent_inference.types import BatchRequest, InferenceError, LoadOptions

        reports: list[dict[str, Any]] = []
        prepared = []
        for it in items:
            inp, failure = self._prepare(it)
            if failure:
                reports.append(failure)
            else:
                prepared.append((it, inp))
        if not prepared:
            return reports
        tc0 = prepared[0][0].get("task_config") or {}
        if tc0.get("strategy") == "cascade" and self.embedder is not None:
            return reports + self._infer_cascade(prepared, tc0)
        backend = self.backend
        asyncio.run(backend.load(LoadOptions()))
        fp = backend.describe().model_fingerprint
        task = prepared[0][0]["task"]

        def run(chunk: list[tuple[dict[str, Any], Any]]) -> None:
            try:
                tc = chunk[0][0].get("task_config") or {}
                outs = asyncio.run(
                    backend.run_batch(
                        BatchRequest(
                            task_type=task,
                            items=[i for _, i in chunk],
                            variables={"categories": tc.get("categories") or []},
                        )
                    )
                )
            except InferenceError as e:
                if e.code == "OOM" and len(chunk) > 1:  # halve and retry (02 §4.3, Q-007)
                    half = len(chunk) // 2
                    self.batch_size = max(1, half)
                    run(chunk[:half])
                    run(chunk[half:])
                    return
                for it, _ in chunk:
                    reports.append(self._fail(it, e.error_code, e.retryable))
                return
            by_id = {o.item_id: o for o in outs}
            for it, _ in chunk:
                o = by_id[it["id"]]
                reports.append(
                    {
                        "job_item_id": it["id"],
                        "attempt": it["attempt"],
                        "status": "ok",
                        "idempotency_key": f"{it['id']}:{it['attempt']}",
                        "model_fingerprint": fp,
                        "provenance": {"batch_size": len(chunk), "adapter": backend.describe().adapter_key},
                        "output": {
                            "category": o.category,
                            "confidence": o.confidence,
                            "caption": o.caption,
                            "tags": [t for t, _ in (o.tags or [])],
                        },
                    }
                )

        run(prepared)
        return reports

    def _infer_cascade(self, prepared: list[tuple[dict[str, Any], Any]], tc: dict[str, Any]) -> list[dict[str, Any]]:
        """By-content organize: rules → embedding → VLM → decision (03 §3.3). Stages are reported so the control
        plane can re-apply thresholds without inference (ADR-0001)."""
        import asyncio

        from opagent_inference.cascade import Cascade, Item

        if self._cascade is None:
            self._cascade = Cascade(self.embedder, self.backend)
        items = [Item(inp, self._facts.pop(it["id"], {})) for it, inp in prepared]
        results = asyncio.run(self._cascade.run(items, self._taxonomy_for(self._cascade, tc)))
        self._post_embeddings([inp for _, inp in prepared])
        fp = self.cascade_fingerprint
        reports = []
        for (it, _), r in zip(prepared, results, strict=True):
            # the VLM was asked and gave nothing usable: no guess under the real cache key. A passing failure is
            # asked again (INF-CAS-018); an answer that cannot be read fails the photo (INF-CAS-019, INF-JSON-003)
            if r.error and r.stages.get("vlm") is None:
                reports.append(self._fail(it, r.error, retryable=r.retryable))
                continue
            o = r.outcome
            reports.append(
                {
                    "job_item_id": it["id"],
                    "attempt": it["attempt"],
                    "status": "ok",
                    "idempotency_key": f"{it['id']}:{it['attempt']}",
                    "model_fingerprint": fp,
                    "provenance": {"stages": r.provenance, "adapter": "cascade", "error": r.error},
                    "output": {
                        "category": o.category or "other",
                        "confidence": o.confidence,
                        "caption": r.caption,
                        "tags": r.tags or [],
                        "decision": o.decision,
                        "source": o.source,
                        "reason": o.reason,
                        "stages": r.stages,
                        "stage_fingerprint": r.model_fingerprint,
                    },
                }
            )
        return reports

    def run_until_idle(self) -> None:
        while self.run_once():
            pass

    def stop_downloads(self) -> None:
        """Worker shutdown: drop the running download (no report; parts kept) and wait for its supervisor."""
        with self._dl_lock:
            self._dl_abandon.set()
            supervisor = self._dl_thread
            if self._active_child is not None:
                self._active_child.send("shutdown")
        if supervisor is not None and supervisor is not threading.current_thread():
            supervisor.join(10)
            if supervisor.is_alive():
                raise TimeoutError("worker download supervisor is still running")
        if not self._dl_idle.wait(10):
            raise TimeoutError("worker download process is still running")

    def run_forever(self, stop: Any) -> None:
        try:
            self._run_forever(stop)
        finally:
            self.play_stop.set()
            for t in self._play_threads:
                t.join(10)
            self.stop_downloads()

    def _run_forever(self, stop: Any) -> None:
        from .watcher import WatchManager

        watch = WatchManager(self)  # watch folders (05 §5): synced with the API every WATCH_SYNC_S
        synced_at: float | None = None
        if self.channel is None:
            threading.Thread(target=self._quick_loop, args=(stop,), daemon=True).start()
        try:
            while not stop.is_set():
                now = self.clock.monotonic()
                if synced_at is None or now - synced_at >= WATCH_SYNC_S:
                    synced_at = now
                    try:
                        watch.sync()
                    except Exception:  # the API may be restarting; try again next round
                        _log.warning("watch sync failed", exc_info=True)
                try:
                    watch.step()
                except Exception:
                    _log.warning("watch step failed", exc_info=True)
                self._loop_once(stop)
        finally:
            watch.stop()

    def _quick_lease(self) -> dict[str, Any]:
        from .video_play import MAX_PARALLEL

        self._play_threads = [t for t in self._play_threads if t.is_alive()]
        kinds = [*QUICK_KINDS, *(["video_play"] if len(self._play_threads) < MAX_PARALLEL else [])]
        return {"worker_id": self.worker_id, "wait_s": 0.5, "boot_id": self.boot_id, "only_kinds": kinds}

    def _quick_task(self, task: dict[str, Any]) -> None:
        if task["kind"] != "video_play":
            return self._run_task(task)
        thread = threading.Thread(target=self._run_task, args=(task,), name="video-play", daemon=True)
        self._play_threads.append(thread)
        return thread.start()

    def _quick_loop(self, stop: Any) -> None:
        """Browsing and folder previews answer while the main loop is inside a scan (IMP-004)."""
        next_disk = 0.0
        while not stop.is_set():
            now = self.clock.monotonic()
            if not self.remote and now >= next_disk:
                next_disk = now + 10
                try:
                    self.client.post(
                        "/worker-api/v1/heartbeat",
                        json={"worker_id": self.worker_id, **self._disk_report()},
                    )
                except Exception:
                    _log.warning("model disk report unavailable")
            try:
                r = self.client.post("/worker-api/v1/lease", json=self._quick_lease())
                if r.status_code == 200:
                    self._quick_task(r.json())
                elif r.status_code != 204:
                    stop.wait(1.0)
            except Exception:  # the API may be restarting
                stop.wait(1.0)

    def _loop_once(self, stop: Any) -> None:
        try:
            busy = self.run_once(wait_s=0.5, background_downloads=True)
            if self._selection_pending:
                stop.wait(1.0)
                return
            if self.backend is not None:
                worked = bool(self.process_items_once())
                if worked:
                    self.vlm_used()
                busy = worked or busy
            self.tick_waiting()
            self.face_sync()
            if self.outbox_size():
                self.flush_outbox()
            if not busy:
                self.unload_idle_vlm()
                self.warm_embedder()
                scanned = self.faces_backlog_once()
                self.faces_cluster_once(scanned)
                busy = scanned > 0 or self.faces_reembed_once() > 0 or self.faces_embed_again_once() > 0
            if not busy:
                stop.wait(0.2)
        except Exception:
            stop.wait(1.0)

    # ---- task handlers -------------------------------------------------
    def _do_video_copy_prepare(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .video_prepare import prepare

        return prepare(self, p, task_id)

    def _do_video_play(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .video_play import play

        return play(self, p, task_id)

    def _do_video_play_probe(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .video_play import probe

        return probe(self, p)

    def _do_video_estimate(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .videos import estimate

        return estimate(self, p)

    def _do_video_index(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .videos import VideoWaiting, index

        try:
            return index(self, p, task_id)
        except RootUnavailable:
            raise _Waiting("SOURCE_OFFLINE") from None
        except VideoWaiting as exc:
            raise _Waiting(str(exc)) from None

    def _do_scan(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .scanner import VIDEO_EXT

        count_videos = p.get("count_videos") is True and p.get("job_id") is None and not self.remote
        if count_videos and p.get("include_default_videos") is True:
            # The scanner skips video candidates before opening files. Reuse its one protected traversal.
            pattern = "**/*.{" + ",".join(sorted(ext[1:] for ext in VIDEO_EXT)) + "}"
            p = {**p, "include": [*p["include"], pattern]}
        pages = 0

        def send(found: list[Any]) -> None:  # pages with a resume cursor (SCAN-019), as the scan goes (IMP-006)
            nonlocal pages
            page = [self._entry(e) for e in found]
            if self.remote:
                self._upload_thumbs(page)
            self.client.post(
                f"/worker-api/v1/tasks/{task_id}/progress", json={"entries": page, "cursor": page[-1]["rel"]}
            ).raise_for_status()
            pages += 1
            if self.crash_after_pages is not None and pages >= self.crash_after_pages:
                raise SystemExit(137)

        try:
            res = self._scan(p, _ScanReporter(self.client, self.clock, task_id) if task_id else None, send)
        except RootUnavailable:
            raise _Waiting("SOURCE_OFFLINE") from None
        self.last_scan_skipped_before_cursor = res.skipped_before_cursor
        skipped = res.skipped
        summary = {}
        if count_videos:
            summary["video_count"] = sum(s.reason == "video_unsupported_v0_1" for s in skipped)
            # A count is enough for onboarding. Keep filenames out of the report, including cloud placeholders.
            skipped = [s for s in skipped if Path(s.rel).suffix.lower() not in VIDEO_EXT]
        return {
            "entries": [],
            "skipped": [{"rel": s.rel, "reason": s.reason} for s in skipped],
            "bytes_read": res.bytes_read,
            **summary,
        }

    def _upload_thumbs(self, entries: list[dict[str, Any]]) -> None:
        """A remote CP has no access to this disk: send the thumbnails the egress policy allows (02 §1.4)."""
        from .remote import THUMB_LIMIT, VARIANTS

        limit = THUMB_LIMIT[self.egress.mode]
        for e in entries:
            h = e["content_hash"]
            for v in e.get("thumbs") or []:
                if VARIANTS.get(v, 10**9) > limit:
                    continue
                f = self.home / "thumbs" / h[:2] / f"{h}.{v}.webp"
                if f.is_file():
                    self.client.put(
                        f"/worker-api/v1/thumbs/{h}/{v}", content=f.read_bytes(), headers={"Content-Type": "image/webp"}
                    )

    def _do_thumb_fetch(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """edge-thumbs (02 §1.4): the browser's thumbnail is relayed through the CP, never stored there."""
        import base64
        import re

        h, v = str(p["content_hash"]), str(p.get("variant", "t256"))
        if not re.fullmatch(r"[0-9a-f]{16,128}", h) or v not in ("t256", "t512", "p1024"):
            raise ValueError("bad thumbnail request")
        f = self.home / "thumbs" / h[:2] / f"{h}.{v}.webp"
        if not f.is_file():
            return {"missing": True}
        return {"thumbnail_b64": base64.b64encode(f.read_bytes()).decode(), "variant": v}

    @staticmethod
    def _entry(e: Any) -> dict[str, Any]:
        return {
            "rel": e.rel,
            "size": e.size,
            "mtime": e.mtime.isoformat(),
            "content_hash": e.content_hash,
            "taken_at": e.taken_at.isoformat() if e.taken_at and e.date_source != "mtime" else None,
            "date_source": e.date_source,
            **e.extra,
        }

    def _scan(self, p: dict[str, Any], reporter: Any = None, sink: Any = None) -> Any:
        return scan(
            self.sb,
            p["root_alias"],
            p.get("sub_path", ""),
            p["include"],
            p["exclude"],
            tz=self.tz,  # type: ignore[arg-type]
            cache=self.cache,
            exclude_subtrees=p.get("exclude_subtrees") or [],
            after=self.egress.resolve(p["cursor"]) if self.egress is not None and p.get("cursor") else p.get("cursor"),
            thumbs_dir=self.home / "thumbs",
            reporter=reporter,
            sink=sink,
            page_size=self.page_size,
            threads=self.scan_threads,
        )

    def _do_apply(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .video_lease import output

        with output(self, p, task_id) as (executor, lease):
            try:
                return self._apply_output(p, task_id, executor, lease)
            except (_Abandoned, _InvalidVideoCopy):
                raise
            except Exception:
                _log.exception("applying a plan broke off")
                from .output_resume import settle

                # the plan was half carried out and nobody could undo it: say what the journal knows (OUT-EXE-027)
                rep = settle(executor, p["plan_id"], self._actions(p), bool(p.get("move_confirmed")))
                return {"results": [r.__dict__ for r in rep.results], "status": rep.status, "waiting_reason": None}

    def _actions(self, p: dict[str, Any]) -> list[Action]:
        eg = self.egress  # results-only with hashed paths: the CP only knows the hashes
        if eg is None:
            return [Action(**a) for a in p["actions"]]

        def real(a: dict[str, Any]) -> dict[str, Any]:
            out = {**a, "src_rel": eg.resolve(a["src_rel"])}
            if keep := (a.get("payload") or {}).get("keep"):
                out["payload"] = {**a["payload"], "keep": {**keep, "rel": eg.resolve(keep["rel"])}}
            return out

        return [Action(**real(a)) for a in p["actions"]]

    def _apply_output(self, p: dict[str, Any], task_id: str, executor: Executor, lease: Any) -> dict[str, Any]:
        actions = self._actions(p)
        confirmed = bool(p.get("move_confirmed"))
        entries = executor.journal.entries(p["plan_id"]) if task_id and p.get("output_epoch") else []
        resuming = bool(task_id and p.get("output_epoch") and (lease is None or entries))
        before = {e["action_id"] for e in entries if e["phase"] == "done"}  # by an attempt that was cut off
        sizes = {a.action_id: int((a.payload or {}).get("size_bytes") or 0) for a in actions} if lease else {}
        todo = [a.action_id for a in actions if a.action_id not in before]
        place = {a.action_id: i for i, a in enumerate(actions)}
        left: list[int] = []  # looked at and not written: skipped or failed (OUT-EXE-042)

        def heard(r: Any) -> None:
            if r.status != "done":
                left.append(place[r.action_id])

        at = [-2 if resuming else -1]  # the file of ``todo`` being worked on; a resumed run asks once before the first

        def now() -> dict[str, Any]:
            n = min(max(at[0], 0), len(todo))
            # skipped files are not in the journal: they are looked at again, and the count waits for that (OUT-EXE-038)
            there = max(len(actions) - len(todo) + n, int(p.get("done_before") or 0))
            progress: dict[str, Any] = {"done": there, "total": len(actions), "unit": "files"}
            if whole := sum(sizes.values()):  # one video takes minutes: the count stands still (VID-COPY-021)
                there = whole - sum(sizes[a] for a in todo[n:])
                there += min(lease.copied(), sizes[todo[n]]) if n < len(todo) else 0
                progress |= {"bytes_done": there, "bytes_total": whole, "fraction": there / whole}
            if left:  # which ones while they are few: this is sent before every file
                progress |= {"left_n": len(left), **({"left": list(left)} if len(left) <= LEFT_NAMED else {})}
            return progress

        def control() -> str | None:
            """Between file actions: report progress and pick up pause/cancel from the control channel."""
            if self.apply_throttle_s:
                threading.Event().wait(self.apply_throttle_s)
            at[0] += 1
            value: str | None
            if lease is not None:
                lease.watch(None)
                value = lease.poll(now())
                lease.tell = now if sum(sizes.values()) else None
            else:
                r = self.client.post(f"/worker-api/v1/tasks/{task_id}/progress", json={"progress": now()})
                if r.status_code != 200 or r.json().get("status") != "ok":
                    raise _Abandoned()
                value = r.json().get("control")
            return value

        if resuming:
            from .output_resume import resume_apply

            rep = resume_apply(executor, p["plan_id"], actions, confirmed, control, heard)
        else:
            rep = executor.apply(
                p["plan_id"], actions, move_confirmed=confirmed, control=control if task_id else None, heard=heard
            )
        return {
            "results": [r.__dict__ for r in rep.results],
            "status": rep.status,
            "waiting_reason": rep.waiting_reason,
        }

    def _do_undo(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .undo import reverse_all
        from .video_lease import output

        if not task_id and "action_ids" not in p and "video_copy" not in p:
            # Local, in-process executor callers. Leased tasks always carry a nonempty opaque id.
            res = self.executor.undo(p["plan_id"])
            return {"results": [r.__dict__ for r in res]}

        def control() -> str | None:
            if not task_id:
                return None
            if self.apply_throttle_s:
                threading.Event().wait(self.apply_throttle_s)
            # what the journal holds, so the page says what the disk says (OUT-UNDO-026)
            now = {"done": executor.journal.restored(p["plan_id"]), "total": total, "unit": "files"}
            if lease is not None:
                return "pause" if lease.poll(now) in ("pause", "cancel") else None
            try:
                response = self.client.post(f"/worker-api/v1/tasks/{task_id}/progress", json={"progress": now})
                data = response.json() if response.status_code == 200 else {}
                if data.get("status") != "ok":
                    raise _Abandoned()
                return "pause" if data.get("control") in ("pause", "cancel") else None
            except Exception as exc:
                raise _Abandoned() from exc

        total = sum(len(p[key]) for key in ("action_ids", "unsure_ids") if isinstance(p.get(key), list))
        with output(self, p, task_id, undo=True) as (executor, lease):
            return reverse_all(executor, p["plan_id"], p.get("action_ids"), p.get("unsure_ids"), control)

    def _progress_poster(self, task_id: str, on_control: Any) -> Any:
        """Stream download progress to the Operation (≤ 2/s, DL-042) and hand pause/cancel requests back (06 §2)."""
        last = [0.0]

        def progress(ev: dict[str, Any]) -> None:
            now = self.clock.monotonic()
            waiting = ev.get("waiting_reason")
            if not waiting and now - last[0] < 0.5 and ev["done_bytes"] < ev["total_bytes"]:
                return
            last[0] = now
            body: dict[str, Any] = {
                "progress": {
                    "done": ev["done_bytes"],
                    "total": ev["total_bytes"],
                    "unit": "bytes",
                    "file": ev.get("file"),
                    **({"retry_in_s": ev.get("retry_in_s")} if waiting else {}),
                }
            }
            if waiting:
                body["waiting_reason"] = waiting
            r = self.client.post(f"/worker-api/v1/tasks/{task_id}/progress", json=body)
            ctl = r.json().get("control") if r.status_code == 200 else None
            if ctl in ("pause", "cancel"):
                on_control(ctl)

        return progress

    def _ask_control(self, task_id: str, on_control: Any) -> None:
        r = self.client.post(f"/worker-api/v1/tasks/{task_id}/progress", json={})
        ctl = r.json().get("control") if r.status_code == 200 else None
        if ctl in ("pause", "cancel"):
            on_control(ctl)

    def _do_download(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """model.download (06 §2), in-process (one-shot runs and tests with an injected clock)."""
        import asyncio

        from .downloads import CancelToken, DlFile, Downloader, DownloadError

        token = CancelToken()
        progress = self._progress_poster(task_id, lambda c: token.pause() if c == "pause" else token.cancel())
        d = Downloader(
            self.models_root,
            sources=self.download_sources,
            on_progress=progress,
            clock=self.clock,
            reserve_floor=self.download_reserve_floor,
            archive_base=self.archive_base,
        )
        try:
            res = asyncio.run(d.download(p["op_id"], [DlFile.of(f) for f in p["files"]], token))
        except DownloadError as e:
            return {"status": "failed", "error_code": e.code, "details": e.details, "permanent": e.permanent}
        return {
            "status": res.status,
            "error_code": res.error_code,
            "warnings": res.warnings,
            "installed": res.installed,
            "waiting_reason": res.waiting_reason,
        }

    def _download_in_child(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """model.download in the long-running loop: the same Downloader in a child process (ADR-0007)."""
        import httpx

        from .dlchild import ChildDownload

        with self._dl_lock:
            if self._dl_abandon.is_set():
                raise _Abandoned()
            child = ChildDownload(
                self.models_root,
                self.download_sources,
                p["op_id"],
                list(p["files"]),
                self.download_reserve_floor,
                self.archive_base,
            )
            self._active_child = child
            self._dl_idle.clear()
        progress = self._progress_poster(task_id, child.send)
        heard, waiting = self.clock.monotonic(), False
        try:
            while True:
                if self._dl_abandon.is_set():
                    raise _Abandoned()
                ev = child.next_event()
                if self._dl_abandon.is_set():
                    raise _Abandoned()
                if ev is None:
                    # pause and cancel come back with a report: ask also while no byte arrives, or a file is being
                    # checked. While it waits for the network it reports by itself (DL-037)
                    if not waiting and self.clock.monotonic() - heard >= 0.5:
                        heard = self.clock.monotonic()
                        try:
                            self._ask_control(task_id, child.send)
                        except httpx.TransportError:
                            raise _Abandoned() from None
                    continue
                kind, data = ev
                heard = self.clock.monotonic()
                if kind == "progress":
                    waiting = bool(data.get("waiting_reason"))
                    try:
                        progress(data)
                    except httpx.TransportError:
                        raise _Abandoned() from None
                elif kind == "result":
                    return dict(data)
        finally:
            try:
                child.close()
            finally:  # or every later close waits for it (DL-043)
                with self._dl_lock:
                    self._active_child = None
                    self._dl_idle.set()

    def _post_embeddings(self, images: list[Any]) -> None:
        """Upload image vectors computed by the cascade (searchable right away, 05 §1.1)."""
        if self._cascade is None or self.embedder is None:
            return
        if self.egress is not None and self.egress.mode == "results-only":
            return  # no vectors leave the machine (02 §1.4)
        items = [
            {"content_hash": i.content_hash, "vec": [float(x) for x in self._cascade.image_cache[i.content_hash]]}
            for i in images
            if i.content_hash in self._cascade.image_cache
        ]
        if not items:
            return
        info = self.embedder.describe()
        self.client.post(
            "/worker-api/v1/embeddings",
            json={
                "worker_id": self.worker_id,
                "model_key": info.adapter_key,
                "fingerprint": info.model_fingerprint,
                "dim": len(items[0]["vec"]),
                "items": items,
            },
        )

    def _do_embed_assets(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """search.reindex: embed assets that have no vector in the active space."""
        import asyncio

        from opagent_inference.cascade import Cascade, Item

        if self.embedder is None:
            return {"error": "MODEL_UNAVAILABLE"}
        if self._cascade is None:
            self._cascade = Cascade(self.embedder, self.backend)
        images = []
        for k, it in enumerate(p["items"]):
            inp, _fail = self._prepare({"id": f"ix{k}", "root_alias": it["root_alias"], "rel": it["rel"], "attempt": 1})
            self._facts.pop(f"ix{k}", None)
            if inp is not None:
                images.append(inp)

        from opagent_inference.types import LoadOptions

        embedder, cascade = self.embedder, self._cascade

        async def go() -> None:
            await embedder.load(LoadOptions())
            await cascade._embed([Item(i) for i in images])

        asyncio.run(go())
        self._post_embeddings(images)
        return {"embedded": len(images)}

    def _do_query_plan(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """No LLM planner here yet: an empty answer sends the API to its rule planner at once (SRCH-PLAN-011)."""
        return {}

    @staticmethod
    def _ensure_loaded(emb: Any) -> None:
        """Real adapters load on demand; only a job used to do it, so search died with every worker restart."""
        import asyncio

        from opagent_inference.types import LoadOptions

        if not getattr(emb, "loaded", True):
            asyncio.run(emb.load(LoadOptions()))

    def vlm_used(self) -> None:
        self._vlm_used = self.clock.monotonic()

    def unload_idle_vlm(self) -> bool:
        """Let the VLM go after ten idle minutes: llama-server held 17.6 GB of RAM long after the work ended. The next
        job loads it again on demand (the cascade and the plain path both call load first)."""
        b = self.backend
        if b is None or not getattr(b, "loaded", False):
            return False
        if self.clock.monotonic() - self._vlm_used < VLM_IDLE_UNLOAD_S:
            return False
        import asyncio

        asyncio.run(b.unload())
        return True

    def warm_embedder(self) -> None:
        """A cold load takes seconds and a search waits 2: idle time is when to pay for it."""
        if self.embedder is not None:
            self._ensure_loaded(self.embedder)

    def _do_quick_suggest(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        import asyncio

        from .quick_suggest import score_suggestions

        embedder = self.embedder
        if (
            self.remote
            or self.egress is not None
            or embedder is None
            or p.get("boot_id") != self.boot_id
            or p.get("local_only") is not True
            or p.get("embed_fp") != embedder.describe().model_fingerprint
            or not 1 <= len(p["items"]) <= 24
        ):
            raise ValueError("QUICK_UNAVAILABLE")
        images = []
        for item in p["items"]:
            aid = item["asset_id"]
            image, _ = self._prepare({"id": aid, "root_alias": item["root_alias"], "rel": item["rel"], "attempt": 1})
            self._facts.pop(aid, None)
            if image is None or image.content_hash != item["content_hash"]:
                raise ValueError("QUICK_STALE")
            images.append(image)
        rows = asyncio.run(score_suggestions(embedder, images, p["task_config"]))
        return {"items": rows}

    def _do_embed_text(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """``embed.text`` RPC (05 §2.6): the query vector must come from the same space as the stored vectors."""
        import asyncio
        import inspect

        emb = self.text_embedders.get(p.get("model") or "") if p.get("modality") == "caption" else self.embedder
        if emb is None or (p.get("local_only") and (self.remote or emb.describe().adapter_key != "onnx")):
            return {"error": "MODEL_UNAVAILABLE"}
        own = emb.describe().model_fingerprint
        if p.get("modality") == "caption":
            own = f"caption:{p.get('model')}:{own}"
        if p.get("fingerprint") and p["fingerprint"] != own:
            return {"error": "MODEL_UNAVAILABLE", "reason": "space mismatch"}
        self._ensure_loaded(emb)
        # a search is a query: text models that tell queries from documents get the query side (SRCH-R2-006)
        query = getattr(emb, "embed_queries", None) if p.get("modality") == "caption" else None
        res: Any = query([p["text"]]) if query else emb.embed_texts([p["text"]])
        if inspect.isawaitable(res):

            async def _wait(a: Any) -> Any:
                return await a

            res = asyncio.run(_wait(res))
        return {"vec": [float(x) for x in list(res[0])]}

    def _do_embed_captions(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """R2 (05 §2): caption text → multilingual vector with the space's text model (ADR-0014)."""
        emb = self.text_embedders.get(p["model"])
        if emb is None:
            raise RuntimeError("MODEL_UNAVAILABLE")
        import asyncio
        import inspect

        self._ensure_loaded(emb)
        items = p["items"]
        res: Any = emb.embed_texts([it["text"] for it in items])
        if inspect.isawaitable(res):

            async def _wait(a: Any) -> Any:
                return await a

            res = asyncio.run(_wait(res))
        vecs = res
        return {
            "vectors": {it["asset_id"]: [float(x) for x in v] for it, v in zip(items, vecs, strict=True)},
            "fingerprint": emb.describe().model_fingerprint,
            "dim": len(vecs[0]) if len(vecs) else 0,  # numpy: no truth value (SRCH-R2-006)
        }

    def _do_hash_sha1(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """Immich matches assets by SHA-1 (02 §8.2); only the worker reads the photos (invariant 1)."""
        import base64
        import hashlib

        out: dict[str, str] = {}
        for it in p["items"]:
            try:
                sp = self.sb.resolve(it["root_alias"], it["rel"])
                h = hashlib.sha1(usedforsecurity=False)  # Immich's checksum format, not a security use
                with open(sp.real, "rb") as fh:
                    for chunk in iter(lambda: fh.read(1 << 20), b""):
                        h.update(chunk)
                out[it["asset_id"]] = base64.b64encode(h.digest()).decode()
            except OSError:
                continue
        return {"sha1": out}

    def _do_select_vlm(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """Main task loop only. Register the verified candidate before retiring the previous assignment."""
        from .desktop_models import DesktopModels

        factory = self.backend_factory
        if (
            self.remote
            or not isinstance(factory, DesktopModels)
            or factory.checking
            or not task_id
            or p.get("worker_id") != self.worker_id
            or p.get("boot_id") != self.boot_id
            or p.get("expected") != factory.revision
        ):
            return {"status": "failed", "code": "MODEL_SELECTION_STALE"}
        if self._selection_pending or not self._dl_idle.is_set() or (self._dl_thread and self._dl_thread.is_alive()):
            return {"status": "failed", "code": "MODEL_SELECTION_BUSY"}
        old, cascade = self.backend, self._cascade
        try:
            deadline = datetime.fromisoformat(p["expires_at"])
            if self.clock.now() >= deadline:
                return {"status": "failed", "code": "MODEL_SELECTION_STALE"}
            with factory.select(p["variant"], p["mode"], task_id) as candidate:
                if self.clock.now() >= deadline:
                    raise ValueError("MODEL_SELECTION_STALE")
                self.backend, self._cascade = candidate, None
                self.register(selection_request=task_id)
        except Exception as e:
            self.backend, self._cascade = old, cascade
            code = str(e) if isinstance(e, ValueError) else ""
            if code not in {
                "MODEL_VERIFICATION_FAILED",
                "MODEL_SELECTION_STALE",
                "MODEL_SELECTION_BUSY",
                "RUNTIME_NOT_INSTALLED",
                "MODEL_UNSUPPORTED",
            }:
                code = "MODEL_PREFERENCE_FAILED" if isinstance(e, OSError) else "MODEL_SELECTION_FAILED"
            return {"status": "failed", "code": code}
        self.backend, self._cascade = old, cascade
        self._selection_pending = (task_id, candidate)
        return {"status": self._selection_receipt(activate=True), "_receipt_handled": True}

    def _selection_receipt(self, *, activate: bool) -> str:
        """Retry the receipt, never the load. The last attempt cannot publish a pending candidate."""
        import httpx

        assert self._selection_pending
        task_id, _ = self._selection_pending
        for commit in (True, True, False) if activate else (False,):
            result = {
                "selection_worker": self.worker_id,
                "selection_boot": self.boot_id,
                "status": "selected" if commit else "failed",
            }
            try:
                reply = self.client.post(
                    f"/worker-api/v1/tasks/{task_id}/complete", json={"ok": commit, "result": result}
                )
                if reply.status_code != 200:
                    continue
                status = reply.json().get("status")
            except (httpx.TransportError, ValueError, AttributeError):
                continue
            if status in ("selected", "failed", "ignored"):
                self._resolve_selection(status == "selected")
                return "selected" if status == "selected" else "failed"
        return "pending"

    def _resolve_selection(self, selected: bool) -> None:
        assert self._selection_pending
        task_id, candidate = self._selection_pending
        self.backend_factory.resolve(task_id, selected)
        self._selection_pending = None
        retired = candidate
        if selected:
            retired = self.backend
            self.backend, self._cascade = candidate, None
        if retired is not None and hasattr(retired, "close"):
            retired.close()

    def _do_scan_models(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .model_import import default_ollama_dir, scan_folder, scan_ollama

        if p.get("source") == "ollama":
            return scan_ollama(Path(getattr(self, "ollama_dir", None) or default_ollama_dir()))
        return scan_folder(Path(str(p["path"])))

    def _do_benchmark(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """03 §6: run each candidate over the golden set; predictions and timings only (scores are computed by the
        API). Images are decoded once and shared by all candidates. Candidates that are not available on this
        worker report an error instead of a score."""
        import asyncio

        from opagent_inference.types import BatchRequest, LoadOptions

        images = []
        failed: list[str] = []
        for it in p["items"]:
            img, _err = self._prepare({**it, "id": it["asset_id"], "attempt": 1})
            if img is None:
                failed.append(it["asset_id"])
            else:
                images.append(img)
        out = []
        for name in p["candidates"]:
            backend = self.bench_backends.get(name)
            if backend is None:
                out.append({"name": name, "error": "MODEL_NOT_INSTALLED"})
                continue

            async def go(b: Any = backend) -> Any:
                await b.load(LoadOptions())
                t0 = time.perf_counter()
                res = await b.run_batch(
                    BatchRequest(task_type="classify", items=images, variables={"categories": p["classes"]})
                )
                return res, time.perf_counter() - t0

            res, took = asyncio.run(go()) if images else ([], 0.0)
            per = took * 1000 / max(1, len(images))
            out.append(
                {
                    "name": name,
                    "preds": {o.item_id: [o.category, float(o.confidence or 0.0)] for o in res if o.category},
                    "latency_ms": [per] * len(res),
                    "items_per_s": len(res) / took if took > 0 else float(len(res) or 1),
                    "vram_mb": backend.describe().est_vram_mb,
                }
            )
        return {"candidates": out, "failed": failed}

    def _do_vlm_ask(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """describe / verify / compare for the assistant and MCP (10 §8.3): the VLM looks at the photos here, on
        this machine; only the text answer goes back (07 §6.2 F3, ASK-PRV-002)."""
        import asyncio
        import io
        import time

        from opagent_inference.types import BatchRequest, ImageInput, LoadOptions

        from .imaging import open_image, oriented

        if self.backend is None:
            return {"error": "MODEL_UNAVAILABLE"}
        t0 = time.perf_counter()
        imgs = []
        for it in p.get("items") or []:
            sp = self.sb.resolve(it["root_alias"], it["rel"])
            with open_image(sp.real) as im:
                pic = oriented(im).convert("RGB")
            pic.thumbnail((1024, 1024))
            buf = io.BytesIO()
            pic.save(buf, "JPEG", quality=90)
            imgs.append(ImageInput(item_id=it["asset_id"], content_hash=it["asset_id"], data=buf.getvalue()))
        backend = self.backend
        mode = p.get("mode")
        task: Literal["classify", "caption"] = "classify" if mode == "verify" else "caption"
        variables = {"categories": ["yes", "no", "unsure"], "question": p.get("text") or ""}

        async def go() -> Any:
            await backend.load(LoadOptions())
            return await backend.run_batch(BatchRequest(task_type=task, items=imgs, variables=variables))

        outs = asyncio.run(go()) if imgs else []
        ms = int((time.perf_counter() - t0) * 1000)
        model = backend.describe().model_fingerprint
        if mode == "verify":
            return {
                "results": [
                    {
                        "asset_id": i.item_id,
                        "verdict": o.category if o.category in ("yes", "no") else "unsure",
                        "score": float(o.confidence or 0.0),
                        "reason": (o.caption or "")[:30],
                    }
                    for i, o in zip(imgs, outs, strict=True)
                ],
                "model": model,
                "latency_ms": ms,
            }
        return {"answer": "\n".join(o.caption or "" for o in outs), "model": model, "latency_ms": ms}

    def _do_face_embed_query(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """「拖照片找人」: the uploaded picture is fetched once from the API's memory and its face vectors are only in
        this answer — nothing on disk, nothing in a log (FACE-FIND-002)."""
        import io

        from opagent_core.faces import embedder_of
        from PIL import Image

        from .imaging import oriented, register_heif

        want = p.get("fingerprint")  # the library's: vectors of two models say nothing about each other
        if want and self.face_models:
            if self.face_backend is None or embedder_of(self.face_backend.fingerprint) != embedder_of(want):
                self.face_sync(force=True)
            if self.face_backend is None or embedder_of(self.face_backend.fingerprint) != embedder_of(want):
                return {"error": "MODEL_UNAVAILABLE"}
        if self.face_backend is None:
            return {"error": "MODEL_UNAVAILABLE"}
        r = self.client.get(f"/worker-api/v1/blobs/{p['blob']}")
        if r.status_code != 200:
            return {"error": "BLOB_GONE"}
        register_heif()  # an iPhone photo, before any scan has read one (FACE-FIND-035)
        try:
            with Image.open(io.BytesIO(r.content)) as im:
                pic = oriented(im).convert("RGB")
        except Exception:
            return {"error": "DECODE_FAILED"}
        faces = self.face_backend.detect(p.get("name") or "query", pic)
        return {"faces": [{k: v for k, v in f.items() if k != "person_hint"} for f in faces]}

    basemap_io: dict[str, Any] | None = None  # tests inject fetch / get_json / run / pin (ADR-0037)

    def _do_basemap(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """map.download (ADR-0037): the offline street map, into the data folder next to this worker's own."""
        from . import basemap as B

        if self.remote:  # the map is read by this machine's app only
            return {"status": "failed", "error_code": "MAP_NO_DATA_DIR", "permanent": True}
        io = self.basemap_io or {"fetch": B.http_fetch, "get_json": B.http_json, "run": B.run_tool}
        last = [-1.0]

        def post(d: dict[str, Any]) -> None:  # the stage the Operation shows, at most twice a second
            now = self.clock.monotonic()
            if d.get("line") and now - last[0] < 0.5:
                return
            last[0] = now
            self.client.post(f"/worker-api/v1/tasks/{task_id}/progress", json={"progress": d})

        try:
            got = B.install(self.home.parent, on_progress=post, **io)
        except B.BasemapError as e:
            return {"status": "failed", "error_code": e.code, "permanent": e.code == "DL_CHECKSUM_MISMATCH"}
        return {"status": "succeeded", "build": got.build, "bytes": got.bytes}

    def _do_face_purge(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """Worker side of the one-click purge (07 §6.3): face thumbnails and any vault go, the workspace key is
        destroyed so sealed backups cannot be opened again (FACE-PRG-002). The report holds counts only."""
        import shutil

        from . import facevault

        d = self.home / "faces"
        n = sum(1 for f in d.rglob("*") if f.is_file()) if d.exists() else 0
        if d.exists():
            shutil.rmtree(d)
        try:
            destroyed = facevault.destroy_key(p["workspace_id"]) or facevault._get(p["workspace_id"]) is None
        except Exception:  # no keyring at all: nothing was ever sealed with it
            destroyed = True
        return {"thumbnails": n, "key_destroyed": bool(destroyed), "vault_removed": True}

    def _do_embed_image(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """``embed.image`` RPC (05 §2.2): an uploaded query picture, fetched once from the API's memory, embedded
        in memory and dropped — never written to disk (SRCH-IMG-002)."""
        import asyncio
        import io

        import blake3
        from opagent_inference.types import BatchRequest, ImageInput
        from PIL import Image

        from .imaging import oriented, register_heif

        if self.embedder is None:
            return {"error": "MODEL_UNAVAILABLE"}
        if p.get("fingerprint") and p["fingerprint"] != self.embedder.describe().model_fingerprint:
            return {"error": "MODEL_UNAVAILABLE", "reason": "space mismatch"}
        r = self.client.get(f"/worker-api/v1/blobs/{p['token']}")
        if r.status_code != 200:
            return {"error": "BLOB_GONE"}
        data = r.content
        register_heif()  # SRCH-IMG-004
        try:
            with Image.open(io.BytesIO(data)) as im:
                pic = oriented(im).convert("RGB")
        except Exception:
            return {"error": "DECODE_FAILED"}
        pic.thumbnail((512, 512))
        buf = io.BytesIO()
        pic.save(buf, "JPEG", quality=90)
        img = ImageInput(item_id="query", content_hash=blake3.blake3(data).hexdigest(), data=buf.getvalue())
        from opagent_inference.types import LoadOptions

        embedder = self.embedder

        async def go() -> Any:
            await embedder.load(LoadOptions())  # no-op when already loaded
            return await embedder.run_batch(BatchRequest(task_type="embed", items=[img]))

        res = asyncio.run(go())
        return {"vec": [float(x) for x in list(res[0].embedding)]}

    def _do_probe_root(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """Preflight RPC: can this source be read right now? (first 10 entries, 06 §3.3 fs.roots)"""
        try:
            sp = self.sb.resolve(p["root_alias"], p.get("sub_path") or "")
            with os.scandir(sp.real) as it:
                for _i, _e in zip(range(10), it, strict=False):
                    pass
            return {"state": "ok"}
        except PermissionError:
            return {"state": "EACCES"}
        except (FileNotFoundError, RootUnavailable):
            return {"state": "ENOENT"}

    def _do_fix(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """Whitelisted auto-fixes executed on this machine (06 §3.6). Desktop-shell actions (open a system settings
        panel, switch the API port) are forwarded to the shell, which owns those capabilities."""
        fid = p["fix_id"]
        if fid == "cleanup_downloads":
            import shutil

            d = self.models_root / ".downloads"
            freed = sum(f.stat().st_size for f in d.rglob("*") if f.is_file()) if d.exists() else 0
            shutil.rmtree(d, ignore_errors=True)
            return {"status": "done", "freed_bytes": freed}
        if fid == "discard_download":  # one cancelled while it was paused (DL-045)
            import re
            import shutil

            if re.fullmatch(r"[0-9a-f-]{36}", str(p.get("op_id"))):  # an id, never a path
                shutil.rmtree(self.models_root / ".downloads" / p["op_id"], ignore_errors=True)
            return {"status": "done"}
        return {"status": "forwarded_to_shell", "fix_id": fid}

    def _do_remove(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """Delete an installation's snapshot links and blobs under the models root only."""
        from .downloads import DlFile, Downloader

        d = Downloader(self.models_root, sources=self.download_sources)
        freed = 0
        for f in p.get("files") or []:
            df = DlFile(f["repo"], f["revision"], f["path"], int(f["size"]), f["sha256"])
            for path in (d._snapshot(df), d._blob(df)):
                if path.is_symlink() or path.exists():
                    if path == d._blob(df):
                        freed += path.stat().st_size
                    path.unlink()
        return {"status": "done", "freed_bytes": freed}

    def _do_try_one(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """One photo through the cascade, streaming each stage to the UI (ORG-008)."""
        import asyncio

        from opagent_inference.cascade import Cascade, Item

        def send(stage: str, **data: Any) -> None:
            self.client.post(f"/worker-api/v1/tasks/{task_id}/progress", json={"events": [{"stage": stage, **data}]})

        inp, _fail = self._prepare({"id": "try", "root_alias": p["root_alias"], "rel": p["rel"], "attempt": 1})
        facts = self._facts.pop("try", {})
        if inp is None:
            send("decision", decision="failed", error="DECODE_FAILED")
            return {"decision": "failed", "error": "DECODE_FAILED"}
        send("rules")
        cas = Cascade(self.embedder, self.backend, on_stage=send)
        if self._cascade is not None:  # share caches with the batch cascade
            cas.image_cache, cas.text_cache, cas.vlm_cache = (
                self._cascade.image_cache,
                self._cascade.text_cache,
                self._cascade.vlm_cache,
            )
        [r] = asyncio.run(cas.run([Item(inp, facts)], self._taxonomy_for(cas, p["task_config"])))
        out = {
            "asset_id": p["asset_id"],
            "decision": r.outcome.decision,
            "category": r.outcome.category,
            "confidence": r.outcome.confidence,
            "source": r.outcome.source,
            "caption": r.caption,
            "tags": r.tags,
        }
        send("decision", **{k: v for k, v in out.items() if k != "asset_id"})
        return out

    def _do_estimate(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        import asyncio

        from opagent_inference.cascade import Cascade

        if self.embedder is None:
            return {"counts": {}, "routed_to_vlm": 0, "n_embedded": 0, "total": p["total"]}
        if self._cascade is None:
            self._cascade = Cascade(self.embedder, self.backend)
        images = []
        for k, it in enumerate(p["items"]):
            inp, _fail = self._prepare({"id": f"est{k}", "root_alias": p["root_alias"], "rel": it["rel"], "attempt": 1})
            self._facts.pop(f"est{k}", None)
            if inp is not None:
                images.append(inp)
        est = asyncio.run(self._cascade.estimate(images, self._taxonomy_for(self._cascade, p["task_config"])))
        return {
            "counts": est.counts,
            "routed_to_vlm": est.routed_to_vlm,
            "n_embedded": len(images),
            "total": p["total"],
        }

    def _taxonomy_for(self, cas: Any, tc: dict[str, Any]) -> Any:
        """Taxonomy with the example photos of custom categories embedded as prototypes (03 §3.3)."""
        import asyncio

        tax = _taxonomy(tc)
        for cdef, raw in zip(tax.classes, tc.get("classes") or [], strict=False):
            refs = raw.get("examples") or []
            if not refs:
                continue
            imgs = []
            for k, ref in enumerate(refs):
                inp, _fail = self._prepare(
                    {"id": f"ex{k}", "root_alias": ref["root_alias"], "rel": ref["rel"], "attempt": 1}
                )
                self._facts.pop(f"ex{k}", None)
                if inp is not None:
                    imgs.append(inp)
            if imgs:
                cdef.examples = [v.tolist() for v in asyncio.run(cas.image_vectors(imgs))]
        return tax

    def _do_folder_preview(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .folder_preview import folder_preview

        return folder_preview(self.sb, p["root_alias"], p.get("path", ""), self.tz)  # type: ignore[arg-type]

    def _do_preview(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        """A sharper preview for zoom (10 §3.4, VIEW-035): one photo, through the sandbox, into the thumbnail cache."""
        import re

        from PIL import Image

        from .imaging import open_image, oriented

        h, size = str(p["content_hash"]), int(p.get("size") or 2048)
        if not re.fullmatch(r"[0-9a-f]{16,128}", h) or size != 2048:
            raise ValueError("bad preview request")
        d = self.home / "thumbs" / h[:2]
        dst = d / f"{h}.p{size}.webp"
        if not dst.is_file():
            sp = self.sb.resolve(p["root_alias"], p["rel"])
            with open_image(sp.real) as im:
                pic = oriented(im)
                pic.thumbnail((size, size), Image.Resampling.LANCZOS)
                d.mkdir(parents=True, exist_ok=True)
                tmp = dst.with_suffix(".part")
                pic.convert("RGB").save(tmp, "WEBP", quality=85)
                tmp.replace(dst)  # whole or not at all: the API serves it as soon as it exists
        return {"ok": True}

    def _do_folder_thumb(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        from .folder_preview import folder_thumb

        return folder_thumb(self.sb, p["root_alias"], p["path"])

    def _do_browse(self, p: dict[str, Any], task_id: str = "") -> dict[str, Any]:
        sp = self.sb.resolve(p["root_alias"], p.get("path", ""))
        dirs = sorted(
            e.name for e in os.scandir(sp.real) if e.is_dir(follow_symlinks=False) and not e.name.startswith(".")
        )
        return {"dirs": dirs}


def _taxonomy(tc: dict[str, Any]) -> Any:
    from opagent_inference.cascade import ClassDef, Taxonomy

    classes = [ClassDef(c["id"], c.get("name") or c["id"], c.get("description") or "") for c in tc.get("classes") or []]
    if not classes:
        classes = [ClassDef(k, k) for k in tc.get("categories") or []]
    return Taxonomy(
        classes=classes, rules=list(tc.get("rules") or []), vlm_max_candidates=int(tc.get("vlm_max_candidates") or 16)
    )


def _version() -> str:
    from opagent_core.version import VERSION

    return VERSION
