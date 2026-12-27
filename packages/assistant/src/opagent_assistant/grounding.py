"""Guard rails on every assistant answer (10 §8.5–§8.10). The model writes prose; facts come from tools:

* a cited photo ``[[photo:ID]]`` must be one the tools returned in this turn, else the citation is dropped;
* a number in a statistics answer must be a ``count_photos`` result, else it is replaced (or removed);
* when the tools found nothing, the answer is a refusal with concrete ways to broaden — never "found 5";
* missing metadata is said to be missing, never guessed;
* Markdown is limited to a whitelist (no images, no links: nothing a client could fetch);
* text from photos reaches the model only inside ``<photo_text … untrusted>``; suspect captions not at all;
* an action is a plan card built from the plan's own data, never from the model's description.
"""

from __future__ import annotations

import html
import re
import unicodedata
from dataclasses import dataclass
from typing import Any

from opagent_mcp.sanitize import suspect, untrusted

CITE = re.compile(r"\[\[photo:([A-Za-z0-9_-]+)\]\]")
NUMBER = re.compile(r"(?<![\w.])\d{1,3}(?:,\d{3})+(?![\d,])|(?<![\w.,])\d+(?![\d,])")
PHOTO_COUNT = re.compile(r"(?<![\w.,])(\d{1,3}(?:,\d{3})+|\d+)(\s*張)")
STAT = re.compile(r"幾張|多少張|多少|幾個|how many|count|數量|統計", re.IGNORECASE)
MD_IMAGE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
MD_LINK = re.compile(r"(?<!\[)\[([^\]\[]+)\]\((?:https?:|//|www\.)[^)]*\)")
BARE_URL = re.compile(r"https?://\S+")
FIELD_LABEL = {
    "taken_at": "日期",
    "month_day": "日期",
    "tags_any": "標籤",
    "tags_all": "標籤",
    "place": "地點",
    "categories": "分類",
    "persons_all": "人物",
    "persons_any": "人物",
    "camera": "相機",
}


@dataclass
class Grounded:
    text: str
    dropped_citations: int = 0
    number_fixes: int = 0
    refused: bool = False


def is_statistic(question: str) -> bool:
    return bool(STAT.search(question))


def _fmt(n: int) -> str:
    return f"{n:,}"


def relaxed(relax: list[tuple[str, int]]) -> str:
    """What the question would find with one condition less; "" when nothing."""

    def hint(f: str, n: int) -> str:
        if f.startswith("text:"):
            return f"不限「{f[5:]}」有 {_fmt(n)} 張"
        return f"不限{FIELD_LABEL.get(f, f)}有 {_fmt(n)} 張"

    hints = "；".join(hint(f, n) for f, n in relax if n > 0)
    return f"放寬條件的話：{hints}。" if hints else ""


def ground(
    text: str,
    *,
    seen: set[str],
    counts: list[int],
    total: int | None,
    statistic: bool = False,
    relax: list[tuple[str, int]] | None = None,
    allowed_numbers: set[str] | frozenset[str] = frozenset(),
) -> Grounded:
    """``allowed_numbers``: numbers the user wrote (years, "前 3 張") are theirs, not claims to check."""
    out = Grounded(text)
    if total == 0:  # nothing found: a refusal with the counts of broader searches (10 §8.6)
        out.text = "找不到符合條件的照片。" + relaxed(relax or [])
        out.refused = True
        return out

    def cite(m: re.Match[str]) -> str:
        if m.group(1) in seen:
            return m.group(0)
        out.dropped_citations += 1
        return ""

    t = CITE.sub(cite, text)
    if statistic:
        allowed = {_fmt(c) for c in counts} | {str(c) for c in counts} | set(allowed_numbers)

        def num(m: re.Match[str]) -> str:
            if m.group(0) in allowed:
                return m.group(0)
            out.number_fixes += 1
            return _fmt(counts[0]) if len(counts) == 1 else ""

        t = NUMBER.sub(num, t)
    elif total is not None:  # a retrieval answer may say how many photos: only the search total
        known = {_fmt(total), str(total), *allowed_numbers}

        def photos(m: re.Match[str]) -> str:
            if m.group(1) in known:
                return m.group(0)
            out.number_fixes += 1
            return f"{_fmt(total)}{m.group(2)}"

        t = PHOTO_COUNT.sub(photos, t)
    out.text = t
    return out


_EXPLAINED = re.compile(r"「([^」]+)」→")
_FILLER = re.compile(r"[的上裡里在和與跟中有之及、，。？?！!\s]|照片|相片|圖片|photos?|pictures?", re.IGNORECASE)


def unmatched_words(text: str, explain: list[str]) -> str:
    """What is left of the query once the words the planner turned into filters (and fillers) are removed."""
    rest = text
    for w in sorted(_EXPLAINED.findall(" ".join(explain)), key=len, reverse=True):
        rest = rest.replace(w, " ")
    return _FILLER.sub("", rest)


def location_answer(place: str | None) -> str:
    return place if place else "這張照片沒有位置資訊。"


def safe_markdown(md: str) -> str:
    md = MD_IMAGE.sub("", md)
    md = MD_LINK.sub(lambda m: m.group(1), md)
    return BARE_URL.sub("", md)


def _photo_data(value: str) -> str:
    # The cloud name guard performs NFKC. Escape after that conversion here as well:
    # otherwise full-width brackets in a sanitized tag turn back into a closing element.
    normalized = unicodedata.normalize("NFKC", value)
    return "".join(ch for ch in normalized if unicodedata.category(ch) not in {"Cf", "Cc"} or ch in "\n\t")


def photo_block(p: dict[str, Any]) -> str:
    """One photo as the model sees it: id and tags; caption only as untrusted, escaped data."""
    parts = [f'<photo id="{html.escape(str(p["id"]))}">']
    tags = [
        html.escape(_photo_data(entry["text"]), quote=False)
        for name in p.get("tags") or []
        if (entry := untrusted(_photo_data(str(name)), "user", max_len=120)) and not entry["injection_suspect"]
    ]
    if tags:
        parts.append(f"<photo_tags untrusted>{', '.join(tags)}</photo_tags>")
    cap = p.get("caption") or {}
    caption = _photo_data(cap.get("text") or "")
    if caption and not cap.get("injection_suspect") and not suspect(caption):
        parts.append(
            f'<photo_text origin="{html.escape(str(cap.get("origin", "vlm_caption")))}" untrusted>'
            f"{html.escape(caption, quote=False)}</photo_text>"
        )
    elif cap.get("text"):
        parts.append('<photo_text untrusted withheld="injection_suspect"/>')
    parts.append("</photo>")
    return "\n".join(parts)


def plan_card(plan: dict[str, Any], llm_text: str = "") -> dict[str, Any]:
    """What the confirmation card shows comes from the plan, whatever the model wrote (ASK-ACT-002)."""
    s = plan.get("summary") or {}
    return {
        "kind": "plan",
        "plan_id": plan["plan_id"],
        "action": s.get("action"),
        "count": int(s.get("actions", 0)),
        "target": s.get("target"),
        "needs_approval": True,
    }
