"""Download manager (06 §2): exact totals, Range/If-Range resume, segmented parallel fetch, true cancel,
sha256 verification, disk precheck, retries with backoff, mirror failover and an atomic HF-cache finalize.

Runs on the Worker only (it writes the models directory). Files land in ``{root}/.downloads/{op}/{sha}.part`` with a
``.part.json`` sidecar; finalize moves them to ``{root}/hf/models--org--name/blobs/{sha}`` and links
``snapshots/{revision}/{path}`` (symlink → hardlink → copy).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import random
import re
import shutil
import threading
import zipfile
import zlib
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

import httpx
from opagent_core.clock import Clock, SystemClock
from opagent_fs.crash import crash_point

CHUNK = 1024 * 1024
PIECE = 64 * 1024  # written as it arrives: by the megabyte, a slow line showed 0 B until the end (DL-037)
META_EVERY = 8 * CHUNK  # resume-state writes (ADR-0007: keeps the download's CPU cost low)
BACKOFF_S = (2, 8, 30, 120, 300)  # 06 §2.9, ±20 % jitter
MAX_TRIES = 5
SWITCH_AFTER = 3  # consecutive transient failures on one source → next source (06 §2.6)
GB = 1024**3
PERMANENT = {401: "HF_AUTH_REQUIRED", 403: "HF_GATED_ACCESS_PENDING", 404: "DL_NOT_FOUND"}
GITHUB = "https://github.com"
NAME = r"[A-Za-z0-9_-][A-Za-z0-9_.-]*"
RELEASE_ASSET = re.compile(rf"{NAME}/{NAME}/releases/download/{NAME}/{NAME}\.zip")


@dataclass(frozen=True)
class DlFile:
    repo: str
    revision: str
    path: str
    size: int
    sha256: str
    # one member of a GitHub release zip (ADR-0085); ``size`` and ``sha256`` are the member's
    asset: str | None = None
    member: str = ""
    asset_size: int = 0

    @classmethod
    def of(cls, d: dict[str, Any]) -> DlFile:
        """From a task's payload. A zip is only ever a release asset on github.com, whatever the payload says."""
        arc = d.get("archive")
        base = cls(d["repo"], d["revision"], d["path"], int(d["size"]), d["sha256"])
        if not arc:
            return base
        if not RELEASE_ASSET.fullmatch(str(arc["asset"])):
            raise DownloadError("DL_UNVERIFIED_SOURCE", True, source=str(arc["asset"])[:200])
        return replace(base, asset=arc["asset"], member=arc["member"], asset_size=int(arc["size"]))

    @property
    def fetch_size(self) -> int:
        return self.asset_size if self.asset else self.size


