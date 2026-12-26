import json
import math
from itertools import pairwise
from pathlib import Path

import pytest
from hypothesis import given
from hypothesis import strategies as st
from opagent_core.decide import (
    Policy,
    Stage,
    VlmResult,
    build_taxonomy,
    decide,
    normalize_logprobs,
    redecide,
    route_embedding,
    temperature_softmax,
)

GOLDEN = Path(__file__).resolve().parents[4] / "fixtures/golden/decide/CORE-THR-012.json"


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-011")
def test_core_thr_011_rule_first():
    o = decide(emb=Stage({"food": 0.99}), vlm=VlmResult("food", 0.99), rule_category="documents")
    assert (o.decision, o.category, o.confidence, o.source) == ("accepted", "documents", 1.0, "rule")


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-012")
def test_core_thr_012_temperature_softmax_golden():
    g = json.loads(GOLDEN.read_text(encoding="utf-8"))
    for case in g:
        got = temperature_softmax(case["sims"], case["T"])
        assert len(got) == len(case["expected"])
        for a, b in zip(got, case["expected"], strict=True):
            assert abs(a - b) <= 1e-9


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-013")
def test_core_thr_013_logprob_normalization_with_floor():
    p = normalize_logprobs({"food": math.log(0.6), "pets": math.log(0.3)}, candidates=["food", "pets", "travel"])
    assert sum(p.values()) == pytest.approx(1.0, abs=1e-12)
    assert p["travel"] == pytest.approx(1e-6 / (0.9 + 1e-6))
    assert p["food"] > p["pets"] > p["travel"]


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-014")
def test_core_thr_014_taxonomy_first_token_collision():
    first_token = {"food": "fo", "foot": "fo", "pets": "pets"}.__getitem__
    tax = build_taxonomy([("food", "美食"), ("foot", "腳"), ("pets", "寵物")], first_token)
    assert [t.id for t in tax] == ["c1_food", "c2_foot", "pets"]
    assert [t.display for t in tax] == ["美食", "腳", "寵物"]
    assert [t.key for t in tax] == ["food", "foot", "pets"]


@pytest.mark.property
@pytest.mark.tc("CORE-THR-015")
@given(p_low=st.floats(0, 1), bump=st.floats(0, 1), second=st.floats(0, 1), n=st.integers(0, 5))
def test_core_thr_015_monotone_in_top1(p_low, bump, second, n):
    p_high = min(1.0, p_low + bump)
    rank = {"accepted": 2, "needs_review": 1, "other": 0}
    lo = decide(emb=Stage({"a": p_low, "b": min(second, p_low)}), n_examples=n)
    hi = decide(emb=Stage({"a": p_high, "b": min(second, p_low)}), n_examples=n)
    assert rank[hi.decision] >= rank[lo.decision]


scores = st.dictionaries(
    st.text(min_size=1, max_size=4), st.one_of(st.floats(allow_nan=True), st.just(0.0)), max_size=6
)


