"""Dates inside a video search (VID-017). Pure text, no clock."""

import pytest
from hypothesis import given
from hypothesis import strategies as st
from opagent_core.video import DateTerm, split_dates


@pytest.mark.unit
@pytest.mark.tc("VID-017")
@pytest.mark.parametrize(
    "query, parts, rest",
    [
        ("2021年", (2021, None, None), ""),
        ("海邊 2021 年 2 月", (2021, 2, None), "海邊"),
        ("2021年2月3日海邊", (2021, 2, 3), "海邊"),
        ("2021/02", (2021, 2, None), ""),
        ("2021.2.3", (2021, 2, 3), ""),
        ("七月", (None, 7, None), ""),
        ("十二月二十五日", (None, 12, 25), ""),
        ("十月十日", (None, 10, 10), ""),
        ("7/1", (None, 7, 1), ""),
        ("July hike", (None, 7, None), "hike"),
    ],
)
def test_written_dates(query, parts, rest):
    [found], words = split_dates(query)
    assert (found.year, found.month, found.day) == parts and words == rest


@pytest.mark.unit
@pytest.mark.tc("VID-017")
@pytest.mark.parametrize(
    "word",
    ["2021年13月", "2021/02/30", "十十月", "一二三月", "1080", "may", "julys", "三個月大", "12021/02", "3/4/5", "0月"],
)
def test_what_is_no_date_stays_a_word(word):
    assert split_dates(word) == ([], word)


@pytest.mark.property
@pytest.mark.tc("VID-017")
@given(st.text(alphabet="0123456789年月日號/.- 十一二三海mayjuly", max_size=40))
def test_any_text_gives_real_dates_and_never_fails(text):
    found, rest = split_dates(text)
    assert all(isinstance(d, DateTerm) and (d.month is None or 1 <= d.month <= 12) for d in found)
    assert len(rest) <= len(text)
