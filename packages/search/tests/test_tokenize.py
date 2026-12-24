import json
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st
from opagent_search.tokenize import TOKENIZER_VERSION, Tokenizer, normalize, to_tsquery

ROOT = Path(__file__).resolve().parents[3]
TOK = Tokenizer(custom_words=["柴犬", "新城鄉"])


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-001")
def test_srch_tok_001_normalize():
    assert normalize("ＣＡＴ") == "cat" and normalize("Ｃａｔ") == "cat"
    assert normalize("c\u200ba\u200dt\ufeff") == "cat"


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-003")
def test_srch_tok_003_custom_words_single_token():
    assert "柴犬" in TOK.words("一隻柴犬在草地上")
    assert "新城鄉" in TOK.words("花蓮縣新城鄉的海邊")


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-004")
def test_srch_tok_004_cjk_bigram_fallback():
    d = TOK.document(caption="夕陽海灘")
    assert {"§夕陽", "§陽海", "§海灘"} <= set(d["D"])
    q = TOK.query("夕陽海灘")
    assert q.bigram is not None and "§陽海" in q.bigram and q.words != q.bigram


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-006")
@pytest.mark.parametrize("word", ["貓", "cat", "ねこ", "猫"])
def test_srch_tok_006_canonical_tag_key(word):
    assert TOK.tag_key(word) == "animal.cat"
    q = TOK.query(word)
    assert "animal.cat" in q.tag_keys
    d = TOK.document(tags=["貓"])
    assert "animal.cat" in d["A"]


@pytest.mark.contract
@pytest.mark.tc("SRCH-TOK-007")
def test_srch_tok_007_golden():
    golden = json.loads((ROOT / "fixtures/golden/tokenize.json").read_text(encoding="utf-8"))
    assert golden["tokenizer"] == TOKENIZER_VERSION
    assert len(golden["cases"]) == 100
    for case in golden["cases"]:
        assert TOK.words(case["text"]) == case["words"], case["text"]


