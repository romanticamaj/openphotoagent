"""Scanner: walk + hash + metadata (docs/02 §4.1, §10.5; 09a §4).

Only the worker reads files (invariant 1); every path goes through SafePath. Unchanged files are answered
from a local cache keyed by (abs path, size, mtime_ns, file id) so a rescan reads 0 bytes (SCAN-004).
"""

from __future__ import annotations

import base64
import errno
import json
import os
import re
import sqlite3
import stat as stat_mod
import unicodedata
from collections import deque
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime, timedelta, timezone, tzinfo
from functools import lru_cache
from pathlib import Path
from typing import Any

import blake3
from opagent_core.path_template import DateSource
from opagent_core.system_trash import in_system_trash
from opagent_core.video import FORMATS, OTHER_VIDEO
from opagent_fs.safepath import Sandbox
from PIL import Image

from .imaging import (
    RawPreviewMissing,
    dhash,
    exif_summary,
    open_image,
    oriented,
    phash,
    thumbhash_encode,
    write_thumbnails,
)

__all__ = ["Image", "dhash", "phash", "thumbhash_encode"]

EXIF_IFD = 0x8769
GPS_IFD = 0x8825
DATETIME_ORIGINAL = 0x9003
OFFSET_TIME_ORIGINAL = 0x9011
CHUNK = 1 << 20
CACHE_BATCH = 256  # files per cache commit: a WAL commit is an fsync, and a crash re-hashes at most this many
ALWAYS_EXCLUDE = [
    "**/.DS_Store",
    "**/Thumbs.db",
    "**/desktop.ini",
    "**/.opagent-trash/**",
    "**/.opagent-tmp-*",
    "**/@eaDir/**",
    ".DS_Store",
    "Thumbs.db",
    "desktop.ini",
]
VIDEO_EXT = set(FORMATS)
PACKAGE_DIR_SUFFIXES = {".photoslibrary": "photos_library_package"}
# Windows cloud-file placeholders (OneDrive): RECALL_ON_DATA_ACCESS | RECALL_ON_OPEN | OFFLINE
PLACEHOLDER_ATTRS = 0x400000 | 0x40000 | 0x1000


@dataclass(frozen=True)
class PhotoMeta:
    taken_at: datetime | None
    date_source: DateSource | None


@dataclass
class ScanEntry:
    rel: str
    size: int
    mtime: datetime
    content_hash: str
    taken_at: datetime | None
    date_source: DateSource | None
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass
class Skipped:
    rel: str
    reason: str
    fix: str | None = None


def _is_placeholder(st: os.stat_result, path: str) -> bool:
    return bool(getattr(st, "st_file_attributes", 0) & PLACEHOLDER_ATTRS)


@dataclass
class ScanResult:
    entries: list[ScanEntry]
    skipped: list[Skipped]
    bytes_read: int = 0
    skipped_before_cursor: int = 0


def _expand_braces(pat: str) -> list[str]:
    m = re.search(r"\{([^{}]*)\}", pat)
    if not m:
        return [pat]
    return [x for alt in m.group(1).split(",") for x in _expand_braces(pat[: m.start()] + alt + pat[m.end() :])]


@lru_cache(maxsize=512)
def _glob_re(pat: str) -> re.Pattern[str]:
    out = []
    i = 0
    while i < len(pat):
        if pat.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pat.startswith("**", i):
            out.append(".*")
            i += 2
        elif pat[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pat[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pat[i]))
            i += 1
    return re.compile("^" + "".join(out) + "$", re.IGNORECASE)


def _matches(rel: str, patterns: list[str]) -> bool:
    return any(_glob_re(x).match(rel) for p in patterns for x in _expand_braces(p))


def list_files(sb: Sandbox, alias: str, sub: str, include: list[str], exclude: list[str]) -> list[str]:
    """Relative paths (to the root) of regular files under ``sub`` matching include and not exclude."""
    files, _ = _walk(sb, alias, sub, include, exclude, [])
    return [r for r, _st in files]


