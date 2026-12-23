import asyncio
import time

import numpy as np
import pytest
from opagent_core.decide import Policy
from opagent_doctor.probes import load_profile
from opagent_inference.cascade import Cascade, ClassDef, Item, Taxonomy, estimate_distribution
from opagent_inference.fake import FakeBackend
from opagent_inference.types import ImageInput
from opagent_registry.compat import compat
from opagent_registry.loader import load_registry

CLASSES = [ClassDef(c, c.title(), f"photos of {c}") for c in ("people", "food", "pets", "travel", "documents", "other")]


def tax(**kw):
    return Taxonomy(classes=list(kw.pop("classes", CLASSES)), **kw)


def items(n, exif=None):
    return [Item(ImageInput(f"a{i}", f"h{i}", b"x"), exif or {}) for i in range(n)]


def run(c, its, t):
    return asyncio.run(c.run(its, t))


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-001")
def test_inf_cas_001_rule_hit_skips_inference():
    emb, vlm = FakeBackend(scores="low"), FakeBackend(vlm_p=0.9)
    t = tax(rules=[{"if": "exif.is_screenshot == true", "then": "documents"}])
    res = run(Cascade(emb, vlm), items(5, {"is_screenshot": True}), t)
    assert emb.calls() == [] and vlm.calls() == []
    assert len(res) == 5 and all(r.outcome.source == "rule" and r.outcome.category == "documents" for r in res)


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-002")
def test_inf_cas_002_high_confidence_no_vlm():
    emb, vlm = FakeBackend(scores="high"), FakeBackend(vlm_p=0.9)
    res = run(Cascade(emb, vlm), items(100), tax())
    assert vlm.calls("classify") == []
    assert all(r.outcome.source == "embedding" and r.outcome.decision == "accepted" for r in res)


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-003")
def test_inf_cas_003_low_confidence_goes_to_vlm_with_every_class():
    """ADR-0030 replaces the top-k list: a banana whose embedding said pets could not be called food."""
    emb, vlm = FakeBackend(scores="low"), FakeBackend(vlm_p=0.9)
    t = tax()
    run(Cascade(emb, vlm), items(4), t)
    reqs = vlm.requests("classify")
    assert reqs and sum(len(r.items) for r in reqs) == 4
    want = [c for c in t.ids if c != "other"]
    for r in reqs:
        assert r.variables["categories"] == [*want, "other"]


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-004")
def test_inf_cas_004_vlm_still_low():
    emb, vlm = FakeBackend(scores="low"), FakeBackend(vlm_p=0.4)
    res = run(Cascade(emb, vlm, policy=Policy()), items(6), tax())
    assert len(res) == 6 and vlm.calls("classify")
    assert {r.outcome.decision for r in res} <= {"needs_review", "other"}
    assert all(r.error is None for r in res)


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-005")
def test_inf_cas_005_source_and_fingerprint_recorded():
    emb, vlm = FakeBackend(scores="random", seed=3), FakeBackend(vlm_p=0.9, seed=7)
    res = run(Cascade(emb, vlm), items(30), tax(rules=[{"if": "exif.is_screenshot == true", "then": "documents"}]))
    assert len(res) == 30
    for r in res:
        assert r.outcome.source in ("rule", "embedding", "vlm", "consensus")
        assert r.model_fingerprint
        assert r.stages["route"] in ("rule", "accept", "vlm")
    vlm_fp = vlm.describe().model_fingerprint
    assert any(r.model_fingerprint == vlm_fp for r in res if r.stages.get("vlm"))


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-006")
def test_inf_cas_006_no_vlm_fast_mode():
    emb = FakeBackend(scores="low")
    res = run(Cascade(emb, None), items(10), tax())
    assert all(r.outcome.source == "embedding" for r in res)
    assert {r.outcome.decision for r in res} == {"needs_review"}
    assert all(r.error is None for r in res)


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-007")
def test_inf_cas_007_sequential_call_order():
    reg = load_registry()
    c = compat(reg.models["qwen3-vl-8b-instruct"], "q4_k_m", load_profile("rtx4060-laptop"), reg.runtimes)
    assert c.level == "degraded" and [r["code"] for r in c.reasons] == ["VRAM_SEQUENTIAL"]
    emb, vlm = FakeBackend(scores="mixed"), FakeBackend(vlm_p=0.9)
    cas = Cascade(emb, vlm, mode="sequential")
    res = run(cas, items(20), tax())
    kinds = [e[0] + ":" + e[1] for e in cas.events]
    assert kinds[:3] == ["load:embed", "embed:20", "unload:embed"]
    assert kinds[3] == "load:vlm"
    routed = sum(1 for r in res if r.stages["route"] == "vlm")
    assert 0 < routed < 20 and kinds[4] == f"vlm:{routed}"


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-010")
def test_inf_cas_010_estimate_distribution_fast():
    rng = np.random.default_rng(0)
    embs = rng.normal(size=(1000, 16))
    embs /= np.linalg.norm(embs, axis=1, keepdims=True)
    texts = {c.id: np.eye(16)[i] for i, c in enumerate(CLASSES)}
    custom = ClassDef("beach", "Beach", "sea and sand", examples=list(embs[:3]))
    t = tax(classes=[*CLASSES, custom])
    texts["beach"] = np.eye(16)[10]
    t0 = time.perf_counter()
    est = estimate_distribution(embs, t, texts)
    took = time.perf_counter() - t0
    assert took < 0.5
    assert sum(est.counts.values()) == 1000 and est.counts["beach"] >= 3
    assert est.vlm_calls == 0


