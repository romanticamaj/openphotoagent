"""What a template says itself must be a name every disk accepts (CORE-TPL-026): it is refused when written, not
when a plan is half carried out."""

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from opagent_core.path_template import RenderValues, TemplateError, compile_template, render

D = datetime(2025, 7, 14, 10, 0, tzinfo=UTC)
BAD = [
    "CON/{stem}{ext}",
    "con/{stem}{ext}",
    "a/NUL/{stem}{ext}",
    "Lpt1.old/{stem}{ext}",
    "CON .x/{stem}{ext}",
    "AUX.{stem}{ext}",
    "a\nb/{stem}{ext}",
    "a\tb/{stem}{ext}",
    "{stem}\x00{ext}",
    "a:b/{stem}{ext}",
    "{taken_at:%H:%M}/{stem}{ext}",
    "{taken_at:..}/{stem}{ext}",
    "{taken_at:CON}/{stem}{ext}",
    "{taken_at:%Y//%m}/{stem}{ext}",
    "{taken_at:%Y\\%m}/{stem}{ext}",
    'say "hi"/{stem}{ext}',
    "what?/{stem}{ext}",
    "a*/{stem}{ext}",
    "a|b/{stem}{ext}",
    "<b>/{stem}{ext}",
    "dot./{stem}{ext}",
    "space /{stem}{ext}",
    "photos/{stem}{ext} ",
    "gpj.\u202e{stem}{ext}",
    "a\u200bb/{stem}{ext}",
    "a\u2066b/{stem}{ext}",
    "a\ufeff/{stem}{ext}",
    "a\u061c/{stem}{ext}",
    "a\u00ad/{stem}{ext}",
    ".opagent-trash/{stem}{ext}",
    "x/.OPAGENT-trash/{stem}{ext}",
]
GOOD = [
    "{taken_at:%Y/%m}/{stem}{ext}",
    "照片 (2025)/{category}/{stem}{ext}",
    "家族👨\u200d👩\u200d👧/{stem}{ext}",
    "CONcert/{stem}{ext}",
    "{date:YYYY}-CON/{stem}{ext}",
    ".hidden/{stem}{ext}",
    "{taken_at:%Y-%m-%d %H%M%S}/{stem}{ext}",
]


@pytest.mark.unit
@pytest.mark.security
@pytest.mark.tc("CORE-TPL-026")
@pytest.mark.parametrize("tpl", BAD, ids=ascii)
def test_core_tpl_026_a_name_no_disk_takes_is_refused(tpl):
    with pytest.raises(TemplateError) as e:
        compile_template(tpl)
    assert e.value.code in ("TEMPLATE_NAME_INVALID", "TEMPLATE_PATH_ESCAPE")


@pytest.mark.unit
@pytest.mark.tc("CORE-TPL-026")
@pytest.mark.parametrize("tpl", GOOD, ids=ascii)
def test_core_tpl_026_ordinary_names_stay(tpl):
    compile_template(tpl)


@pytest.mark.unit
@pytest.mark.tc("CORE-TPL-027")
@pytest.mark.parametrize(
    ("tpl", "stem", "ext", "rel"),
    [
        ("COM{stem}{ext}", "1", ".jpg", "COM1_.jpg"),  # neither half is reserved, the name is
        ("{stem}N/{category_key}{ext}", "CO", ".jpg", "CON_/food.jpg"),
        ("{category_key}/{stem}{ext}", "a", ". ", "food/a"),
        ("{category_key}/{stem}{ext}", "CON .x", ".jpg", "food/CON_.x.jpg"),
    ],
)
def test_core_tpl_027_the_whole_name_is_checked_once_put_together(tpl, stem, ext, rel):
    v = RenderValues(stem=stem, ext=ext, taken_at=D, category_key="food")
    assert render(compile_template(tpl), v).rel == rel


@pytest.mark.contract
@pytest.mark.tc("CORE-TPL-026")
def test_core_tpl_026_typescript_reads_the_same_cases():
    names = Path(__file__).resolve().parents[4] / "fixtures/golden/path_template/names.json"
    doc = json.loads(names.read_text(encoding="utf-8"))
    assert doc == {"bad": BAD, "good": GOOD}  # what packages/ts-path-template/src/golden.test.ts reads
