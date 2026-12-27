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


INSIDE = {("東京", "日本"), ("台北", "台灣"), ("tokyo", "japan"), ("paris", "france")}  # (narrower, wider)


def at(q: str, places: set[str] = LIBRARY) -> dict:
    return plan(q, today=date(2026, 12, 27), tz=TZ, places=places, cameras=False, nested=lambda a, b: (a, b) in INSIDE)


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
    assert p["planner"].get("place_offers") == ([offer] if offer else None)


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-003")
def test_place_003_a_place_without_photos_stays_a_word() -> None:
    for q in ("東京的照片", "台南的照片"):
        p = at(q, {"京都"})
        assert "place" not in p["filters"] and p["text"]


CITIES = {"台北", "台北市", "紐約", "東京", "日本", "巴黎", "中山", "台南", "taipei", "new york", "nice", "tokyo"}


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-014")
@pytest.mark.parametrize(
    "q",
    [
        "紐約時報",
        "東京時裝",
        "日本時間",
        "台北玩具",
        "台北拍賣",
        "不在台北",
        "不是在台北拍的",
        "除了台北",
        "沒去過台北",
        "not in Taipei",
        "台北以外",
    ],
)
def test_place_014_part_of_a_word_or_a_no_is_not_a_place(q: str) -> None:
    """回歸 (the review of ADR-0095): each of these became a place, and every photo went without a word."""
    p, plain = at(q, CITIES), at(q, set())
    assert "place" not in p["filters"] and p["text"] == plain["text"]


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-014")
@pytest.mark.parametrize(
    ("q", "place"),
    [
        ("去年的台北", "台北"),
        ("在台北拍了幾張照片", "台北"),
        ("那台北呢？", "台北"),
        ("台北有幾張照片", "台北"),
        ("台北時", "台北"),
        ("在台北玩的照片", "台北"),
        ("台北旅行的照片", "台北"),
        ("在台北玩時拍的", "台北"),
        ("日本東京的照片", "東京"),
        ("在中山拍的", "中山"),
        ("in New York", "new york"),
    ],
)
def test_place_014_and_these_still_are(q: str, place: str) -> None:
    assert at(q, CITIES)["filters"].get("place") == {"name": place}


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-015")
@pytest.mark.parametrize("q", ["東京 巴黎", "巴黎 東京", "東京到巴黎", "從東京到巴黎", "在東京和在巴黎拍的"])
def test_place_015_two_places_are_offered_not_half_applied(q: str) -> None:
    p = at(q, CITIES)
    assert "place" not in p["filters"] and p["text"] == at(q, set())["text"]
    assert sorted(p["planner"]["place_offers"]) == sorted(["東京", "巴黎"])


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-015")
@pytest.mark.parametrize(
    ("q", "offers"), [("Taipei", ["taipei"]), ("new york photos", ["new york"]), ("nice", None), ("中山", ["中山"])]
)
def test_place_015_an_english_name_alone_is_offered(q: str, offers: list[str] | None) -> None:
    assert at(q, CITIES)["planner"].get("place_offers") == offers


WORLD = CITIES | {"japan", "paris", "france", "台灣"}


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-018")
@pytest.mark.parametrize(
    ("q", "place", "text"),
    [
        ("in Tokyo, Japan", "tokyo", ""),
        ("in tokyo japan", "tokyo", ""),
        ("photos from Paris, France", "paris", ""),
        ("日本 東京", "東京", ""),
        ("台灣台北", "台北", ""),
        ("除夕在台北", "台北", "除夕"),
        ("別人在台北拍的", "台北", "別人"),
        ("trip to Tokyo", "tokyo", "trip"),
        ("in the Tokyo", "tokyo", ""),
    ],
)
def test_place_018_the_narrower_of_two_and_words_that_are_no_no(q: str, place: str, text: str) -> None:
    p = at(q, WORLD)
    assert p["filters"].get("place") == {"name": place}
    assert p["text"].replace("photos", "").strip() == text


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-018")
@pytest.mark.parametrize(
    ("q", "offers"),
    [
        ("photos from tokyo and paris", ["tokyo", "paris"]),
        ("台北或東京", ["台北", "東京"]),
        ("tokyo trip", ["tokyo"]),
        ("Paris, France", ["paris"]),
        ("台北拍照", ["台北"]),
    ],
)
def test_place_018_offered(q: str, offers: list[str]) -> None:
    p = at(q, WORLD)
    assert "place" not in p["filters"] and p["planner"].get("place_offers") == offers


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLACE-018")
def test_place_018_a_no_is_said_not_to_be_understood() -> None:
    assert at("不是在台北拍的", WORLD)["planner"].get("place_not") == "台北"
    assert at("台北以外的照片", WORLD)["planner"].get("place_not") == "台北"
    assert at("在台北拍的", WORLD)["planner"].get("place_not") is None


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLAN-039")
@pytest.mark.parametrize("q", ["台南和京都哪裡拍得多", "台南跟京都哪個多"])
def test_plan_039_the_second_of_two_places_is_not_a_word(q: str) -> None:
    """回歸: 「台北和東京哪裡拍得多」 looked in 台北 for 「和東京哪裡拍得多」, and said 0 photos."""
    p = at(q)
    assert "place" not in p["filters"] and p["planner"]["place_offers"] == ["台南", "京都"]


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLAN-039")
@pytest.mark.parametrize("q", ["台南和日本料理", "台南跟京都著衣"])
def test_plan_039_what_follows_the_second_may_make_it_another_word(q: str) -> None:
    """回歸: 「台北和日本料理」 offered 日本 as a second place."""
    assert "place_offers" not in at(q)["planner"] or "台南" not in at(q)["planner"]["place_offers"]


@pytest.mark.unit
@pytest.mark.tc("SRCH-PLAN-039")
@pytest.mark.parametrize("q", ["京都總共有多少", "京都一共幾張", "京都共有幾張"])
def test_plan_039_altogether_may_follow_a_place(q: str) -> None:
    assert at(q)["filters"].get("place") == {"name": "京都"}
