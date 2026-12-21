"""Transient, local image-only suggestions. Do not produce classification results or invoke the VLM."""

from __future__ import annotations

from typing import Any

import numpy as np
from opagent_core.config_hash import config_hash
from opagent_core.decide import Stage, route_embedding
from opagent_inference.cascade import Cascade, ClassDef, Taxonomy, _scores
from opagent_inference.types import ImageInput, LoadOptions


async def score_suggestions(
    embedder: Any, images: list[ImageInput], task_config: dict[str, Any]
) -> list[dict[str, Any]]:
    await embedder.load(LoadOptions())
    cascade = Cascade(embedder, None)
    vectors: dict[str, Any] = {}
    batch = max(1, embedder.describe().max_batch)
    for i in range(0, len(images), batch):
        items = images[i : i + batch]
        vectors.update(
            (image.item_id, vec) for image, vec in zip(items, await cascade.image_vectors(items), strict=True)
        )
    return await _rank(cascade, vectors, task_config)


async def score_vectors(embedder: Any, vectors: dict[str, Any], task_config: dict[str, Any]) -> list[dict[str, Any]]:
    """Identical scoring for smoke tests with real, already embedded photos."""
    await embedder.load(LoadOptions())
    return await _rank(Cascade(embedder, None), vectors, task_config)


def _valid(v: np.ndarray) -> bool:
    return v.ndim == 1 and bool(np.isfinite(v).all()) and bool(np.linalg.norm(v) > 0)


async def _rank(cascade: Cascade, vectors: dict[str, Any], tc: dict[str, Any]) -> list[dict[str, Any]]:
    tax = Taxonomy(
        [
            ClassDef(c["id"], c.get("name") or c["id"], c.get("description") or "")
            for c in tc.get("classes") or []
            if c["id"] != "other"
        ]
    )
    tax = cascade.calibrated(tax)  # the same scale as the organize cascade (INF-CAS-020)
    texts = await cascade._text_vectors(tax) if len(tax.classes) >= 2 else {}
    fp = f"quick-v1-{cascade.embedder.describe().model_fingerprint}-{config_hash(tc)}"
    rows = []
    for aid, value in vectors.items():
        vec = np.asarray(value, dtype=float)
        valid = texts and _valid(vec) and all(_valid(t) and t.shape == vec.shape for t in texts.values())
        scores = _scores(vec, tax, texts) if valid else {}
        route = route_embedding(Stage(scores), n_examples=0)
        rows.append(
            {
                "asset_id": aid,
                "category": route.category if route.route == "accept" else None,
                "uncertain": route.route != "accept",
                "candidates": list(route.hints[:2]),
                "score": float(route.p),
                "margin": float(route.margin),
                "fingerprint": fp,
            }
        )
    return rows
