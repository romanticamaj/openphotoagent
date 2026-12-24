"""Shared values for the restricted local video index protocol (ADR-0059)."""

import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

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
    ".wmv": "asf",
    ".mpg": "mpeg",
    ".mpeg": "mpeg",
    ".flv": "flv",
}
# Video files that no index reads. They are counted and named, so nobody has to wonder where they went (VID-IDX-007).
OTHER_VIDEO = frozenset({".3g2", ".asf", ".dv", ".f4v", ".mxf", ".ogm", ".ogv", ".rm", ".rmvb", ".vob"})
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
    """The name of a video's playable copy in the derived cache (ADR-0089). The API and the Worker both work it out
    from the index row, so a changed file gets a new one. It says nothing about the path, and it is not a secret."""
    fields = (root_alias, rel, str(size_bytes), modified_at, file_identity or "")
    return blake3.blake3(("video-play-v2\0" + "\0".join(fields)).encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class DateTerm:
    """A date in a search, as precise as it was written."""

    raw: str
    year: int | None = None
    month: int | None = None
    day: int | None = None
    # instead of the parts: from this day up to, not including, that one (YYYY-MM-DD)
    span: tuple[str, str] | None = None


_ZH_NUMBERS = {"十": 10, **{c: n for n, c in enumerate("一二三四五六七八九", 1)}}
_NUM = r"(?:\d{1,2}|[一二三四五六七八九十]{1,3})"
_YEAR = r"(?:19|20)\d\d"
# "may" is a word far more often than a month
_MONTHS = ["january", "february", "march", "april", "-", "june", "july", "august"]
_MONTHS += ["september", "october", "november", "december"]
_DATES = re.compile(
    rf"(?<!\d)({_YEAR})\s*年(?:\s*({_NUM})\s*月份?(?:\s*({_NUM})\s*[日號号])?)?"
    rf"|(?<!\d)()({_NUM})\s*月份?(?:\s*({_NUM})\s*[日號号])?"
    rf"|(?<!\d)({_YEAR})[/.-](\d{{1,2}})(?:[/.-](\d{{1,2}}))?(?!\d)"
    r"|(?<![\d/])()(\d{1,2})/(\d{1,2})(?![\d/])"
    rf"|(?<![a-z])()({'|'.join(m for m in _MONTHS if m != '-')})()(?![a-z])",
    re.IGNORECASE,
)


def _number(text: str) -> int:
    if text.isdigit():
        return int(text)
    if text.lower() in _MONTHS:
        return _MONTHS.index(text.lower()) + 1
    tens, ten, ones = text.rpartition("十")
    if not ten:
        return _ZH_NUMBERS[text] if len(text) == 1 else 0
    if len(tens) > 1 or len(ones) > 1:
        return 0
    return (_ZH_NUMBERS[tens] if tens else 1) * 10 + (_ZH_NUMBERS[ones] if ones else 0)


def digit_months(text: str) -> str:
    """「去年六月」 as 「去年6月」, for rules that read digits only."""
    return re.sub(r"[一二三四五六七八九十]{1,3}(?=\s*月)", lambda m: str(_number(m[0]) or m[0]), text)


def play_work(length_ms: int, width: int, height: int) -> int:
    """How much a conversion has to do, in ms of 1080p video: half of it goes by the picture's size, the output being
    1080p at most. Measured: 4K HEVC took 2.9 times as long as 1080p, this says 2.5 (ADR-0089)."""
    return round(length_ms * (0.5 + 0.5 * width * height / (1920 * 1080)))


def split_dates(query: str) -> tuple[list[DateTerm], str]:
    """The dates in a video search, however they are written, and the words around them (VID-017). What cannot be a
    date (a thirteenth month) stays a word."""
    found: list[DateTerm] = []

    def take(m: re.Match[str]) -> str:
        parts = [g for g in m.groups() if g is not None]
        year, month, day = (_number(p) if p else None for p in (*parts, "", "")[:3])
        try:
            date(year or 2000, 1 if month is None else month, 1 if day is None else day)
        except ValueError:
            return m[0]
        found.append(DateTerm(m[0], year, month, day))
        return " "

    return found, " ".join(_DATES.sub(take, query).split())
