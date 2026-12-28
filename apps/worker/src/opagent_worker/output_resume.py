"""Reconstruct a re-leased, approved output plan using only this Worker's own journal."""

from __future__ import annotations

import contextlib
import posixpath
import re
from collections.abc import Callable
from typing import Any

from opagent_core.planner import suffixed
from opagent_fs.executor import TRASH_DIR, Action, ActionResult, ApplyReport, Executor
from opagent_fs.safepath import PathViolation, RootNotAllowed, RootUnavailable


def _destination(plan_id: str, action: Action, path: str) -> bool:
    if action.op == "trash":
        return path == posixpath.join(TRASH_DIR, plan_id, action.src_rel)
    if path == action.dst_rel:
        return True
    if action.op not in ("copy", "move") or action.conflict_policy != "rename":
        return False
    return any(suffixed(action.dst_rel, int(n)) == path for n in re.findall(r" \(([1-9][0-9]{0,9})\)", path))


def _matches(plan_id: str, action: Action, entry: dict[str, Any], confirmed: bool) -> bool:
    op, args = entry["op"], entry["args"]
    if action.op == "trash":
        return bool(
            op == "trash_move"
            and args.get("src") == [action.src_alias, action.src_rel]
            and args.get("src_hash") == action.src_hash
            and args.get("dst") == [action.src_alias, posixpath.join(TRASH_DIR, plan_id, action.src_rel)]
        )
    if action.op.startswith("sidecar_"):
        return bool(op == "write_sidecar" and args.get("dst") == [action.dst_alias, action.dst_rel])
    dst = args.get("dst") or []
    return (
        (op == "copy" or (op == "move" and action.op == "move" and confirmed))
        and args.get("src") == [action.src_alias, action.src_rel]
        and args.get("src_hash") == action.src_hash
        and len(dst) == 2
        and dst[0] == action.dst_alias
        and _destination(plan_id, action, dst[1])
    )


def _inspect(
    plan_id: str, actions: list[Action], entries: list[dict[str, Any]], confirmed: bool
) -> tuple[dict[str, ActionResult], set[str]]:
    allowed = {a.action_id: a for a in actions}
    pending: dict[str, dict[str, Any]] = {}
    done: dict[str, ActionResult] = {}
    for e in entries:
        aid, phase = e["action_id"], e["phase"]
        action = allowed[aid]
        if aid in done:
            raise ValueError("closed action")
        if phase == "intent":
            if aid in pending or not _matches(plan_id, action, e, confirmed):
                raise ValueError("unapproved intent")
            pending[aid] = e
        elif phase == "rolled_back":
            pending.pop(aid)
        elif phase == "redirect":
            if aid not in pending or not _destination(plan_id, action, e["post_state"]["dst_rel"]):
                raise ValueError("unapproved redirect")
        elif phase == "done":
            intent = pending.pop(aid)
            post = e["post_state"]
            path = post["dst_rel"]
            if intent["seq"] != e["ref_seq"] or not _destination(plan_id, action, path):
                raise ValueError("foreign completion")
            stale = bool(post.get("restore_conflict"))
            renamed = action.op in ("move", "copy") and path != action.dst_rel
            done[aid] = ActionResult(
                aid,
                "done",
                path,
                error="PLAN_STALE" if stale else None,
                conflict="exists_diff" if renamed else "none",
                downgraded=stale or (action.op == "move" and intent["op"] == "copy"),
            )
        else:
            raise ValueError("unexpected journal phase")
    return done, set(pending)


def settle(executor: Executor, plan_id: str, actions: list[Action], confirmed: bool) -> ApplyReport:
    """What an apply that broke off had done, from the journal; the rest did not happen. Raises when the journal
    itself cannot be read."""
    with contextlib.suppress(Exception):  # an action that cannot be closed now stays open for the next start
        executor.recover(plan_id=plan_id)
    done, _ = _inspect(plan_id, actions, executor.journal.entries(plan_id), confirmed)
    rows = [done.get(a.action_id) or ActionResult(a.action_id, "failed", error="APPLY_INTERRUPTED") for a in actions]
    return ApplyReport(rows, "partially_applied" if done else "failed")


def resume_apply(
    executor: Executor,
    plan_id: str,
    actions: list[Action],
    confirmed: bool,
    control: Callable[[], str | None],
    heard: Callable[[ActionResult], None] | None = None,
) -> ApplyReport:
    """Do not repeat a rename or move if a process lost the final acknowledgement. A file whose record cannot be
    closed now (it is in use) stays open for the undo or the next start and costs only itself (OUT-EXE-030, 038)."""
    stop = control()
    try:
        done, pending = _inspect(plan_id, actions, executor.journal.entries(plan_id), confirmed)
        if pending:
            away = False
            try:
                executor.recover(plan_id=plan_id)
            except RootUnavailable:
                away = True
            except (OSError, PathViolation, RootNotAllowed):
                pass
            done, pending = _inspect(plan_id, actions, executor.journal.entries(plan_id), confirmed)
        if pending and away and stop != "cancel":  # its drive is still not there: it can be closed when it is back
            return ApplyReport(list(done.values()), "waiting", "FS_ROOT_UNAVAILABLE")
    except (KeyError, TypeError, ValueError, OSError):
        return ApplyReport([ActionResult(a.action_id, "failed", error="PLAN_STALE") for a in actions], "failed")
    done |= {aid: ActionResult(aid, "failed", error="APPLY_INTERRUPTED") for aid in pending}
    if heard is not None:
        for aid in pending:
            heard(done[aid])
    remaining = [a for a in actions if a.action_id not in done]
    if stop and remaining:
        ended = "partially_applied" if done else "cancelled"
        return ApplyReport(list(done.values()), "paused" if stop == "pause" else ended)
    report = executor.apply(plan_id, remaining, move_confirmed=confirmed, control=control, heard=heard)
    if (done and report.status in ("failed", "cancelled")) or (pending and report.status == "applied"):
        report.status = "partially_applied"
    done.update({r.action_id: r for r in report.results})
    report.results = [done[a.action_id] for a in actions if a.action_id in done]
    return report
