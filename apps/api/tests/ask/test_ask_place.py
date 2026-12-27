"""「問 AI」 finds photos by where they were taken, as the search page does (ADR-0095)."""

from datetime import UTC, datetime

import pytest

from .test_ask_api import _talk
from .test_ask_api import m as m

TAINAN = {"gps": {"lat": 23.0015, "lon": 120.1606}}
KYOTO = {"gps": {"lat": 34.9949, "lon": 135.7850}}
Y23, Y24 = datetime(2023, 5, 1, tzinfo=UTC), datetime(2024, 5, 1, tzinfo=UTC)


@pytest.fixture
def trips(m):
    m.south = [
        m.add(f"a/s{i}.jpg", caption="貓", tags=("animal.cat",), exif=TAINAN, taken=t) for i, t in enumerate((Y23, Y24))
    ]
    m.dog = m.add("a/d.jpg", caption="狗", tags=("animal.dog",), exif=TAINAN, taken=Y24)
    m.kyoto = m.add("a/k.jpg", caption="貓", tags=("animal.cat",), exif=KYOTO, taken=Y24)
    m.index()
    return m


def shown(ev):
    return {i["id"] for e, d in ev if e == "photos" for i in d["items"]}


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-015")
def test_ret_015_photos_of_a_place(trips):
    [(f, said, ev)] = _talk(trips, "在台南拍的貓有哪些？")
    assert f["applied_filters"]["place"] == {"city": "台南"}
    assert shown(ev) == set(trips.south) and "沒有用到地點" not in said
    assert "6 張沒有位置資訊" in said  # the photos of the other tests, which nobody can place


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-015")
def test_ret_015_how_many_and_the_next_question(trips):
    talk = _talk(trips, "2024 年在台南拍了幾張照片？", "那京都呢？", "那狗呢？", "不限日期")
    (f, said, _), (f2, said2, _), (f3, said3, _), (f4, _said4, _) = talk
    assert f["applied_filters"]["place"] == {"city": "台南"} and "2 張" in said
    assert (
        f2["applied_filters"]["place"] == {"city": "京都"} and "taken_at" in f2["applied_filters"] and "1 張" in said2
    )
    assert f3["applied_filters"]["place"] == {"city": "京都"} and "0 張" in said3 and "地點" in said3
    assert "taken_at" not in f4["applied_filters"] and f4["applied_filters"]["place"] == {"city": "京都"}


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-015")
def test_ret_015_what_it_cannot_do_is_still_said(trips):
    [(f, said, _)] = _talk(trips, "台南以外的照片")
    assert "place" not in f["applied_filters"] and "沒有用到地點「台南」" in said
    [(f, said, _)] = _talk(trips, "在法國拍的照片")
    assert f["applied_filters"]["place"] == {"city": "法國"} and "沒有位置在「法國」的照片" in said


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-016")
def test_ret_016_an_outside_assistant_still_learns_nothing(trips):
    """Only the panel in the app: a connected assistant is told the condition was not used (SRCH-PLACE-012)."""
    tok = trips.token()
    asked = {"filters": {"place": {"city": "台南"}}}
    r = trips.ok(tok, "search_photos", asked)
    assert "place" in r["degraded"] and r["total_estimate"] == 10 and "place" not in r["applied_filters"]
    assert not r.get("place")
    assert "place" in trips.ok(tok, "count_photos", asked)["degraded"]


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-015")
def test_ret_015_a_doubtful_place_is_not_said_to_have_no_photo(trips):
    [(f, said, _)] = _talk(trips, "台南夕陽的照片")
    assert "place" not in f["applied_filters"] and "沒有位置在" not in said
    assert "找不到" in said and "在台南拍的" in said  # how to ask for it
    [(f, said, _)] = _talk(trips, "從台南到京都的照片")
    assert "place" not in f["applied_filters"] and "一次只能用一個地點" in said


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-017")
@pytest.mark.parametrize(
    ("q", "place"),
    [
        ("韓國有幾張", "韓國"),
        ("大阪有幾張照片？", "大阪"),
        ("在大阪拍的照片有幾張", "大阪"),
        ("大阪的照片", "大阪"),
        ("2024 年在大阪拍的照片有幾張", "大阪"),
        ("在大阪拍的貓有幾張", "大阪"),
        ("大阪有幾張貓的照片", "大阪"),
        ("大阪和韓國的照片", "大阪」「韓國"),
        ("how many photos in Korea", "Korea"),
        ("photos from Osaka", "Osaka"),
    ],
)
def test_ret_017_no_photo_there_is_said_however_it_is_asked(trips, q, place):
    """回歸：「韓國有幾張」只答「共有 0 張。」，沒說是因為沒有位置在那裡的照片。"""
    [(_f, said, ev)] = _talk(trips, q)
    assert f"沒有位置在「{place}」的照片" in said
    assert not shown(ev)  # 回歸：「共有 20 張。（沒有位置在「Korea」的照片。）」


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-017")
def test_ret_017_the_next_place_replaces_the_one_before(trips):
    """回歸：「那大阪呢？」在台南的照片裡找「大阪」。"""
    _, (f, said, _), (f2, said2, _) = _talk(trips, "2024 年在台南拍了幾張照片？", "那大阪呢？", "那狗呢？")
    assert f["applied_filters"]["place"] == {"city": "大阪"} and "沒有位置在「大阪」的照片" in said
    # 回歸：第三題忘了地點，答整個圖庫的狗
    assert f2["applied_filters"]["place"] == {"city": "大阪"} and "沒有位置在「大阪」的照片" in said2


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-018")
@pytest.mark.parametrize("q", ["不是在台南拍的照片有幾張", "不在台南拍的貓", "台南以外的照片有幾張？"])
def test_ret_018_a_place_left_out_gets_no_number_and_no_photos(trips, q):
    """回歸：「不是在台北拍的照片有幾張」答「共有 2 張」，列出的正是台北的。"""
    [(_f, said, ev)] = _talk(trips, q)
    assert "還不能排除地點" in said and "張。" not in said and "找不到" not in said
    assert not shown(ev)
    assert any(e == "notice" and d["code"] == "place_unused" for e, d in ev)


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-019")
@pytest.mark.parametrize("q", ["沒有位置的照片有幾張", "有幾張照片沒有位置資訊？", "沒有 GPS 的照片"])
def test_ret_019_how_many_photos_have_no_position(trips, q):
    """回歸：答「共有 0 張。」，別的回答卻說另有 6 張沒有位置資訊。"""
    [(_f, said, ev)] = _talk(trips, q)
    assert "整個圖庫有 6 張照片沒有位置資訊" in said and not shown(ev)


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-019")
@pytest.mark.parametrize("q", ["餐廳沒有位置只能站著吃", "演唱會沒位置", "沒有地點的婚禮"])
def test_ret_019_a_seat_is_no_position(trips, q):
    """回歸：答「整個圖庫有 51 張照片沒有位置資訊」。"""
    [(_f, said, _)] = _talk(trips, q)
    assert "整個圖庫" not in said


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-019")
def test_ret_019_with_something_else_asked_for_it_says_what_it_cannot(trips):
    [(_f, said, _)] = _talk(trips, "沒有位置資訊的貓")
    assert "整個圖庫有 6 張照片沒有位置資訊" in said and "不能再加上其他條件" in said


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-014")
def test_ret_014_a_day_of_every_year_has_a_name(trips):
    """回歸：「不限month_day有 8 張」。"""
    [(_f, said, _)] = _talk(trips, "12月27日的貓有幾張")
    assert "不限日期有" in said and "month_day" not in said


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-017")
@pytest.mark.parametrize("q", ["大阪燒的照片", "韓國泡菜有幾張"])
def test_ret_017_a_dish_named_after_a_place_is_still_a_dish(trips, q):
    [(f, said, _)] = _talk(trips, q)
    assert "place" not in f["applied_filters"] and "沒有位置在" not in said and "拍的照片」" not in said


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-019")
def test_ret_019_where_have_i_been_is_the_map(trips):
    [(_f, said, ev)] = _talk(trips, "我去過哪些地方？")
    assert "找不到" not in said and "地圖" in said
    assert any(e == "notice" and d["code"] == "place_unused" for e, d in ev)


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-015")
def test_ret_015_the_photos_nobody_can_place_were_not_looked_at(trips):
    """回歸：「台北的貓」0 張，後面說另有 34 張無法判斷，像是有 34 張貓。"""
    [(_f, said, _)] = _talk(trips, "在京都拍的狗")
    assert "6 張沒有位置資訊" in said and "沒有檢查" in said


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-015")
def test_ret_015_a_count_of_nothing_offers_the_place_too(trips):
    [(_f, said, _)] = _talk(trips, "台南夕陽有幾張？")
    assert "0 張" in said and "在台南拍的" in said