def _walk(
    sb: Sandbox,
    alias: str,
    sub: str,
    include: list[str],
    exclude: list[str],
    exclude_subtrees: list[str],
    *,
    videos_only: bool = False,
    visit_limit: int | None = None,
) -> tuple[list[tuple[str, os.stat_result]], list[Skipped]]:
    base = sb.resolve(alias, sub)
    root_real = sb.resolve(alias, "").real
    files: list[tuple[str, os.stat_result]] = []
    skipped: list[Skipped] = []
    excl = ALWAYS_EXCLUDE + list(exclude)
    stack = [base.real]
    visited = 0
    while stack:
        d = stack.pop()
        try:
            with os.scandir(d) as it:
                ents = sorted(it, key=lambda e: e.name)
        except PermissionError as err:
            # macOS TCC denies with EPERM: point at the doctor's folder-access fix (SCAN-015)
            fix = "fs.roots" if err.errno == errno.EPERM else None
            skipped.append(Skipped(Path(d).relative_to(root_real).as_posix(), "FS_PERMISSION_DENIED", fix))
            continue
        for e in reversed(ents):
            if visit_limit is not None:
                if visited >= visit_limit:
                    return files, [*skipped, Skipped("", "truncated")]
                visited += 1
            rel = unicodedata.normalize("NFC", Path(e.path).relative_to(root_real).as_posix())
            if e.is_symlink() or e.is_junction():  # a junction is not a symlink to DirEntry, and needs no privilege
                skipped.append(Skipped(rel, "symlink"))
                continue
            if e.is_dir(follow_symlinks=False):
                if in_system_trash(e.name) or _matches(rel + "/x", excl):
                    continue
                if any(rel == t or rel.startswith(t.rstrip("/") + "/") for t in exclude_subtrees):
                    continue  # output target inside the source (SCAN-024)
                reason = next((r for suf, r in PACKAGE_DIR_SUFFIXES.items() if e.name.lower().endswith(suf)), None)
                if reason:
                    skipped.append(Skipped(rel, reason))
                    continue
                stack.append(Path(e.path))
                continue
            is_video = Path(rel).suffix.lower() in VIDEO_EXT
            other = videos_only and Path(rel).suffix.lower() in OTHER_VIDEO
            if videos_only and not is_video and not other:
                continue
            if _matches(rel, excl) or not _matches(rel, include):
                continue
            if other:
                skipped.append(Skipped(rel, "video_format"))
                continue
            st = e.stat(follow_symlinks=False)
            if _is_placeholder(st, e.path):
                skipped.append(Skipped(rel, "cloud_placeholder"))  # never open: would trigger a download (SCAN-016)
                continue
            if is_video and not videos_only:
                skipped.append(Skipped(rel, "video_unsupported_v0_1"))
                continue
            files.append((rel, st))
    files.sort(key=lambda x: x[0])
    skipped.sort(key=lambda s: s.rel)
    return files, skipped


def content_hash(path: Path) -> str:
    h = blake3.blake3()
    with path.open("rb") as fh:
        while chunk := fh.read(CHUNK):
            h.update(chunk)
    return h.hexdigest()


def _parse_offset(s: str) -> timezone | None:
    m = re.fullmatch(r"([+-])(\d{2}):(\d{2})", s.strip())
    if not m:
        return None
    sign = 1 if m.group(1) == "+" else -1
    return timezone(sign * timedelta(hours=int(m.group(2)), minutes=int(m.group(3))))


def _gps_deg(v: Any, ref: Any) -> float | None:
    try:
        d, m, s = (float(x) for x in v)
    except (TypeError, ValueError):
        return None
    deg = d + m / 60 + s / 3600
    return -deg if str(ref).upper() in ("S", "W") else deg


def _gps_tz(gps: dict[int, Any]) -> tzinfo | None:
    lat, lon = _gps_deg(gps.get(2), gps.get(1)), _gps_deg(gps.get(4), gps.get(3))
    if lat is None or lon is None:
        return None
    try:
        from zoneinfo import ZoneInfo

        import tzfpy

        name = tzfpy.get_tz(lon, lat)
        return ZoneInfo(name) if name else None
    except Exception:
        return None


def exif_of(path: Path) -> Any:
    with open_image(path) as im:
        return im.getexif()


