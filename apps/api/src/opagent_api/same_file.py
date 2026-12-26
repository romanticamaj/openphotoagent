"""One file has one key, whichever folder of the library it is reached through (SRCH-DUP-024, 028). The library may
hold a folder and a folder inside it, and on Windows and macOS the letter case of a path says nothing. Taking two
different files for one only leaves a duplicate unlisted; taking one file for two would call the only copy extra."""

from __future__ import annotations

import unicodedata
from collections.abc import Callable
from typing import Any

from opagent_core.system_trash import in_system_trash
from opagent_db.schema import worker
from sqlalchemy import select

Key = tuple[str | None, str, str]


def keys(c: Any) -> Callable[[str | None, str, str], Key]:
    """(worker, folder, path) → its key."""
    inside = {
        (wid, r["alias"]): (r["within"], str(r.get("within_rel") or ""))
        for wid, roots in c.execute(select(worker.c.id, worker.c.roots))
        for r in roots or []
        if r.get("within")
    }

    def of(wid: str | None, alias: str, rel: str) -> Key:
        if (at := inside.get((wid, alias))) is not None:
            alias, rel = at[0], "/".join(p for p in (at[1], rel) if p)
        return wid, alias, unicodedata.normalize("NFC", rel).casefold()

    return of


def a_photo(rel: str) -> bool:
    """Not one an older scan found in a system's trash."""
    return not in_system_trash(rel)
