"""Shared values for the restricted local video index protocol (ADR-0059)."""

import re
from datetime import UTC, datetime, timedelta

import blake3

FORMATS = {
    ".mp4": "mov",
    ".mov": "mov",
    ".m4v": "mov",
    ".3gp": "mov",
    ".avi": "avi",
    ".webm": "matroska",
    ".mkv": "matroska",
    ".mts": "mpegts",
    ".m2ts": "mpegts",
}
PREVIEW_ISSUES = frozenset(
    {
        "decoder_missing",
        "decoder_unsupported",
        "decode_timeout",
        "decode_failed",
        "cache_unavailable",
        "partial",
    }
)
VISUAL_ISSUES = frozenset({"model_unavailable", "model_failed"})
MAX_SAMPLES = 25
PAGE_SIZE = 16

# ffprobe returns an ISO timestamp. It is untrusted, can be absent, and need not be the filming time (ADR-0069).
_EXPLICIT_TIME = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?"
    r"(?:Z|[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))"
)


def creation_time(value: object, now: datetime) -> datetime | None:
    """Preserve an explicit offset for the source calendar. Reject unknown offsets and clock placeholders."""
    if not isinstance(value, str) or len(value) > 32 or not _EXPLICIT_TIME.fullmatch(value) or value.endswith("-00:00"):
        return None
    try:
        result = datetime.fromisoformat(value)
        utc = result.astimezone(UTC)
    except (ValueError, OverflowError):
        return None
    if utc.year < 1900 or utc > now + timedelta(days=1):
        return None
    if utc.year in (1904, 1970) and utc == datetime(utc.year, 1, 1, tzinfo=UTC):
        return None
    return result


MAX_VIDEO_MS = 604_800_000
PLAY_DIR = "videos"  # under the thumbnail cache, beside the two-letter folders of the previews


def play_key(root_alias: str, rel: str, size_bytes: int, modified_at: str, file_identity: str | None) -> str:
    """The name of a video's playable copy in the derived cache (ADR-0088). The API and the Worker both work it out
    from the index row, so a changed file gets a new one. It says nothing about the path, and it is not a secret."""
    fields = (root_alias, rel, str(size_bytes), modified_at, file_identity or "")
    return blake3.blake3(("video-play-v1\0" + "\0".join(fields)).encode("utf-8")).hexdigest()
