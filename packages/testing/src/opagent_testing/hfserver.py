"""Recorded Hugging Face download server (docs/09 §3.5). Serves seeded, deterministic bytes — never real weights.

``/api/models/{repo}`` (siblings + LFS sha256), ``/{repo}/resolve/{rev}/{path}`` → 302 → ``/cdn/{sha}`` with
``Range`` / ``If-Range`` / ``ETag``. Scenarios (09a DL-*): ``ok``, ``drop-at-50%``, ``bad-sha``, ``bad-sha-once``,
``etag-changed``, ``429-retry-after-5``, ``401``, ``403-gated``, ``404``, ``5xx-x3``.
``rate_bps`` throttles each CDN connection, ``total_bps`` all of them together (a host with a fixed uplink). Every
request is logged with open/close times so tests can assert "socket closed within 2 s" and "no GET happened".
"""

from __future__ import annotations

import functools
import hashlib
import io
import json
import random
import socket
import threading
import time
import zipfile
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler
from typing import Any

from .quiet_http import QuietHTTPServer

_CHUNK = 64 * 1024 * 1024
_CATCH_UP_S = 0.25  # a sleep that ended late is made up for, up to this much


@functools.lru_cache(maxsize=16)
def _content(path: str, seed: int, size: int) -> bytes:
    rng = random.Random(f"{path}:{seed}")  # noqa: S311 - seeded test bytes
    if size <= _CHUNK:  # unchanged bytes for every existing (pinned) fixture
        return rng.randbytes(size)
    # randbytes(n) overflows a C int above ~256 MB (DL-019 serves 1 GB): build it in chunks
    return b"".join(rng.randbytes(min(_CHUNK, size - o)) for o in range(0, size, _CHUNK))


@functools.lru_cache(maxsize=64)
def _sha(path: str, seed: int, size: int) -> str:
    return hashlib.sha256(_content(path, seed, size)).hexdigest()


@dataclass
class HfFile:
    path: str
    size: int
    seed: int = 0

    def content(self) -> bytes:
        return _content(self.path, self.seed, self.size)

    @property
    def sha256(self) -> str:
        return _sha(self.path, self.seed, self.size)


@dataclass
class HfZip(HfFile):
    members: tuple[HfFile, ...] = ()

    @functools.cached_property
    def _bytes(self) -> bytes:
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            for m in self.members:
                z.writestr(zipfile.ZipInfo(m.path), m.content())  # no clock in it: the same bytes every time
        return buf.getvalue()

    def content(self) -> bytes:
        return self._bytes

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self._bytes).hexdigest()