@pytest.mark.property
@pytest.mark.tc("CORE-THR-016")
@given(emb=st.one_of(st.none(), scores), vlm_p=st.one_of(st.none(), st.floats(allow_nan=True)))
def test_core_thr_016_exactly_one_decision_never_lost(emb, vlm_p):
    o = decide(emb=None if emb is None else Stage(emb), vlm=None if vlm_p is None else VlmResult("a", vlm_p))
    assert o.decision in ("accepted", "other", "needs_review")
    assert math.isfinite(o.confidence)
    has_nan = (emb and any(isinstance(v, float) and math.isnan(v) for v in emb.values())) or (
        vlm_p is not None and math.isnan(vlm_p)
    )
    assert ("nan_score" in o.flags) == bool(has_nan)


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-017")
def test_core_thr_017_reapply_thresholds_is_pure_recompute():
    stages = {"emb": {"food": 0.7, "pets": 0.6}, "vlm": {"category": "food", "p": 0.5}, "n_examples": 2}
    strict, loose = Policy(accept=0.95), Policy(accept=0.80)
    fresh = decide(emb=Stage(stages["emb"]), vlm=VlmResult(**stages["vlm"]), n_examples=2, policy=loose)
    assert redecide(stages, loose) == fresh
    assert redecide(stages, strict).decision == "needs_review" and fresh.decision == "accepted"


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-018")
def test_core_thr_018_accept_gates_embedding_fast_path():
    emb = Stage({"food": 0.86, "pets": 0.64})
    assert decide(emb=emb, n_examples=3).decision == "accepted"
    o = decide(emb=emb, n_examples=3, policy=Policy(accept=0.90))
    assert (o.decision, o.reason, o.category) == ("needs_review", "low_confidence", "food")


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-019")
def test_core_thr_019_conflict_below_floor_still_reviewed():
    o = decide(emb=Stage({"food": 0.9, "pets": 0.1}), vlm=VlmResult("pets", 0.6), n_examples=3)
    assert o.confidence == pytest.approx(0.48)
    assert (o.decision, o.reason, o.category) == ("needs_review", "conflict", "pets")


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-020")
def test_core_thr_020_a_near_uniform_embedding_is_no_opinion():
    """ADR-0030: top-1 of 0.17 over 12 classes is noise; it cannot send a confident VLM answer to a person."""
    o = decide(emb=Stage({"pets": 0.17, "food": 0.12}), vlm=VlmResult("food", 0.97))
    assert (o.decision, o.category, o.source, o.reason) == ("accepted", "food", "vlm", None)
    assert o.confidence == pytest.approx(0.97)


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-020")
def test_core_thr_020_an_unsure_vlm_still_asks_a_person():
    o = decide(emb=Stage({"pets": 0.17, "food": 0.12}), vlm=VlmResult("people", 0.6))
    assert (o.decision, o.category) == ("needs_review", "people")


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-021")
def test_core_thr_021_other_from_a_shortened_list_is_not_final():
    """ADR-0030: with too many classes the VLM sees a shortlist, so "other" may only mean the answer was left out."""
    o = decide(emb=Stage({"food": 0.2, "pets": 0.1}), vlm=VlmResult("other", 0.9), truncated=True)
    assert (o.decision, o.category, o.reason) == ("needs_review", "food", "shortlist")
    assert decide(emb=Stage({"food": 0.2}), vlm=VlmResult("other", 0.9)).decision == "other"


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-021")
def test_core_thr_021_stored_stages_give_the_same_answer():
    st = {"emb": {"food": 0.2, "pets": 0.1}, "vlm": {"category": "other", "p": 0.9}, "truncated": True}
    assert redecide(st, Policy()).reason == "shortlist"


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-022")
def test_core_thr_022_without_a_vlm_only_a_routed_accept_is_accepted():
    """回歸 (classifier-eval-2026-12): ADR-0001's table says "embedding only: route=accept and p >= accept -> accepted;
    otherwise p >= floor -> needs_review". The code accepted anything at p >= accept, so in fast mode a photo the
    router had judged too uncertain (0.85 < tau 0.90 with no example photos) was filed without anyone looking."""
    emb = Stage({"food": 0.85, "pets": 0.10, "art": 0.05})
    assert route_embedding(emb, 0).route == "vlm"
    o = decide(emb=emb, n_examples=0)
    assert (o.decision, o.category, o.source, o.reason) == ("needs_review", "food", "embedding", "low_confidence")
    assert o.confidence == pytest.approx(0.85)
    assert decide(emb=Stage({"food": 0.91, "pets": 0.09}), n_examples=0).decision == "accepted"
    assert decide(emb=emb, n_examples=3).decision == "accepted"  # with examples tau is 0.80: routed accept
    assert decide(emb=Stage({"food": 0.40, "pets": 0.35, "art": 0.25}), n_examples=0).decision == "other"


@pytest.mark.unit
@pytest.mark.tc("CORE-THR-023")
def test_core_thr_023_a_suggestion_is_never_taken_by_itself():
    """ADR-0087: the quick head's answers wait for a person, whatever their score; "other" winning is no suggestion."""
    from opagent_core.decide import Policy, Stage, decide, redecide

    sure = {"food": 0.99, "pets": 0.01, "other": 0.0}
    assert decide(emb=Stage(sure)).decision == "accepted"  # every other path is as it was
    for policy in (Policy(), Policy(accept=0.6), Policy(accept=0.6, tau_high_no_examples=0.5)):
        out = redecide({"emb": sure, "suggest_only": True}, policy)
        assert (out.decision, out.category, out.source) == ("needs_review", "food", "embedding")
    assert redecide({"emb": {"food": 0.5, "pets": 0.3, "other": 0.2}, "suggest_only": True}, Policy()).category is None
    lost = redecide({"emb": {"food": 0.2, "other": 0.8}, "suggest_only": True}, Policy())
    assert (lost.decision, lost.category) == ("other", None)


@pytest.mark.tc("CORE-THR-024")
def test_core_thr_024_asking_about_more_never_accepts_more():
    """回歸：把「待確認」從 0.50 拉到 0.70，意見不同的照片（0.6 對 0.95）從待確認變成自動採用。"""
    stage, said = Stage({"pets": 0.6, "food": 0.2}), VlmResult("food", 0.95)
    for review in (0.5, 0.55, 0.7, 0.8):
        out = decide(emb=stage, vlm=said, policy=Policy(accept=0.8, review=review))
        assert (out.decision, out.reason) == ("needs_review", "conflict"), review


@pytest.mark.tc("CORE-THR-024")
def test_core_thr_024_raising_either_threshold_adds_no_accepted_photo():
    grid = [x / 20 for x in range(21)]
    levels = [0.55, 0.65, 0.75, 0.85, 0.95, 1.0]
    for e in grid:
        for v in grid:
            for cat in ("pets", "food"):
                emb, vlm = Stage({"pets": e, "food": (1 - e) / 2}), VlmResult(cat, v)

                def taken(a, r, emb=emb, vlm=vlm):
                    return decide(emb=emb, vlm=vlm, policy=Policy(accept=a, review=r)).decision == "accepted"

                for a, b in pairwise(levels):
                    assert taken(a, 0.55) or not taken(b, 0.55)
                    assert taken(0.75, min(a, 0.75)) or not taken(0.75, min(b, 0.75))