@pytest.mark.integration
@pytest.mark.tc("ASK-CONV-003")
def test_conv_003_all_of_them_lets_the_year_go(trips):
    """回歸：「2023 年在台南…」→「全部呢？」仍是 2023 年。"""
    _, (f, said, _) = _talk(trips, "2023 年在台南拍了幾張照片？", "全部呢？")
    assert "taken_at" not in f["applied_filters"] and f["applied_filters"]["place"] == {"city": "台南"}
    assert "3 張" in said


@pytest.mark.integration
@pytest.mark.tc("ASK-RET-015")
def test_ret_015_a_place_it_cannot_read_is_refused(trips):
    """回歸：`filters.place` 不是地名時被靜默忽略，回答整個圖庫的張數。"""
    r = trips.client.post(
        "/api/v1/ask", json={"message": "x", "filters": {"place": {"country_code": "JP"}}, "text": ""}, headers=trips.ui
    )
    assert r.status_code == 422


@pytest.mark.integration
@pytest.mark.tc("ASK-UI-085")
def test_ui_085_the_photos_say_what_was_searched(trips):
    """回歸: the link to the search page asked for 「那京都呢？」, and showed nothing where the panel said 1."""
    talk = _talk(trips, "2024 年在台南拍了幾張照片？", "那京都呢？", "那貓呢？", "哪一年拍最多？")
    asked = [next(d for e, d in ev if e == "photos")["asked"] for _, _, ev in talk]
    y24 = {"from": "2024-01-01", "to": "2025-01-01"}
    assert asked[0] == {"query": "", "filters": {"place": {"city": "台南"}, "taken_at": y24}}
    assert asked[1] == {"query": "", "filters": {"place": {"city": "京都"}, "taken_at": y24}}
    assert asked[2]["query"] == "貓" and asked[2]["filters"]["place"] == {"city": "京都"}
    y25 = {"from": "2025-01-01", "to": "2026-01-01"}  # the 6 photos of the other tests
    assert asked[3] == {"query": "", "filters": {"taken_at": y25}} and "2025 年，共 6 張" in talk[3][1]