class CancelToken:
    """Thread-safe pause/cancel request, checked after every chunk."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.mode: str | None = None  # "pause" | "cancel"
        self.keep_part = True

    @property
    def requested(self) -> bool:
        return self.mode is not None

    def pause(self) -> None:
        with self._lock:
            self.mode, self.keep_part = "pause", True

    def cancel(self, keep_part: bool = False) -> None:
        with self._lock:
            self.mode, self.keep_part = "cancel", keep_part


class DownloadError(Exception):
    def __init__(self, code: str, permanent: bool = True, **details: Any) -> None:
        super().__init__(code)
        self.code = code
        self.permanent = permanent
        self.details = details


@dataclass
class Result:
    status: str  # done | paused | cancelled | failed
    error_code: str | None = None
    permanent: bool = False
    warnings: list[str] = field(default_factory=list)
    installed: list[dict[str, Any]] = field(default_factory=list)
    waiting_reason: str | None = None


class _Stop(Exception):
    pass


class _RemoteChanged(Exception):
    pass


class _AutoPause(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def queue_precheck(sizes: list[int], free_bytes: int) -> dict[str, Any] | None:
    """DL-012: queued downloads count against the same free space."""
    need = sum(sizes)
    if need <= free_bytes:
        return None
    return {
        "code": "DISK_INSUFFICIENT_MODELS",
        "params": {"queued": len(sizes), "required_bytes": need, "free_bytes": free_bytes},
        "message": f"排隊的 {len(sizes)} 個下載共需 {need / GB:.0f} GB，可用 {free_bytes / GB:.0f} GB",
    }


def _write_at(fd: int, data: bytes, off: int) -> None:
    """Positional write. Windows has no ``os.pwrite``; segments share ``fd``, but they all run on one event loop and
    there is no await between the seek and the write."""
    if hasattr(os, "pwrite"):
        os.pwrite(fd, data, off)
        return
    os.lseek(fd, off, os.SEEK_SET)
    os.write(fd, data)


def _cache_dir(root: Path, repo: str) -> Path:
    return root / "hf" / ("models--" + repo.replace("/", "--"))


def model_disk_budget(free: int, reserve_floor: int | None = None) -> int:
    """Space the downloader may spend on model files, before the per-download 5% margin (06 §2.5)."""
    reserve = reserve_floor if reserve_floor is not None else max(2 * GB, int(free * 0.02))
    return max(0, free - reserve)


def verify_model_file(path: Path, size: int, digest: str, token: CancelToken | None = None) -> bool:
    """Check a regular cache file against its pin. A blob must never redirect the read elsewhere."""
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
            return False
        h = hashlib.sha256()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(CHUNK), b""):
                if token is not None and token.requested:
                    raise _Stop()
                h.update(chunk)
        return h.hexdigest() == digest
    except OSError:
        return False


class Downloader:
    def __init__(
        self,
        root: Path,
        sources: list[str],
        reserve_floor: int | None = None,
        disk_free: Callable[[str], int] | None = None,
        clock: Clock | None = None,
        on_progress: Callable[[dict[str, Any]], None] | None = None,
        segment_threshold: int = 512 * 1024 * 1024,
        segments: int = 4,
        max_connections: int = 8,
        hf_token: str | None = None,
        disk_check_every_bytes: int = 64 * 1024 * 1024,
        rate_limit_bps: float | None = None,
        disk_margin: int = GB,
        archive_base: str = GITHUB,
    ) -> None:
        self.root = Path(root)
        self.sources = list(sources)
        self.src = 0
        self.reserve_floor = reserve_floor
        self.disk_free = disk_free or (lambda p: shutil.disk_usage(p).free)
        self.clock = clock or SystemClock()
        self.on_progress = on_progress
        self.segment_threshold = segment_threshold
        self.segments = segments
        self.max_connections = max_connections
        self.hf_token = hf_token
        self.disk_check_every_bytes = disk_check_every_bytes
        self.rate_limit_bps = rate_limit_bps
        self.disk_margin = disk_margin
        self.archive_base = archive_base.rstrip("/")
        self._since_check = 0
        self._rl_start: float | None = None
        self._rl_bytes = 0

    # ---- state ----
    def _opdir(self, op_id: str) -> Path:
        return self.root / ".downloads" / op_id

    def _paths(self, op_id: str, f: DlFile) -> tuple[Path, Path]:
        d = self._opdir(op_id)
        name = f"{f.sha256}.zip.part" if f.asset else f"{f.sha256}.part"
        return d / name, d / f"{name}.json"

    def _ready(self, op_id: str, f: DlFile) -> Path:
        """The model file itself, before it moves into the cache: what was fetched, or what came out of the zip."""
        return self._opdir(op_id) / f"{f.sha256}.part"

    def _blob(self, f: DlFile) -> Path:
        return _cache_dir(self.root, f.repo) / "blobs" / f.sha256

    def _snapshot(self, f: DlFile) -> Path:
        return _cache_dir(self.root, f.repo) / "snapshots" / f.revision / f.path

    def installed_state(self, files: list[DlFile]) -> str:
        ok = bool(files) and all(
            verify_model_file(self._blob(f), f.size, f.sha256) and self._snapshot_matches(f) for f in files
        )
        return "installed" if ok else "not_installed"

    def _snapshot_matches(self, f: DlFile, token: CancelToken | None = None) -> bool:
        """The blob was verified already. Only detached copies require a second digest."""
        snap, blob = self._snapshot(f), self._blob(f)
        try:
            if snap.is_symlink():
                return Path(os.path.abspath(snap.parent / os.readlink(snap))) == blob.absolute()
            if snap.samefile(blob):
                return True
        except OSError:
            return False
        return verify_model_file(snap, f.size, f.sha256, token)

    @staticmethod
    def _load_meta(p: Path) -> dict[str, Any]:
        if p.exists():
            try:
                return dict(json.loads(p.read_text(encoding="utf-8")))
            except ValueError:
                return {}
        return {}

    @staticmethod
    def _save_meta(p: Path, meta: dict[str, Any]) -> None:
        tmp = p.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(meta), encoding="utf-8")
        os.replace(tmp, p)

    # ---- public ----
    async def download(self, op_id: str, files: list[DlFile], token: CancelToken) -> Result:
        res = Result(status="done")
        try:
            todo = [f for f in files if not verify_model_file(self._blob(f), f.size, f.sha256, token)]
        except _Stop:
            return self._stopped(op_id, token)
        metas = {f: self._load_meta(self._paths(op_id, f)[1]) for f in todo}
        remaining = sum(f.fetch_size - int(metas[f].get("written", 0)) for f in todo)
        total = sum(f.fetch_size for f in files)
        done = total - remaining
        # precheck (06 §2.5): before any request
        free = self.disk_free(str(self.root if self.root.exists() else self.root.parent))
        available = model_disk_budget(free, self.reserve_floor)
        required = int(remaining * 1.05) + sum(f.size for f in todo if f.asset)  # the zip and what comes out of it
        if required > available:
            raise DownloadError(
                "DISK_INSUFFICIENT_MODELS",
                True,
                required_bytes=required,
                free_bytes=available,
                path=str(self.root),
            )
        self._opdir(op_id).mkdir(parents=True, exist_ok=True)
        prog: dict[str, Any] = {"op_id": op_id, "total_bytes": total, "done_bytes": done, "file": None}
        self._emit(prog)
        sem = asyncio.Semaphore(self.max_connections)
        rng = random.Random(op_id)  # noqa: S311 - backoff jitter, not cryptography
        try:
            for f in sorted(todo, key=lambda x: (x.size, x.path)):  # small files first (06 §2.4)
                prog["file"] = f.path
                for attempt in (0, 1):
                    await self._fetch(op_id, f, token, sem, rng, prog, res)
                    part, meta = self._paths(op_id, f)
                    if f.asset and not self._unpack(part, self._ready(op_id, f), f, token):
                        ok = False
                    else:
                        ok = verify_model_file(self._ready(op_id, f), f.size, f.sha256, token)
                    if ok:
                        break
                    prog["done_bytes"] -= f.fetch_size
                    for p in (part, meta, self._ready(op_id, f)):
                        p.unlink(missing_ok=True)
                    if attempt == 1:
                        raise DownloadError("DL_CHECKSUM_MISMATCH", True, path=f.path, expected=f.sha256)
                self._to_blob(op_id, f)
            for f in files:
                if not self._snapshot_matches(f, token):
                    self._link(f, token)
                res.installed.append(
                    {"path": f.path, "sha256": f.sha256, "size": f.size, "repo": f.repo, "revision": f.revision}
                )
        except _AutoPause as p:  # 06 §2.5: paused_auto; resumes when space is back (DL-011)
            res.status, res.waiting_reason = "paused", p.reason
            return res
        except _Stop:
            return self._stopped(op_id, token)
        except DownloadError as e:
            res.status, res.error_code, res.permanent = "failed", e.code, e.permanent
            return res
        shutil.rmtree(self._opdir(op_id), ignore_errors=True)
        return res

    # ---- internals ----
    async def _throttle(self, n: int) -> None:
        if not self.rate_limit_bps:
            return
        now = self.clock.monotonic()
        if self._rl_start is None:
            self._rl_start = now
        self._rl_bytes += n
        ahead = self._rl_bytes / self.rate_limit_bps - (now - self._rl_start)
        if ahead > 0:
            await self.clock.sleep(ahead)

    def _check_disk(self, n: int, prog: dict[str, Any]) -> None:
        self._since_check += n
        if self._since_check < self.disk_check_every_bytes:
            return
        self._since_check = 0
        remaining = prog["total_bytes"] - prog["done_bytes"]
        free = self.disk_free(str(self.root))
        if free < remaining + min(self.disk_margin, max(remaining, 1)):
            raise _AutoPause("DISK_INSUFFICIENT_MODELS")

    async def resolve(self, repo: str, revision: str, paths: list[str], allow_unverified: bool = False) -> list[DlFile]:
        """Sizes and hashes for files that have none (user YAML without sha256). Official metadata first; a
        mirror's metadata needs the user's explicit confirmation (DL_UNVERIFIED_SOURCE, 06 §2.6)."""
        for i, src in enumerate(self.sources):
            try:
                async with httpx.AsyncClient(timeout=10.0) as c:
                    r = await c.get(f"{src.rstrip('/')}/api/models/{repo}/revision/{revision}", headers=self._headers())
            except httpx.TransportError:
                continue
            if r.status_code != 200:
                continue
            sib = {x["rfilename"]: x for x in r.json().get("siblings", [])}
            if i > 0 and not allow_unverified:
                raise DownloadError("DL_UNVERIFIED_SOURCE", False, source=src)
            return [
                DlFile(repo, revision, p, int(sib[p]["size"]), str((sib[p].get("lfs") or {}).get("sha256")))
                for p in paths
                if p in sib
            ]
        raise DownloadError("NET_UNREACHABLE", False, host=self.sources[0] if self.sources else "")

    async def _backoff(self, delay: float, prog: dict[str, Any], token: CancelToken) -> None:
        """Retry backoff (06 §2.9) shown as ``waiting: NET_UNREACHABLE`` with a heartbeat every second, so the
        Operation explains itself and a pause/cancel arriving on the control channel still ends it within 2 s."""

        async def heartbeat() -> None:
            while not token.requested:
                self._emit({**prog, "waiting_reason": "NET_UNREACHABLE", "retry_in_s": round(delay)})
                await asyncio.sleep(1.0)

        hb = asyncio.create_task(heartbeat())
        sl = asyncio.create_task(self.clock.sleep(delay))
        await asyncio.wait({hb, sl}, return_when=asyncio.FIRST_COMPLETED)
        hb.cancel()
        sl.cancel()
        if token.requested:
            raise _Stop()

    def _emit(self, prog: dict[str, Any]) -> None:
        if self.on_progress:
            self.on_progress(dict(prog))

    def _stopped(self, op_id: str, token: CancelToken) -> Result:
        if token.mode == "cancel" and not token.keep_part:
            shutil.rmtree(self._opdir(op_id), ignore_errors=True)
        return Result(status="paused" if token.mode == "pause" else "cancelled")

    def _to_blob(self, op_id: str, f: DlFile) -> None:
        part, meta = self._paths(op_id, f)
        blob = self._blob(f)
        blob.parent.mkdir(parents=True, exist_ok=True)
        os.replace(self._ready(op_id, f), blob)  # atomic on the same filesystem
        meta.unlink(missing_ok=True)
        part.unlink(missing_ok=True)  # the zip and everything else in it

    @staticmethod
    def _unpack(archive: Path, out: Path, f: DlFile, token: CancelToken) -> bool:
        """Write the one pinned member to ``out``, a path of ours. False for anything else: not a zip, no such member
        or two, another size than pinned (never more than that is written), damaged data."""
        try:
            with zipfile.ZipFile(archive) as z:
                found = [i for i in z.infolist() if i.filename == f.member]
                if len(found) != 1 or found[0].file_size != f.size or found[0].flag_bits & 1:
                    return False
                if found[0].compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                    return False  # the others unpack a whole block whatever is asked for: no bound on memory
                written = 0
                with z.open(found[0]) as src, out.open("wb") as dst:
                    while chunk := src.read(min(CHUNK, f.size - written + 1)):
                        if token.requested:
                            raise _Stop()
                        written += len(chunk)
                        if written > f.size:
                            return False
                        dst.write(chunk)
                return written == f.size
        except (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError, ValueError):
            return False

    def _link(self, f: DlFile, token: CancelToken) -> None:
        snap, blob = self._snapshot(f), self._blob(f)
        crash_point("download_finalize")  # chaos: die between blob and snapshot (DL-017)
        snap.parent.mkdir(parents=True, exist_ok=True)
        tmp = snap.with_name(snap.name + ".tmp-link")
        tmp.unlink(missing_ok=True)
        try:
            try:
                os.symlink(os.path.relpath(blob, snap.parent), tmp)
            except OSError:  # Windows without symlink privilege (DL-018): hardlink, else copy
                try:
                    os.link(blob, tmp)
                except OSError:
                    shutil.copyfile(blob, tmp)
                    if not verify_model_file(tmp, f.size, f.sha256, token):
                        raise DownloadError("DL_CHECKSUM_MISMATCH", True, path=f.path) from None
            os.replace(tmp, snap)
        finally:
            tmp.unlink(missing_ok=True)

    def _url(self, f: DlFile) -> str:
        if f.asset:
            return f"{self.archive_base}/{f.asset}"
        return f"{self.sources[self.src].rstrip('/')}/{f.repo}/resolve/{f.revision}/{f.path}"

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.hf_token}"} if self.hf_token else {}

    async def _fetch(
        self,
        op_id: str,
        f: DlFile,
        token: CancelToken,
        sem: asyncio.Semaphore,
        rng: random.Random,
        prog: dict[str, Any],
        res: Result,
    ) -> None:
        part, meta_p = self._paths(op_id, f)
        meta = self._load_meta(meta_p)
        if not part.exists():
            meta = {}
        if not meta:
            nseg = self.segments if f.fetch_size >= self.segment_threshold and self.segments > 1 else 1
            step = -(-f.fetch_size // nseg)
            meta = {
                "size": f.fetch_size,
                "etag": None,
                "written": 0,
                "segments": [
                    {"start": s, "end": min(f.fetch_size, s + step) - 1, "written": 0}
                    for s in range(0, f.fetch_size, step)
                ],
            }
            with part.open("wb") as fh:
                fh.truncate(f.fetch_size)
        self._save_meta(meta_p, meta)
        fd = os.open(part, os.O_RDWR | getattr(os, "O_BINARY", 0))  # Windows defaults to text mode
        lock = asyncio.Lock()
        try:
            while True:
                try:
                    await asyncio.gather(
                        *(
                            self._segment(f, seg, meta, meta_p, fd, token, sem, rng, prog, res, lock)
                            for seg in meta["segments"]
                            if seg["written"] < seg["end"] - seg["start"] + 1
                        )
                    )
                    return
                except _RemoteChanged:
                    res.warnings.append("DL_REMOTE_CHANGED") if "DL_REMOTE_CHANGED" not in res.warnings else None
                    prog["done_bytes"] -= meta["written"]
                    meta["written"] = 0
                    meta["etag"] = None
                    meta["segments"] = [{"start": 0, "end": f.fetch_size - 1, "written": 0}]
                    self._save_meta(meta_p, meta)
        except asyncio.CancelledError:  # stopped while the server was silent: go on from here later
            self._save_meta(meta_p, meta)
            raise
        finally:
            os.close(fd)

    async def _segment(
        self,
        f: DlFile,
        seg: dict[str, Any],
        meta: dict[str, Any],
        meta_p: Path,
        fd: int,
        token: CancelToken,
        sem: asyncio.Semaphore,
        rng: random.Random,
        prog: dict[str, Any],
        res: Result,
        lock: asyncio.Lock,
    ) -> None:
        tries = 0
        consecutive = 0
        while True:
            if token.requested:
                raise _Stop()
            start = seg["start"] + seg["written"]
            headers = {} if f.asset else self._headers()  # the token is for Hugging Face only
            last = f.fetch_size - 1
            ranged = start > 0 or seg["end"] < last
            if ranged:
                headers["Range"] = f"bytes={start}-{seg['end']}" if seg["end"] < last else f"bytes={start}-"
                if meta.get("etag"):
                    headers["If-Range"] = meta["etag"]
            try:
                async with (
                    sem,
                    httpx.AsyncClient(follow_redirects=True, timeout=httpx.Timeout(30.0)) as client,
                    client.stream("GET", self._url(f), headers=headers) as r,
                ):
                    if r.status_code in PERMANENT:
                        code = "DL_NOT_FOUND" if f.asset else PERMANENT[r.status_code]  # GitHub knows no gated repos
                        raise DownloadError(code, True, path=f.path)
                    if r.status_code == 429:
                        wait = float(r.headers.get("Retry-After") or 5)
                        if "DL_RATE_LIMITED" not in res.warnings:
                            res.warnings.append("DL_RATE_LIMITED")
                            self.segments = max(1, self.segments // 2)
                        await self.clock.sleep(wait)
                        continue
                    if r.status_code >= 500:
                        raise httpx.HTTPStatusError("server error", request=r.request, response=r)
                    if ranged and r.status_code == 200 and headers.get("If-Range"):
                        raise _RemoteChanged()
                    etag = r.headers.get("ETag")
                    if etag and not meta.get("etag"):
                        meta["etag"] = etag
                    unsaved = whole = 0
                    async for chunk in r.aiter_bytes(PIECE):
                        off = seg["start"] + seg["written"]
                        _write_at(fd, chunk, off)
                        async with lock:
                            seg["written"] += len(chunk)
                            meta["written"] += len(chunk)
                            prog["done_bytes"] += len(chunk)
                            unsaved += len(chunk)
                            # resume state at most every 8 MB: a lagging offset only re-fetches bytes (sha checked)
                            if unsaved >= META_EVERY or seg["written"] >= seg["end"] - seg["start"] + 1:
                                self._save_meta(meta_p, meta)
                                unsaved = 0
                        self._emit(prog)
                        whole += len(chunk)
                        if whole >= CHUNK or seg["written"] >= seg["end"] - seg["start"] + 1:
                            whole = 0
                            crash_point("download_chunk")  # chaos: kill -9 mid-file (DL-014)
                        consecutive = 0
                        if token.requested:
                            async with lock:
                                self._save_meta(meta_p, meta)  # exact offset for the resume (DL-003)
                            raise _Stop()
                        await self._throttle(len(chunk))
                        self._check_disk(len(chunk), prog)
                if seg["written"] >= seg["end"] - seg["start"] + 1:
                    return
                raise httpx.RemoteProtocolError("short body")
            except (httpx.TransportError, httpx.HTTPStatusError) as e:
                tries += 1
                consecutive += 1
                if consecutive >= SWITCH_AFTER and self.src + 1 < len(self.sources) and not f.asset:
                    self.src += 1
                    consecutive = 0
                    if "DL_SOURCE_SWITCHED" not in res.warnings:
                        res.warnings.append("DL_SOURCE_SWITCHED")
                    continue
                if tries > MAX_TRIES:
                    code = "DL_MIRROR_FAILED" if len(self.sources) > 1 and not f.asset else "NET_UNREACHABLE"
                    raise DownloadError(code, True, path=f.path, error=str(e)) from None
                base = BACKOFF_S[min(tries - 1, len(BACKOFF_S) - 1)]
                await self._backoff(base * rng.uniform(0.8, 1.2), prog, token)


class DownloadQueue:
    """One download at a time per worker (06 §2.4); ``prioritize`` pauses the current one and keeps its
    breakpoint."""

    def __init__(self, d: Downloader) -> None:
        self.d = d
        self.queue: list[tuple[str, list[DlFile]]] = []
        self.log: list[tuple[str, str]] = []
        self.progress: dict[str, int] = {}
        self.current: tuple[str, CancelToken] | None = None
        self.results: dict[str, Result] = {}
        user_cb = d.on_progress

        def cb(ev: dict[str, Any]) -> None:
            self.progress[ev["op_id"]] = ev["done_bytes"]
            if user_cb:
                user_cb(ev)

        d.on_progress = cb

    def enqueue(self, op_id: str, files: list[DlFile]) -> None:
        self.queue.append((op_id, files))

    def prioritize(self, op_id: str) -> None:
        item = next((q for q in self.queue if q[0] == op_id), None)
        if item is None:
            return
        self.queue.remove(item)
        self.queue.insert(0, item)
        if self.current is not None and self.current[0] != op_id:
            self.current[1].pause()

    async def run(self) -> None:
        while self.queue:
            op_id, files = self.queue.pop(0)
            tok = CancelToken()
            self.current = (op_id, tok)
            self.log.append(("start", op_id))
            res = await self.d.download(op_id, files, tok)
            self.current = None
            self.results[op_id] = res
            self.log.append((res.status, op_id))
            if res.status == "paused":
                self.queue.insert(1 if self.queue else 0, (op_id, files))