@pytest.mark.integration
@pytest.mark.tc("Q-025")
def test_q_025_description_change_reuses_image_embeddings():
    emb, vlm = FakeBackend(scores="mixed"), FakeBackend(vlm_p=0.9)
    cas = Cascade(emb, vlm)
    its = items(20)
    run(cas, its, tax())
    img_calls = len(emb.calls("embed"))
    text_calls = emb.text_calls
    vlm_items_before = sum(len(r.items) for r in vlm.requests("classify"))
    changed = [c if c.id != "food" else ClassDef("food", "Food", "meals, desserts and drinks") for c in CLASSES]
    res = run(cas, its, tax(classes=changed))
    assert len(emb.calls("embed")) == img_calls  # image embeddings: cache hits
    assert emb.text_calls == text_calls + 1 and emb.texts_embedded[-1] == ["Food. meals, desserts and drinks"]
    vlm_items_after = sum(len(r.items) for r in vlm.requests("classify")) - vlm_items_before
    affected = [r for r in res if r.stages["route"] == "vlm" and "food" in r.stages["candidates"]]
    assert vlm_items_after == len(affected)


class _Stage(FakeBackend):
    """Counts how many classify calls run at once."""

    def __init__(self, **kw):
        super().__init__(**kw)
        self.inflight = self.peak = 0

    async def run_batch(self, req):
        self.inflight += 1
        self.peak = max(self.peak, self.inflight)
        await asyncio.sleep(0.01)
        try:
            return await super().run_batch(req)
        finally:
            self.inflight -= 1


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-011")
def test_inf_cas_011_hint_groups_run_side_by_side(monkeypatch):
    """回歸: images are grouped by their hints, nearly every image has its own, and groups ran one after another, so a
    4-slot llama-server worked one slot at a time."""
    import opagent_inference.cascade as cascade

    real = cascade._scores
    seen = iter(range(100))

    def rotated(*a, **k):
        """Each image ranks the classes differently, as real photos do."""
        sc, n = real(*a, **k), next(seen)
        return {c: v + 1e-6 * ((i + n) % len(sc)) for i, (c, v) in enumerate(sc.items())}

    monkeypatch.setattr(cascade, "_scores", rotated)
    emb, vlm = FakeBackend(scores="low"), _Stage(vlm_p=0.9)
    res = run(Cascade(emb, vlm), items(8), tax())
    assert len(res) == 8
    assert 1 < vlm.peak <= vlm.describe().max_batch


