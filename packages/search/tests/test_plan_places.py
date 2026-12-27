"""回歸: a place that search cannot use yet stays in the text (SRCH-PLAN-037).

The country names are built in, so without any place data 「日本的照片」 became an empty query with a filter nobody
applied, and listed the whole library; 「日本料理」 was searched as 「料理」.
"""

from datetime import date
from zoneinfo import ZoneInfo

import pytest
from opagent_geo.gazetteer import Gazetteer
from opagent_search.planner import plan

TZ = ZoneInfo("Asia/Taipei")


def planned(q: str) -> dict:
    return plan(q, today=date(2026, 12, 27), tz=TZ, gazetteer=Gazetteer([]))


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLAN-037")
@pytest.mark.parametrize(
    "q", ["日本料理", "美國隊長", "台灣黑熊", "韓國泡菜", "日本人", "日本以外的照片", "chinatown", "uk punk"]
)
def test_plan_037_a_country_inside_other_words_is_not_a_place(q: str) -> None:
    p = planned(q)
    assert "place" not in p["filters"]
    assert p["text"].replace(" ", "") == q.replace(" ", "").removesuffix("的照片")


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLAN-037")
@pytest.mark.parametrize("q", ["日本的照片", "在日本拍的照片", "日本 楓葉", "去年在日本的貓", "photos from Japan"])
def test_plan_037_a_country_on_its_own_is(q: str) -> None:
    assert planned(q)["filters"]["place"] == {"country_code": "JP"}


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLAN-038")
@pytest.mark.parametrize(
    ("q", "text"),
    [
        ("在日本拍的照片", "日本"),
        ("iPhone 拍的照片", "iphone"),
        ("自拍的照片", "自拍"),
        ("空拍", "空拍"),
        ("小孩拍手", "小孩拍手"),
        ("海邊拍的", "海邊"),
    ],
)
def test_plan_038_the_words_around_taken_say_nothing(q: str, text: str) -> None:
    p = plan(q, today=date(2026, 12, 27), tz=TZ, cameras=False)
    assert p["text"].lower().replace("的照片", "").strip() == text and "place" not in p["filters"]