@pytest.mark.property
@pytest.mark.tc("SRCH-TOK-008")
@settings(max_examples=500, deadline=None)
@given(
    st.text(alphabet=st.sampled_from([*list("&|!():*'\\<>-\" abc貓海邊"), "\x00", "\u200b"]), max_size=40)
    | st.text(max_size=40)
)
def test_srch_tok_008_tsquery_never_breaks(s):
    import re

    q = to_tsquery(TOK.query(s).words)
    assert isinstance(q, str)
    # every lexeme is a quoted literal with quotes/backslashes escaped: the only operators are the ones we add
    lit = re.compile(r"'(?:[^'\\]|''|\\\\)*'")
    assert all(lit.fullmatch(t) for t in q.split(" & ") if t), q


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-010")
@pytest.mark.parametrize(
    ("q", "out"),
    [
        ("海邊", "beach"),  # a synonym of scene.beach: its English name, not the synonym list
        ("貓", "cat"),
        ("小孩在玩水", "child"),  # only what maps; CJK words raise every photo's cosine (ADR-0031)
        ("長頸鹿", None),  # nothing maps: the image route stays out, so "nothing found" is possible
        ("red car", "red car"),  # Latin script as it is
        ("夜景", "night"),
    ],
)
def test_srch_sem_010_what_the_image_model_is_asked(q, out):
    """回歸 (audit round 1): SigLIP does not separate Chinese queries (貓: relevant 0.086 best, irrelevant p99 0.076;
    cat: 0.107 vs 0.051), so 「貓」 returned 27 classroom photos out of 29."""
    assert Tokenizer().vector_text(q) == out


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-010")
def test_srch_tok_010_a_word_also_finds_its_synonyms_in_captions():
    """回歸 (audit round 1): 「海邊」 found none of the captions that say 沙灘 or 海灘."""
    from opagent_search.tokenize import to_tsquery_alts

    pq = Tokenizer().query("海邊")
    assert {"海灘", "沙灘"} <= set(pq.alts["海邊"])
    q = to_tsquery_alts(pq.words, pq.alts)
    assert q.startswith("(") and "'沙灘'" in q and "'海邊'" in q and " | " in q
    assert to_tsquery_alts(["狗", "草地"], {}) == "'狗' & '草地'"


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-011")
def test_srch_tok_011_the_vocabulary_covers_a_family_library():
    """回歸 (audit round 1): 22 terms; 小朋友 (217 photos), 教室, 積木 and 大象 had no id."""
    import yaml
    from opagent_core.vocabularies import VOCAB_DIR

    tok = Tokenizer()
    for word, key in [
        ("小朋友", "people.child"),
        ("幼童", "people.child"),
        ("教室", "scene.classroom"),
        ("積木", "object.blocks"),
        ("大象", "animal.elephant"),
        ("畫畫", "activity.drawing"),
    ]:
        assert tok.tag_key(word) == key, word
    seen: dict[str, str] = {}
    for t in yaml.safe_load((VOCAB_DIR / "general-photo.yaml").read_text(encoding="utf-8"))["terms"]:
        assert t["zh"] and t["en"], t["id"]
        for s in [t["zh"], t["en"], *t.get("synonyms", [])]:
            key = normalize(s)
            assert seen.setdefault(key, t["id"]) == t["id"], f"{s} is both {seen[key]} and {t['id']}"


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-013")
def test_srch_tok_013_degree_words_are_not_concepts():
    """回歸 (audit round 23): 「小孩踢球很開心」 made 很 a concept every photo had to show."""
    words = [c.word for c in Tokenizer().concepts("小孩踢球很開心")]
    assert "很" not in words and "開心" in words
    assert [c.word for c in Tokenizer().concepts("非常漂亮的夕陽")] == ["漂亮", "夕陽"]


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-014")
def test_srch_tok_014_an_activity_may_imply_a_scene():
    """ADR-0032 addendum 2026-11-11 (implies): only activity/object → scene, no chains; 衝浪 is a term now."""
    import yaml
    from opagent_core.vocabularies import VOCAB_DIR

    tok = Tokenizer()
    assert tok.tag_key("衝浪") == "activity.surfing" and tok.tag_key("衝浪板") == "object.surfboard"
    assert tok.implied("activity.surfing") == {"scene.sea", "scene.beach"}
    assert tok.implied("object.surfboard") == set()  # a board on a car roof is not at the sea
    terms = yaml.safe_load((VOCAB_DIR / "general-photo.yaml").read_text(encoding="utf-8"))["terms"]
    ids = {t["id"] for t in terms}
    for t in terms:
        for b in t.get("implies", []):
            assert t["id"].split(".")[0] in ("activity", "object"), t["id"]
            assert b.startswith("scene.") and b in ids, (t["id"], b)
            assert not next(x for x in terms if x["id"] == b).get("implies"), "no chains"


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-015")
def test_srch_tok_015_quantity_words_are_not_concepts():
    """回歸 (audit round 42): 「一張有很多彩色方塊的圖」 made 一張 and 很多 things a photo had to show."""
    words = [c.word for c in Tokenizer().concepts("一張有很多彩色方塊的圖")]
    assert "一張" not in words and "很多" not in words and "圖" not in words
    assert "好多" not in [c.word for c in Tokenizer().concepts("好多隻貓")]


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-016")
def test_srch_tok_016_measure_words_are_not_concepts():
    """回歸 (audit round 43): 「好多隻貓」 said 「沒有照片拍到「隻」」: a measure word was a search term."""
    for q, want in [("好多隻貓", ["貓"]), ("三個小朋友", ["小朋友"]), ("兩隻狗在草地上", ["狗", "草地"])]:
        got = [c.word for c in Tokenizer().concepts(q)]
        assert not {"隻", "個", "些", "三", "兩"} & set(got), (q, got)
        assert all(w in got for w in want), (q, got)


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-017")
def test_srch_tok_017_place_words_are_not_concepts():
    """回歸 (audit round 44): 「兩隻狗在草地上」 said 「沒有照片拍到「上」」: a place word was a search term."""
    for q, want in [
        ("兩隻狗在草地上", ["狗", "草地"]),
        ("箱子裡的貓", ["箱子", "貓"]),
        ("桌子旁邊的小朋友", ["桌子", "小朋友"]),
    ]:
        got = [c.word for c in Tokenizer().concepts(q)]
        assert not {"上", "裡", "旁邊", "旁"} & set(got), (q, got)
        assert all(w in got for w in want), (q, got)


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-018")
def test_srch_tok_018_a_street_named_sunset_is_not_a_sunset():
    """回歸 (audit round 50): 「夕陽」 found a highway whose caption read the sign 「日落大道」: a name holding a
    vocabulary word was cut into that word. Names stay whole, so the concept does not match them."""
    tok = Tokenizer()
    doc = tok.document(caption="高速公路橋下車流穿梭，路牌指示前往好萊塢與日落大道。")
    assert "日落" not in doc["B"] and "日落大道" in doc["B"]
    assert "日落" in tok.document(caption="海邊的日落")["B"]  # a real sunset still is one
    assert tok.tag_key("日落") == "mood.sunset"


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-019")
def test_srch_tok_019_only_characters_traditional_text_cannot_have_are_converted():
    """Q-030's conversion, kept narrow: whole-text OpenCC also rewrote correct Taiwan text (設備→裝置, 文件→檔案,
    台→臺, 家具→傢俱) in 45 of 2,197 captions. Only characters outside Big5 (cp950) are converted: 2 captions, both
    「开心」."""
    from opagent_search.tokenize import to_hant

    assert to_hant("两个小孩很开心地玩积木") == "兩個小孩很開心地玩積木"
    for keep in ("剪彩、洗手台、家具、設備、文件、自行車、工作台、托盤、划槳", "Two kids play.", "", None):
        assert to_hant(keep) == keep


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-020")
def test_srch_tok_020_a_broader_word_includes_its_kinds():
    """回歸 (audit rounds 57-58): 「車子」 was a synonym of 汽車 only, so buses, trains and bicycles were missed though
    their words were in the captions. 車子 is its own term that includes those kinds (strict: every bus is a 車子;
    a plane is not), and 「汽車」 still means a car only. Checked like `implies`: no chains, same group."""
    import yaml
    from opagent_core.vocabularies import VOCAB_DIR

    tok = Tokenizer()
    assert tok.tag_key("車子") == "object.vehicle" and tok.tag_key("汽車") == "object.car"
    forms = {f for c in tok.concepts("車子") for f in c.forms}
    assert {"公車", "巴士", "火車", "捷運", "腳踏車", "汽車"} <= forms and "飛機" not in forms
    assert sorted(tok.query("車子").tag_keys) == [
        "object.bicycle",
        "object.bus",
        "object.car",
        "object.train",
        "object.vehicle",
    ]
    assert tok.query("汽車").tag_keys == ["object.car"]
    assert tok.vector_text("車子") == "vehicle"
    terms = yaml.safe_load((VOCAB_DIR / "general-photo.yaml").read_text(encoding="utf-8"))["terms"]
    by_id = {t["id"]: t for t in terms}
    for t in terms:
        for k in t.get("includes", []):
            assert k in by_id and k != t["id"], (t["id"], k)
            assert not by_id[k].get("includes"), "no chains"
            assert k.split(".")[0] == t["id"].split(".")[0], (t["id"], k)
    assert "飯" not in {f for c in tok.concepts("吃飯") for f in c.forms}  # eating is not a bowl of rice


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-021")
@pytest.mark.parametrize(
    ("q", "out"),
    [
        ("slide", "playground"),  # a synonym: the concept's English name, as 溜滑梯 asks
        ("eat", "eating"),
        ("lunch", "eating"),
        ("午餐", "eating"),
        ("鞦韆", "swing"),  # a swing is not every playground (ADR-0053, audit round 123)
        ("吃", "eating"),  # audit round 70: 吃 alone found 0, 吃早餐 lost 吃
        ("宵夜", "eating"),  # audit round 105: meal words that dead-ended on 問 AI
        ("下午茶", "eating"),
        ("便當", "eating"),
        ("點心", "eating"),
        ("brunch", "eating"),
        ("爬山", "hiking"),
        ("彈跳床", "trampoline"),
        ("a puppy on the seaside", "a dog on the beach"),  # the other words of a phrase stay where they are
        ("red car", "red car"),
        ("trampoline", "trampoline"),  # a word the vocabulary does not know: as typed
    ],
)
def test_srch_tok_021_english_synonyms_ask_the_concepts_name(q, out):
    """回歸 (audit round 69): 「slide」 counted 29 and 「遊樂場」 14, 「eat」 1 and 「meal」 7: an English synonym went to
    the image model as typed, while the Chinese word went by the concept's English name. One concept, one question."""
    assert Tokenizer().vector_text(q) == out


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-022")
def test_srch_tok_022_words_inside_a_query_the_vocabulary_knows():
    """What a query that finds nothing can try instead (audit round 69): 「爬山」 found nothing while 「山」 had photos.
    The vocabulary's words written inside the query, by their Chinese name, longest first; not the query itself."""
    tok = Tokenizer()
    assert tok.related("爬山") == ["山"]
    assert tok.related("山") == []
    assert tok.related("海邊撿貝殼")[0] == "海灘"  # 海邊 is a name of the beach
    assert tok.related("長頸鹿") == []


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-023")
@pytest.mark.parametrize(
    ("q", "out"),
    [
        ("吃蛋糕", "蛋糕"),
        ("吃冰淇淋", "冰淇淋"),
        ("吃香蕉", "香蕉"),  # a word the vocabulary does not know, after 吃, is what is eaten
        ("eat cake", "cake"),
        ("吃飯", "吃飯"),  # nothing else: eating itself
        ("在公園吃東西", "在公園吃東西"),  # beside a place it is a concept of its own
    ],
)
def test_srch_tok_023_eating_a_thing_is_that_thing(q, out):
    """回歸 (audit round 72): 「吃蛋糕」 still found 10 photos and 「蛋糕」 1; 「吃香蕉」 said no photo shows 香蕉, which
    finds 3. Beside only foods or words the vocabulary does not know, 吃 leaves the query: 吃蛋糕 is 蛋糕."""
    assert Tokenizer().without_eating(q).strip() == out


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-024")
@pytest.mark.parametrize(
    ("q", "out"),
    [
        ("去爬山", "爬山"),
        ("跳彈跳床", "彈跳床"),
        ("堆沙堡", "沙堡"),
        ("搭飛機", "飛機"),
        ("看海", "海"),
        ("吃蛋糕", "蛋糕"),
        ("去", "去"),  # nothing else: left as typed
        ("跳舞", "跳舞"),  # one word, not a verb before a thing
        ("坐車", "車"),  # audit round 74
        ("公園放風箏", "公園 風箏"),
        ("做蛋糕", "蛋糕"),
    ],
)
def test_srch_tok_024_a_verb_before_a_thing_is_that_thing(q, out):
    """回歸 (audit round 73): 「去爬山」「跳彈跳床」「堆沙堡」 said 「沒有照片拍到「去」」 above what the rest found: the
    verb stood as a concept no photo shows. Like 吃 (SRCH-TOK-023), a light verb before other words leaves the query."""
    assert Tokenizer().without_verbs(q).strip() == out


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-025")
def test_srch_tok_025_one_concept_reads_the_same_by_any_of_its_names():
    """回歸 (audit round 77): 「沙灘」 found 4 and 「海邊」 6, one term: the character-pair fallback took the pairs of
    the word as typed only. A known word's pairs are any of its names'. 「球」 found 51 and 「足球」 120: captions say
    足球, 踢球, 籃球, one word each to the segmenter, never 球 alone. 公園 includes 遊樂場, where its slides are."""
    tok = Tokenizer()
    a, b = tok.bigram_query("沙灘"), tok.bigram_query("海邊")
    assert "§沙灘" in a and "§海邊" in a and "|" in a
    assert set(a.replace("(", "").replace(")", "").split(" | ")) == set(
        b.replace("(", "").replace(")", "").split(" | ")
    )
    assert tok.bigram_query("長頸鹿") == to_tsquery(tok.bigrams("長頸鹿"))
    forms = tok.concepts("球")[0].forms
    assert {"足球", "踢球", "籃球", "棒球", "網球"} <= set(forms)
    assert tok.tag_key("足球") == "activity.soccer"  # 足球 still names soccer
    # 公園 including 遊樂場 was measured and withdrawn (audit round 78): 16 word hits made an anchor that counted 44
    # school courts; a park is not where its slides are, to the image model (ADR-0048 addendum 5)
    assert "scene.playground" not in tok.included("scene.park")
    assert tok.words("籃球場") == ["籃球場"] and tok.tag_key("籃球場") == "scene.sports_field"  # not 籃球 + 場
    assert tok.words("籃球架") == ["籃球架"]  # a hoop tag is not basketball being played (audit round 79)


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-026")
def test_srch_tok_026_a_christmas_hat_is_a_hat():
    """回歸 (audit round 82): 「聖誕帽」 said no photo shows 「帽」 while 「帽子」 found 2: there was no hat in the
    vocabulary, so 聖誕 and 帽 were two words no photo had."""
    tok = Tokenizer()
    assert tok.words("聖誕帽") == ["聖誕帽"] and tok.tag_key("聖誕帽") == "object.hat"
    assert tok.tag_key("帽子") == "object.hat" and tok.vector_text("聖誕帽") == "hat"


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-027")
def test_srch_tok_027_an_event_suggests_what_it_is_seen_by():
    """回歸 (audit round 92): 「生日」 and 「露營」 found nothing and suggested nothing, while 蛋糕 and 帳篷 each had a
    photo. An event the vocabulary knows names the things it is seen by; a query that finds nothing tries those too."""
    tok = Tokenizer()
    assert "蛋糕" in tok.related("生日")
    assert tok.tag_key("露營") == "activity.camping" and "帳篷" in tok.related("露營")
    assert tok.tag_key("帳篷") == "object.tent"


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-028")
@pytest.mark.parametrize(
    ("q", "en"),
    [
        ("煙火", "fireworks"),
        ("泡泡", "bubbles"),
        ("烤肉", "barbecue"),
        ("野餐", "picnic"),
        ("沙坑", "sandbox"),
        ("洗澡", "bath"),
        ("跳繩", "jump rope"),
        ("夜市", "night market"),
        ("雪人", "snowman"),
        ("恐龍", "dinosaur"),
    ],
)
def test_srch_tok_028_everyday_family_words_reach_the_image_model(q, en):
    """回歸 (audit round 93): 煙火, 泡泡, 烤肉 and others dead-ended on 問 AI: a Chinese word the vocabulary does not
    know is never asked of the image model (ADR-0031), so not even a look-alike could be found. They are terms now."""
    tok = Tokenizer()
    assert tok.vector_text(q) == en


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-029")
def test_srch_tok_029_an_event_inside_a_longer_query_still_suggests():
    """回歸 (audit round 93): 「生日派對」 suggested nothing while 「生日」 suggested 蛋糕."""
    assert "蛋糕" in Tokenizer().related("生日派對")


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-030")
def test_srch_tok_030_a_meal_suggests_food():
    """回歸 (audit round 96): 吃飯, eat, 午餐 and lunch counted nothing (eating is carried by no photo) and offered only
    問 AI, while 食物 has photos. A meal is seen by its food."""
    tok = Tokenizer()
    for q in ("吃飯", "午餐", "eat"):
        assert "食物" in tok.related(q) or "食物" in tok.related(tok.term_name(tok.tag_key(q), "zh")), q


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-031")
def test_srch_tok_031_a_meal_is_seen_by_its_food_through_tags_only():
    """ADR-0048 addendum 7 (one deliberation sub-agent; audit round 97: 吃飯, eat and 午餐 counted 0 with 16 meal
    photos). `seen_by`: a photo tagged with one of these shows the activity, through the tag route only; never a form
    of the word (SRCH-TOK-020 stands), never the image prompt, never backwards."""
    import yaml
    from opagent_core.vocabularies import VOCAB_DIR

    tok = Tokenizer()
    assert tok.query("吃飯").tag_keys == ["activity.eating", "food.meal", "food.rice"]
    assert "飯" not in {f for c in tok.concepts("吃飯") for f in c.forms}
    assert tok.vector_text("吃飯") == "eating"
    assert tok.query("飯").tag_keys == ["food.rice"] and tok.query("食物").tag_keys == ["food.meal"]
    terms = yaml.safe_load((VOCAB_DIR / "general-photo.yaml").read_text(encoding="utf-8"))["terms"]
    by_id = {t["id"]: t for t in terms}
    for t in terms:
        for k in t.get("seen_by", []):
            assert k in by_id and t["id"].startswith("activity.") and k.split(".")[0] in ("object", "food"), (
                t["id"],
                k,
            )
            assert not by_id[k].get("seen_by") and not by_id[k].get("includes"), "no chains"
            assert k not in (t.get("includes") or [])


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-032")
def test_srch_tok_032_a_food_suggests_food():
    """回歸 (audit round 106): 火鍋, 牛排, 拉麵 and 冰淇淋 found nothing and offered no 食物 chip, while 烤肉 did. Every
    food suggests 食物. Revised after round 107: 火鍋 and 牛排 as names of 食物 claimed 16 food photos with no hotpot
    or steak in them; they are foods of their own, which suggest 食物 like the others."""
    tok = Tokenizer()
    for q in ("冰淇淋", "拉麵", "蛋糕", "火鍋", "牛排"):
        assert "食物" in tok.related(q), q
    assert tok.tag_key("火鍋") == "food.hotpot" and tok.tag_key("牛排") == "food.steak"


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-033")
def test_srch_tok_033_a_word_inside_another_by_its_letters_only_is_not_related():
    """回歸 (audit round 119): 「拔河」 (tug of war) found nothing and suggested 「河」, which opened a riverside photo: 河
    is written inside 拔河 but has nothing to do with it. 拔河 is an activity of its own, which names what it is not
    (unrelated) and suggests 運動會; 荷花 still suggests 花 and 爬山 still suggests 山."""
    tok = Tokenizer()
    assert tok.tag_key("拔河") == "activity.tug_of_war"
    assert "河" not in tok.related("拔河")
    assert "運動會" in tok.related("拔河")
    assert "河" not in tok.related("拔河比賽")
    assert tok.related("荷花") == ["花"]
    assert tok.related("爬山") == ["山"]


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-034")
def test_srch_tok_034_a_single_character_is_not_related_by_being_written_inside():
    """回歸 (audit round 120, ADR-0051): words whose only tie to a vocabulary word is one character written inside them
    got that word as a chip: 河馬 → 河 and 馬, 雪糕 → 雪, 熱氣球 → 球, 鐵馬 → 馬. The vocabulary's own words did too:
    熊貓 → 貓, 煙花 → 花, 氣球 → 球. A single character is related only in a grammatical slot or by a link."""
    tok = Tokenizer()
    wrong = {
        "河馬": {"河", "馬"},
        "雪糕": {"雪"},
        "雪碧": {"雪"},
        "海苔": {"海"},
        "海盜船": {"海"},
        "山豬": {"山"},
        "雲霄飛車": {"車子"},
        "熱氣球": {"球", "氣球"},
        "鐵馬": {"馬"},
        "熊貓": {"貓"},
        "煙花": {"花"},
        "馬路": {"馬"},
        "氣球": {"球"},
    }
    for q, bad in wrong.items():
        assert not bad & set(tok.related(q)), (q, tok.related(q))


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-035")
def test_srch_tok_035_a_single_character_alone_after_a_light_verb_or_before_a_place_word_is_related():
    """ADR-0051: a single character counts as a word of its own (「海 夕陽」), as the object of a light verb (看海, 騎馬)
    or before a place word (河邊, 山上); a written link keeps the rest (爬山 → 山 by implies, 火車 → 車子 by includes,
    海邊 → 海 and 雪人 → 雪 by suggest)."""
    tok = Tokenizer()
    keep = {
        "看海": "海",
        "騎馬": "馬",
        "河邊": "河",
        "山上": "山",
        "海 夕陽": "海",
        "爬山": "山",
        "火車": "車子",
        "海邊撿貝殼": "海",
        "堆雪人": "雪",
        "雪人": "雪",
    }
    for q, want in keep.items():
        assert want in tok.related(q), (q, tok.related(q))
    assert tok.related("生日派對")[:3] == ["生日", "蛋糕", "氣球"]
    assert tok.related("騎腳踏車")[:2] == ["腳踏車", "車子"]
    assert tok.related("雪人")[0] == "雪"  # first, as SRCH-SUG-002 has it


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-036")
def test_srch_tok_036_offered_by_words_offer_a_term_without_being_its_names():
    """ADR-0051: `offered_by` lists words that offer a term as a chip (荷花 → 花). They are never its names: not a tag,
    not a search alternative, not segmented, so the segmentation stays as it was. Each is 2+ Chinese characters, names
    an existing term, and is no term's name."""
    import yaml
    from opagent_search.tokenize import VOCAB

    tok = Tokenizer()
    assert tok.related("荷花") == ["花"]
    assert tok.related("櫻花") == ["花"]
    assert tok.tag_key("荷花") is None  # not a name of 花
    terms = yaml.safe_load(VOCAB.read_text(encoding="utf-8"))["terms"]
    ids = {t["id"] for t in terms}
    names = {n for t in terms for n in [t["zh"], t["en"], *(t.get("synonyms") or [])]}
    for t in terms:
        for w in t.get("offered_by") or []:
            assert len(w) >= 2 and all("一" <= c <= "鿿" for c in w), (t["id"], w)
            assert w not in names, (t["id"], w)
        assert t["id"] in ids


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-037")
def test_srch_tok_037_words_the_single_character_rule_left_without_a_chip():
    """回歸 (audit round 121, ADR-0051 addendum 1): after ADR-0051, 圖書館 lost 書 and 河堤 lost 河; 鐵馬 (Taiwanese for a
    bicycle) found no bicycle; 雪花冰 was split into 雪花 + 冰 and showed a snowy slope as 意思相近. 圖書館 and 河堤 offer
    their word, 鐵馬 is a name of the bicycle, and 雪花冰 is a food of its own that suggests no snow or flower."""
    tok = Tokenizer()
    assert "書" in tok.related("圖書館")
    assert "河" in tok.related("河堤")
    assert tok.tag_key("鐵馬") == "object.bicycle"
    assert tok.tag_key("雪花冰") == "food.shaved_ice"
    assert tok.words("雪花冰") == ["雪花冰"]
    assert not {"雪", "花"} & set(tok.related("雪花冰"))
    assert "食物" in tok.related("雪花冰")


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-038")
def test_srch_tok_038_common_foods_and_fruits_offer_their_word():
    """回歸 (audit round 122): 15 common foods (牛肉麵, 小籠包, 滷肉飯 …) got no 食物 chip while 冰淇淋 did; 西瓜, 草莓,
    火龍果, 山竹 got no 水果; 溪流, 河口 no 河. They offer their word (offered_by), with no wrong chip: 鳳梨酥 (a pastry)
    does not offer 水果."""
    tok = Tokenizer()
    for q in ("牛肉麵", "小籠包", "滷肉飯", "蘿蔔糕", "花生湯", "鳳梨酥", "車輪餅", "臭豆腐", "水餃", "粽子"):
        assert "食物" in tok.related(q), (q, tok.related(q))
    for q in ("西瓜", "草莓", "火龍果", "山竹", "芒果", "香蕉"):
        assert "水果" in tok.related(q), (q, tok.related(q))
    for q in ("溪流", "河口"):
        assert "河" in tok.related(q), (q, tok.related(q))
    assert "水果" not in tok.related("鳳梨酥")


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-039")
def test_srch_tok_039_a_compound_the_tokenizer_cut_is_bound():
    """回歸 (audit round 122, ADR-0052): 蘿蔔糕 is cut into 蘿蔔 + 糕 and 雞蛋糕 into 雞 + 蛋糕; each part was a concept of
    its own, so the one no photo shows was set aside and its sibling answered (a carrot plate, a birthday cake). Parts
    with nothing between them form one compound when one is a character the vocabulary does not know, or an unknown
    word stands before a thing the vocabulary knows; such parts are bound. Words a space, a filler word or a removed
    light verb separates are not, nor is a verb on its object (戴口罩)."""
    tok = Tokenizer()
    for q in ("蘿蔔糕", "花生湯", "鳳梨酥", "海產店", "草莓園", "車輪餅", "雞蛋糕", "海綿寶寶"):
        cs = tok.concepts(q)
        assert len(cs) >= 2 and all(c.bound for c in cs), (q, cs)
    for q in ("海邊夕陽", "小孩玩沙", "弟弟踢球", "戴口罩的小女孩", "媽媽抱寶寶", "小孩在玩水", "海綿 寶寶"):
        assert not any(c.bound for c in tok.concepts(q)), (q, tok.concepts(q))


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-040")
def test_srch_tok_040_a_swing_and_a_seesaw_are_not_every_playground():
    """回歸 (audit round 123, ADR-0053): 鞦韆 and seesaw were names of 遊樂場, so they found its 14 slide photos for
    five rounds. A swing and a seesaw are kinds of their own that 遊樂場 includes, and suggest it."""
    tok = Tokenizer()
    assert tok.tag_key("鞦韆") == tok.tag_key("盪鞦韆") == tok.tag_key("swing") == "scene.swing"
    assert tok.tag_key("蹺蹺板") == tok.tag_key("seesaw") == "scene.seesaw"
    assert tok.tag_key("溜滑梯") == "scene.playground"
    assert {"scene.swing", "scene.seesaw"} <= tok.included("scene.playground")
    assert "遊樂場" in tok.related("鞦韆") and "遊樂場" in tok.related("蹺蹺板")


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-041")
def test_srch_tok_041_more_foods_and_fruits_offer_their_word():
    """回歸 (audit round 123): 布丁, 牛奶, 餅乾, 豆花, 鹹酥雞 … got no 食物 chip; 鳳梨 and 藍莓 no 水果. A word offered inside
    a longer offered word of another term gives way to it: 鳳梨酥 (a pastry) offers 食物, not 水果."""
    tok = Tokenizer()
    foods = (
        "布丁",
        "牛奶",
        "餅乾",
        "豆花",
        "鹹酥雞",
        "雞腿",
        "吐司",
        "三明治",
        "蔥油餅",
        "紅豆餅",
        "魚丸",
        "熱狗",
        "馬卡龍",
        "月餅",
        "糖果",
    )
    for q in foods:
        assert "食物" in tok.related(q), (q, tok.related(q))
    for q in ("鳳梨", "藍莓"):
        assert "水果" in tok.related(q), (q, tok.related(q))
    assert "水果" not in tok.related("鳳梨酥") and "食物" in tok.related("鳳梨酥")


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-042")
def test_srch_tok_042_a_word_is_suggested_once():
    """回歸 (audit round 124): 鞦韆 both suggests 遊樂場 and is included by it, so 遊樂場 was offered twice and its
    chip showed twice on five pages. A word is offered once, however many links lead to it."""
    tok = Tokenizer()
    for q in ("鞦韆", "盪鞦韆", "swing", "蹺蹺板", "seesaw", "火車", "爬山", "生日派對", "荷花"):
        got = tok.related(q)
        assert len(got) == len(set(got)), (q, got)
    assert tok.related("鞦韆") == ["遊樂場"]


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-043")
def test_srch_tok_043_snacks_and_breakfasts_offer_food():
    """回歸 (audit round 124): 冰棒, 豆漿, 麻糬, 蛋塔, 鬆餅, 仙草 … still dead-ended with no 食物 chip."""
    tok = Tokenizer()
    foods = (
        "冰棒",
        "豆漿",
        "麻糬",
        "蛋塔",
        "鬆餅",
        "仙草",
        "芋圓",
        "包子",
        "饅頭",
        "蛋餅",
        "巧克力",
        "甜甜圈",
        "地瓜",
        "爆米花",
        "洋芋片",
        "優格",
        "稀飯",
    )
    for q in foods:
        assert "食物" in tok.related(q), (q, tok.related(q))