def _many(n):
    return tax(
        classes=[ClassDef(f"c{i:02d}", f"Class {i}", f"about {i}") for i in range(n)] + [ClassDef("other", "Other")]
    )


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-012")
def test_inf_cas_012_up_to_the_limit_every_class_is_offered():
    emb, vlm = FakeBackend(scores="low"), FakeBackend(vlm_p=0.9)
    res = run(Cascade(emb, vlm), items(3), _many(16))
    assert all(len(r.variables["categories"]) == 17 for r in vlm.requests("classify"))
    assert all(r.stages["truncated"] is False for r in res)


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-013")
def test_inf_cas_013_past_the_limit_the_best_scoring_classes_are_offered():
    emb, vlm = FakeBackend(scores="low"), FakeBackend(vlm_p=0.9)
    res = run(Cascade(emb, vlm), items(3), _many(20))
    for r in vlm.requests("classify"):
        assert len(r.variables["categories"]) == 17 and r.variables["categories"][-1] == "other"
    for r in res:
        assert r.stages["truncated"] is True
        ranked = sorted(r.stages["emb"], key=lambda k: (-r.stages["emb"][k], k))
        assert r.stages["candidates"] == sorted(ranked[:16])


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-014")
def test_inf_cas_014_the_vlm_is_told_what_each_class_means():
    emb, vlm = FakeBackend(scores="low"), FakeBackend(vlm_p=0.9)
    run(Cascade(emb, vlm), items(1), _many(2))
    d = vlm.requests("classify")[0].variables["descriptions"]
    assert d["c01"] == "Class 1. about 1"


class _Scaled(FakeBackend):
    """An embedding model whose catalog entry carries its own zero-shot temperature."""

    def __init__(self, t, **kw):
        super().__init__(**kw)
        self.t = t

    def describe(self):
        import dataclasses

        return dataclasses.replace(super().describe(), zero_shot_temperature=self.t)


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-020")
def test_inf_cas_020_zero_shot_scores_use_the_embedding_model_s_temperature():
    """classifier-eval-2026-12 (ADR-0083): at T=0.05 SigLIP2's best probability had a median of 0.20, so the first
    stage accepted nothing and fast mode filed 119 of 120 photos under other. T belongs to the model, not the code."""
    from opagent_core.decide import temperature_softmax

    plain = run(Cascade(FakeBackend(scores="mixed"), None), items(6), tax())
    sharp = run(Cascade(_Scaled(0.02, scores="mixed"), None), items(6), tax())
    for a, b in zip(plain, sharp, strict=True):
        assert a.stages["temperature"] == 0.05 and b.stages["temperature"] == 0.02
        assert a.stages["sim"] == pytest.approx(b.stages["sim"])  # the similarities themselves did not move
        ids = list(b.stages["sim"])
        again = temperature_softmax([b.stages["sim"][i] for i in ids], 0.02)
        assert [b.stages["emb"][i] for i in ids] == pytest.approx(again)  # T can be re-applied without the image
        assert max(b.stages["emb"].values()) >= max(a.stages["emb"].values())


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-020")
def test_inf_cas_020_example_photos_keep_the_default_scale():
    """Prototype scores are image-to-image cosines: nothing was measured for them, so they stay on 0.05."""
    classes = [ClassDef(c.id, c.name, c.description) for c in CLASSES]
    classes[0].examples = [list(np.eye(16)[0])]
    emb = _Scaled(0.02, scores="mixed")
    [r] = run(Cascade(emb, None), items(1), tax(classes=classes))
    assert r.stages["temperature"] == 0.05


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-020")
def test_inf_cas_020_the_library_estimate_uses_the_same_temperature():
    its = items(40)
    emb = _Scaled(0.02, scores="mixed")
    cas = Cascade(emb, None)
    res = run(cas, its, tax())
    est = asyncio.run(cas.estimate([i.image for i in its], tax()))
    accepted = sum(1 for r in res if r.stages["route"] == "accept")
    assert est.routed_to_vlm == len(its) - accepted


class _WithHead(FakeBackend):
    """SigLIP2's catalog entry names the quick head; vectors are given per photo."""

    def __init__(self, vecs, name="siglip2-so400m-384", **kw):
        super().__init__(embedding_dim=1152, **kw)
        self.vecs, self.name = vecs, name

    def describe(self):
        import dataclasses

        return dataclasses.replace(super().describe(), quick_head=self.name)

    async def run_batch(self, req):
        out = await super().run_batch(req)
        for o in out:
            o.embedding = self.vecs[o.item_id]
        return out


