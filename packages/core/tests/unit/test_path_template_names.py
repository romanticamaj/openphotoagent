"""What a template says itself must be a name every disk accepts (CORE-TPL-026): it is refused when written, not
when a plan is half carried out."""

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from opagent_core.path_template import (
    RenderValues,
    TemplateError,
    compile_template,
    folder_ok,
    hidden_char,
    render,
    segment_ok,
    without_hidden,
)

D = datetime(2025, 7, 14, 10, 0, tzinfo=UTC)
BAD = [
    "\u3164/{stem}{ext}",
    "a\uffa0b/{stem}{ext}",
    "\u2800/{stem}{ext}",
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


@pytest.mark.unit
@pytest.mark.security
@pytest.mark.tc("CORE-TPL-026")
def test_core_tpl_026_the_error_says_which_rule():
    for tpl in ("CON/{stem}{ext}", "{taken_at:%Y\u202e}/{stem}{ext}", "{taken_at:%Y\x00}/{stem}{ext}"):
        with pytest.raises(TemplateError) as e:
            compile_template(tpl)
        assert (e.value.code, e.value.pos) == ("TEMPLATE_NAME_INVALID", 1), ascii(tpl)
    compile_template("{date}/{stem}{ext}")  # a date with no format of its own is one too


@pytest.mark.unit
@pytest.mark.security
@pytest.mark.tc("CORE-TPL-026")
def test_core_tpl_026_what_cannot_be_seen():
    family, artist = "👨\u200d👩\u200d👧", "🧑🏽\u200d🎨"  # joined after an emoji, after a skin tone
    heart = "❤\ufe0f\u200d🔥"  # … and after a variation selector
    for text in ("", "a b", "照片", family, artist, heart, family + "x"):
        assert hidden_char(text) is None and without_hidden(text) == text and (not text or segment_ok(text)), ascii(
            text
        )
    for bad in (
        "\n",
        "\t",
        "\x00",
        "\x7f",
        "\u200b",
        "\u200d",
        "\u202e",
        "\u2066",
        "\u2028",
        "\u2029",
        "\ud800",
        "\u3164",
    ):
        for text in (bad, "a" + bad, bad + "a", "a" + bad + "b"):
            assert hidden_char(text) == bad and without_hidden(text) == text.replace(bad, ""), ascii(text)
            assert not segment_ok(text)
    # a joiner is one only between two pictures
    for text in ("👨\u200d", "\u200d👨", "a\u200d👨", "👨\u200da"):
        assert hidden_char(text) == "\u200d" and "\u200d" not in without_hidden(text), ascii(text)


@pytest.mark.unit
@pytest.mark.security
@pytest.mark.tc("CORE-TPL-026")
def test_core_tpl_026_one_name():
    for seg in (
        "a",
        "MAX",
        "BOX 1",
        ".hidden",
        "a.b",
        "CON1",
        "xCON",
        "a b",
        "COM0",
        "opagent-trash",
        ".opagent-trash2",
    ):
        assert segment_ok(seg), seg
    for ch in '<>:"|?*\\/':
        assert not segment_ok(f"a{ch}b"), ch
    for seg in ("", ".", "..", "a.", "a ", "CON", "con.txt", "Nul .x", "LPT9", ".Opagent-Trash"):
        assert not segment_ok(seg), seg


@pytest.mark.unit
@pytest.mark.security
@pytest.mark.tc("CORE-TPL-026")
def test_core_tpl_026_a_destination_folder_may_be_an_old_one():
    for rel in ("", "a", "XMAS/MAX", "a/b", "what?", "dot.", "a\u202eb", "x" * 255, "照" * 85):
        assert folder_ok(rel), ascii(rel)
    for rel in ("/a", "a:b", "a\\b", "a\x00", ".", "..", "a/..", "a/./b", "x" * 256, "a/CON", "nul.old/b", "照" * 86):
        assert not folder_ok(rel), ascii(rel)
    assert not folder_ok(".opagent-trash") and not folder_ok("a/.OPAGENT-TRASH/b") and folder_ok(".opagent-trash2")


@pytest.mark.unit
@pytest.mark.tc("CORE-TPL-027")
def test_core_tpl_027_cleaning_keeps_what_was_fine():
    def rel(tpl, **v):
        return render(compile_template(tpl), RenderValues(**{"stem": "a", "ext": ".jpg", "taken_at": D, **v})).rel

    assert rel("{stem}{ext}", ext=".j:p/g\n") == "a.j_p_g"
    assert rel("{category}/{stem}{ext}", category="COM1.old.x") == "COM1_.old.x/a.jpg"
    assert rel("C{stem}", stem="ON.b.c", ext="") == "CON_.b.c"
    assert rel("{category}/{stem}{ext}", category="x" * 254 + " y") == "x" * 254 + "/a.jpg"  # cut, then trimmed
    assert rel("{category}/{stem}{ext}", category="MAX") == "MAX/a.jpg"
    assert rel("{category}/{ext}", category="c", ext=".") == "c/_"
    assert rel("{stem}{ext}", stem="_", ext="") == "_" and rel("{stem}{ext}", stem=" .", ext=".") == "_"
