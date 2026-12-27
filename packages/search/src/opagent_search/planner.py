"""Rule-based query planner (05 §2.3; 09b SRCH-PLAN): natural language → structured search filters.

Output is the REST ``/search`` request shape (and MCP ``search_photos`` arguments)::

    {"text": "...", "filters": {...}, "planner": {"source": "rules", "confidence": 0.0–1.0, "explain": [...]}}

Every recognised span becomes one filter and one ``explain`` line (shown as a removable chip in the UI); what is
left, minus stop words, stays in ``text``. Dates are local dates in the workspace time zone and ranges are
half-open. The planner is deterministic, does no I/O beyond its injected gazetteer and never raises.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable, Collection
from datetime import date, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from opagent_core.lunar import lunar_new_year

# how a question is worded, not what it asks about: the words around the subject in 「我有幾張滑雪的照片？」
QUESTION_FRAME = re.compile(
    # 「拍了什麼」 「有哪些」 ask about what is in the range: the question, not a word to find (SRCH-PLAN-025)
    r"拍了些?什麼|拍了哪些|拍了啥|有哪些|有什麼|是什麼|"
    r"我有|我的|有沒有|(?:總共|一共|共)?(?:有幾張|有多少張?|多少張|幾張)|幫我找|幫我|請列出|請問|請|列出|找出|所有|全部|"
    r"的?照片|的?相片|的?圖片|how many|do i have|show me|find me|find all|[？?！!。，,]+",
    re.IGNORECASE,
)

STOP_WORDS = {
    "的",
    "照片",
    "相片",
    "圖片",
    "在",
    "拍的",
    "用",
    "時",
    "時候",
    "photo",
    "photos",
    "pictures",
    "of",
    "in",
    "the",
    "at",
}
LUNAR_NEW_YEAR = ("農曆新年", "舊曆年", "農曆年", "過年", "春節", "新春", "大年")  # ADR-0008, longest first
SEASONS = {"春天": (3, 6), "春季": (3, 6), "夏天": (6, 9), "夏季": (6, 9), "秋天": (9, 12), "秋季": (9, 12)}
WINTER = ("冬天", "冬季")
CAMERAS = {
    "fujifilm": "FUJIFILM",
    "fuji": "FUJIFILM",
    "富士": "FUJIFILM",
    "sony": "SONY",
    "索尼": "SONY",
    "canon": "Canon",
    "佳能": "Canon",
    "nikon": "NIKON CORPORATION",
    "尼康": "NIKON CORPORATION",
    "iphone": "Apple",
    "apple": "Apple",
    "leica": "LEICA CAMERA AG",
    "徠卡": "LEICA CAMERA AG",
    "olympus": "OLYMPUS CORPORATION",
    "panasonic": "Panasonic",
    "ricoh": "RICOH IMAGING COMPANY, LTD.",
}


def _iso(d: date) -> str:
    return d.isoformat()


def _range(a: date, b: date) -> dict[str, str]:
    return {"from": _iso(a), "to": _iso(b)}


def _next_month(y: int, m: int) -> date:
    return date(y + 1, 1, 1) if m == 12 else date(y, m + 1, 1)


class _Text:
    """The query with recognised spans blanked out."""

    def __init__(self, q: str) -> None:
        self.s = unicodedata.normalize("NFKC", q)

    def take(self, pattern: str, flags: int = 0) -> re.Match[str] | None:
        m = re.search(pattern, self.s, flags)
        if m:
            self.s = self.s[: m.start()] + " " + self.s[m.end() :]
        return m

    def take_word(self, word: str, unless: tuple[str, ...] = ()) -> bool:
        """Take ``word`` out of the text; not where it begins one of ``unless`` (聖誕 in 聖誕樹, SRCH-PLAN-031)."""
        low = self.s.lower()
        i = low.find(word.lower())
        while i >= 0 and any(low.startswith(u.lower(), i) for u in unless):
            i = low.find(word.lower(), i + 1)
        if i < 0:
            return False
        self.s = self.s[:i] + " " + self.s[i + len(word) :]
        return True

    def rest(self) -> str:
        out: list[str] = []
        for tok in self.s.split():
            for w in sorted(STOP_WORDS, key=len, reverse=True):  # particles glued to a token: 在、的
                if tok != w and len(w) == 1 and not w.isascii() and (tok.startswith(w) or tok.endswith(w)):
                    tok = tok.removeprefix(w).removesuffix(w)
            if tok and tok.lower() not in STOP_WORDS:
                out.append(tok)
        return " ".join(out)


def _year(t: _Text, today: date, explain: list[str]) -> int | None:
    m = t.take(r"民國\s*(\d{1,3})\s*年")
    if m:
        y = 1911 + int(m.group(1))
        explain.append(f"「{m.group(0).replace(' ', '')}」→ {y} 年")
        return y
    # 「2025年」 takes its 年 even before a month: 「2025年11月」 left 「年」 behind as a word (SRCH-PLAN-023)
    m = t.take(r"(?<!\d)(1[89]\d\d|20\d\d|2100)(?:\s*年|(?!\d))")
    if m:
        return int(m.group(1))
    for word, delta in (("前年", 2), ("去年", 1), ("今年", 0)):
        if t.take_word(word):
            explain.append(f"「{word}」→ {today.year - delta} 年")
            return today.year - delta
    return None


def _christmas(y: int) -> tuple[date, date]:
    return date(y, 12, 24), date(y, 12, 27)  # Christmas Eve to Boxing Day


def _mid_autumn(y: int) -> tuple[date, date] | None:
    from opagent_core.lunar import mid_autumn

    d = mid_autumn(y)
    return (d - timedelta(days=3), d + timedelta(days=4)) if d else None  # three days either side, as 過年


def _mothers_day(y: int) -> tuple[date, date]:
    first = date(y, 5, 1)
    sunday = first + timedelta(days=(6 - first.weekday()) % 7 + 7)  # the second Sunday of May
    return sunday, sunday + timedelta(days=1)


def _lunar_day(fn_name: str, before: int, after: int) -> Any:
    def span(y: int) -> tuple[date, date] | None:
        from opagent_core import lunar

        d = getattr(lunar, fn_name)(y)
        return (d - timedelta(days=before), d + timedelta(days=after + 1)) if d else None

    return span


def _day(month: int, day: int, days: int = 1) -> Any:
    return lambda y: (date(y, month, day), date(y, month, day) + timedelta(days=days))


# longest first, so 「中秋節」 is taken before 「中秋」
HOLIDAYS: dict[str, Any] = {
    "聖誕節": _christmas,
    "耶誕節": _christmas,
    "聖誕": _christmas,
    "耶誕": _christmas,
    "中秋節": _mid_autumn,
    "中秋": _mid_autumn,
    "母親節": _mothers_day,
    # SRCH-PLAN-030
    "端午節": _lunar_day("dragon_boat", 1, 1),
    "端午": _lunar_day("dragon_boat", 1, 1),
    "元宵節": _lunar_day("lantern", 1, 1),
    "元宵": _lunar_day("lantern", 1, 1),
    "七夕": _lunar_day("qixi", 0, 0),
    "兒童節": _day(4, 4),
    "清明節": _day(4, 4, 3),
    "清明": _day(4, 4, 3),
    "國慶日": _day(10, 10),
    "國慶": _day(10, 10),
    "雙十節": _day(10, 10),  # not a bare 雙十: 雙十一 is November 11
    "情人節": _day(2, 14),
    "跨年": lambda y: (date(y, 12, 31), date(y + 1, 1, 2)),
}
# things named after a holiday, seen any day of the year: 聖誕樹 is a tree, not the Christmas dates (SRCH-PLAN-031)
HOLIDAY_THINGS = ("聖誕樹", "聖誕老人", "聖誕帽", "聖誕燈", "耶誕樹")


def _lunar_new_year_range(y: int) -> tuple[date, date] | None:
    d = lunar_new_year(y)
    return (d - timedelta(days=4), d + timedelta(days=5)) if d else None


_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_MONTH = (
    r"(?P<month>jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?"
    r"|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?"
)
_DAY = r"(?P<day>3[01]|[12]\d|0?[1-9])(?:st|nd|rd|th)?(?!\d)"
_YEAR = r"(?P<year>(?:19|20)\d\d)(?!\d)"
_SEASON = r"(?P<season>spring|summer|autumn|fall|winter)"
_SEASON_FROM = {"spring": 3, "summer": 6, "autumn": 9, "fall": 9, "winter": 12}
# may, march, fall are words too: a month needs a year, a day or 「in」 with it, a season a year or 「last」
# (SRCH-PLAN-040)
_ENGLISH = tuple(
    re.compile(rf"(?<![a-z\d])(?:(?:in|on|from|during|of|since)\s+)?(?:the\s+)?(?P<said>{p})(?![a-z\d])", re.IGNORECASE)
    for p in (
        rf"{_MONTH}\s+{_DAY}(?:\s*,?\s*{_YEAR})?",
        rf"{_DAY}\s+(?:of\s+)?{_MONTH}(?:\s*,?\s*{_YEAR})?",
        rf"{_MONTH}\s*,?\s*(?:of\s+)?{_YEAR}",
        rf"{_SEASON}\s+(?:of\s+)?{_YEAR}",
        rf"(?P<which>last|this)\s+(?:(?P<unit>year|month|week)|{_SEASON})",
        rf"christmas(?!\s+(?:tree|light|card|hat|market))(?:\s+(?:of\s+)?{_YEAR})?",
        r"(?P<near>yesterday|today(?=\s*$|'s|\s+(?:photo|picture)))",
    )
)
_IN_MONTH = re.compile(rf"(?<![a-z])(?:in|during)\s+(?P<said>{_MONTH})(?![a-z\d])", re.IGNORECASE)


def _english_dates(t: _Text, today: date, explain: list[str]) -> dict[str, str] | None:
    """「last year」 「May 3, 2024」 「summer 2024」, read as the Chinese ones are."""
    for pattern in (*_ENGLISH, _IN_MONTH):
        m = pattern.search(t.s)
        if m is None:
            continue
        g = {k: v.lower() for k, v in m.groupdict().items() if v}
        said, year = m.group("said"), int(g["year"]) if "year" in g else None
        month = _MONTHS.index(g["month"][:3]) + 1 if "month" in g else 0
        day_of_all: str | None = None
        try:
            if "day" in g:
                date(year or 2024, month, int(g["day"]))
                if year is None:
                    day_of_all = f"{month:02d}-{int(g['day']):02d}"
                    a = b = today
                else:
                    a = date(year, month, int(g["day"]))
                    b = a + timedelta(days=1)
            elif month:
                a = date(year or today.year, month, 1)
                b = _next_month(a.year, month)
            elif "season" in g:
                first = _SEASON_FROM[g["season"]]

                def season(y: int, first: int = first) -> tuple[date, date]:
                    return date(y, first, 1), date(y + (first == 12), (first + 2) % 12 + 1, 1)

                y = year or today.year
                a, b = season(y)
                while g.get("which") == "last" and b > today:  # the one that has ended
                    y -= 1
                    a, b = season(y)
            elif "unit" in g:
                last = g["which"] == "last"
                if g["unit"] == "year":
                    a = date(today.year - last, 1, 1)
                    b = date(a.year + 1, 1, 1)
                elif g["unit"] == "month":
                    a = date(today.year, today.month, 1)
                    if last:
                        a = (a - timedelta(days=1)).replace(day=1)
                    b = _next_month(a.year, a.month)
                else:
                    a = today - timedelta(days=today.weekday() + 7 * last)
                    b = a + timedelta(days=7)
            elif "near" in g:
                a = today - timedelta(days=g["near"] == "yesterday")
                b = a + timedelta(days=1)
            else:
                a, b = _christmas(year or today.year)
                if year is None and a > today:
                    a, b = _christmas(today.year - 1)
        except ValueError:  # February 30
            continue
        # 「last Christmas」 is the one that was, as Christmas alone
        begin = re.search(r"(?<![a-z])last\s+$", t.s[: m.start()], re.IGNORECASE)
        said = " ".join(f"{begin.group(0) if begin else ''}{said}".split())
        t.s = t.s[: begin.start() if begin else m.start()] + " " + t.s[m.end() :]
        if day_of_all:
            explain.append(f"「{said}」→ 每年的 {day_of_all}")
            return {"month_day": day_of_all}
        end = b - timedelta(days=1)
        explain.append(f"「{said}」→ {_iso(a)}" + (f" – {_iso(end)}" if end != a else ""))
        return _range(a, b)
    return None


def _dates(t: _Text, today: date, tz: str, explain: list[str]) -> dict[str, str] | None:
    if re.search(r"[a-z]{3}", t.s, re.IGNORECASE) and (english := _english_dates(t, today, explain)):
        return english
    # relative months first (no year needed)
    if t.take_word("上個月") or t.take_word("上月"):
        first = date(today.year, today.month, 1)
        prev = date(first.year - 1, 12, 1) if first.month == 1 else date(first.year, first.month - 1, 1)
        explain.append(f"「上個月」→ {prev:%Y-%m}（{tz}）")
        return _range(prev, first)
    if t.take_word("這個月") or t.take_word("本月"):
        first = date(today.year, today.month, 1)
        explain.append(f"「這個月」→ {first:%Y-%m}")
        return _range(first, _next_month(first.year, first.month))
    # a week, from Monday, and the days around today (SRCH-PLAN-035)
    monday = today - timedelta(days=today.weekday())
    for pattern, start, days in (
        (r"上個?(?:週|周|星期|禮拜)(?!末|日|天|[一二三四五六])", monday - timedelta(days=7), 7),
        (r"(?:這個?|本)(?:週|周|星期|禮拜)(?!末|日|天|[一二三四五六])", monday, 7),
        (r"昨[天日]", today - timedelta(days=1), 1),
        (r"前天", today - timedelta(days=2), 1),
    ):
        m = t.take(pattern)
        if m:
            end = start + timedelta(days=days)
            last = end - timedelta(days=1)
            explain.append(f"「{m.group(0)}」→ {_iso(start)}" + (f" – {_iso(last)}" if days > 1 else ""))
            return _range(start, end)
    # a range of days, 「2026年6月16日到6月22日」 「2026/6/16~6/22」: both days, the last one included; its parts are
    # not words (SRCH-PLAN-029: only the first day was used and 「到、6、月、22、日」 became things to find)
    m = t.take(
        r"(?<!\d)(1[89]\d\d|20\d\d)\s*[年/.-]\s*(1[0-2]|0?[1-9])\s*[月/.-]\s*(3[01]|[12]\d|0?[1-9])\s*[日號]?\s*"
        r"(?:到|至|~|～|－|–|—|-)\s*"
        r"(?:(1[89]\d\d|20\d\d)\s*[年/.-]\s*)?(?:(1[0-2]|0?[1-9])\s*[月/.-]\s*)?(3[01]|[12]\d|0?[1-9])\s*[日號]?"
    )
    if m:
        first_day: date | None
        last_day: date | None
        try:
            first_day = date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
            last_day = date(int(m.group(4) or m.group(1)), int(m.group(5) or m.group(2)), int(m.group(6)))
        except ValueError:
            first_day = last_day = None
        if first_day is not None and last_day is not None:
            lo, hi = min(first_day, last_day), max(first_day, last_day)
            explain.append(f"「{m.group(0).strip()}」→ {_iso(lo)} – {_iso(hi)}")
            return _range(lo, hi + timedelta(days=1))
    # a range of months, 「2024 年 3 月到 5 月」 「去年 6-8 月」: all of them (SRCH-PLAN-036)
    m = t.take(
        r"(?<!\d)(?:(1[89]\d\d|20\d\d)\s*年|(前年|去年|今年))\s*的?\s*(1[0-2]|0?[1-9])\s*月?\s*(?:到|至|~|～|－|–|—|-)\s*"
        r"(?:(1[89]\d\d|20\d\d)\s*年\s*)?(1[0-2]|0?[1-9])\s*月(?!\s*\d)份?"
    )
    if m:
        y1 = int(m.group(1)) if m.group(1) else today.year - {"前年": 2, "去年": 1, "今年": 0}[m.group(2)]
        m_from = date(y1, int(m.group(3)), 1)
        m_to = date(int(m.group(4) or y1), int(m.group(5)), 1)
        lo, hi = min(m_from, m_to), max(m_from, m_to)
        explain.append(f"「{m.group(0).strip()}」→ {lo:%Y-%m} – {hi:%Y-%m}")
        return _range(lo, _next_month(hi.year, hi.month))
    # a whole date, 「2025年11月10日」 「2025/11/10」: that day (SRCH-PLAN-023)
    m = t.take(r"(?<!\d)(1[89]\d\d|20\d\d)\s*[年/.-]\s*(1[0-2]|0?[1-9])\s*[月/.-]\s*(3[01]|[12]\d|0?[1-9])\s*[日號]?")
    if m:
        try:
            d = date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            d = None
        if d is not None:
            explain.append(f"「{m.group(0).strip()}」→ {_iso(d)}")
            return _range(d, d + timedelta(days=1))
    n_explain = len(explain)
    year = _year(t, today, explain)
    # 「去年今天」 「去年這個時候」: around today's date in that year (SRCH-PLAN-024)
    for words, days in ((("今天", "今日", "這天"), 3), (("這個時候", "這時候", "此時", "同一時間"), 15)):
        if year is not None and any(t.take_word(w) for w in words):
            try:
                mid = today.replace(year=year)
            except ValueError:  # 29 February
                mid = today.replace(year=year, day=28)
            del explain[n_explain:]
            lo, hi = mid - timedelta(days=days), mid + timedelta(days=days)
            explain.append(f"「{year} 年的今天前後 {days} 天」→ {_iso(lo)} – {_iso(hi)}")
            return _range(lo, hi + timedelta(days=1))
    if year is None and t.take_word("今天"):
        explain.append(f"「今天」→ {_iso(today)}")
        return _range(today, today + timedelta(days=1))
    for word in LUNAR_NEW_YEAR:
        if t.take_word(word):
            y = year
            if y is None:  # the most recent one that has started (ADR-0008)
                y = today.year
                r = _lunar_new_year_range(y)
                if r is None or r[0] > today:
                    y -= 1
            r = _lunar_new_year_range(y)
            del explain[n_explain:]
            if r is None:
                explain.append(f"「{word}」：{y} 年超出農曆對照範圍（1900–2099），未加日期條件")
                return None
            last = r[1] - timedelta(days=1)
            explain.append(f"「{word}」→ {y} 過年：{_iso(r[0])} – {_iso(last)}（除夕前 3 天至初五）")
            return _range(*r)
    # holidays (SRCH-PLAN-028): 「去年聖誕節」 found nothing
    for word, span in HOLIDAYS.items():
        if t.take_word(word, HOLIDAY_THINGS):
            y = year
            if y is None:  # the most recent one that has started, as for 過年 (ADR-0008)
                y = today.year
                r = span(y)
                if r is None or r[0] > today:
                    y -= 1
            r = span(y)
            del explain[n_explain:]
            if r is None:
                explain.append(f"「{word}」：{y} 年超出對照範圍，未加日期條件")
                return None
            last = r[1] - timedelta(days=1)
            explain.append(f"「{word}」→ {_iso(r[0])} – {_iso(last)}" if last != r[0] else f"「{word}」→ {_iso(r[0])}")
            return _range(*r)
    if "新年" in t.s and year is None:
        explain.append("「新年」可能是元旦或過年：請寫「元旦」或「過年」")
    if t.take_word("元旦"):
        y = year if year is not None else today.year
        del explain[n_explain:]
        explain.append(f"「元旦」→ {y}-01-01")
        return _range(date(y, 1, 1), date(y, 1, 2))
    for word, (a, b) in SEASONS.items():
        if t.take_word(word):
            y = year if year is not None else today.year
            del explain[n_explain:]
            explain.append(f"「{word}」→ {y}-{a:02d} – {y}-{b - 1:02d}")
            return _range(date(y, a, 1), date(y, b, 1))
    for word in WINTER:
        if t.take_word(word):
            y = year if year is not None else today.year
            del explain[n_explain:]
            explain.append(f"「{word}」→ {y}-12 – {y + 1}-02")
            return _range(date(y, 12, 1), date(y + 1, 3, 1))
    # 「11/10」 with no year: that day in every year, like 「11月10日」 (SRCH-PLAN-027)
    m = t.take(r"(?<![\d/])(1[0-2]|0?[1-9])/(3[01]|[12]\d|0?[1-9])(?![\d/])")
    if m and year is None:
        mo, dd = int(m.group(1)), int(m.group(2))
        try:
            date(2024, mo, dd)
        except ValueError:
            return None
        del explain[n_explain:]
        explain.append(f"「{m.group(0)}」→ 每年的 {mo:02d}-{dd:02d}")
        return {"month_day": f"{mo:02d}-{dd:02d}"}
    # a month and a day, 「11月10日」: that day of the named year, or of every year when none is named, as Google
    # Photos reads it (SRCH-PLAN-023, SRCH-PLAN-026)
    m = t.take(r"(?<!\d)(1[0-2]|0?[1-9])\s*月\s*(3[01]|[12]\d|0?[1-9])\s*[日號]")
    if m:
        mo, dd = int(m.group(1)), int(m.group(2))
        try:
            date(2024, mo, dd)  # a leap year: 2月29日 is a day
        except ValueError:
            return None
        del explain[n_explain:]
        if year is None:
            explain.append(f"「{m.group(0).strip()}」→ 每年的 {mo:02d}-{dd:02d}")
            return {"month_day": f"{mo:02d}-{dd:02d}"}
        try:
            d = date(year, mo, dd)
        except ValueError:
            return None
        explain.append(f"「{m.group(0).strip()}」→ {_iso(d)}")
        return _range(d, d + timedelta(days=1))
    m = t.take(r"(?<!\d)(1[0-2]|0?[1-9])\s*月(?!份?\d)")
    if m:
        mo = int(m.group(1))
        y = year if year is not None else today.year
        del explain[n_explain:]
        explain.append(f"「{m.group(0).strip()}」→ {y}-{mo:02d}")
        return _range(date(y, mo, 1), _next_month(y, mo))
    if year is not None:
        if len(explain) == n_explain:
            explain.append(f"「{year}」→ {year} 年")
        return _range(date(year, 1, 1), date(year + 1, 1, 1))
    return None


_RELATIVE = re.compile(
    r"[前去今]年|[上這]個月|上月|本月|[上這本]個?(?:週|周|星期|禮拜)|昨[天日]|前天|今天"
    r"|\b(?:last|this)\s+(?:year|month|week|spring|summer|autumn|fall|winter)\b|\byesterday\b",
    re.IGNORECASE,
)


def relative_dates(q: str, today: date, tz: str = "Asia/Taipei") -> tuple[str, str, str] | None:
    """(from, to, the other words) when a search counts from today, 「去年六月」 「上週」, by the rules of the photo
    search. Everything else, a bare 七月 for one, is None: the caller reads written dates its own way (VID-022)."""
    if not _RELATIVE.search(q):
        return None
    from opagent_core.video import digit_months

    t = _Text(digit_months(q))
    span = _dates(t, today, tz, [])
    if not span or "from" not in span:
        return None
    _when_words(t)
    return span["from"], span["to"], t.rest()


# a place is a word of its own (SRCH-PLAN-037): 日本料理 is a dish, 台灣黑熊 an animal, 「日本以外」 everywhere else.
# What may stand before it, and after it.
_BEFORE = r"(?:(?:^|[\s,，、。.!！?？])的?|(?:在|去|到|於|從|和|與|跟|或|年|月|日|天|週|那))"
_AFTER = (
    r"(?=$|[\s,，、。.!！?？]|的|到|和|與|跟|或|呢|有(?=幾|多少|沒有|哪)|拍(?=$|[\s的到了過攝])"
    r"|(?:玩|旅行|旅遊)(?=$|[\s的時拍])|時(?=$|[\s的拍]))"
)


def _is_place(name: str, s: str) -> bool:
    if name.isascii():  # "nice photo", "uk punk": only after a word that says where
        return re.search(rf"\b(?:in|from|at|near|to)\s+{re.escape(name)}(?![a-z])", s) is not None or s.strip() == name
    return re.search(rf"{_BEFORE}{re.escape(name)}{_AFTER}", s) is not None


# names that are ordinary words too: only 「在信義」, 「信義拍的」 mean the place (ADR-0095)
WEAK_PLACES = frozenset(
    {
        "春日",
        "信義",
        "中山",
        "中正",
        "大同",
        "和平",
        "仁愛",
        "復興",
        "光復",
        "三民",
        "民族",
        "民生",
        "大安",
        "成功",
        "平安",
        "太平",
        "安定",
        "永安",
        "自由",
        "光明",
        "新興",
        "永和",
        "永康",
        "三星",
        "大樹",
        "五股",
        "觀音",
        "七星",
        "花園",
        "公園",
        "溫泉",
        "長安",
        "朝日",
        "日出",
        "太陽",
        "月光",
        "明日",
        "新生",
        "希望",
        "幸福",
        "長濱",
        "大社",
        "高樹",
        "仁德",
        "東山",
        "東區",
        "西區",
        "南區",
        "北區",
        "中區",
    }
)
_THERE = r"(?:在|去|到|於|從)"
_IN = r"(?<![a-z])(?:in|from|at|near|to)\s+(?:the\s+)?"
_AND = r"(?<![a-z])(?:and|or|to)\s+$|[,&]\s*$"
_ASKS = re.compile(r"[哪各比都誰]|(?:相比|幾張|多少)")
_JOINS = re.compile(r"\s*(?:和|與|跟|或|到|、)\s*$")
# 除夕 and 別人 are no no
_NO = re.compile(
    r"(?:不(?:是|要|想|含|包括)?|沒(?:有|去過|到過|在)?|非|除了|除去|扣掉|(?<![a-z])(?:not|except|outside|without)\s+)"
    r"(?:在|去|到|(?:in|from|at)\s+)?$"
)
_ELSEWHERE = ("以外", "之外", "外的")
_NOT_AFTER = (*_ELSEWHERE, "人", "語", "文")
# English words that are towns too: not even offered
_WORDS_TOO = frozenset(
    {
        "nice",
        "bath",
        "reading",
        "mobile",
        "orange",
        "turkey",
        "china",
        "victoria",
        "sandy",
        "beach",
        "park",
        "lake",
        "bay",
        "hill",
        "spring",
        "sale",
        "rugby",
        "buffalo",
        "phoenix",
        "cork",
        "split",
        "bari",
        "essen",
        "deal",
        "ware",
        "nancy",
        "tours",
        "angers",
        "male",
        "bergen",
        "chester",
        "lima",
        "mary",
        "surprise",
        "eagle",
    }
)
_PHOTOS = re.compile(
    r"\s*(?:的?(?:照片|相片|圖片)|(?<![a-z])(?:photos?|pictures?|pics|trip|travel|vacation)(?![a-z]))\s*"
)


def _library_place(
    t: _Text, places: Collection[str], explain: list[str], nested: Callable[[str, str], bool] | None = None
) -> tuple[dict[str, str] | None, dict[str, Any]]:
    """A place where the library has photos (ADR-0095): the filter, or, when it is not sure, what the page can offer.
    ``places`` are written as ``opagent_geo.areas.norm`` writes them; ``nested(a, b)``: all photos of a are in b."""
    s = t.s.lower().replace("臺", "台")
    if len(s) != len(t.s):
        return None, {}
    spans: list[tuple[int, int, str]] = []
    for name in sorted((n for n in places if len(n) > 1 and n in s), key=lambda n: (-len(n), n)):
        edge = "(?<![a-z]){}(?![a-z])" if name.isascii() else "{}"
        for m in re.finditer(edge.format(re.escape(name)), s):
            if all(m.end() <= a or m.start() >= b for a, b, _ in spans):
                spans.append((m.start(), m.end(), name))
    spans.sort()
    for n in range(len(spans) - 1, 0, -1):  # 日本東京, "Tokyo, Japan": one place, the narrower of the two
        (a, b, first), (c, d, second) = spans[n - 1], spans[n]
        if nested and re.fullmatch(r"[\s,，]*", s[b:c]):
            one = second if nested(second, first) else first if nested(first, second) else None
            if one:
                spans[n - 1 : n + 1] = [(a, d, one)]
    for a, b, name in spans:
        if _NO.search(s[:a]) or s[b:].startswith(_ELSEWHERE):  # not understood, and never taken for its opposite
            return None, {"place_not": name}
    sure: list[tuple[int, int, str]] = []
    offers: list[str] = []
    for a, b, name in spans:
        before, after = s[:a], s[b:]
        ends = re.match(_AFTER, after) is not None
        if name.isascii():  # "nice", "bath": a word like any other, unless told where
            if told := re.search(rf"{_IN}$", before):
                sure.append((told.start(), b, name))
            elif sure and re.search(_AND, before):
                sure.append((a, b, name))
            elif name not in _WORDS_TOO and not _PHOTOS.sub("", s[:a] + s[b:]).strip(" ,."):
                offers.append(name)
            continue
        there = re.search(rf"{_THERE}$", before)
        starts = re.search(rf"{_BEFORE}$", before)
        if name in WEAK_PLACES:
            good = bool((there and ends) or (starts and re.match(r"拍(?=$|[\s的到攝])", after)))
        else:
            # 「台北和東京哪裡拍得多」: joined to a place and followed by a question, it is one too (SRCH-PLAN-039)
            joined = sure and _ASKS.match(after) and (j := _JOINS.search(before)) and j.start() == sure[-1][1]
            good = bool(starts and ends) or bool(joined)
        if good:
            sure.append((there.start() if there else a, b, name))
        elif starts and not after.startswith(_NOT_AFTER) and (name in WEAK_PLACES or len(after.strip()) >= 2):
            offers.append(name)
    named = list(dict.fromkeys(n for _, _, n in sure))
    if len(named) > 1:  # 「從東京到巴黎」: one of them would leave the other as a word no photo has
        return None, {"place_offers": named}
    if not named:
        return None, {"place_offers": list(dict.fromkeys(offers))} if offers else {}
    a, b, name = sure[0]
    trip = re.match(r"(?:玩|旅行|旅遊)?時?(?=$|[\s的拍])", s[b:])  # 「台北旅行的照片」
    b += len(trip.group(0)) if trip else 0
    a -= 1 if a and s[a - 1] == "的" else 0  # 「去年的台北」
    t.s = t.s[:a] + " " + t.s[b:]
    explain.append(f"「{name}」→ 地點")
    return {"name": name}, {}


def _place(t: _Text, gazetteer: Any, explain: list[str]) -> dict[str, str] | None:
    if gazetteer is None:
        return None
    lowered = t.s.lower()
    for name in gazetteer.names():
        if not name or name not in lowered:
            continue
        if not _is_place(name, lowered):
            continue
        t.take_word(name)
        cc = gazetteer.country(name)
        if cc:
            explain.append(f"「{name}」→ 國家 {cc}")
            return {"country_code": cc}
        places = gazetteer.lookup(name)
        if not places:
            continue
        p = places[0]
        more = f"（另有 {len(places) - 1} 個同名地點）" if len(places) > 1 else ""
        explain.append(f"「{name}」→ {p.name}（{p.admin1}, {p.country_code}）{more}")
        return {"city": p.name, "admin1": p.admin1, "country_code": p.country_code}
    return None


TAKEN_THERE = re.compile(r"^\s*在?(\S(?:.*\S)?(?<![自空航偷街跟抓翻]))\s*拍(?:攝|到)?的?\s*(?:照片|相片|圖片)?\s*$")


def _when_words(t: _Text) -> None:
    """What joined the date or the place to the rest, 「拍的」 "taken in", "from": not things to find once that is
    taken (SRCH-PLAN-034). 自拍, 空拍 and 拍手 are words of their own."""
    t.take(r"(?:(?<=\s)|^)我們?(?=\s|$)")
    t.take(r"(?:(?<=\s)|^)在?(?:所)?拍(?:攝|到)?的")
    t.take(r"(?<![自空航偷街跟抓翻])拍(?:攝|到)?的?(?=\s*(?:照片|相片|圖片)?\s*$)")
    for word in ("taken", "shot", "from", "during"):
        t.take(rf"\b{word}\b", re.IGNORECASE)


def _camera(t: _Text, explain: list[str]) -> str | None:
    lowered = t.s.lower()
    for word in sorted(CAMERAS, key=len, reverse=True):
        if word in lowered and (not word.isascii() or re.search(rf"(?<![a-z]){word}(?![a-z])", lowered)):
            t.take_word(word)
            t.take(r"拍的|拍攝")
            explain.append(f"「{word}」→ 相機 {CAMERAS[word]}")
            return CAMERAS[word]
    return None


def _tags(t: _Text, vocabulary: dict[str, str], explain: list[str]) -> list[str]:
    found: list[str] = []
    free = t.s.lower()  # what no longer word has claimed yet: 海 inside 海邊 is not the sea
    for word in sorted(vocabulary, key=len, reverse=True):
        if word and word in free and vocabulary[word] not in found:
            if word.isascii() and not re.search(rf"(?<![a-z]){re.escape(word)}(?![a-z])", free):
                continue
            found.append(vocabulary[word])  # the word stays in text too: full text (R3) still sees it (05 §2.3)
            explain.append(f"「{word}」→ 標籤 {vocabulary[word]}")
        if word and word in free:
            free = free.replace(word, " " * len(word))
    return found


def _persons(t: _Text, persons: dict[str, str], scopes: set[str] | None, explain: list[str]) -> list[str]:
    if not persons or (scopes is not None and "faces:read" not in scopes):
        return []  # without faces:read names stay plain text (SRCH-PLAN-010)
    out: list[str] = []
    for alias in sorted(persons, key=len, reverse=True):
        if alias.casefold() in t.s.casefold() and persons[alias] not in out:  # 測試a finds 測試A
            # 「找小明」 asks for 小明; before any other word 找 stays as it is (SRCH-PLAN-033)
            t.take(rf"(?:(?<=\s)|^)(?:找出|找|搜尋|看)\s*(?={re.escape(alias)})", re.IGNORECASE)
            t.take_word(alias)
            out.append(persons[alias])
            explain.append(f"「{alias}」→ 人物")  # the chip shows the name, never an id
    return out


def _default_vocabulary() -> dict[str, str]:
    """Every name of every tag in the shared vocabulary (zh, en, synonyms → canonical id)."""
    import yaml

    from .tokenize import VOCAB

    out: dict[str, str] = {}
    for term in yaml.safe_load(VOCAB.read_text(encoding="utf-8"))["terms"]:
        for w in [term.get("zh"), term.get("en"), *term.get("synonyms", [])]:
            if w:
                out[str(w).lower()] = term["id"]
    return out


_VOCAB: dict[str, str] | None = None


def plan(
    q: str,
    *,
    today: date,
    tz: ZoneInfo | str = "Asia/Taipei",
    gazetteer: Any = None,
    vocabulary: dict[str, str] | None = None,
    persons: dict[str, str] | None = None,
    scopes: set[str] | None = None,
    cameras: bool = True,
    places: Collection[str] = (),
    nested: Callable[[str, str], bool] | None = None,
) -> dict[str, Any]:
    """Plan a query. ``gazetteer`` and ``cameras`` only for a caller that applies those filters: a word taken out of
    the text and then not used listed the whole library (SRCH-PLAN-038).

     Never raises: anything unexpected leaves the whole query as plain text."""
    global _VOCAB
    tzname = str(tz)
    try:
        if vocabulary is None:
            if _VOCAB is None:
                _VOCAB = _default_vocabulary()
            vocabulary = _VOCAB
        t = _Text(QUESTION_FRAME.sub(" ", q or ""))
        explain: list[str] = []
        filters: dict[str, Any] = {}
        people = _persons(t, persons or {}, scopes, explain)
        span = _dates(t, today, tzname, explain)
        if span and "month_day" in span:
            filters["month_day"] = span["month_day"]  # every year's (SRCH-PLAN-026)
        elif span:
            filters["taken_at"] = span
        place, about = _library_place(t, places, explain, nested) if places else (_place(t, gazetteer, explain), {})
        if place:
            filters["place"] = place
        cam = _camera(t, explain) if cameras else None
        if cam:
            filters["camera_make"] = cam
        if span or place:
            _when_words(t)
        else:  # 「在日本拍的照片」, 「iPhone 拍的」 with nothing taken out: 日本, iPhone are what is looked for
            t.s = TAKEN_THERE.sub(r"\1", t.s)
        tags = _tags(t, vocabulary, explain)
        if tags:
            filters["tags_any"] = tags
        if people:
            filters["persons_all"] = people
        text = t.rest()
        if not filters and not text:  # only stop words: searching for nothing would list every photo
            text = unicodedata.normalize("NFKC", q or "").strip()
        confidence = 0.0 if not filters else round(min(1.0, 0.5 + 0.15 * len(filters) - 0.05 * len(text.split())), 2)
        return {
            "text": text,
            "filters": filters,
            "planner": {
                "source": "rules",
                "confidence": max(confidence, 0.0),
                "explain": explain,
                **about,
            },
        }
    except Exception:
        return {"text": q or "", "filters": {}, "planner": {"source": "rules", "confidence": 0.0, "explain": []}}