def read_meta(path: Path, mtime: datetime, tz: tzinfo) -> PhotoMeta:
    """Capture date priority (SCAN-012): EXIF offset > GPS time zone > workspace tz; garbage -> mtime (SCAN-014)."""
    try:
        ex = exif_of(path)
        ifd = ex.get_ifd(EXIF_IFD)
        raw_dt, offset, gps = ifd.get(DATETIME_ORIGINAL), ifd.get(OFFSET_TIME_ORIGINAL), ex.get_ifd(GPS_IFD)
    except Exception:
        raw_dt = offset = gps = None
    naive = None
    if isinstance(raw_dt, str):
        try:
            naive = datetime.strptime(raw_dt.strip(), "%Y:%m:%d %H:%M:%S")  # noqa: DTZ007 - tz attached below
        except ValueError:
            naive = None
    if naive is None:
        return PhotoMeta(mtime, "mtime")
    off = _parse_offset(offset) if isinstance(offset, str) else None
    if off is not None:
        return PhotoMeta(naive.replace(tzinfo=off), "exif_offset")
    gtz = _gps_tz(dict(gps)) if gps else None
    if gtz is not None:
        aware = naive.replace(tzinfo=gtz)
        return PhotoMeta(aware.replace(tzinfo=timezone(aware.utcoffset() or timedelta(0))), "exif_gps_tz")
    return PhotoMeta(naive.replace(tzinfo=tz), "exif_local_assumed")


