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


# ---- places of the library (ADR-0095) ----
LIBRARY = {
    "台南市",
    "台南",
    "tainan",
    "淡水區",
    "淡水",
    "台灣",
    "日本",
    "京都府",
    "京都",
    "kyoto",
    "中山區",
    "中山",
    "信義區",
    "信義",
    "春日",
    "nice",
    "嘉義",
    "台北中山區",
}


def at(q: str, places: set[str] = LIBRARY) -> dict:
    return plan(q, today=date(2026, 12, 27), tz=TZ, places=places, cameras=False)


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-001")
@pytest.mark.parametrize(
    ("q", "place", "text"),
    [
        ("台南的照片", "台南", ""),
        ("臺南的照片", "台南", ""),
        ("台南", "台南", ""),
        ("在台南拍的照片", "台南", ""),
        ("去年在京都的貓", "京都", "貓"),
        ("淡水 夕陽", "淡水", "夕陽"),
        ("photos from Kyoto", "kyoto", ""),
        ("cats in Kyoto", "kyoto", "cats"),
        ("中山區的照片", "中山區", ""),
        ("台北中山區", "台北中山區", ""),
        ("在信義拍的照片", "信義", ""),
    ],
)
def test_place_001_a_place_of_the_library_is_a_filter(q: str, place: str, text: str) -> None:
    p = at(q)
    assert p["filters"].get("place") == {"name": place}
    assert p["text"].replace("的照片", "").replace("photos", "").strip() == text


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-002")
@pytest.mark.parametrize(
    ("q", "offer"),
    [
        ("淡水夕陽", "淡水"),
        ("嘉義雞肉飯", "嘉義"),
        ("日本料理", "日本"),
        ("春日", "春日"),
        ("春日的照片", "春日"),
        ("信義", "信義"),
        ("nice photo", None),
        ("nice", None),
        ("台南以外的照片", None),
        ("日本人", None),
    ],
)
def test_place_002_a_doubtful_one_is_offered_and_changes_nothing(q: str, offer: str | None) -> None:
    p, plain = at(q), at(q, set())
    assert "place" not in p["filters"]
    assert (p["text"], p["filters"]) == (plain["text"], plain["filters"])
    assert p["planner"].get("place_offer") == offer


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-003")
def test_place_003_a_place_without_photos_stays_a_word() -> None:
    for q in ("東京的照片", "台南的照片"):
        p = at(q, {"京都"})
        assert "place" not in p["filters"] and p["text"]