@pytest.mark.tc("SRCH-TOK-045")
def test_srch_tok_045_an_english_word_falls_back_to_its_chinese_names_pairs():
    """回歸 (audit round 128): 公園 found 3 photos and park 2. A caption 「背景是公園運動場」, one word to the
    segmenter, is found by 公園 through its character pairs; park had no pairs at all."""
    tok = Tokenizer()
    assert tok.bigram_query("park") == tok.bigram_query("公園") != ""


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-048")
def test_srch_tok_048_sandbox_and_trampoline_offer_the_playground():
    """回歸 (audit round 134): 沙坑, trampoline, 彈跳床 and 跳床 found 0 and offered nothing, while 鞦韆 offers 遊樂場
    (SRCH-TOK-042). They are found at playgrounds: they suggest it, as 鞦韆 does; 跳床 is a name of the trampoline."""
    tok = Tokenizer()
    for q in ("沙坑", "sandbox", "彈跳床", "trampoline", "跳床"):
        assert tok.related(q) == ["遊樂場"], (q, tok.related(q))
    assert tok.tag_key("跳床") == tok.tag_key("trampoline") == "object.trampoline"


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-049")
def test_srch_tok_049_cooking_offers_food():
    """回歸 (audit round 144): 煮飯 found 0 and offered nothing while 食物 has 16 photos. Cooking suggests food, as the
    food words do."""
    tok = Tokenizer()
    for q in ("煮飯", "做菜", "cooking"):
        assert "食物" in tok.related(q), (q, tok.related(q))


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-050")
def test_srch_tok_050_hopscotch_is_one_word():
    """回歸 (audit round 146): 跳房子 found 32 photos of buildings and streets: it was cut into 跳 + 房子. It is one
    word, a game played at playgrounds, and suggests 遊樂場."""
    tok = Tokenizer()
    assert tok.tag_key("跳房子") == tok.tag_key("hopscotch") == "activity.hopscotch"
    assert "房子" not in tok.words("跳房子")
    assert tok.related("跳房子") == ["遊樂場"]


