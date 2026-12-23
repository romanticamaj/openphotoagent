"""path_template rendering (docs/02 §3.2, 09a §1.2). Pure: no I/O.

Syntax: ``{var}`` and ``{var:<strftime>}``; UI aliases ``{date:YYYY}`` etc. compile to
``{taken_at:%Y}``. Missing ``taken_at`` falls back to ``mtime`` and reports
``date_source="mtime"`` (CORE-TPL-004). Every variable value is sanitized into a single
safe path segment (CORE-TPL-006..015, CORE-TPL-024).
"""

from __future__ import annotations

import posixpath
import re
import unicodedata
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

DateSource = Literal["exif_offset", "exif_gps_tz", "exif_local_assumed", "mtime"]
_TOKEN = re.compile(r"\{([a-z_][a-z_0-9]*)(?::([^}]*))?\}")
_DATE_ALIASES = {"YYYY": "%Y", "YYYY-MM": "%Y-%m", "MM": "%m", "DD": "%d", "YYYY-MM-DD": "%Y-%m-%d"}
MAX_SEGMENT_BYTES = 255

# characters that must never appear in a segment: path separators, Windows-illegal, and slash look-alikes
_REPLACE = set('/\\:*?"<>|') | {"／", "∕", "⁄", "＼"}
# invisible / direction-changing characters (ZWJ U+200D is kept: it is part of emoji sequences)
_REMOVE = (
    {chr(c) for c in range(0x20)}
    | {"\x7f", "\u200b", "\u200e", "\u200f", "\ufeff"}
    | {chr(c) for c in (*range(0x202A, 0x202F), *range(0x2066, 0x206A))}
)
_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
_UNKNOWN = {"zh-TW": "_未知", "en": "_unknown"}


@dataclass(frozen=True)
class RenderValues:
    stem: str
    ext: str
    taken_at: datetime | None = None
    taken_at_source: DateSource = "exif_offset"
    mtime: datetime | None = None
    category: str | None = None
    category_key: str | None = None
    country: str | None = None
    tags: tuple[tuple[str, float], ...] = ()
    tag_display: dict[str, str] | None = None
    admin1: str | None = None
    city: str | None = None
    source: str | None = None


@dataclass(frozen=True)
class RenderResult:
    rel: str
    date_source: DateSource | None
    casefold_key: str = ""


@dataclass(frozen=True)
class _Part:
    literal: str | None = None
    var: str | None = None
    fmt: str | None = None


@dataclass(frozen=True)
class Template:
    source: str
    parts: tuple[_Part, ...]

    @property
    def uses_date(self) -> bool:
        return any(p.var == "taken_at" for p in self.parts)


def _graphemes(s: str) -> list[str]:
    """Approximate extended grapheme clusters: base + combining marks/variation selectors/skin tones, ZWJ joins."""
    out: list[str] = []
    join_next = False
    for ch in s:
        cp = ord(ch)
        extend = (
            unicodedata.category(ch).startswith("M")
            or 0xFE00 <= cp <= 0xFE0F
            or 0x1F3FB <= cp <= 0x1F3FF
            or 0xE0020 <= cp <= 0xE007F
            or ch == "\u200d"
        )
        if out and (extend or join_next):
            out[-1] += ch
        else:
            out.append(ch)
        join_next = ch == "\u200d"
    return out


def truncate_bytes(s: str, limit: int) -> str:
    out, used = [], 0
    for g in _graphemes(s):
        n = len(g.encode("utf-8"))
        if used + n > limit:
            break
        out.append(g)
        used += n
    return "".join(out)


def _fix_reserved(s: str) -> str:
    base, dot, rest = s.partition(".")
    if base.upper() in _RESERVED:
        return f"{base}_{dot}{rest}"
    return s


def sanitize_segment(value: str, limit: int = MAX_SEGMENT_BYTES) -> str:
    """Turn any string into one safe path segment (never empty, '.', '..', reserved, or > limit bytes)."""
    s = unicodedata.normalize("NFC", value)
    s = "".join(ch for ch in s if ch not in _REMOVE)
    s = "".join("_" if ch in _REPLACE else ch for ch in s)
    s = s.strip().rstrip(". ").strip()
    if not s:  # all-dot values ("." "..", "...") were stripped to "" just above (CORE-TPL-008)
        return "_"
    s = _fix_reserved(s)
    return truncate_bytes(s, limit) or "_"