BUILTIN = ("people", "landscape", "food", "pets", "documents", "travel", "events", "architecture", "plants")
BUILTIN = (*BUILTIN, "transport", "art", "other")


def _aimed(cid):
    """A vector the head is sure about: far along its own weights for that class."""
    from opagent_inference.quick_head import load_quick_head

    h = load_quick_head("siglip2-so400m-384")
    w = h.weight[h.classes.index(cid)] - h.weight.mean(0)
    return (w / np.linalg.norm(w)).tolist()


def _builtin(**kw):
    return Taxonomy(classes=[ClassDef(c, c) for c in BUILTIN], **kw)


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-023")
def test_inf_cas_023_without_a_vlm_the_quick_head_suggests():
    want = {"a0": "food", "a1": "pets", "a2": "other"}
    cas = Cascade(_WithHead({k: _aimed(v) for k, v in want.items()}), None)
    a, b, c = run(cas, items(3), _builtin())
    assert [(r.outcome.decision, r.outcome.category) for r in (a, b)] == [("needs_review", k) for k in ("food", "pets")]
    assert (c.outcome.decision, c.outcome.category) == ("other", None)
    assert a.stages["suggest_only"] is True and a.stages["head"].startswith("siglip2-so400m-384@")
    assert sum(a.stages["emb"].values()) == pytest.approx(1) and "food" in a.stages["sim"]  # the text scores are kept
    assert "other" not in a.stages["candidates"] and "other" not in c.stages["hints"]
    est = asyncio.run(cas.estimate([i.image for i in items(3)], _builtin()))
    assert (est.counts["food"], est.counts["pets"], est.counts["other"], est.routed_to_vlm) == (1, 1, 1, 3)


@pytest.mark.integration
@pytest.mark.tc("INF-CAS-024")
def test_inf_cas_024_the_quick_head_only_answers_what_it_was_trained_for():
    """Its classes are the 12 built-in ones: other lists, example photos, a VLM or another model take the old path."""
    vecs = {f"a{i}": _aimed("food") for i in range(2)}
    plain = [c for c in BUILTIN if c != "art"]
    with_examples = [ClassDef(c, c) for c in BUILTIN]
    with_examples[0].examples = [_aimed("people")]
    for cas, t in (
        (Cascade(_WithHead(vecs), None), Taxonomy(classes=[ClassDef(c, c) for c in plain])),
        (Cascade(_WithHead(vecs), None), Taxonomy(classes=with_examples)),
        (Cascade(_WithHead(vecs), FakeBackend(vlm_p=0.9)), _builtin()),
        (Cascade(_WithHead(vecs, name=None), None), _builtin()),
    ):
        for r in run(cas, items(2), t):
            assert "suggest_only" not in r.stages and "head" not in r.stages and "other" not in r.stages["emb"]


@pytest.mark.unit
@pytest.mark.tc("INF-CAS-025")
def test_inf_cas_025_the_shipped_head_is_the_one_that_was_measured(tmp_path):
    from pathlib import Path

    from opagent_inference import quick_head
    from opagent_inference.quick_head import load_quick_head, read_head

    h = load_quick_head("siglip2-so400m-384")
    assert h.classes == BUILTIN and h.weight.shape == (12, 1152)
    assert h.id == "siglip2-so400m-384@06b4aae7a220"  # docs/research/classifier-eval-openimages-2026-12.md
    credits = (Path(quick_head.__file__).parent / "_data/quick-head-attribution.csv").read_text(encoding="utf-8")
    assert len(credits.splitlines()) == 1141  # CC BY: every photo it was trained on is credited where it ships
    assert load_quick_head("no-such-model") is None and load_quick_head("../x") is None
    bad = tmp_path / "x.safetensors"
    for raw in (b"", b"\xff" * 8, b"\x80\x04pickle" * 10, (10**9).to_bytes(8, "little") + b"{}"):
        bad.write_bytes(raw)
        with pytest.raises(ValueError):
            read_head(bad)