@dataclass
class HfServer:
    repo: str
    files: list[HfFile]
    scenario: str = "ok"
    more: dict[str, list[HfFile]] = field(default_factory=dict)  # additional repos served by the same host
    releases: dict[str, HfFile] = field(default_factory=dict)  # GitHub release assets by path
    rate_bps: float | None = None
    total_bps: float | None = None
    requests: list[dict[str, Any]] = field(default_factory=list)
    _httpd: QuietHTTPServer | None = None
    _count: dict[str, int] = field(default_factory=dict)
    _active: int = 0
    max_active: int = 0
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _free_at: float = 0.0  # when the shared uplink has sent everything handed to it

    @property
    def url(self) -> str:
        assert self._httpd is not None
        return f"http://127.0.0.1:{self._httpd.server_address[1]}"

    def bytes_served(self, path_prefix: str = "/cdn/") -> int:
        return sum(int(r.get("sent", 0)) for r in self.requests if str(r["path"]).startswith(path_prefix))

    def release(self, asset: str, *members: HfFile) -> HfZip:
        """Serve ``{owner}/{repo}/releases/download/{tag}/{name}.zip`` (ADR-0085), made of ``members``."""
        self.releases[asset] = z = HfZip(asset, 0, members=members)
        z.size = len(z.content())
        return z

    def repos(self) -> dict[str, list[HfFile]]:
        return {self.repo: self.files, **self.more}

    def gets(self) -> list[dict[str, Any]]:
        return [r for r in self.requests if r["method"] == "GET"]

    def _bump(self, key: str) -> int:
        with self._lock:
            self._count[key] = self._count.get(key, 0) + 1
            return self._count[key]

    def _uplink(self, n: int) -> float:
        """Seconds until ``n`` more bytes have gone through the uplink that every connection shares."""
        if not self.total_bps:
            return 0.0
        with self._lock:
            now = time.monotonic()
            if now - self._free_at > _CATCH_UP_S:  # it was idle; a shorter gap is only a sleep that ended late
                self._free_at = now
            self._free_at += n / self.total_bps
            return self._free_at - now

    def start(self) -> HfServer:
        srv = self

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a: object) -> None:
                pass

            def _json(self, code: int, obj: Any, headers: dict[str, str] | None = None) -> None:
                body = json.dumps(obj).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self) -> None:
                rec: dict[str, Any] = {
                    "method": "GET",
                    "path": self.path,
                    "range": self.headers.get("Range"),
                    "if_range": self.headers.get("If-Range"),
                    "opened": time.monotonic(),
                    "sent": 0,
                }
                with srv._lock:
                    srv.requests.append(rec)
                    srv._active += 1
                    srv.max_active = max(srv.max_active, srv._active)
                try:
                    self._route(rec)
                except (TimeoutError, BrokenPipeError, ConnectionResetError):
                    rec["aborted"] = True
                finally:
                    rec["closed"] = time.monotonic()
                    with srv._lock:
                        srv._active -= 1

            def _route(self, rec: dict[str, Any]) -> None:
                sc = srv.scenario
                repos = srv.repos()
                api_repo = next((r for r in repos if self.path.startswith(f"/api/models/{r}")), None)
                if api_repo is not None:
                    if sc == "401":
                        return self._json(401, {"error": "Invalid credentials"})
                    self._json(
                        200,
                        {
                            "id": api_repo,
                            "sha": "0123456789abcdef0123456789abcdef01234567",
                            "siblings": [
                                {"rfilename": f.path, "size": f.size, "lfs": {"sha256": f.sha256, "size": f.size}}
                                for f in repos[api_repo]
                            ],
                        },
                    )
                    return None
                res_repo = next((r for r in repos if self.path.startswith(f"/{r}/resolve/")), None)
                if res_repo is not None:
                    rest = self.path[len(f"/{res_repo}/resolve/") :]
                    _rev, _, path = rest.partition("/")
                    f = next((x for x in repos[res_repo] if x.path == path), None)
                    if sc == "401":
                        return self._json(401, {"error": "Invalid credentials"})
                    if sc == "403-gated":
                        return self._json(403, {"error": "Access to model is restricted. You must be authenticated."})
                    if sc == "404" or f is None:
                        return self._json(404, {"error": "Entry not found"})
                    if sc == "429-retry-after-5" and srv._bump("429") == 1:
                        return self._json(429, {"error": "rate limited"}, {"Retry-After": "5"})
                    if sc == "5xx-x3" and srv._bump("5xx") <= 3:
                        return self._json(503, {"error": "unavailable"})
                    self.send_response(302)
                    self.send_header("Location", f"{srv.url}/cdn/{f.sha256}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return None
                zipped = srv.releases.get(self.path[1:])
                if zipped is not None:
                    self.send_response(302)
                    self.send_header("Location", f"{srv.url}/cdn/{zipped.sha256}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return None
                if self.path.startswith("/cdn/"):
                    sha = self.path[5:]
                    f = next(
                        (x for fs in (*srv.repos().values(), srv.releases.values()) for x in fs if x.sha256 == sha),
                        None,
                    )
                    if f is None:
                        return self._json(404, {})
                    data = f.content()
                    etag = f'"{f.sha256}"'
                    if sc == "etag-changed":
                        etag = f'"{f.sha256}-v2"'
                    n = srv._bump("cdn:" + sha)
                    if sc == "bad-sha" or (sc == "bad-sha-once" and n == 1):
                        data = bytes([data[0] ^ 0xFF]) + data[1:]
                    rng = self.headers.get("Range")
                    if_range = self.headers.get("If-Range")
                    start, end = 0, len(data) - 1
                    partial = False
                    if rng and rng.startswith("bytes=") and (if_range is None or if_range == etag):
                        a, _, b = rng[6:].partition("-")
                        start = int(a)
                        end = int(b) if b else len(data) - 1
                        partial = True
                    body = memoryview(data)[start : end + 1]
                    self.send_response(206 if partial else 200)
                    if partial:
                        self.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
                    self.send_header("ETag", etag)
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    cut = len(body) // 2 if (sc == "drop-at-50%" and srv._bump("drop:" + sha) == 1) else None
                    self._send_body(rec, body, cut)
                    return None
                return self._json(404, {})

            def _send_body(self, rec: dict[str, Any], body: memoryview, cut: int | None) -> None:
                # a host with a fixed uplink stands for a remote one: few, large writes keep its CPU use out of the test
                chunk = 1024 * 1024 if srv.total_bps else 64 * 1024
                t0 = time.monotonic()
                i = 0
                while i < len(body):
                    if cut is not None and i >= cut:
                        self.connection.shutdown(socket.SHUT_RDWR)  # simulate a dropped connection mid-file
                        rec["dropped_at"] = i
                        return
                    piece = body[i : i + chunk]
                    rec.setdefault("first_byte", time.monotonic())
                    if (wait := srv._uplink(len(piece))) > 0:
                        time.sleep(wait)
                    self.wfile.write(piece)
                    i += len(piece)
                    rec["sent"] = i
                    if srv.rate_bps:
                        ahead = i / srv.rate_bps - (time.monotonic() - t0)
                        if ahead > 0:
                            time.sleep(ahead)

        self._httpd = QuietHTTPServer(("127.0.0.1", 0), H)
        self._httpd.daemon_threads = True
        threading.Thread(target=self._httpd.serve_forever, daemon=True).start()
        return self

    def stop(self) -> None:
        if self._httpd:
            self._httpd.shutdown()
            self._httpd.server_close()


def serve_in_child(conn: Any, repo: str, files: list[tuple[str, int, int]], total_bps: float | None) -> None:
    """Entry point for a ``multiprocessing`` child: files served from another process, like a remote host
    (DL-019 measures worker throughput, which a server sharing the test's GIL would distort)."""
    srv = HfServer(repo, [HfFile(p, n, seed=s) for p, n, s in files], total_bps=total_bps).start()
    conn.send((srv.url, [(f.path, f.size, f.sha256) for f in srv.files]))
    conn.recv()  # until the parent says stop
    srv.stop()
