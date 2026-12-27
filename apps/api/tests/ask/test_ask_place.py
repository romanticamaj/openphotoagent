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
    assert "place" not in f["applied_filters"] and "沒有位置在「法國」的照片" in said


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
