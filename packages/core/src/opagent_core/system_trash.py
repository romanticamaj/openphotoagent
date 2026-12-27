"""The trash and snapshot folders of Windows, macOS, Linux and network drives, met when a whole drive is the library.
What is in one was thrown away, or is kept by the system for a while: it is not a photo of the library, and never the
copy a clean-up keeps (TRASH-023, SCAN-028)."""

import re

NAMES = frozenset(
    {
        "$recycle.bin",
        "system volume information",
        ".trash",
        ".trashes",
        "#recycle",  # Synology
        "@recycle",  # QNAP
        ".recycle",  # Samba
        "#snapshot",
        "@recently-snapshot",
        ".snapshot",
        ".zfs",
    }
)
_MOUNT_TRASH = re.compile(r"\.trash-\d+")  # one per user on a mounted drive (freedesktop.org)


def in_system_trash(rel: str) -> bool:
    return any(p in NAMES or _MOUNT_TRASH.fullmatch(p) is not None for p in rel.casefold().split("/"))
