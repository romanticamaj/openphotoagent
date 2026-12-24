"""Renew a local video operation independently of potentially blocking file I/O (ADR-0079)."""

from __future__ import annotations

import os
import stat
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress
from pathlib import Path
from typing import Any

from opagent_fs.executor import Action, ActionResult, Executor
from opagent_fs.fsops import FsOps
from opagent_fs.safepath import PathViolation, RootNotAllowed, RootUnavailable

from .agent import WorkerAgent, _Abandoned, _InvalidVideoCopy

TELL_S = 1.0  # how often a long copy says how far it is


class Lease:
    """Never let an old writer publish a file or report a result after a failed renewal."""

    def __init__(self, agent: WorkerAgent, task_id: str) -> None:
        self.agent = agent
        self.url = f"/worker-api/v1/tasks/{task_id}/progress"
        self._lock = threading.Lock()
        self._lost = threading.Event()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._renew, name=f"video-lease-{task_id}", daemon=True)
        self.control: str | None = None
        self.tell: Callable[[], dict[str, Any]] | None = None  # the progress of a copy that is under way
        self._copy: Path | None = None
        self._there = 0

    def watch(self, tmp: Path | None) -> None:
        """The temporary file that is being written now; None between two files."""
        self._copy, self._there = tmp, 0

    def copied(self) -> int:
        """Bytes of it on the disk. Published under its own name it is gone from here: that is not less."""
        if self._copy is not None:
            with suppress(OSError):
                self._there = max(self._there, self._copy.stat().st_size)
        return self._there

    def check(self) -> None:
        if self._lost.is_set():
            raise _Abandoned()

    def poll(self, progress: dict[str, Any] | None = None) -> str | None:
        with self._lock:
            self.check()
            try:
                started = self.agent.clock.monotonic()
                data = {} if progress is None else {"progress": progress}
                response = self.agent.client.post(self.url, json=data)
                reply = response.json() if response.status_code == 200 else {}
                if (
                    reply.get("status") != "ok"
                    or reply.get("control") not in (None, "pause", "cancel")
                    or self.agent.clock.monotonic() - started >= 60
                ):
                    raise _Abandoned()
                if reply.get("control") and self.control != "cancel":
                    self.control = reply["control"]
                return self.control
            except Exception as exc:
                self._lost.set()
                raise _Abandoned() from exc

    def _renew(self) -> None:
        from .agent import VIDEO_HEARTBEAT_S

        try:
            waited, said = 0.0, 0
            while not self._stop.wait(step := min(TELL_S, VIDEO_HEARTBEAT_S)):
                waited += step
                there = self.copied()
                if self.tell is not None and there > said:
                    self.poll(self.tell())
                    waited = 0.0
                elif waited >= VIDEO_HEARTBEAT_S:
                    self.poll()
                    waited = 0.0
                said = there
        except _Abandoned:
            return

    @contextmanager
    def running(self) -> Iterator[Lease]:
        self.poll()
        self._thread.start()
        try:
            yield self
        finally:
            self._stop.set()
            self._thread.join()
            self.check()


