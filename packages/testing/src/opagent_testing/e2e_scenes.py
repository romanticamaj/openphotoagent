"""Synthetic scenes for the Playwright library. Never load these in an application.

The generated JPEGs are abstract placeholders. Only the fixture model assigns them scenes.
Image and text vectors live in one 16-dimensional semantic space, independently of requests.
"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any

from opagent_inference.fake import FakeBackend
from opagent_inference.types import BackendInfo, BatchRequest, ItemOutput

# A scene is an object, an activity and a setting. Some captions use synonyms and only broad tags.
# The rest carry direct object/action evidence. No caption repeats a search prompt.
_SCENES = (
    ("a photo of a feline dozing on a couch", ["pets"]),
    ("a photo of a hound sprinting along the shore", ["pets"]),
    ("a photo of a cat sitting in a garden", ["animal.cat", "garden"]),
    ("a photo of a dog sitting on a sofa", ["animal.dog", "sofa"]),
    ("a photo of a rabbit sleeping in a garden", ["activity.sleeping", "rabbit"]),
    ("a photo of a rabbit running in snow", ["activity.running", "snow"]),
    ("a photo of a bird flying above a beach", ["scene.beach", "bird"]),
    ("a photo of a bird sitting on a mountain", ["scene.mountain", "bird"]),
    ("a photo of a rabbit sitting in the city", ["scene.city", "rabbit"]),
    ("a photo of a dog sitting in snow", ["animal.dog", "snow"]),
)

# Keep the original eight fixture axes. The other eight distinguish scene details.
_EXTRA = {
    "sleeping": ["sleeping", "dozing", "睡覺"],
    "running": ["running", "sprinting", "跑步"],
    "sitting": ["sitting", "坐著"],
    "flying": ["flying", "飛行"],
    "sofa": ["couch", "sofa", "沙發"],
    "garden": ["garden", "花園"],
    "bird": ["bird", "鳥"],
    "rabbit": ["rabbit", "兔子"],
}


class SceneBackend(FakeBackend):
    def __init__(self, scenes: dict[str, tuple[str, list[str]]], **options: Any):
        super().__init__(vectors="semantic", **options)
        self.scenes = scenes
        self._groups = {
            **(self._groups or {}),
            **{k: {"axis": i, "keywords": words} for i, (k, words) in enumerate(_EXTRA.items(), start=8)},
        }
        for key, alias in (("cat", "feline"), ("dog", "hound"), ("beach", "shore")):
            g = self._groups[key]
            self._groups[key] = {**g, "keywords": [*g["keywords"], alias]}

    def describe(self) -> BackendInfo:
        info = super().describe()
        return replace(info, model_fingerprint="e2e-scenes@" + info.model_fingerprint)

    async def run_batch(self, req: BatchRequest) -> list[ItemOutput]:
        items = []
        for item in req.items:
            if scene := self.scenes.get(item.content_hash):
                caption, tags = scene
                item = replace(item, labels={"caption": caption, "tags": tags, "groups": self._text_groups(caption)})
            items.append(item)
        return await super().run_batch(replace(req, items=items))


def models(photos: Path, registry: Path, vlm_p: float) -> tuple[SceneBackend, SceneBackend]:
    from opagent_worker.scanner import content_hash

    files = sorted((photos / "no-exif").glob("*.jpg"))
    scenes = {content_hash(path): scene for path, scene in zip(files, _SCENES, strict=True)}
    # A partial pair of the three axes scores about 2/3. A complete combination scores 1.
    # The uncalibrated default fake accepts every vector. Calibrate this double in its private
    # registry only, without changing the production catalog, an installed model or the search API.
    (registry / "models" / "e2e-scenes.yaml").write_text(
        """schema_version: 1
id: e2e-scenes
display_name: Synthetic test scenes
family: fake
kind: embedding
capabilities: [embed]
license: {spdx: NOASSERTION}
embedding: {dim: 16, normalize: true, min_cosine: 0.9, min_cosine_alone: 0.95}
variants: [{id: fixture, runtime: onnx, files: []}]
""",
        encoding="utf8",
    )
    return SceneBackend(scenes, vlm_p=vlm_p), SceneBackend(scenes, scores="mixed")
