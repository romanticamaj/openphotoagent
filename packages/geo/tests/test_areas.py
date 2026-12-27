"""Where a photo was taken, offline (05 §1.2 `place`): Taiwan by the borders of its townships, elsewhere by towns."""

import time

import pytest
from opagent_geo.areas import Areas

A = Areas.load()

# landmarks, not town centres: a mountain is in the county its border says, not in that of the nearest town
TAIWAN = [
    ("台北 101", 25.0339, 121.5645, "台北市", "信義區"),
    ("淡水老街", 25.1700, 121.4400, "新北市", "淡水區"),
    ("九份", 25.1099, 121.8452, "新北市", "瑞芳區"),
    ("三重，隔著淡水河就是台北", 25.0630, 121.4860, "新北市", "三重區"),
    ("安平古堡", 23.0015, 120.1606, "台南市", "安平區"),
    ("墾丁", 21.9460, 120.7980, "屏東縣", "恆春鎮"),
    ("阿里山", 23.5100, 120.8030, "嘉義縣", "阿里山鄉"),
    ("合歡山", 24.1430, 121.2720, "南投縣", "仁愛鄉"),
    ("小琉球", 22.3390, 120.3710, "屏東縣", "琉球鄉"),
    ("馬公", 23.5650, 119.5660, "澎湖縣", "馬公市"),
    ("金門", 24.4320, 118.3170, "金門縣", "金城鎮"),
]


@pytest.mark.unit
@pytest.mark.tc("SRCH-GEO-001")
@pytest.mark.parametrize(("what", "lat", "lon", "county", "town"), TAIWAN, ids=[t[0] for t in TAIWAN])
def test_geo_001_taiwan_by_its_borders(what: str, lat: float, lon: float, county: str, town: str) -> None:
    at = A.at(lat, lon)
    assert at is not None and (at.country, at.region, at.town) == ("TW", county, town)


@pytest.mark.unit
@pytest.mark.tc("SRCH-GEO-002")
def test_geo_002_elsewhere_by_the_nearest_town_and_nothing_at_sea() -> None:
    kyoto, seoul = A.at(34.9949, 135.7850), A.at(37.5637, 126.9850)
    assert kyoto is not None and kyoto.country == "JP" and kyoto.region == "京都府"
    assert seoul is not None and seoul.country == "KR"
    assert A.at(0.0, -30.0) is None  # the Atlantic
    assert A.at(0.0, 0.0) is None  # a camera that wrote zeros
    assert A.at(float("nan"), 121.0) is None and A.at(95.0, 200.0) is None
    beach = A.at(25.1700, 121.4060)  # a photo off the shore of 淡水, a little outside the drawn border
    assert beach is not None and beach.region == "新北市"


@pytest.mark.unit
@pytest.mark.tc("SRCH-GEO-003")
@pytest.mark.parametrize(
    ("name", "lat", "lon", "inside"),
    [
        ("台南", 23.0015, 120.1606, True),
        ("臺南市", 23.0015, 120.1606, True),
        ("Tainan", 23.0015, 120.1606, True),
        ("淡水", 25.1700, 121.4400, True),
        ("台北", 25.1700, 121.4400, False),  # 淡水 is in 新北市
        ("台灣", 23.0015, 120.1606, True),
        ("京都", 34.9949, 135.7850, True),
        ("京都", 35.6329, 139.8804, False),
        ("東京", 35.6595, 139.7005, True),
        ("巴黎", 48.8584, 2.2945, True),
        ("Paris", 48.8584, 2.2945, True),
        ("日本", 35.6329, 139.8804, True),
        ("舊金山", 37.8199, -122.4783, True),
    ],
)
def test_geo_003_a_name_says_whether_a_point_is_in_it(name: str, lat: float, lon: float, inside: bool) -> None:
    assert A.contains(name, lat, lon) is inside


@pytest.mark.unit
@pytest.mark.tc("SRCH-GEO-003")
def test_geo_003_a_shared_name_means_each_of_them() -> None:
    """中山區 is in 台北市 and in 基隆市: which one is told apart by where the photos are, not by population."""
    assert A.contains("中山區", 25.0640, 121.5330) and A.contains("中山區", 25.1500, 121.7300)
    assert A.contains("不存在的地名", 25.0, 121.5) is False and A.known("不存在的地名") is False
    assert A.known("台南") and A.known("kyoto")


@pytest.mark.unit
@pytest.mark.tc("SRCH-GEO-004")
def test_geo_004_ten_thousand_places_are_found_quickly() -> None:
    """Asked at search time: a library with photos in very many places must not wait (PERF-006)."""
    pts = [(22.0 + (i % 100) * 0.03, 120.2 + (i // 100) * 0.015) for i in range(10_000)]
    a = Areas.load()
    t0 = time.perf_counter()
    found = a.many(pts)
    secs = time.perf_counter() - t0
    assert len(found) == len(pts) and found[0] == a.at(*pts[0])
    assert secs < 3.0, f"{secs:.2f} s"


@pytest.mark.unit
@pytest.mark.tc("SRCH-GEO-005")
def test_geo_005_the_names_of_a_library_are_those_that_hold_a_photo() -> None:
    """Only these are looked for in a query; working them out must not make the first search wait (it took 15 s)."""
    pts = [(23.0015, 120.1606), (25.1700, 121.4400), (34.9949, 135.7850)]
    names = A.names_of(pts, A.many(pts))
    assert {"台南", "台南市", "安平", "淡水", "新北", "台灣", "日本", "京都", "kyoto", "台南安平區"} <= names
    assert not {"台北", "高雄", "東京", "nice", "法國", "台北中山區"} & names
    assert all(any(A.inside(n, pts)) for n in names)
    assert A.names_of([], []) == frozenset()
    many = [(22.7 + (i % 997) * 0.0024, 120.2 + (i % 1009) * 0.0012) for i in range(50_000)]
    where = A.many(many)
    t0 = time.perf_counter()
    A.names_of(many, where)
    secs = time.perf_counter() - t0
    assert secs < 3.0, f"{secs:.2f} s"
