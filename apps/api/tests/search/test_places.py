"""Finding photos by where they were taken (ADR-0095)."""

import json

import pytest

from .test_search import s as s

TAINAN, TAMSUI, ZHONGSHAN, KEELUNG, KYOTO = (
    (23.0015, 120.1606),
    (25.1700, 121.4400),
    (25.0640, 121.5330),
    (25.1500, 121.7300),
    (34.9949, 135.7850),
)


def add(s, i, at=None, **kw):
    aid = s.add(i, vec=False, **kw)
    if at:
        gps = json.dumps({"gps": {"lat": at[0], "lon": at[1]}})
        s.sql("update asset set exif = CAST(:e AS jsonb) where id = :a", e=gps, a=aid)
    return aid


def ask(s, q, **kw):
    r = s.search(q=q, plan=True, semantic=False, **kw)
    return {i["asset_id"] for i in r["items"]}, r


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-004")
def test_place_004_gps_or_the_folder_s_name_and_what_nobody_can_tell(s):
    gps = {add(s, i, TAINAN) for i in range(2)}
    named = {add(s, 10 + i, folder="2019 臺南三日") for i in range(5)}
    told = add(s, 20, caption="台南的老街")
    away = add(s, 21, KYOTO, caption="台南風的小吃")  # its position says otherwise: a caption is no proof
    for i in range(3):
        add(s, 30 + i, caption="一隻狗")
    s.index()
    got, r = ask(s, "台南的照片")
    assert got == gps | named | {told} and away not in got and r["total"] == 8
    p = r["place"]
    assert (p["name"], p["label"]) == ("台南", "台南")
    assert (p["by_position"], p["by_words"], p["unknown"]) == (2, 6, 3)
    assert r["planner"]["filters"]["place"] == {"name": "台南"} and r["planner"]["unapplied"] == []


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-005")
def test_place_005_with_other_words_dates_and_the_counts_within_them(s):
    from datetime import UTC, datetime

    y24, y23 = datetime(2024, 5, 1, tzinfo=UTC), datetime(2023, 5, 1, tzinfo=UTC)
    cat = add(s, 1, TAINAN, caption="一隻貓", taken=y24)
    add(s, 2, TAMSUI, caption="一隻貓", taken=y24)
    add(s, 3, TAINAN, caption="一隻貓", taken=y23)
    add(s, 4, TAINAN, caption="一隻狗", taken=y24)
    add(s, 5, caption="一隻貓", taken=y23)
    s.index()
    got, r = ask(s, "2024年在台南的貓")
    assert got == {cat}
    assert r["place"]["unknown"] == 0  # the one without a position is of another year


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-006")
def test_place_006_a_shared_name_is_all_of_them_and_says_which(s):
    a, b = add(s, 1, ZHONGSHAN), add(s, 2, KEELUNG)
    add(s, 3, TAMSUI)
    s.index()
    got, r = ask(s, "中山區的照片")
    assert got == {a, b} and r["place"]["label"] == "中山區（台北市、基隆市）"
    assert ask(s, "台北中山區")[0] == {a}
    assert ask(s, "台灣的照片")[1]["total"] == 3


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-007")
def test_place_007_a_library_without_positions_answers_as_before(s):
    named = add(s, 1, folder="2019 台南", caption="海邊")
    add(s, 2, caption="一隻狗")
    s.index()
    for q in ("台南", "台南的照片", "日本料理", "淡水夕陽"):
        r = s.search(q=q, plan=True, semantic=False)
        assert "place" not in r["planner"]["filters"] and r.get("place") is None
    assert ask(s, "台南的照片")[0] == {named}


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-008")
def test_place_008_no_photo_there_is_said_and_never_the_whole_library(s):
    add(s, 1, TAINAN)
    named = add(s, 2, folder="京都 2018")
    add(s, 3, caption="一隻狗")
    s.index()
    got, r = ask(s, "京都的照片")
    assert got == {named} and r["place_none"] == "京都"
    got, r = ask(s, "日本的照片")
    assert got == set() and r["place_none"] == "日本"
    assert ask(s, "一隻狗")[1].get("place_none") is None


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-009")
def test_place_009_pages_and_select_all_read_the_place_the_same_way(s):
    ids = {add(s, i, TAINAN) for i in range(5)}
    add(s, 9, TAMSUI)
    s.index()
    first = s.search(q="台南的照片", plan=True, semantic=False, limit=2)
    add(s, 20, KYOTO)
    s.index()
    seen, cur = [i["asset_id"] for i in first["items"]], first["next_cursor"]
    while cur:
        r = s.search(q="台南的照片", plan=True, semantic=False, limit=2, cursor=cur)
        seen += [i["asset_id"] for i in r["items"]]
        cur = r["next_cursor"]
    assert len(seen) == 5 and set(seen) == ids
    query = {"q": "台南的照片", "plan": True, "semantic": False}
    assert s.client.post("/api/v1/selections", json={"query": query}).json()["count"] == 5
    as_filter = {"q": None, "filters": {"place": "台南"}}
    assert s.client.post("/api/v1/selections", json={"query": as_filter}).json()["count"] == 5


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-010")
def test_place_010_as_words_and_a_filter_of_its_own(s):
    there, named = add(s, 1, TAINAN), add(s, 2, folder="台南")
    s.index()
    assert ask(s, "台南的照片")[0] == {there, named}
    got, r = ask(s, "台南的照片", place_as_words=True)
    assert got == {named} and r.get("place") is None
    r = s.search(q=None, filters={"place": "台南"})
    assert {i["asset_id"] for i in r["items"]} == {there, named} and r["place"]["name"] == "台南"
    assert s.search(q=None, filters={"place": "不存在的地方"})["total"] == 0  # never the whole library


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-011")
def test_place_011_a_new_photo_is_found_by_the_next_search(s):
    a = add(s, 1, TAINAN)
    s.index()
    assert ask(s, "台南的照片")[0] == {a}
    b = add(s, 2, TAMSUI)
    s.index()
    assert ask(s, "淡水的照片")[0] == {b}


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-012")
def test_place_012_an_mcp_search_does_not_read_places(s):
    """A folder-limited token must not learn where photos outside its folders were taken; MCP says it did not use it."""
    from opagent_api.search import SearchIn, run_search

    add(s, 1, TAINAN)
    s.index()
    r = run_search(s.client.app.state.opa, SearchIn(q="台南的照片", plan=True, semantic=False))
    assert "place" not in r["planner"]["filters"] and r.get("place") is None and r.get("place_none") is None


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-016")
def test_place_016_it_never_says_there_is_no_photo_where_there_is(s):
    """回歸 (the review of ADR-0095)."""
    add(s, 1, ZHONGSHAN)
    add(s, 2, (43.7000, 7.2650))  # Nice
    s.index()
    for q in ("Taipei", "中山", "nice photo", "nice", "去年的台北", "turkey", "bath"):
        assert ask(s, q)[1]["place_none"] is None, q
    assert ask(s, "Taipei")[1]["planner"]["place_offers"] == ["taipei"]


@pytest.mark.integration
@pytest.mark.tc("SRCH-PLACE-017")
def test_place_017_the_note_counts_the_photos_on_the_page(s):
    """回歸: the title said 0 and the note 5, because the note left the words out."""
    cat = add(s, 1, TAINAN, caption="一隻貓")
    add(s, 2, TAINAN, caption="一隻狗")
    add(s, 3, folder="台南", caption="一隻狗")
    add(s, 4, caption="一隻貓")
    s.index()
    got, r = ask(s, "在台南拍的 貓")
    assert got == {cat} and r["total"] == 1
    assert (r["place"]["by_position"], r["place"]["by_words"], r["place"]["words_too"]) == (1, 0, True)
    r = ask(s, "台南的照片")[1]
    assert (r["place"]["by_position"], r["place"]["by_words"], r["place"]["words_too"]) == (2, 1, False)
    assert ask(s, "在台南拍的 長頸鹿")[1]["place"]["by_position"] == 0