TRASH_NAME = ".opagent-trash"  # the undo folder: nothing is ever organized into it
_ILLEGAL = set('<>:"|?*\\/')
_HIDDEN = {"Cc", "Cf", "Zl", "Zp", "Cs"}
_BLANK = frozenset("\u115f\u1160\u2800\u3164\uffa0")  # letters and symbols that are drawn as nothing


def _reserved_base(seg: str) -> str | None:
    """The Windows device a name stands for, as the path sandbox reads it (``CON``, ``con .txt``), or ``None``."""
    base = seg.partition(".")[0].rstrip(" .")
    return base if base.upper() in _RESERVED else None


def _hidden(s: str, i: int) -> bool:
    if s[i] in _BLANK:
        return True
    if unicodedata.category(s[i]) not in _HIDDEN:
        return False
    joins = s[i] == "\u200d" and 0 < i < len(s) - 1 and unicodedata.category(s[i + 1]) == "So"
    return not (joins and unicodedata.category(s[i - 1]) in ("So", "Sk", "Mn"))


def hidden_char(s: str) -> str | None:
    """The first character a person cannot see: control, zero-width, bidi. A joiner inside an emoji is not one."""
    return next((ch for i, ch in enumerate(s) if _hidden(s, i)), None)


def without_hidden(s: str) -> str:
    return "".join(ch for i, ch in enumerate(s) if not _hidden(s, i))


def segment_ok(seg: str) -> bool:
    """A folder or file name every supported disk takes and the path sandbox accepts, written as it stands
    (CORE-TPL-026). ``opagent_fs.check_rel`` has the same rules; CORE-TPL-027 holds the two together."""
    return not (
        seg in ("", ".", "..")
        or seg[-1] in ". "
        or any(ch in _ILLEGAL for ch in seg)
        or hidden_char(seg) is not None
        or _reserved_base(seg) is not None
        or seg.casefold() == TRASH_NAME
    )


def folder_ok(rel: str) -> bool:
    """A destination folder inside a root, as every worker's sandbox reads it. It may exist already, so a character
    only Windows refuses is left to the worker that has the folder."""
    return not (
        any(ch in rel for ch in "\x00\\:")
        or rel.startswith("/")
        or any(
            seg in (".", "..")
            or len(seg.encode("utf-8")) > MAX_SEGMENT_BYTES
            or _reserved_base(seg) is not None
            or seg.casefold() == TRASH_NAME
            for seg in rel.split("/")
        )
    )


def _put_together(seg: str) -> str:
    """Every value was made safe on its own; the name they form together is made safe here (``COM`` + ``1``)."""
    base = _reserved_base(seg)
    if base is not None:
        seg = f"{base}_{seg[len(seg.partition('.')[0]) :]}"
    return seg


class TemplateError(ValueError):
    def __init__(self, code: str, pos: int = 0) -> None:
        super().__init__(f"{code} at {pos}")
        self.code = code
        self.pos = pos


@dataclass(frozen=True)
class PathTooLong:
    length: int
    limit: int
    conflict: str = "path_too_long"
    fix: str = "fs.long_paths"


WINDOWS_MAX_PATH = 259  # MAX_PATH (260) minus the terminating NUL
POSIX_PATH_MAX = 4095
MAX_TEMPLATE_LEN = 200
KNOWN_VARS = {
    "category",
    "category_key",
    "taken_at",
    "date",
    "stem",
    "ext",
    "country",
    "admin1",
    "city",
    "tag",
    "source",
}
_STRFTIME_OK = set("YmdHMSyj%")
_DRIVE = re.compile(r"^[A-Za-z]:")


def check_full_path(target_abs: str, rel: str, platform: str, long_paths: bool) -> PathTooLong | None:
    """CORE-TPL-016: full path length check; returns a value (not an exception) so the planner can mark a conflict."""
    if platform == "windows":
        if long_paths:
            return None
        n = len(target_abs.rstrip("\\/")) + 1 + len(rel)
        return PathTooLong(n, WINDOWS_MAX_PATH) if n > WINDOWS_MAX_PATH else None
    n = len((target_abs.rstrip("/") + "/" + rel).encode("utf-8"))
    return PathTooLong(n, POSIX_PATH_MAX) if n > POSIX_PATH_MAX else None


def split_name(name: str) -> tuple[str, str]:
    """CORE-TPL-021: last-dot split, leading-dot names have no extension, extension case is kept."""
    stem, ext = posixpath.splitext(name)
    return stem, ext


