"""Dates in an English query (SRCH-PLAN-040): 「photos in Tokyo this year」 looked for the words "this year", found 0."""

from datetime import date
from zoneinfo import ZoneInfo

import pytest
from opagent_search.planner import plan, relative_dates

TZ = ZoneInfo("Asia/Taipei")


def at(q: str, today: date = date(2026, 12, 27)) -> dict:
    return plan(q, today=today, tz=TZ, places={"tokyo"}, cameras=False)


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLAN-040")
@pytest.mark.parametrize(
    ("q", "frm", "to"),
    [
        ("photos in Tokyo this year", "2026-01-01", "2027-01-01"),
        ("photos from last year", "2025-01-01", "2026-01-01"),
        ("last month", "2026-11-01", "2026-12-01"),
        ("photos this month", "2026-12-01", "2027-01-01"),
        ("last week", "2026-12-14", "2026-12-21"),
        ("this week", "2026-12-21", "2026-12-28"),
        ("yesterday", "2026-12-26", "2026-12-27"),
        ("photos taken today", "2026-12-27", "2026-12-28"),
        ("photos from May 2024", "2024-05-01", "2024-06-01"),
        ("December 2024", "2024-12-01", "2025-01-01"),
        ("on May 3rd, 2024", "2024-05-03", "2024-05-04"),
        ("3 May 2024", "2024-05-03", "2024-05-04"),
        ("in March", "2026-03-01", "2026-04-01"),
        ("summer 2024", "2024-06-01", "2024-09-01"),
        ("in the summer of 2024", "2024-06-01", "2024-09-01"),
        ("this summer", "2026-06-01", "2026-09-01"),
        ("last summer", "2026-06-01", "2026-09-01"),  # the one that has ended
        ("last winter", "2025-12-01", "2026-03-01"),
        ("winter 2024", "2024-12-01", "2025-03-01"),
        ("Christmas 2024", "2024-12-24", "2024-12-27"),
        ("last Christmas", "2026-12-24", "2026-12-27"),
    ],
)
def test_plan_040_an_english_date_is_a_filter(q: str, frm: str, to: str) -> None:
    p = at(q)
    assert p["filters"].get("taken_at") == {"from": frm, "to": to}
    assert p["text"].lower().replace("photos", "").strip() == ""
    # what the search page takes out of the box when the chip is removed
    box = q.lower().replace(",", "")
    assert any("→" in e and e[1 : e.index("」")].lower() in box for e in p["planner"]["explain"])


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLAN-040")
def test_plan_040_with_other_conditions() -> None:
    p = at("cats in Tokyo last year")
    assert p["filters"]["place"] == {"name": "tokyo"} and p["filters"]["taken_at"]["from"] == "2025-01-01"
    assert p["text"] == "cats"
    assert at("last summer", date(2026, 7, 10))["filters"]["taken_at"]["from"] == "2025-06-01"  # still this summer
    assert at("last month", date(2026, 1, 5))["filters"]["taken_at"] == {"from": "2025-12-01", "to": "2026-01-01"}
    assert at("May 3")["filters"]["month_day"] == "05-03"  # every year's, as 5月3日


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLAN-040")
@pytest.mark.parametrize(
    "q",
    ["may flowers", "marching band", "June", "Christmas tree", "last years", "summer dress", "fall", "the last supper",
     "today show", "Feb 30 2024", "May 99"],
)  # fmt: skip
def test_plan_040_a_word_that_is_no_date_stays(q: str) -> None:
    p = at(q)
    assert "taken_at" not in p["filters"] or q == "Feb 30 2024"
    assert "month_day" not in p["filters"]


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLAN-040")
def test_plan_040_videos_count_from_today_too() -> None:
    assert relative_dates("birthday last year", date(2026, 12, 27)) == ("2025-01-01", "2026-01-01", "birthday")
    assert relative_dates("birthday", date(2026, 12, 27)) is None
