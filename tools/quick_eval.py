"""Compare three text encodings on fixed, synthetic samples. Uses only local pinned CPU weights."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import io
import json
import re
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
from opagent_inference.cascade import Cascade, ClassDef, Taxonomy, _scores
from opagent_inference.types import ImageInput, LoadOptions
from PIL import Image

from tools import demo_smoke, make_demo

ATLAS = Path(__file__).resolve().parents[1] / "fixtures/eval/quick-scenes-16.png"
SHA = "6282c4e1a8cd86c5863babd4958916a65745e2e5314faf061cfd484976e23a15"
DEMO = [
    "transport",
    "plants",
    "landscape",
    "transport",
    "food",
    "landscape",
    "pets",
    "travel",
    "plants",
    "transport",
    "food",
    "landscape",
]
UNSEEN = [
    "transport",
    "food",
    "landscape",
    "pets",
    "travel",
    "documents",
    "architecture",
    "plants",
    "transport",
    "food",
    "events",
    "art",
    "people",
    "landscape",
    "other",
    "other",
]
Outcome = tuple[str, list[str], str | None]


def _input(name: str, image: Image.Image) -> ImageInput:
    with image.convert("RGB") as rgb, io.BytesIO() as buf:
        rgb.thumbnail((512, 512))
        rgb.save(buf, "JPEG", quality=90)
        data = buf.getvalue()
    return ImageInput(name, hashlib.sha256(data).hexdigest(), data)


def samples() -> dict[str, list[tuple[ImageInput, str]]]:
    """Mirror the Worker's RGB preprocessing. The two examples outside the taxonomy stay separate."""
    demo = []
    for i, (pixels, label) in enumerate(zip(make_demo._tiles(), DEMO, strict=True)):
        with Image.open(io.BytesIO(make_demo._jpeg(pixels, datetime(2025, 4, 12, tzinfo=UTC)))) as image:
            demo.append((_input(f"demo-{i + 1:02}", image), label))
    if ATLAS.is_symlink() or ATLAS.stat().st_size > 4_000_000:
        raise ValueError("Invalid fixture")
    raw = ATLAS.read_bytes()
    if hashlib.sha256(raw).hexdigest() != SHA:
        raise ValueError("Unexpected fixture digest")
    unseen = []
    with Image.open(io.BytesIO(raw), formats=["PNG"]) as sheet:
        x, y = ([round(n * dim / 4) for n in range(5)] for dim in sheet.size)
        for i, label in enumerate(UNSEEN):
            row, col = divmod(i, 4)
            with sheet.crop((x[col], y[row], x[col + 1], y[row + 1])) as crop:
                unseen.append((_input(f"scene-{i + 1:02}", crop), label))
    return {"demo": demo, "heldout": unseen[:14], "other": unseen[14:]}


def prompts(c: ClassDef) -> tuple[list[str], list[str]]:
    basic = [c.prompt, f"a photo of {c.name}", f"a photo of {c.description}", f"an image mainly showing {c.name}"]
    parts = re.split(r",|:|\band\b|\bor\b", c.description, flags=re.IGNORECASE)
    return basic, [f"a photo of {p.strip()}" for p in parts if p.strip()]


def centroid(rows: Any) -> np.ndarray:
    values = np.asarray(rows, dtype=float)
    if values.ndim != 2 or not len(values) or not np.isfinite(values).all():
        raise ValueError("Invalid text vectors")
    norms = np.linalg.norm(values, axis=1, keepdims=True)
    if np.any(norms == 0):
        raise ValueError("Missing embedding")
    centre = (values / norms).mean(axis=0)
    if not np.linalg.norm(centre):
        raise ValueError("Degenerate centroid")
    return centre / np.linalg.norm(centre)


def metrics(rows: list[Outcome]) -> dict[str, int]:
    return {
        "n": len(rows),
        "first": sum(hints[:1] == [label] for label, hints, _ in rows),
        "top2": sum(label in hints[:2] for label, hints, _ in rows),
        "selected": sum(pick is not None for _, _, pick in rows),
        "wrong": sum(pick is not None and pick != label for label, _, pick in rows),
    }


async def evaluate(model: Any) -> dict[str, Any]:
    from opagent_api.organize import task_config_for
    from opagent_core.decide import Stage, route_embedding
    from opagent_worker.quick_suggest import score_vectors

    task = task_config_for("by-content-12")
    assert task
    tax = Taxonomy([ClassDef(c["id"], c["name"], c["description"]) for c in task["classes"] if c["id"] != "other"])
    groups = samples()
    images = [img for group in groups.values() for img, _ in group]
    await model.load(LoadOptions())
    cascade = Cascade(model, None)
    batch = model.describe().max_batch
    images_by_id = {}
    for i in range(0, len(images), batch):
        chunk = images[i : i + batch]
        vecs = await cascade.image_vectors(chunk)
        images_by_id.update({im.item_id: vec for im, vec in zip(chunk, vecs, strict=True)})
    reference = {r["asset_id"]: r for r in await score_vectors(model, images_by_id, task)}
    versions: dict[str, dict[str, np.ndarray]] = {"A": await cascade._text_vectors(tax), "B": {}, "C": {}}
    words = list(dict.fromkeys(s for c in tax.classes for group in prompts(c) for s in group))
    # Reuse the cascade's cache and batching semantics. Each prompt is the complete name here.
    await cascade._text_vectors(Taxonomy([ClassDef(str(i), word) for i, word in enumerate(words)]))
    for c in tax.classes:
        basic, parts = prompts(c)
        mean = centroid([cascade.text_cache[key] for key in basic])
        detail = centroid([cascade.text_cache[key] for key in parts])
        versions["B"][c.id] = mean
        versions["C"][c.id] = centroid([mean, detail])

    results: dict[str, Any] = {}
    for version, vectors in versions.items():
        results[version] = {}
        for group, entries in groups.items():
            rows: list[Outcome] = []
            for im, label in entries:
                scores = _scores(images_by_id[im.item_id], tax, vectors)
                route = route_embedding(Stage(scores), n_examples=0)
                selected = route.category if route.route == "accept" else None
                hints = list(route.hints[:2])
                if version == "A":
                    actual = reference[im.item_id]
                    assert hints == actual["candidates"] and selected == actual["category"]
                rows.append((label, hints, selected))
            results[version][group] = {"metrics": metrics(rows), "rows": rows}
    return {"model": model.describe().model_fingerprint, "versions": results}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, required=True)
    args = parser.parse_args()
    if not __debug__ or str(args.model_dir).startswith(("//", "\\\\")) or not args.model_dir.is_dir():
        parser.error("Use a local model directory and enable Python assertions")
    models = args.model_dir.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="opa-eval-") as tmp:
        demo_smoke.isolate(Path(tmp))
        report = asyncio.run(evaluate(demo_smoke.cpu_model(models)))
        print("QUICK-EVAL", json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
