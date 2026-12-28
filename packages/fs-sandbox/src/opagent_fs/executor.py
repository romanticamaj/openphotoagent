"""Output executor: plan -> approve -> journal -> execute (docs/02 §6.2, invariant 3).

copy: dst conflict check -> src hash precheck -> journal intent (durable) -> mkdirs -> tmp copy (copystat)
-> verify BLAKE3 -> fsync file + dir -> rename(noreplace) -> [move: src to .opagent-trash] -> journal done.
Never overwrites (EEXIST at commit re-applies the conflict policy) and never modifies a source in place.
undo: reverse journal order; delete dst only if its hash still equals what we wrote; remove created dirs.
"""

from __future__ import annotations

import contextlib
import errno
import json
import os
import posixpath
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, ClassVar, Literal

import blake3
from opagent_core.planner import suffixed
from opagent_core.system_trash import in_system_trash

from .crash import crash_point
from .fsops import TMP_PREFIX, FsOps
from .journal import Journal
from .safepath import PathViolation, RootNotAllowed, RootUnavailable, SafePath, Sandbox

TRASH_DIR = ".opagent-trash"


@dataclass(frozen=True)
class Action:
    action_id: str
    op: Literal["copy", "move", "trash", "sidecar_json", "sidecar_csv", "sidecar_xmp"]
    src_alias: str
    src_rel: str
    dst_alias: str
    dst_rel: str
    src_hash: str
    conflict_policy: str = "rename"
    payload: dict[str, Any] | None = None


@dataclass
class ActionResult:
    action_id: str
    status: Literal["done", "skipped", "failed", "undone", "conflict"]
    dst_rel: str | None = None
    error: str | None = None
    conflict: str = "none"
    downgraded: bool = False


@dataclass
class ApplyReport:
    results: list[ActionResult] = field(default_factory=list)
    status: str = "applied"
    waiting_reason: str | None = None


class _Locked(OSError):
    pass


def _is_lock_error(e: OSError) -> bool:
    """Windows sharing violation (EACCES/winerror 32) or EBUSY: transient (OUT-EXE-016)."""
    return e.errno in (errno.EBUSY, errno.ETXTBSY) or getattr(e, "winerror", None) in (32, 33)


