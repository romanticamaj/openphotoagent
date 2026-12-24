import asyncio
from importlib.util import find_spec
from types import SimpleNamespace

import pytest

CONFIG = {"classes": [{"id": c, "name": c} for c in ("food", "pets", "other")]}


class Embedder:
    def describe(self):
        return SimpleNamespace(model_fingerprint="fake-v1", max_batch=1)

    async def load(self, _opts):
        pass

    def embed_texts(self, texts):
        assert texts == ["food", "pets"]
        return [[1, 0], [0, 1]]

    async def run_batch(self, req):
        assert req.task_type == "embed" and len(req.items) == 1
        return [SimpleNamespace(item_id=req.items[0].item_id, embedding=[0, 1])]


@pytest.mark.tc("QUICK-003")
def test_quick_images_use_only_embedding_batches():
    assert find_spec("opagent_worker.quick_suggest"), "No independent classification preview"
    from opagent_worker.quick_suggest import score_suggestions

    images = [SimpleNamespace(item_id=str(i), content_hash=str(i)) for i in range(3)]
    rows = asyncio.run(score_suggestions(Embedder(), images, CONFIG))
    assert [row["asset_id"] for row in rows] == ["0", "1", "2"]
    assert all(row["category"] == "pets" and not row["uncertain"] for row in rows)
    assert all(row["fingerprint"].startswith("quick-v1-") for row in rows)


@pytest.mark.tc("QUICK-005")
def test_unusable_and_tied_scores_do_not_choose_a_category():
    assert find_spec("opagent_worker.quick_suggest"), "Uncertainty must be explicit"
    from opagent_worker.quick_suggest import score_vectors

    vectors = {"tie": [1, 1], "near": [1, 0.97], "bad": [float("nan"), 1], "zero": [0, 0]}
    rows = asyncio.run(score_vectors(Embedder(), vectors, CONFIG))
    assert all(row["uncertain"] and row["category"] is None for row in rows)
    assert rows[0]["candidates"] == ["food", "pets"]
    assert all(not row["candidates"] and row["score"] == 0 for row in rows[2:])
    assert not asyncio.run(score_vectors(Embedder(), {"x": [0, 1]}, {"classes": []}))[0]["candidates"]