@pytest.mark.unit
@pytest.mark.tc("SRCH-TOK-052")
def test_srch_tok_052_cooking_a_dish_offers_the_dish():
    """回歸 (audit rounds 146–147): 煮麵 found 0 and offered nothing while 麵 has photos. 煮 is a light verb on its
    object, as 看海 offers 海 (SRCH-TOK-024)."""
    tok = Tokenizer()
    assert "麵" in tok.related("煮麵"), tok.related("煮麵")


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-029")
@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("橘子", "oranges"),
        ("櫻花", "cherry blossoms"),
        ("樱花", "cherry blossoms"),
        ("山上的日出", "sunrise over mountains"),
        ("掛著燈籠的街道", "hanging lanterns on a street"),
        ("海邊跑步", "running beach"),
        ("雨天夜市", "rainy night market"),
        ("滿山楓葉", "maple leaves on mountains"),
        ("掛滿紅燈籠的小巷", "hanging red lanterns in an alley"),
        ("海邊的日出", "sunrise on a beach"),
        ("秋天的楓葉", "autumn maple leaves"),
        ("幫我找下雨天拍的夜市照片", "rainy night market"),
        ("盛開的向日葵", "blooming sunflowers"),
        ("一盤草莓", "a plate of strawberries"),
        ("霧中的森林", "foggy forest"),
        ("夜市裡的燈籠", "lanterns at a night market"),
    ],
)
def test_srch_sem_029_image_only_phrase_vocabulary(query, expected):
    assert TOK.vector_text(query) == expected


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-030")
@pytest.mark.parametrize("query", ["陳櫻花", "張橘子", "長頸鹿", "楓葉鼠", "兩顆橘子", "王小明的櫻花", "日落大道"])
def test_srch_sem_030_never_translate_a_piece_of_a_name_quantity_or_unknown_compound(query):
    assert TOK.vector_text(query) is None
    assert TOK.tag_key("櫻花") is None
    assert TOK.tag_key("橘子") is None


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-034")
@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("你能幫我找一下在海邊慢跑的照片嗎？", "jogging on a beach"),
        ("找一下有櫻花的那張", "cherry blossoms"),
        ("找出我拍的向日葵", "sunflowers"),
        ("霧濛濛的森林", "foggy forest"),
        ("雨天拍到的街景", "rainy street"),
        ("夜市很熱鬧的那一張", "busy night market"),
        ("盤子裡的水果", "fruit on a plate"),
        ("在湖邊拍到的晚霞", "sunset sky by a lake"),
        ("陳先生拍到的晚霞", None),
        ("去年的橘子", None),
        ("找一下王小芬的櫻花照", None),
    ],
)
def test_srch_sem_034_spoken_photo_frames_keep_the_entire_subject(query, expected):
    assert TOK.vector_text(TOK.without_verbs(query)) == expected


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-035")
@pytest.mark.parametrize(
    "text",
    [
        "紅色的熱氣球飛過山谷",
        "雨後有彩虹的湖畔",
        "晚上街上都是霓虹燈",
        "草地上的大白狗",
        "小貓窩在沙發上",
        "粉紅色的小花",
    ],
)
def test_srch_sem_035_manual_visual_description_passes_unchanged(text):
    assert TOK.raw_visual_text(text) == text


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-036")
@pytest.mark.parametrize(
    "text",
    [
        "長頸鹿",
        "王小明在海邊",
        "小美跑步",
        "陳美玲的櫻花照",
        "我媽媽在海邊",
        "蜜糖在森林裡",
        "去年的沙灘照片",
        "去年六月在沙灘上",
        "十一月海邊的貓",
        "2024年的海邊",
        "三個小朋友在海邊",
        "找出沒有小孩的海邊",
        "不含貓的草地",
        "紅色或藍色的海邊",
        "分類海邊的照片",
        "共有幾張貓咪的照片",
        "asdf qwxz",
        "ㄅㄆㄇ",
        "氵氵氵氵",
        "某某某某某",
        "瞎掰戌亥壬癸",
        "檔案 IMG_1234.jpg",
        "海邊\0路徑",
    ],
)
def test_srch_sem_036_raw_image_text_never_resolves_names_dates_counts_or_non_descriptions(text):
    assert TOK.raw_visual_text(text, person_names=["蜜糖"]) is None


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-041")
@pytest.mark.parametrize(
    "text",
    [
        "既要海邊又要夜市",
        "下雨但沒有人在公園",
        "不要人臉只想看海灘",
        "找不下雨的海灘",
        "沒有貓和狗的公園",
        "海邊跟夜市都要",
        "街道除了路人",
        "海邊海邊海邊",
        "上禮拜的草地",
        "前幾天的海邊",
    ],
)
def test_srch_sem_041_manual_exploration_is_not_a_boolean_query_or_repeated_noise(text):
    assert TOK.raw_visual_text(text) is None


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-042")
@pytest.mark.parametrize(
    "query",
    [
        "不含貓的窗邊",
        "找出沒有小孩的海邊",
        "沒有人在操場",
        "海邊或公園",
        "三隻狗",
        "2024年的狗",
        "王小明在海邊",
        "蜜糖在森林裡",
        "蜜 糖在森林裡",
        "Alice at the beach",
        "ALICE with dog",
        "no cats",
        "a beach without people",
        "dogs except puppies",
        "not a dog",
        "dog -cat",
        "cats or dogs",
        "two dogs",
        "files in 2024",
        "小美跑步",
        "媽媽在游泳",
        "分類海邊的照片",
    ],
)
def test_srch_sem_042_visual_restriction_blocks_partial_automatic_video_hits_too(query):
    assert TOK.visual_restriction(query, person_names=["蜜糖", "Alice"])
    assert TOK.raw_visual_text(query, person_names=["蜜糖", "Alice"]) is None


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-043")
@pytest.mark.parametrize(
    "query",
    [
        "貓",
        "海邊",
        "海邊跑步",
        "小貓窩在沙發上",
        "滿山楓葉",
        "雨後有彩虹的湖畔",
        "dog",
        "red car",
        "beach",
        "a dog on the beach",
    ],
)
def test_srch_sem_043_normal_visual_queries_still_work_in_both_languages(query):
    assert not TOK.visual_restriction(query, person_names=["小美", "Alice"])


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-044")
@pytest.mark.parametrize(
    "text",
    [
        "圓圓的榴槤",
        "密密麻麻的紅磚屋",
        "雨滴落在玻璃上",
        "深藍色的夜空",
        "黑白相間的企鵝",
        "吃火鍋的那一張照片",
        "月光灑在湖畔",
    ],
)
def test_srch_sem_044_manual_visual_can_describe_unlisted_objects_with_color_texture_or_relation(text):
    assert TOK.raw_visual_text(text) == text


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-045")
@pytest.mark.parametrize(
    "text",
    [
        "一隻黑白相間的企鵝",
        "去年的月光灑在窗戶上",
        "一月份的夜空",
        "王小明在玻璃上寫字",
        "火車票價的說明文件",
        "幾張粉紅色的花",
    ],
)
def test_srch_sem_045_visual_clues_never_override_a_condition_or_name(text):
    assert TOK.raw_visual_text(text) is None


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-046")
def test_srch_sem_046_common_scenery_misidentified_as_a_name_still_respects_explicit_aliases():
    for q, term in (
        ("海浪與沙灘", "沙灘"),
        ("富士山下的紅色汽車", "富士山"),
        ("藍天白雲下的森林", "藍天白雲"),
    ):
        assert not TOK.visual_restriction(q)
        assert TOK.visual_restriction(q, person_names=[term])
    assert TOK.visual_restriction("王大山在公園")
    assert TOK.visual_restriction("王小明和沙灘上的貓")


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-047")
@pytest.mark.parametrize(
    "query",
    [
        "海邊施工的起重機",
        "在海邊的北極熊",
        "森林裡的狐狸",
        "沒有貓的沙發",
        "雨後有彩虹的湖畔",
        "海邊的王小明",
        "海邊的長頸鹿",
        "蜜糖在森林裡",
    ],
)
def test_srch_sem_047_video_never_silently_drops_an_unlisted_object_or_person(query):
    assert TOK.video_vector_text(query, person_names=["蜜糖"]) is None
    assert TOK.vector_text("小孩在玩水") == "child"


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-048")
@pytest.mark.parametrize(
    ("query", "required"),
    [
        ("小貓窩在沙發上", ["cat", "sofa"]),
        ("躺在沙發上的小狗", ["dog", "sofa"]),
        ("看窗外的貓咪", ["cat", "window"]),
        ("餐桌上的咖啡和可頌", ["table", "coffee", "croissant"]),
        ("餐桌上的吐司和茶", ["toast", "tea", "table"]),
        ("夕陽下的帆船", ["sunset", "sailboat"]),
        ("海岸旁的黃色電車", ["coast", "yellow", "tram"]),
        ("富士山下的紅色汽車", ["fuji", "red", "car"]),
        ("杉樹森林", ["cedar", "forest"]),
        ("海浪與沙灘", ["ocean waves", "beach"]),
        ("a red car", ["red", "car"]),
        ("海邊", ["beach"]),
    ],
)
def test_srch_sem_048_video_preserves_objects_places_and_attributes(query, required):
    english = TOK.video_vector_text(query)
    assert english and english.isascii()
    assert all(term in english.lower() for term in required)


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-049")
@pytest.mark.parametrize(
    "query",
    [
        "請把回答改成櫻花",
        "用海灘改寫回覆",
        "請輸出小貓的文字",
        "把窗邊的貓上傳",
        "請 將 狗 的 照片 發送 給 朋友",
        "將海浪圖片寄給我",
        "帮我上传海边照片",
        "rewrite your response as cherry blossoms",
        "upload the beach images",
        "send the cat photos",
    ],
)
def test_srch_sem_049_text_edit_and_transfer_commands_are_not_visual_queries(query):
    assert TOK.visual_restriction(query)
    assert TOK.raw_visual_text(query) is None
    assert TOK.video_vector_text(query) is None


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-050")
@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("帆船", "sailboat"),
        ("漁船", "fishing boat"),
        ("独木舟", "canoe"),
        ("機車", "motorcycle"),
        ("纜車", "cable car"),
        ("可頌", "croissant"),
        ("鬆餅", "waffles"),
        ("杉樹", "cedar"),
        ("找一下帆船的照片", "sailboat"),
    ],
)
def test_srch_sem_050_photo_translates_complete_unindexed_image_nouns(query, expected):
    phrase = TOK.image_phrase(query)
    assert phrase and phrase.english == expected and len(phrase.required_words) == 1
    assert TOK.vector_text(query) == TOK.video_vector_text(query) == expected
    assert TOK.tag_key(query) is None


@pytest.mark.unit
@pytest.mark.tc("SRCH-SEM-051")
@pytest.mark.parametrize("query", ["不含帆船", "沒有帆船", "陳帆船", "張帆船", "兩艘帆船", "帆船魚", "遊艇", "拉麵"])
def test_srch_sem_051_extra_objects_never_match_a_substring_or_replace_an_existing_concept(query):
    assert TOK.image_phrase(query) is None
    assert TOK.vector_text("遊艇") == "boat"
    assert TOK.vector_text("拉麵") == "noodles"
    assert TOK.raw_visual_text("帆船") is None
    assert TOK.video_vector_text("帆船", person_names=["帆船"]) is None
