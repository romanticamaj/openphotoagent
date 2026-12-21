"""Reproducible offline measurements without network access or model downloads."""

import hashlib
import io

import numpy as np
import pytest
from opagent_inference.cascade import ClassDef
from PIL import Image


@pytest.mark.tc("DEMO-013")
def test_eval_images_are_frozen_distinct_and_memory_only(tmp_path, monkeypatch):
    from tools import quick_eval as ev

    originals = [ev.ATLAS, ev.make_demo.ATLAS]
    hashes = [hashlib.sha256(path.read_bytes()).hexdigest() for path in originals]
    items = ev.samples()
    assert list(items) == ["demo", "heldout", "other"]
    assert [len(s) for s in items.values()] == [12, 14, 2]
    inputs = [sample for group in items.values() for sample, _ in group]
    assert len({image.content_hash for image in inputs}) == 28
    for image in inputs:
        with Image.open(io.BytesIO(image.data)) as decoded:
            assert decoded.mode == "RGB" and decoded.format == "JPEG" and len(decoded.getexif()) == 0
    assert [hashlib.sha256(path.read_bytes()).hexdigest() for path in originals] == hashes
    bad = tmp_path / "untrusted.png"
    bad.write_bytes(ev.ATLAS.read_bytes() + b"extra")
    monkeypatch.setattr(ev, "ATLAS", bad)
    with pytest.raises(ValueError, match="fixture"):
        ev.samples()


@pytest.mark.tc("DEMO-014")
def test_variants_only_use_existing_labels_and_do_not_favour_long_vectors():
    from tools import quick_eval as ev

    label = ClassDef("synthetic", "Nature", "Plants: flowers, trees and leaves or roots")
    short, parts = ev.prompts(label)
    assert short == [
        label.prompt,
        "a photo of Nature",
        "a photo of " + label.description,
        "an image mainly showing Nature",
    ]
    assert parts == [f"a photo of {s}" for s in ("Plants", "flowers", "trees", "leaves", "roots")]
    assert np.allclose(ev.centroid([[200.0, 0], [0, 1.0]]), [2**-0.5, 2**-0.5])
    for bad in ([[0.0, 0]], [[np.nan, 0]], [[1, 0], [-1, 0]], []):
        with pytest.raises(ValueError):
            ev.centroid(bad)


@pytest.mark.tc("DEMO-015")
def test_uncertain_and_unseen_are_counted_separately():
    from tools import quick_eval as ev

    rows = [
        ("art", ["art", "travel"], None),
        ("travel", ["plants", "travel"], "plants"),
        ("art", ["plants", "travel"], None),
        ("other", ["plants", "art"], "plants"),
    ]
    assert ev.metrics(rows) == {"n": 4, "first": 1, "top2": 2, "selected": 2, "wrong": 2}
    assert list(ev.metrics([("other", ["art", "travel"], None)]).values()) == [1, 0, 0, 0, 0]