class _Wait(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def effective_op(sb: Sandbox, a: Action, allow_move_from_ro_roots: bool = False) -> tuple[str, bool]:
    """A move whose source root is read-only becomes a copy and is flagged ``downgraded`` (FS-018)."""
    if a.op == "move" and sb.roots[a.src_alias].mode != "rw" and not allow_move_from_ro_roots:
        return "copy", True
    return a.op, False


def _state(fs: FsOps, p: Path) -> dict[str, Any]:
    """pre/post state of a path for the journal (OUT-JRN-003)."""
    if not fs.exists(p):
        return {"exists": False, "hash": None, "mtime": None}
    return {"exists": True, "hash": fs.read_hash(p), "mtime": p.stat().st_mtime_ns}


class Executor:
    LOCK_RETRY_DELAYS = (1, 4, 10)  # OUT-EXE-016: transient sharing violation retries (seconds)

    def __init__(self, sandbox: Sandbox, fs: FsOps, journal: Journal, sleep: Any = None, clock: Any = None) -> None:
        self.sb = sandbox
        self.fs = fs
        self.journal = journal
        self._sleep = sleep or (lambda s: threading.Event().wait(s))
        self.clock = clock

    # ---- apply -----------------------------------------------------------
    def apply(
        self,
        plan_id: str,
        actions: list[Action],
        move_confirmed: bool = False,
        control: Callable[[], str | None] | None = None,
        heard: Callable[[ActionResult], None] | None = None,
    ) -> ApplyReport:
        """Apply actions in order. ``control()`` is consulted between actions: ``pause`` stops with status
        ``paused``; ``cancel`` stops with ``partially_applied`` (OUT-EXE-017/018). A full disk or an unplugged
        target stops with ``waiting`` and a ``waiting_reason`` (OUT-EXE-014/015); re-running resumes.
        ``heard`` is told each result as it comes: a skipped file is not in the journal (OUT-EXE-042)."""
        rep = ApplyReport()
        for a in actions:
            if heard is not None and rep.results:
                heard(rep.results[-1])
            if control is not None:
                c = control()
                if c in ("pause", "cancel"):
                    done = any(r.status == "done" for r in rep.results)
                    rep.status = "paused" if c == "pause" else ("partially_applied" if done else "cancelled")
                    return rep
            try:
                rep.results.append(self._one(plan_id, a, move_confirmed))
            except _Wait as w:
                rep.status, rep.waiting_reason = "waiting", w.reason
                return rep
            except RootUnavailable:
                rep.status, rep.waiting_reason = "waiting", "FS_ROOT_UNAVAILABLE"
                return rep
            except InterruptedError:
                raise
            except (PathViolation, RootNotAllowed) as e:
                rep.results.append(self._broke_off(plan_id, a, e.code))
            except OSError:
                rep.results.append(self._broke_off(plan_id, a, "COPY_FAILED"))
        if any(r.status == "failed" for r in rep.results):
            rep.status = "partially_applied" if any(r.status == "done" for r in rep.results) else "failed"
        return rep

    def _broke_off(self, plan_id: str, a: Action, error: str) -> ActionResult:
        """An action refused or broken by something ``_one`` has no answer for costs that action, never the plan
        (OUT-EXE-024). One already in the journal is closed the way a crash is: finished or taken back (OUT-EXE-025)."""
        mine = [e for e in self.journal.entries(plan_id) if e["action_id"] == a.action_id]
        if mine and mine[-1]["phase"] in ("intent", "redirect"):
            # what cannot be closed now (the file is still in use) stays open for the undo or the next start, and is
            # said to be uncertain: the actions after it have nothing to do with it (OUT-EXE-030)
            with contextlib.suppress(OSError, PathViolation, RootNotAllowed, RootUnavailable):
                self.recover(plan_id=plan_id, action_id=a.action_id)
            last = [e for e in self.journal.entries(plan_id) if e["action_id"] == a.action_id][-1]
            if last["phase"] == "done":
                return ActionResult(a.action_id, "done", last["post_state"]["dst_rel"])
            if last["phase"] != "rolled_back":
                return ActionResult(a.action_id, "failed", error="APPLY_INTERRUPTED")
        return ActionResult(a.action_id, "failed", error=error)

    def _withdraw(self, plan_id: str, a: Action, seq: int, src: SafePath, dst: SafePath, created: list[Path]) -> bool:
        """Take back this action's own new file when the original could not be moved away (it is open in another
        program): the original is where it was and nothing else is left (OUT-EXE-030). Only on proof of both."""
        trash = self.sb.open_write(src.alias, posixpath.join(TRASH_DIR, plan_id, src.rel))
        if (
            self.fs.exists(trash.real)
            or not self.fs.exists(src.real)
            or self.fs.read_hash(src.real) != a.src_hash
            or src.real.samefile(dst.real)
            or not self._owns_output(seq, dst)
            or self.fs.read_hash(dst.real) != a.src_hash
        ):
            return False
        self.fs.unlink(dst.real)
        self._rollback(plan_id, a, "move", created, dst.alias, "SOURCE_IN_USE")
        return True

    def _free_name(self, alias: str, rel: str) -> str:
        n = 1
        while self.fs.exists(self.sb.open_write(alias, suffixed(rel, n)).real):
            n += 1
        return suffixed(rel, n)

    def _one(self, plan_id: str, a: Action, move_confirmed: bool) -> ActionResult:
        for alias in (a.src_alias, a.dst_alias):
            if alias not in self.sb.roots:
                raise RootNotAllowed(alias)
        if a.op in ("sidecar_json", "sidecar_csv", "sidecar_xmp"):
            return self._sidecar(plan_id, a)
        if a.op == "trash":
            return self._trash_action(plan_id, a)
        op, downgraded = effective_op(self.sb, a)
        if op == "move" and not move_confirmed:
            return ActionResult(a.action_id, "failed", error="MOVE_NOT_CONFIRMED")
        dst = self.sb.open_write(a.dst_alias, a.dst_rel)
        conflict = "none"
        if self.fs.exists(dst.real):
            if self.fs.read_hash(dst.real) == a.src_hash:
                return ActionResult(a.action_id, "skipped", dst.rel, conflict="exists_same", downgraded=downgraded)
            conflict = "exists_diff"
            if a.conflict_policy == "rename":
                dst = self.sb.open_write(a.dst_alias, self._free_name(a.dst_alias, a.dst_rel))
            elif a.conflict_policy == "fail":
                return ActionResult(a.action_id, "failed", dst.rel, "DST_EXISTS", conflict)
            else:  # skip / overwrite_if_same_hash with a different hash: never overwrite
                return ActionResult(a.action_id, "skipped", dst.rel, conflict=conflict)
        src = self.sb.resolve(a.src_alias, a.src_rel)
        if not self.fs.exists(src.real) or self.fs.read_hash(src.real) != a.src_hash:
            return ActionResult(a.action_id, "skipped", error="PLAN_STALE")
        self.sb.check_overwrite(dst)
        src_state = {"exists": True, "hash": a.src_hash, "mtime": src.real.stat().st_mtime_ns}
        crash_point("before_intent")
        seq = self.journal.intent(
            plan_id,
            a.action_id,
            op,
            {
                "src": [a.src_alias, a.src_rel],
                "dst": [a.dst_alias, dst.rel],
                "src_hash": a.src_hash,
                "planned_dirs": self._missing_dirs(dst),
            },
            {"src": src_state, "dst": {"exists": False, "hash": None, "mtime": None}},
        )
        crash_point("after_intent")
        created: list[Path] = []
        steps: list[dict[str, Any]] = []
        try:
            created = self.fs.makedirs(dst.real.parent)
            if created:
                steps.append(
                    {
                        "op": "mkdir",
                        "pre": {"exists": False},
                        "post": {"dirs": [self._rel(dst.alias, d) for d in created]},
                    }
                )
            tmp = self.fs.write_tmp_copy(src.real, dst.real.parent, on_create=self.journal.scratch_created(seq))
            steps.append({"op": "copy", "pre": src_state, "post": {"tmp": tmp.name}})
            crash_point("after_tmp")
        except OSError as e:
            self._rollback(plan_id, a, op, created, dst.alias, str(e.errno))
            self._raise_if_waiting(e, dst.alias, a.src_alias)
            return ActionResult(a.action_id, "failed", error="COPY_FAILED")
        try:
            got = self.fs.read_hash(tmp)
            steps.append({"op": "verify", "pre": {"expected": a.src_hash}, "post": {"hash": got}})
            if got != a.src_hash:
                raise OSError("verify failed")
            crash_point("after_verify")
            self.fs.fsync_file(tmp)
            self.fs.fsync_dir(dst.real.parent)
            steps.append({"op": "fsync", "pre": {}, "post": {"file": True, "dir": True}})
            dst = self._commit(tmp, dst, a, plan_id, op)
            steps.append({"op": "rename", "pre": {"exists": False}, "post": {"dst_rel": dst.rel, "exists": True}})
            crash_point("after_rename")
        except OSError as e:
            with contextlib.suppress(OSError):
                self.fs.unlink(tmp)
            self._rollback(plan_id, a, op, created, dst.alias, "COPY_FAILED")
            self._raise_if_waiting(e, dst.alias, a.src_alias)
            code = (
                "DST_EXISTS"
                if isinstance(e, FileExistsError)
                else "FS_FILE_LOCKED"
                if isinstance(e, _Locked)
                else "COPY_FAILED"
            )
            return ActionResult(a.action_id, "failed", error=code)
        post: dict[str, Any] = {
            "dst_rel": dst.rel,
            "dst_hash": a.src_hash,
            "created_dirs": [self._rel(dst.alias, d) for d in created],
        }
        if op == "move":
            # A background editor can replace either file between copy and trash. Preserve both
            # paths on any uncertainty. A valid output stays journalled even if the move stops here.
            if not self._owns_output(seq, dst) or self.fs.read_hash(dst.real) != a.src_hash:
                self.journal.record(plan_id, a.action_id, op, "rolled_back", {"error": "PLAN_STALE"})
                return ActionResult(a.action_id, "failed", dst.rel, "PLAN_STALE")
            if not self.fs.exists(src.real) or self.fs.read_hash(src.real) != a.src_hash:
                post["trash_rel"] = posixpath.join(TRASH_DIR, plan_id, src.rel)
                post["restore_conflict"] = "UNDO_SOURCE_CHANGED"
                post["steps"] = steps
                self.journal.done(seq, post)
                return ActionResult(a.action_id, "done", dst.rel, "PLAN_STALE", conflict, downgraded=True)
            try:
                post["trash_rel"] = self._trash(plan_id, src)
            except InterruptedError:
                raise
            except OSError as e:
                if not self._withdraw(plan_id, a, seq, src, dst, created):
                    raise
                self._raise_if_waiting(e, dst.alias, a.src_alias)
                code = "FS_FILE_LOCKED" if _is_lock_error(e) else "TRASH_FAILED"
                return ActionResult(a.action_id, "failed", error=code)
            post["trashed_at"] = self.clock.now().isoformat() if self.clock is not None else None
            steps.append({"op": "trash_move", "pre": {"src_rel": src.rel}, "post": {"trash_rel": post["trash_rel"]}})
        post["steps"] = steps
        self.journal.done(seq, post)
        return ActionResult(a.action_id, "done", dst.rel, conflict=conflict, downgraded=downgraded)

    def _missing_dirs(self, dst: SafePath) -> list[str]:
        root = self.sb.resolve(dst.alias, "").real
        out: list[str] = []
        cur = dst.real.parent
        while cur != root and not self.fs.exists(cur):
            out.append(cur.relative_to(root).as_posix())
            cur = cur.parent
        return list(reversed(out))

    def _commit(self, tmp: Path, dst: SafePath, a: Action, plan_id: str = "", op: str = "copy") -> SafePath:
        """rename(noreplace); a dst appearing after the probe is never overwritten (OUT-EXE-008)."""
        delays = list(self.LOCK_RETRY_DELAYS)
        while True:
            try:
                self.fs.rename_noreplace(tmp, dst.real)
                return dst
            except FileExistsError:
                if a.conflict_policy != "rename":
                    raise
                dst = self.sb.open_write(dst.alias, self._free_name(dst.alias, a.dst_rel))
                self.journal.record(plan_id, a.action_id, op, "redirect", {"dst_rel": dst.rel})
            except OSError as e:
                if not _is_lock_error(e):
                    raise
                if not delays:
                    raise _Locked(str(e)) from None
                self._sleep(delays.pop(0))

    def _raise_if_waiting(self, e: OSError, *aliases: str) -> None:
        if e.errno == errno.ENOSPC:
            raise _Wait("DISK_INSUFFICIENT_OUTPUT") from None
        for alias in aliases:
            self.sb._root(alias)  # raises RootUnavailable when an external drive disappeared mid-copy

    def _sidecar(self, plan_id: str, a: Action) -> ActionResult:
        """Write ``<stem>.opagent.json``, a batch CSV or an XMP sidecar atomically (tmp + rename); the photo is never
        touched (XMP-004)."""
        dst = self.sb.open_write(a.dst_alias, a.dst_rel)
        old = _state(self.fs, dst.real)
        if a.op == "sidecar_csv":
            data = str((a.payload or {}).get("text", "")).encode()
        elif a.op == "sidecar_xmp":  # merged into an existing XMP, which is backed up below (XMP-003)
            from opagent_core.xmp import build_xmp

            existing = dst.real.read_bytes() if self.fs.exists(dst.real) else None
            data = build_xmp(a.payload or {}, existing)
        else:
            data = (json.dumps(a.payload or {}, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()
        digest = blake3.blake3(data).hexdigest()
        if old["hash"] == digest:
            return ActionResult(a.action_id, "skipped", dst.rel, conflict="exists_same")
        args: dict[str, Any] = {
            "dst": [a.dst_alias, dst.rel],
            "digest": digest,
            "planned_dirs": self._missing_dirs(dst),
        }
        backup_rel = None
        if old["exists"]:
            backup_rel = posixpath.join(TRASH_DIR, plan_id, "sidecar-backup", dst.rel)
            args.update(backup_rel=backup_rel, sidecar_type=a.op)
        seq = self.journal.intent(plan_id, a.action_id, "write_sidecar", args, {"dst": old})
        created = self.fs.makedirs(dst.real.parent)
        steps: list[dict[str, Any]] = []
        if created:
            steps.append(
                {"op": "mkdir", "pre": {"exists": False}, "post": {"dirs": [self._rel(dst.alias, d) for d in created]}}
            )
        tmp = self.fs.write_tmp_bytes(data, dst.real.parent, on_create=self.journal.scratch_created(seq))
        steps.append({"op": "write_sidecar", "pre": {"exists": False}, "post": {"tmp": tmp.name, "hash": digest}})
        crash_point("sidecar_partial")
        self.fs.fsync_file(tmp)
        self.fs.fsync_dir(dst.real.parent)
        steps.append({"op": "fsync", "pre": {}, "post": {"file": True, "dir": True}})
        try:
            if backup_rel:
                b = self.sb.open_write(dst.alias, backup_rel)
                self.fs.makedirs(b.real.parent)
                if _state(self.fs, dst.real) != old:
                    self.fs.unlink(tmp)
                    self.journal.record(plan_id, a.action_id, "write_sidecar", "rolled_back", {"error": "PLAN_STALE"})
                    return ActionResult(a.action_id, "failed", dst.rel, "PLAN_STALE")
                self.fs.rename_noreplace(dst.real, b.real)
                self.fs.fsync_dir(b.real.parent)
                self.fs.fsync_dir(dst.real.parent)
                if self.fs.read_hash(b.real) != old["hash"]:
                    self.fs.rename_noreplace(b.real, dst.real)
                    raise FileExistsError("sidecar replaced during backup")
            self.fs.rename_noreplace(tmp, dst.real)
        except OSError as exc:
            # Keep both files if another program claimed the path in between. Never overwrite.
            if backup_rel:
                self._restore_sidecar_backup(dst, backup_rel, old["hash"])
            if self.fs.exists(tmp):
                self.fs.unlink(tmp)
            code = "PLAN_STALE" if isinstance(exc, FileExistsError) else "COPY_FAILED"
            self.journal.record(plan_id, a.action_id, "write_sidecar", "rolled_back", {"error": code})
            self._raise_if_waiting(exc, dst.alias)
            return ActionResult(a.action_id, "failed", dst.rel, code)
        self.fs.fsync_dir(dst.real.parent)
        steps.append({"op": "rename", "pre": {"exists": False}, "post": {"dst_rel": dst.rel, "exists": True}})
        self.journal.done(
            seq,
            {
                "dst_rel": dst.rel,
                "dst_hash": digest,
                "steps": steps,
                "backup_rel": backup_rel,
                "created_dirs": [self._rel(dst.alias, d) for d in created],
            },
        )
        return ActionResult(a.action_id, "done", dst.rel)

    def _restore_sidecar_backup(self, dst: SafePath, backup_rel: str, digest: str | None) -> None:
        if not digest or self.fs.exists(dst.real):
            return
        b = self.sb.open_write(dst.alias, backup_rel)
        if self.fs.exists(b.real) and self.fs.read_hash(b.real) == digest:
            with contextlib.suppress(FileExistsError):
                self.fs.rename_noreplace(b.real, dst.real)
                self.fs.fsync_dir(dst.real.parent)
                self.fs.fsync_dir(b.real.parent)

    def _trash_action(self, plan_id: str, a: Action) -> ActionResult:
        """`trash` (09b TRASH-*): into ``<root>/.opagent-trash/<plan>/<rel>`` by one atomic rename on the same root.
        A read-only root refuses — never silently turned into another action (TRASH-004)."""
        if self.sb.roots[a.src_alias].mode != "rw":
            return ActionResult(a.action_id, "failed", error="FS_NOT_WRITABLE")
        src = self.sb.open_write(a.src_alias, a.src_rel)
        if not self.fs.exists(src.real) or self.fs.read_hash(src.real) != a.src_hash:
            return ActionResult(a.action_id, "skipped", error="PLAN_STALE")
        if a.payload is not None and "keep" in a.payload and (why := self._not_kept(a.payload["keep"], src)):
            return ActionResult(a.action_id, "failed", error=why)
        keep = str(a.payload["keep"]["hash"]) if a.payload is not None and "keep" in a.payload else None
        # it goes for a photo that is only like it, while another went because this one stays. The plans may all have
        # been approved before the first of them ran, so the journal is asked, now (TRASH-032)
        if keep not in (None, a.src_hash) and self.journal.kept_for_another(a.src_hash):
            return ActionResult(a.action_id, "failed", error="KEPT_FOR_ANOTHER")
        trash_rel = posixpath.join(TRASH_DIR, plan_id, src.rel)
        crash_point("before_intent")
        seq = self.journal.intent(
            plan_id,
            a.action_id,
            "trash_move",
            {
                "src": [a.src_alias, src.rel],
                "dst": [a.src_alias, trash_rel],
                "src_hash": a.src_hash,
                **({"keep": keep} if keep else {}),
            },
            {"src": {"exists": True, "hash": a.src_hash}, "dst": {"exists": False, "hash": None}},
        )
        crash_point("after_intent")
        try:
            self._trash(plan_id, src)
        except OSError as e:
            self.journal.record(plan_id, a.action_id, "trash_move", "rolled_back", {"error": str(e.errno)})
            self._raise_if_waiting(e, a.src_alias)
            return ActionResult(a.action_id, "failed", error="FS_FILE_LOCKED" if _is_lock_error(e) else "TRASH_FAILED")
        post = {
            "dst_rel": trash_rel,
            "dst_hash": a.src_hash,
            "trash_rel": trash_rel,
            "trashed_at": self.clock.now().isoformat() if self.clock is not None else None,
            "created_dirs": [],
            "steps": [{"op": "trash_move", "pre": {"src_rel": src.rel}, "post": {"trash_rel": trash_rel}}],
        }
        self.journal.done(seq, post)
        return ActionResult(a.action_id, "done", trash_rel)

    def _not_kept(self, keep: Any, src: SafePath) -> str | None:
        """An extra copy goes only while the one the plan keeps is there, looked at now: another plan, or a person,
        may have taken it since (TRASH-023). Why it may not go, or None. One that cannot be looked at (its drive is
        not connected, another program has it open) stops this file, not the plan (TRASH-029)."""
        try:
            kept = self.sb.resolve(str(keep["alias"]), str(keep["rel"]))
            if TRASH_DIR in kept.rel.split("/") or in_system_trash(kept.rel) or not self.fs.exists(kept.real):
                return "KEPT_COPY_MISSING"
            if kept.real.samefile(src.real):  # two names of one file are not two copies
                return "KEPT_COPY_SAME_FILE"
            return None if self.fs.read_hash(kept.real) == keep["hash"] else "KEPT_COPY_MISSING"
        except RootUnavailable:
            return "FS_ROOT_UNAVAILABLE"
        except (KeyError, TypeError, PathViolation, RootNotAllowed):
            return "KEPT_COPY_MISSING"
        except OSError:
            return "FS_FILE_LOCKED"

    def _restore_original(self, src: SafePath, trash: SafePath, digest: str) -> str | None:
        """The original must be verifiably back before any copy can be removed. A crash just
        after rename leaves no trash entry, and can only be resumed with the original hash."""
        if self.fs.exists(trash.real):
            if self.fs.exists(src.real):
                return "UNDO_SOURCE_OCCUPIED"
            if self.fs.read_hash(trash.real) != digest:
                return "UNDO_BACKUP_CHANGED"
            self.fs.makedirs(src.real.parent)
            crash_point("undo_before_restore")
            try:
                self.fs.rename_noreplace(trash.real, src.real)
            except FileExistsError:
                return "UNDO_SOURCE_OCCUPIED"
            except FileNotFoundError:
                return "UNDO_TRASH_EXPIRED"
            self.fs.fsync_dir(src.real.parent)
            self.fs.fsync_dir(trash.real.parent)
        elif not self.fs.exists(src.real):
            return "UNDO_TRASH_EXPIRED"
        if self.fs.read_hash(src.real) != digest:
            return "UNDO_SOURCE_OCCUPIED"
        return None

    def _undo_trash(self, plan_id: str, e: dict[str, Any], it: dict[str, Any]) -> ActionResult:
        src_alias, src_rel = it["args"]["src"]
        src = self.sb.open_write(src_alias, src_rel)
        trash = self.sb.open_write(src_alias, e["post_state"]["trash_rel"])
        if error := self._restore_original(src, trash, it["args"]["src_hash"]):
            return ActionResult(e["action_id"], "conflict", src.rel, error)
        self.journal.record(plan_id, e["action_id"], "trash_move", "undone", {}, ref=e["seq"])
        return ActionResult(e["action_id"], "undone", src.rel)

    def _check_original(self, it: dict[str, Any], dst: SafePath, post: dict[str, Any]) -> str | None:
        src_alias, src_rel = it["args"]["src"]
        digest = it["args"]["src_hash"]
        if digest != post["dst_hash"]:
            return "UNDO_SOURCE_CHANGED"
        if it["op"] == "move":
            src = self.sb.open_write(src_alias, src_rel)
            trash = self.sb.open_write(src_alias, post["trash_rel"])
            if error := self._restore_original(src, trash, digest):
                return error
        else:
            src = self.sb.resolve(src_alias, src_rel)
            if not self.fs.exists(src.real) or self.fs.read_hash(src.real) != digest:
                return "UNDO_SOURCE_CHANGED"
        if self.fs.exists(dst.real) and src.real.samefile(dst.real):
            return "UNDO_SOURCE_CHANGED"
        return None

    def _trash(self, plan_id: str, src: SafePath) -> str:
        """Move the source into ``<root>/.opagent-trash/<plan_id>/<rel>`` (same filesystem, so a rename)."""
        trash_rel = posixpath.join(TRASH_DIR, plan_id, src.rel)
        t = self.sb.open_write(src.alias, trash_rel)
        self.fs.makedirs(t.real.parent)
        crash_point("during_trash")
        self.fs.rename_noreplace(src.real, t.real)  # same filesystem: atomic, the file is always in one place
        # The file is in the trash now. Reporting a sync failure would journal "rolled back" and undo would never
        # offer it again (TRASH-021). Undo verifies both places by hash, whichever one survives a crash.
        with contextlib.suppress(OSError):
            self.fs.fsync_dir(t.real.parent)
        crash_point("after_trash")
        return trash_rel

    def _rel(self, alias: str, p: Path) -> str:
        return p.relative_to(self.sb.resolve(alias, "").real).as_posix()

    def _rollback(self, plan_id: str, a: Action, op: str, created: list[Path], alias: str, error: str) -> None:
        for d in reversed(created):
            if self.fs.is_empty_dir(d):
                self.fs.rmdir(d)
        self.journal.record(plan_id, a.action_id, op, "rolled_back", {"error": error})

    def _owns_output(self, seq: int, dst: SafePath) -> bool:
        """A no-replace rename preserves the file ID. Equal contents alone do not prove ownership."""
        scratch = self.journal.scratch(seq)
        if not scratch or not scratch[2] or not self.fs.exists(dst.real):
            return False
        info = dst.real.lstat()
        return (info.st_dev, info.st_ino) == scratch[1:]

    # ---- recovery --------------------------------------------------------
    def _recover_temp(self, dst: SafePath, intent: dict[str, Any], full: bool, plan_id: str) -> int:
        scratch = self.journal.scratch(intent["seq"])
        parent = posixpath.dirname(dst.rel)
        if scratch:
            name, dev, ino = scratch
            if not name.startswith(TMP_PREFIX) or posixpath.basename(name) != name or not ino:
                return 0
            entry = self.sb.open_write(dst.alias, posixpath.join(parent, name))
            if self.fs.exists(entry.real):
                stat = entry.real.lstat()
                if stat.st_ino == ino and stat.st_dev == dev:
                    self.fs.unlink(entry.real)
                    return 1
            return 0
        if not full or parent not in intent["args"].get("planned_dirs", []) or not self.fs.exists(dst.real.parent):
            return 0
        # A legacy journal has no file IDs. During offline recovery of the whole queue, move
        # reserved scratch names in a plan-created directory out of view without deleting bytes.
        # Never do this when resuming a single task, or in an existing user directory.
        removed = 0
        for name in os.listdir(dst.real.parent):
            if not name.startswith(TMP_PREFIX):
                continue
            source = self.sb.open_write(dst.alias, posixpath.join(parent, name))
            if not source.real.is_file():
                continue
            held = self.sb.open_write(dst.alias, posixpath.join(TRASH_DIR, "recovered-temps", plan_id, parent, name))
            self.fs.makedirs(held.real.parent)
            try:
                self.fs.rename_noreplace(source.real, held.real)
            except FileExistsError:
                continue
            removed += 1
        return removed

    def recover(self, plan_id: str | None = None, action_id: str | None = None) -> dict[str, Any]:
        """Crash recovery (02 §6.2): every intent without done/rolled_back is rolled forward if its dst was
        committed with the expected hash, otherwise rolled back; stray temp files are removed. Idempotent. One that
        cannot be closed does not keep the others open; the first such error is raised at the end (OUT-EXE-031)."""
        completed: list[str] = []
        rolled: list[str] = []
        tmp_removed = 0
        requested = plan_id
        stuck: Exception | None = None
        for plan_id, aid, intent, redirect_rel in self.journal.open_intents():
            if (requested is not None and plan_id != requested) or action_id not in (None, aid):
                continue
            crash_point("recovery_mid")
            try:
                done, tmp = self._close(plan_id, aid, intent, redirect_rel, requested is None)
            except InterruptedError:
                raise
            except (OSError, PathViolation, RootNotAllowed, RootUnavailable) as e:
                stuck = stuck or e
                continue
            tmp_removed += tmp
            (completed if done else rolled).append(aid)
        if stuck is not None:
            raise stuck
        return {"completed": completed, "rolled_back": rolled, "tmp_removed": tmp_removed}

    def _close(
        self, plan_id: str, aid: str, intent: dict[str, Any], redirect_rel: str | None, full: bool
    ) -> tuple[bool, int]:
        """(finished rather than taken back, temp files removed) for one open intent."""
        op = intent["op"]
        args = intent["args"]
        dst_alias, dst_rel = args["dst"]
        dst_rel = redirect_rel or dst_rel
        dst = self.sb.open_write(dst_alias, dst_rel)
        tmp_removed = self._recover_temp(dst, intent, full, plan_id)
        expected = args.get("digest") if op == "write_sidecar" else args.get("src_hash")
        planned = list(args.get("planned_dirs", []))
        matches = self.fs.exists(dst.real) and self.fs.read_hash(dst.real) == expected
        # The commit can be followed by an external edit while the original is already
        # in trash. Keep a reversible record in this case, even if the output disappeared.
        moved = False
        if op == "move":
            src = self.sb.open_write(*args["src"])
            trash_rel = posixpath.join(TRASH_DIR, plan_id, src.rel)
            trash = self.sb.open_write(src.alias, trash_rel)
            moved = self.fs.exists(trash.real) and not self.fs.exists(src.real)
        if matches or moved:
            post: dict[str, Any] = {
                "dst_rel": dst.rel,
                "dst_hash": expected,
                "created_dirs": planned,
                "recovered": True,
                "steps": [],
            }
            if op == "write_sidecar" and args.get("backup_rel"):
                post["backup_rel"] = args["backup_rel"]
            if op == "trash_move":
                post["trash_rel"] = dst.rel
            if op == "move":
                if not matches or not self._owns_output(intent["seq"], dst):
                    post["restore_conflict"] = "UNDO_TARGET_MODIFIED"
                elif self.fs.exists(src.real):
                    if (
                        self.fs.exists(trash.real)
                        or self.fs.read_hash(src.real) != expected
                        or src.real.samefile(dst.real)
                    ):
                        post["restore_conflict"] = "UNDO_SOURCE_OCCUPIED"
                    else:
                        self._trash(plan_id, src)
                elif not self.fs.exists(trash.real) or self.fs.read_hash(trash.real) != expected:
                    post["restore_conflict"] = "UNDO_TRASH_EXPIRED"
                post["trash_rel"] = trash_rel
            self.journal.done(intent["seq"], post)
            return True, tmp_removed
        else:
            if op == "write_sidecar" and args.get("backup_rel"):
                previous = intent["pre_state"].get("dst", {})
                self._restore_sidecar_backup(dst, args["backup_rel"], previous.get("hash"))
            for d in reversed(planned):
                p = self.sb.open_write(dst_alias, d).real
                if self.fs.is_empty_dir(p):
                    self.fs.rmdir(p)
            self.journal.record(plan_id, aid, op, "rolled_back", {"error": "RECOVERED_ROLLBACK"})
            return False, tmp_removed

    def purge_trash(self, retention_days: int = 30) -> list[str]:
        """Delete ``.opagent-trash/<plan>`` folders whose moves are older than the retention (default 30 days).
        Purges are journaled first; undo of a purged move becomes ``UNDO_TRASH_EXPIRED`` (OUT-UNDO-007)."""
        if self.clock is None:
            return []
        from datetime import datetime, timedelta

        cutoff = self.clock.now() - timedelta(days=retention_days)
        due: dict[str, set[str]] = {}
        for plan_id, alias, at in self.journal.trash_records():
            if at and datetime.fromisoformat(at) < cutoff:
                due.setdefault(plan_id, set()).add(alias)
        for plan_id, aliases in due.items():
            self.journal.record(plan_id, "*", "purge_trash", "purged", {"aliases": sorted(aliases)})
            for alias in aliases:
                self._rmtree(self.sb.open_write(alias, posixpath.join(TRASH_DIR, plan_id)).real)
        return sorted(due)

    def _rmtree(self, root: Path) -> None:
        if not self.fs.exists(root):
            return
        for dirpath, dirnames, filenames in os.walk(root, topdown=False):
            for f in filenames:
                self.fs.unlink(Path(dirpath) / f)
            for d in dirnames:
                self.fs.rmdir(Path(dirpath) / d)
        self.fs.rmdir(root)

    UNDO_PHASE_WEIGHTS: ClassVar[dict[str, int]] = {"verify": 20, "revert": 80}  # 06 §5.2 output.undo

    def undo(self, plan_id: str, reporter: Any = None, control: Any = None) -> list[ActionResult]:
        """Reverse done actions in reverse order. Idempotent: each step checks the current state, so an undo
        interrupted by a crash can simply be run again (OUT-CRASH-010)."""
        entries = self.journal.entries(plan_id)
        intents = {e["seq"]: e for e in entries if e["phase"] == "intent"}
        undone = {e["ref_seq"] for e in entries if e["phase"] == "undone" and e["ref_seq"] is not None}
        todo = [e for e in reversed([e for e in entries if e["phase"] == "done"]) if e["seq"] not in undone]
        results: list[ActionResult] = []
        if reporter is not None:
            reporter.start("output.undo", len(todo))
            reporter.phase("verify")
            for e in todo:  # verify phase: read-only hash checks
                # Per-action verification below returns the precise conflict even for unavailable roots.
                with contextlib.suppress(OSError, RootUnavailable, RootNotAllowed, PathViolation):
                    dst = self.sb.open_write(intents[e["ref_seq"]]["args"]["dst"][0], e["post_state"]["dst_rel"])
                    if self.fs.exists(dst.real):
                        self.fs.read_hash(dst.real)
            reporter.phase("revert")
        for n, e in enumerate(todo):
            if control is not None and control() == "pause":
                if reporter is not None:
                    reporter.finish("paused")
                return list(reversed(results))
            if reporter is not None:
                reporter.progress(n, len(todo))
            it = intents[e["ref_seq"]]
            try:
                results.append(self._undo_one(plan_id, e, it))
            except InterruptedError:
                raise
            except (RootUnavailable, RootNotAllowed, PathViolation, OSError, KeyError) as exc:
                alias = (
                    exc.args[0] if isinstance(exc, (RootUnavailable, RootNotAllowed, KeyError)) and exc.args else None
                )
                source = it["args"].get("src")
                error = "UNDO_SOURCE_UNAVAILABLE" if source and alias == source[0] else "UNDO_TARGET_UNAVAILABLE"
                results.append(ActionResult(e["action_id"], "conflict", e["post_state"]["dst_rel"], error))
        if reporter is not None:
            reporter.finish("failed" if any(r.status == "conflict" for r in results) else "succeeded")
        return list(reversed(results))

    def _undo_one(self, plan_id: str, e: dict[str, Any], it: dict[str, Any]) -> ActionResult:
        if it["op"] == "trash_move":
            return self._undo_trash(plan_id, e, it)
        dst_alias, _ = it["args"]["dst"]
        post = e["post_state"]
        dst = self.sb.open_write(dst_alias, post["dst_rel"])
        if it["op"] == "write_sidecar" and post.get("backup_rel"):
            return self._undo_replaced_sidecar(plan_id, e, it, dst)
        if it["op"] in ("copy", "move") and (error := self._check_original(it, dst, post)):
            return ActionResult(e["action_id"], "conflict", dst.rel, error)
        # Recheck after restoration or a long read of the source. Someone may have edited the output.
        crash_point("undo_before_unlink")
        if self.fs.exists(dst.real):
            if self.fs.read_hash(dst.real) != post["dst_hash"] or not self._owns_output(it["seq"], dst):
                return ActionResult(e["action_id"], "conflict", dst.rel, "UNDO_TARGET_MODIFIED")
            self.fs.unlink(dst.real)
            self.fs.fsync_dir(dst.real.parent)
        crash_point("undo_after_unlink")
        for d in reversed(post.get("created_dirs", [])):
            p = self.sb.open_write(dst_alias, d).real
            if self.fs.is_empty_dir(p):
                self.fs.rmdir(p)
        crash_point("undo_after_rmdir")
        self.journal.record(plan_id, e["action_id"], it["op"], "undone", {}, ref=e["seq"])
        return ActionResult(e["action_id"], "undone", dst.rel)

    def _undo_replaced_sidecar(
        self, plan_id: str, e: dict[str, Any], it: dict[str, Any], dst: SafePath
    ) -> ActionResult:
        post, args = e["post_state"], it["args"]
        digest = it["pre_state"].get("dst", {}).get("hash")
        aid = e["action_id"]
        if not digest or args.get("backup_rel") != post["backup_rel"]:
            return ActionResult(aid, "conflict", dst.rel, "UNDO_BACKUP_CHANGED")
        backup = self.sb.open_write(dst.alias, post["backup_rel"])
        current = self.fs.read_hash(dst.real) if self.fs.exists(dst.real) else None
        old_there = self.fs.exists(backup.real)
        if current == digest and not old_there:  # interrupted after restoring the old file
            self.journal.record(plan_id, aid, it["op"], "undone", {}, ref=e["seq"])
            return ActionResult(aid, "undone", dst.rel)
        if current is not None and (current != post["dst_hash"] or not self._owns_output(it["seq"], dst)):
            return ActionResult(aid, "conflict", dst.rel, "UNDO_TARGET_MODIFIED")
        if old_there and self.fs.read_hash(backup.real) != digest:
            return ActionResult(aid, "conflict", dst.rel, "UNDO_BACKUP_CHANGED")
        if not old_there and args.get("sidecar_type") != "sidecar_json":
            return ActionResult(aid, "conflict", dst.rel, "UNDO_BACKUP_MISSING")
        # A generated JSON file can be withdrawn even if the previous file was purged (OUT-UNDO-009).
        # Retain the generated bytes and report the missing original to the person reviewing the undo.
        staged = self.sb.open_write(dst.alias, posixpath.join(TRASH_DIR, plan_id, "undo-sidecar", dst.rel))
        if current is not None:
            if self.fs.exists(staged.real):
                return ActionResult(aid, "conflict", dst.rel, "UNDO_TARGET_MODIFIED")
            self.fs.makedirs(staged.real.parent)
            self.fs.rename_noreplace(dst.real, staged.real)
            self.fs.fsync_dir(staged.real.parent)
            if self.fs.read_hash(staged.real) != post["dst_hash"]:
                self.fs.rename_noreplace(staged.real, dst.real)
                return ActionResult(aid, "conflict", dst.rel, "UNDO_TARGET_MODIFIED")
        if old_there:
            self._restore_sidecar_backup(dst, backup.rel, digest)
            if not self.fs.exists(dst.real) or self.fs.read_hash(dst.real) != digest:
                return ActionResult(aid, "conflict", dst.rel, "UNDO_TARGET_MODIFIED")
        warning = {} if old_there else {"error": "UNDO_BACKUP_MISSING"}
        self.journal.record(plan_id, aid, it["op"], "undone", warning, ref=e["seq"])
        return ActionResult(aid, "undone", dst.rel, warning.get("error"))