class _GuardedFs:
    """A task-local proxy. The normal executor is still the sole owner of writes and journal entries."""

    def __init__(self, inner: FsOps, lease: Lease, aliases: set[str]) -> None:
        self._inner = inner
        self._lease = lease
        self._aliases = aliases
        self.action: Action | None = None

    def __getattr__(self, name: str) -> Any:
        self._lease.check()
        return getattr(self._inner, name)

    def _writable(self, path: Path) -> None:
        sb = self._lease.agent.sb
        for alias in self._aliases:
            try:
                root = sb.resolve(alias, "").real
                rel = path.relative_to(root).as_posix()
                if sb.open_write(alias, rel).real == path:
                    return
            except (KeyError, OSError, ValueError, RootUnavailable, RootNotAllowed, PathViolation):
                continue
        raise _Abandoned()

    def _confirm(self, path: Path) -> None:
        # Do not pass a lost file identity back to the executor as an I/O error: its normal
        # copy-failure cleanup is allowed to remove a temporary file still owned by the journal.
        self._writable(path)
        before = path.lstat()
        self._lease.poll()
        self._writable(path)
        try:
            after = path.lstat()
        except OSError as exc:
            raise _Abandoned() from exc
        if (
            not os.path.samestat(before, after)
            or before.st_mtime_ns != after.st_mtime_ns
            or before.st_ctime_ns != after.st_ctime_ns
            or before.st_size != after.st_size
        ):
            raise _Abandoned()

    def matches(self, a: Action) -> bool:
        from .videos import file_identity

        snap = a.payload or {}
        try:
            path = self._lease.agent.sb.resolve(a.src_alias, a.src_rel)
            st = path.real.stat(follow_symlinks=False)
            return bool(
                stat.S_ISREG(st.st_mode)
                and st.st_ino
                and st.st_size == snap.get("size_bytes")
                and st.st_mtime_ns == snap.get("mtime_ns")
                and file_identity(st) == snap.get("file_identity")
            )
        except (OSError, PathViolation, RootUnavailable, RootNotAllowed):
            return False

    def write_tmp_copy(
        self, src: Path, dst_dir: Path, *, on_create: Callable[[str, os.stat_result], None] | None = None
    ) -> Path:
        self._lease.check()

        def created(name: str, info: os.stat_result) -> None:
            if on_create:
                on_create(name, info)
            self._lease.watch(dst_dir / name)

        return self._inner.write_tmp_copy(src, dst_dir, on_create=created)

    def rename_noreplace(self, src: Path, dst: Path) -> None:
        self._confirm(src)
        self._writable(dst)
        if self.action is not None and not self.matches(self.action):
            raise OSError("video changed before publication")
        self._inner.rename_noreplace(src, dst)

    def unlink(self, p: Path) -> None:
        self._confirm(p)
        self._inner.unlink(p)

    def rmdir(self, p: Path) -> None:
        self._confirm(p)
        self._inner.rmdir(p)


class _CopyExecutor(Executor):
    """Validate each remaining source, including after a recovery. Keep the journaled copy algorithm."""

    def __init__(self, base: Executor, guarded: _GuardedFs) -> None:
        super().__init__(base.sb, guarded, base.journal, clock=base.clock)
        self.guarded = guarded

    def _one(self, plan_id: str, a: Action, move_confirmed: bool) -> ActionResult:
        if not self.guarded.matches(a):
            return ActionResult(a.action_id, "failed", error="PLAN_STALE")
        self.guarded.action = a
        try:
            result = super()._one(plan_id, a, move_confirmed)
        finally:
            self.guarded.action = None
        if result.error == "PLAN_STALE":
            return ActionResult(a.action_id, "failed", error="PLAN_STALE")
        return result


def require_local(agent: WorkerAgent, p: dict[str, Any], task_id: str) -> None:
    if agent.remote or not task_id or p.get("local_only") is not True or p.get("video_copy") is not True:
        raise _InvalidVideoCopy()


@contextmanager
def output(
    agent: WorkerAgent, p: dict[str, Any], task_id: str, *, undo: bool = False
) -> Iterator[tuple[Executor, Lease | None]]:
    """Use the original executor unchanged for photo jobs, including legacy in-process callers."""
    actions = p.get("actions", [])
    if "video_copy" not in p and not any(
        isinstance(a.get("payload"), dict) and a["payload"].get("media_kind") == "video" for a in actions
    ):
        yield agent.executor, None
        return
    require_local(agent, p, task_id)
    if not p.get("plan_id") or p.get("move_confirmed"):
        raise _InvalidVideoCopy()
    if undo:
        ids = p.get("action_ids")
        if actions or not isinstance(ids, list) or not 1 <= len(ids) + len(p.get("unsure_ids") or []) <= 20:
            raise _InvalidVideoCopy()
    else:
        if (
            not 1 <= len(actions) <= 20
            or any(
                a.get("op") != "copy"
                or a.get("conflict_policy", "rename") != "rename"
                or not a.get("action_id")
                or not isinstance(a.get("payload"), dict)
                or a["payload"].get("media_kind") != "video"
                for a in actions
            )
            or len({a["action_id"] for a in actions}) != len(actions)
        ):
            raise _InvalidVideoCopy()
    with Lease(agent, task_id).running() as lease:
        entries = agent.executor.journal.entries(p["plan_id"])
        if any(e["op"] != "copy" for e in entries):
            raise _InvalidVideoCopy()
        aliases = {a["dst_alias"] for a in actions}
        aliases.update(e["args"]["dst"][0] for e in entries if e["phase"] == "intent")
        executor = _CopyExecutor(agent.executor, _GuardedFs(agent.executor.fs, lease, aliases))
        yield executor, lease
