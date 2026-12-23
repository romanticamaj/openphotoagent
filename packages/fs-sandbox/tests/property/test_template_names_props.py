"""CORE-TPL-027: whatever a template renders, the path sandbox takes it. The two sets of rules live in packages that
do not import each other, so this is what keeps them the same."""

from datetime import UTC, datetime

import pytest
from hypothesis import assume, example, given, settings
from hypothesis import strategies as st
from opagent_core.path_template import RenderValues, TemplateError, compile_template, render
from opagent_fs.safepath import check_rel

D = datetime(2025, 7, 14, 10, 0, tzinfo=UTC)
PIECES = ["CON", "nul", "COM", "1", ".", " ", "a", "貓", "/", ":", "\\", "\n", "\x00", "?", "*", "\u202e", "é", "-"]
text = st.lists(st.sampled_from(PIECES), max_size=6).map("".join)
token = st.sampled_from(["{stem}", "{ext}", "{category}", "{taken_at:%Y}", "{taken_at:%Y/%m}", "{date:DD}"])
template = st.lists(st.one_of(text, token), min_size=1, max_size=7).map("".join)


@pytest.mark.property
@pytest.mark.security
@pytest.mark.tc("CORE-TPL-027")
@settings(max_examples=1500, deadline=None)
@given(tpl=template, stem=text, ext=st.sampled_from([".jpg", "", ".", ". ", ".a b ", ".j:\ng"]), category=text)
@example(tpl="COM{stem}{ext}", stem="1", ext=".jpg", category="")
@example(tpl="{category}/{stem}{ext}", stem="a" * 253 + " b", ext="", category="x" * 254 + ".y")
def test_core_tpl_027_the_sandbox_takes_every_rendered_path(tpl, stem, ext, category):
    try:
        t = compile_template(tpl)
    except TemplateError:
        assume(False)
        return
    rel = render(t, RenderValues(stem=stem, ext=ext, taken_at=D, category=category)).rel
    assert "/".join(check_rel(rel, windows=True)) == rel
