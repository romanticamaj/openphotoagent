"""Reverse only a plan's authorized outstanding actions and replay its own durable acknowledgements."""

from __future__ import annotations

import contextlib
import sqlite3
from collections.abc import Callable
from typing import Any

from opagent_fs.executor import Executor


def _inspect(entries: list[dict[str, Any]]) -> tuple[set[str], dict[str, str | None]]:
    # A journal phase name alone is not proof. The intent -> done -> undone reference chain
    # must name the same action and operation, in the same journal.entries(plan_id) result.
    intents: dict[int, tuple[str, str]] = {}
    completed: dict[int, tuple[str, str]] = {}
    done: set[str] = set()
    restored: dict[str, str | None] = {}
    for entry in entries:
        aid, phase = entry["action_id"], entry["phase"]
        key = (aid, entry["op"])
        if phase == "intent":
            intents[entry["seq"]] = key
        elif phase == "done":
            if aid in done or intents.get(entry["ref_seq"]) != key:
                raise ValueError("invalid completion")
            done.add(aid)
            completed[entry["seq"]] = key
        elif phase == "undone":
            if aid in restored or completed.get(entry["ref_seq"]) != key:
                raise ValueError("invalid reversal")
            post = entry["post_state"]
            if not isinstance(post, dict) or post.get("error") not in (None, "UNDO_BACKUP_MISSING"):
                raise ValueError("invalid warning")
            restored[aid] = post.get("error")
    return done - restored.keys(), restored


def reverse_all(
    executor: Executor, pid: str, ids: Any, unsure: Any, control: Callable[[], str | None]
) -> dict[str, Any]:
    """``unsure``: actions nobody could tell the outcome of when the apply broke off (OUT-EXE-029). The journal decides
    now: what it holds is reversed and reported, what it does not hold never happened and is left out of the rows."""
    if not isinstance(ids, list):
        return {"results": reverse(executor, pid, ids, control)}
    try:
        return _settled(executor, pid, ids, unsure or [], control)
    except (OSError, sqlite3.OperationalError):
        # The disk or the journal is busy. Everything done so far is in the journal or is found again by its hash, so
        # asking once more is safe; what the error said may name files (OUT-UNDO-025).
        rows = [{"action_id": a, "status": "conflict", "error": "UNDO_INTERRUPTED"} for a in [*ids, *(unsure or [])]]
        return {"results": rows, "unsure_checked": True}


def _settled(
    executor: Executor, pid: str, ids: list[str], unsure: list[str], control: Callable[[], str | None]
) -> dict[str, Any]:
    def open_ones() -> set[str]:
        return {aid for plan, aid, *_ in executor.journal.open_intents() if plan == pid}

    if open_ones() & {*ids, *unsure}:  # also in a retry: the file may be free by now (OUT-UNDO-024)
        with contextlib.suppress(Exception):  # one that still cannot be closed is reported below
            executor.recover(plan_id=pid)
    entries = executor.journal.entries(pid)
    known = {e["action_id"] for e in entries if e["phase"] == "done"}
    still_open = open_ones() - known
    taken_back = {e["action_id"] for e in entries if e["phase"] == "rolled_back"} - known - still_open
    rows = {
        r["action_id"]: r
        for r in reverse(executor, pid, [a for a in [*ids, *unsure] if a in known or a in ids], control)
    }
    for a in [*ids, *unsure]:
        if a in still_open:
            rows[a] = {"action_id": a, "status": "conflict", "error": "UNDO_INTERRUPTED"}
        elif a in taken_back and a in ids:  # nothing of it is left on the disk, and the journal says so
            rows[a] = {"action_id": a, "status": "undone", "error": None}
    return {"results": [rows[a] for a in [*ids, *unsure] if a in rows], "unsure_checked": True}


def reverse(executor: Executor, pid: str, ids: Any, control: Callable[[], str | None]) -> list[dict[str, Any]]:
    if not isinstance(ids, list) or not all(isinstance(i, str) and i for i in ids) or len(set(ids)) != len(ids):
        return []  # a legacy unbound task cannot authorize a new disk change
    allowed = set(ids)
    try:
        outstanding, restored = _inspect(executor.journal.entries(pid))
        # The executor replays every outstanding entry in reverse. Reject the entire replay if
        # that set is larger than the request. Already-restored entries from prior attempts are fine.
        if not outstanding.issubset(allowed):
            raise ValueError("unapproved local action")
    except (KeyError, TypeError, ValueError):
        return [{"action_id": aid, "status": "conflict", "error": "UNDO_RESULT_INVALID"} for aid in ids]

    rows = {
        aid: {"action_id": aid, "status": "undone", "error": error} for aid, error in restored.items() if aid in allowed
    }
    if outstanding:
        for item in executor.undo(pid, control=control):
            rows[item.action_id] = {"action_id": item.action_id, "status": item.status, "error": item.error}

    # A pause/cancel can leave some local completions unprocessed. A missing journal entry is
    # different: without durable evidence the application cannot safely repeat the reversal.
    for aid in ids:
        if aid not in rows:
            error = "UNDO_INTERRUPTED" if aid in outstanding else "UNDO_JOURNAL_MISSING"
            rows[aid] = {"action_id": aid, "status": "conflict", "error": error}
    return [rows[aid] for aid in ids]
