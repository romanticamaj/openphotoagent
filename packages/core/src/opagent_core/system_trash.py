"""The trash folders of Windows, macOS and Linux, met when a whole drive is the library. What is in one was thrown
away: it is not a photo of the library, and never the copy a clean-up keeps (TRASH-023, SCAN-028)."""

NAMES = frozenset({"$recycle.bin", "recycler", "system volume information", ".trash", ".trashes"})


def in_system_trash(rel: str) -> bool:
    return any(p in NAMES or p.startswith(".trash-") for p in rel.casefold().split("/"))