def _check_strftime(fmt: str, pos: int) -> None:
    i = 0
    while i < len(fmt):
        if fmt[i] == "%":
            if i + 1 >= len(fmt) or fmt[i + 1] not in _STRFTIME_OK:
                raise TemplateError("STRFTIME_NOT_ALLOWED", pos)
            i += 2
        else:
            i += 1


_ANY_DAY = datetime(2001, 12, 23, 10, 20, 30, tzinfo=UTC)


def compile_template(template: str) -> Template:
    """Validate and compile (CORE-TPL-017..020). Errors carry a 1-based character position."""
    if len(template) > MAX_TEMPLATE_LEN:
        raise TemplateError("TEMPLATE_TOO_LONG", MAX_TEMPLATE_LEN + 1)
    skeleton = _TOKEN.sub("x", template)
    if "\\" in skeleton or skeleton.startswith("/") or _DRIVE.match(skeleton):
        raise TemplateError("TEMPLATE_PATH_ESCAPE", 1)
    if any(seg in ("", ".", "..") for seg in skeleton.split("/")):
        raise TemplateError("TEMPLATE_PATH_ESCAPE", 1)
    parts: list[_Part] = []
    pos = 0
    for m in _TOKEN.finditer(template):
        if m.start() > pos:
            parts.append(_Part(literal=template[pos : m.start()]))
        var, fmt = m.group(1), m.group(2)
        if var not in KNOWN_VARS:
            raise TemplateError("UNKNOWN_VAR", m.start() + 1)
        if var == "date":
            var, fmt = "taken_at", _DATE_ALIASES.get(fmt or "YYYY", fmt)
        if var == "taken_at" and fmt:
            _check_strftime(fmt, m.start() + 1)
        if var == "tag" and not fmt:
            raise TemplateError("TAG_PREFIX_REQUIRED", m.start() + 1)
        parts.append(_Part(var=var, fmt=fmt))
        pos = m.end()
    if pos < len(template):
        parts.append(_Part(literal=template[pos:]))
    # what the template itself says, with any date and a plain value for the rest: a name that would be refused when
    # the plan is carried out is refused now (CORE-TPL-026)
    if any(hidden_char(p.fmt or "") for p in parts):
        raise TemplateError("TEMPLATE_NAME_INVALID", 1)
    said = "".join(p.literal or (_ANY_DAY.strftime(p.fmt or "%Y") if p.var == "taken_at" else "x") for p in parts)
    if not all(segment_ok(seg) for seg in said.split("/")):
        raise TemplateError("TEMPLATE_NAME_INVALID", 1)
    return Template(template, tuple(parts))


def render(
    tpl: Template,
    values: RenderValues,
    fallback_values: dict[str, str] | None = None,
    lang: str = "zh-TW",
) -> RenderResult:
    when, source = values.taken_at, values.taken_at_source
    if when is None:
        when, source = values.mtime, "mtime"
    out: list[str] = []
    for p in tpl.parts:
        if p.literal is not None:
            out.append(p.literal)
        elif p.var == "taken_at":
            assert when is not None, "either taken_at or mtime is required"
            out.append(when.strftime(p.fmt or "%Y-%m-%d"))
        elif p.var == "ext":
            out.append("".join("_" if ch in _REPLACE else ch for ch in values.ext if ch not in _REMOVE))
        else:
            raw = _tag_value(values, p.fmt or "") if p.var == "tag" else getattr(values, p.var or "", None)
            if raw in (None, ""):
                raw = (fallback_values or {}).get(p.var or "") or _UNKNOWN.get(lang, _UNKNOWN["en"])
            out.append(sanitize_segment(str(raw)))
    segs = [_put_together(x) for x in "".join(out).split("/")]
    last = segs[-1]
    if len(last.encode("utf-8")) > MAX_SEGMENT_BYTES:
        ext = values.ext if values.ext and last.endswith(values.ext) else ""
        keep = MAX_SEGMENT_BYTES - len(ext.encode("utf-8"))
        segs[-1] = truncate_bytes(last[: len(last) - len(ext)], keep) + ext
    segs = [truncate_bytes(x, MAX_SEGMENT_BYTES).rstrip(". ") or "_" for x in segs]
    rel = "/".join(segs)
    key = unicodedata.normalize("NFC", rel).casefold()
    return RenderResult(rel=rel, date_source=source if tpl.uses_date else None, casefold_key=key)


def _tag_value(values: RenderValues, prefix: str) -> str | None:
    cands = [(score, key) for key, score in values.tags if key.startswith(prefix + ".")]
    if not cands:
        return None
    _, key = max(cands)
    return (values.tag_display or {}).get(key) or key.rsplit(".", 1)[-1]