class HashCache:
    """Worker-local cache (abs path, size, mtime_ns, file id) -> scan entry (02 §4.1 stage 2).

    Only an optimisation, so ``put`` commits every ``CACHE_BATCH`` files, not every file (SCAN-027): a crash loses at
    most one batch, and those files are simply hashed again. The scan's own resume cursor does not depend on it."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(self.path, check_same_thread=False)
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("CREATE TABLE IF NOT EXISTS entry(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
        self._uncommitted = 0

    @staticmethod
    def key(abs_path: Path, st: os.stat_result) -> str:
        return f"{abs_path}|{st.st_size}|{st.st_mtime_ns}|{st.st_ino}"

    def get(self, k: str) -> dict[str, Any] | None:
        r = self._db.execute("SELECT v FROM entry WHERE k=?", (k,)).fetchone()
        return json.loads(r[0]) if r else None

    def put(self, k: str, v: dict[str, Any]) -> None:
        self._db.execute("INSERT OR REPLACE INTO entry(k, v) VALUES (?, ?)", (k, json.dumps(v)))
        self._uncommitted += 1
        if self._uncommitted >= CACHE_BATCH:
            self.flush()

    def flush(self) -> None:
        self._db.commit()
        self._uncommitted = 0

    def close(self) -> None:
        self._db.close()  # uncommitted rows are only lost work, and a scan has flushed by the time this runs


def _entry_to_json(e: ScanEntry) -> dict[str, Any]:
    d = asdict(e)
    d["mtime"] = e.mtime.isoformat()
    d["taken_at"] = e.taken_at.isoformat() if e.taken_at else None
    return d


def _entry_from_json(d: dict[str, Any]) -> ScanEntry:
    return ScanEntry(
        rel=d["rel"],
        size=d["size"],
        mtime=datetime.fromisoformat(d["mtime"]),
        content_hash=d["content_hash"],
        taken_at=datetime.fromisoformat(d["taken_at"]) if d["taken_at"] else None,
        date_source=d["date_source"],
        extra=d.get("extra") or {},
    )


def scan(
    sb: Sandbox,
    alias: str,
    sub: str,
    include: list[str],
    exclude: list[str],
    tz: tzinfo,
    cache: HashCache | None = None,
    exclude_subtrees: list[str] | None = None,
    thumbs_dir: Path | None = None,
    reporter: Any = None,
    previous_total: int | None = None,
    after: str | None = None,
    sink: Callable[[list[ScanEntry]], None] | None = None,
    page_size: int = 100,
    threads: int = 1,
) -> ScanResult:
    """enumerate (indeterminate unless a previous total is known) -> hash/exif/thumbnails (determinate).
    ``after``: resume cursor — files sorting at or before it were already reported (SCAN-019).
    ``sink``: takes pages of entries as they are ready, in file order, so photos appear during a long scan (IMP-006);
    they are then not kept in the result. ``threads``: decoding is most of a scan and releases the GIL (IMP-007)."""
    if reporter is not None:
        reporter.start("scan", previous_total)
        reporter.phase("enumerate")
    files, skipped = _walk(sb, alias, sub, include, exclude, exclude_subtrees or [])
    before = 0
    if after is not None:
        before = sum(1 for r, _ in files if r <= after)
        files = [(r, s) for r, s in files if r > after]
    if reporter is not None:
        reporter.progress(len(files), None)
        reporter.phase("hash")
    entries: list[ScanEntry] = []
    page: list[ScanEntry] = []
    bytes_read = 0
    total = len(files)

    def emit(e: ScanEntry) -> None:
        if sink is None:
            entries.append(e)
            return
        page.append(e)
        if len(page) >= page_size:
            sink(page[:])
            page.clear()

    def looked_up() -> Iterator[tuple[str, os.stat_result, str, Any, Any]]:
        """In file order: the cached entry, or what is needed to decode the file."""
        for rel, st in files:
            sp = sb.resolve(alias, rel)
            k = HashCache.key(sp.real, st)
            yield rel, st, k, cache.get(k) if cache is not None else None, sp

    def decoded() -> Iterator[tuple[str, os.stat_result, str, Any, Any]]:
        if threads <= 1:
            for rel, st, k, cached, sp in looked_up():
                yield rel, st, k, cached, None if cached is not None else _scan_one(sp.real, sp.rel, st, tz, thumbs_dir)
            return
        with ThreadPoolExecutor(threads) as pool:
            window: deque[tuple[str, os.stat_result, str, Any, Any]] = deque()
            for rel, st, k, cached, sp in looked_up():
                fut = None if cached is not None else pool.submit(_scan_one, sp.real, sp.rel, st, tz, thumbs_dir)
                window.append((rel, st, k, cached, fut))
                if len(window) >= threads * 2:
                    r, s, kk, c, f = window.popleft()
                    yield r, s, kk, c, f.result() if f is not None else None
            while window:
                r, s, kk, c, f = window.popleft()
                yield r, s, kk, c, f.result() if f is not None else None

    try:
        for n, (rel, st, k, cached, got) in enumerate(decoded(), start=1):
            if cached is not None:
                emit(replace(_entry_from_json(cached), rel=rel))  # the file may be known from another folder (SCAN-029)
            else:
                e, reason = got
                if e is None:
                    skipped.append(Skipped(rel, reason or "DECODE_FAILED"))
                else:
                    bytes_read += st.st_size
                    if cache is not None:
                        cache.put(k, _entry_to_json(e))
                    emit(e)
            if reporter is not None:
                reporter.progress(n, total)
        if sink is not None and page:
            sink(page[:])
            page.clear()
    finally:  # also when a source goes offline mid-scan: what was hashed stays hashed
        if cache is not None:
            cache.flush()
    skipped.sort(key=lambda s: s.rel)
    if reporter is not None:
        reporter.finish("succeeded")
    return ScanResult(entries, skipped, bytes_read, before)


def _scan_one(
    path: Path, rel: str, st: os.stat_result, tz: tzinfo, thumbs_dir: Path | None
) -> tuple[ScanEntry | None, str | None]:
    if st.st_size == 0 or not stat_mod.S_ISREG(st.st_mode):
        return None, "DECODE_FAILED"
    try:
        with open_image(path) as raw_im:
            raw_im.load()
            im = oriented(raw_im)
            mtime = datetime.fromtimestamp(st.st_mtime, tz=tz)
            h = content_hash(path)
            meta = read_meta(path, mtime, tz)
            extra: dict[str, Any] = {
                "width": im.width,
                "height": im.height,
                "thumbhash": base64.b64encode(thumbhash_encode(im)).decode(),
                "phash": phash(im),
                "dhash": dhash(im),
                "exif": exif_summary(raw_im),
            }
            if thumbs_dir is not None:
                extra["thumbs"] = write_thumbnails(im, Path(thumbs_dir), h)
    except RawPreviewMissing:
        return None, "DECODE_RAW_MISSING"
    except Exception:
        return None, "DECODE_FAILED"
    return ScanEntry(
        rel=rel,
        size=st.st_size,
        mtime=mtime,
        content_hash=h,
        taken_at=meta.taken_at,
        date_source=meta.date_source,
        extra=extra,
    ), None
