"""Classifier evaluation on real hardware (docs/research/classifier-eval-2026-12.md).

Runs the repo's own adapters and prompt code against a small labelled image set kept OUTSIDE the repo, and stores
raw per-image outputs as JSON. Nothing here changes shipped defaults. `analyze.py` turns the outputs into tables.

    python run_eval.py embed   --work C:/t/clf-eval
    python run_eval.py vlm     --work C:/t/clf-eval --model qwen3-vl-8b --variant shipped
    python run_eval.py cascade --work C:/t/clf-eval --model qwen3-vl-8b     # the real Cascade class, end to end

Image preparation mirrors apps/worker agent._prepare: RGB, thumbnail to 1024 px, JPEG quality 90.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import hashlib
import io
import json
import os
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

import numpy as np
from opagent_adapters.llamacpp import LlamaCppServerAdapter
from opagent_adapters.ort_embed import OrtEmbedAdapter
from opagent_api.organize import preset
from opagent_inference.cascade import Cascade, ClassDef, Item, Taxonomy
from opagent_inference.fused import CategoryMap, category_probability, fused_schema
from opagent_inference.prompts import render_fused_prompt
from opagent_inference.types import BatchRequest, ImageInput, LoadOptions
from opagent_worker.backends import _providers, device_args, siglip_tokenizer
from PIL import Image

LOCAL = Path(os.environ["LOCALAPPDATA"])
APP_MODELS = LOCAL / "OpenPhotoAgent" / "models" / "hf"
BUNDLED_LLAMA = LOCAL / "Programs" / "OpenPhotoAgent" / "llama" / "llama-server.exe"
SEED = 0  # the adapter's default request seed; temperature 0.2 is the adapter default too


def _snap(repo: str) -> Path:
    return next((APP_MODELS / f"models--{repo.replace('/', '--')}" / "snapshots").iterdir())


def models(work: Path) -> dict[str, dict[str, Any]]:
    q3 = _snap("Qwen/Qwen3-VL-8B-Instruct-GGUF")
    m = work / "models"
    return {
        "qwen3-vl-8b": {"weights": q3 / "Qwen3VL-8B-Instruct-Q4_K_M.gguf", "mmproj": q3 / "mmproj-Qwen3VL-8B-Instruct-F16.gguf"},
        "qwen35-9b": {"weights": m / "qwen35-9b/Qwen3.5-9B-Q4_K_M.gguf", "mmproj": m / "qwen35-9b/mmproj-F16.gguf"},
        "qwen35-4b": {"weights": m / "qwen35-4b/Qwen3.5-4B-Q4_K_M.gguf", "mmproj": m / "qwen35-4b/mmproj-F16.gguf"},
        "gemma4-12b": {"weights": m / "gemma4-12b/gemma-4-12b-it-qat-q4_0.gguf", "mmproj": m / "gemma4-12b/mmproj-gemma-4-12b-it-qat-q4_0.gguf"},
        "gemma4-e4b": {"weights": m / "gemma4-e4b/gemma-4-E4B_q4_0-it.gguf", "mmproj": m / "gemma4-e4b/gemma-4-E4B-it-mmproj.gguf"},
        "minicpm-v46": {"weights": m / "minicpm-v46/MiniCPM-V-4_6-Q4_K_M.gguf", "mmproj": m / "minicpm-v46/mmproj-model-f16.gguf"},
    }


# ---------- taxonomy exactly as the API hands it to the worker (organize.py: English name + description) ----------
def taxonomy() -> tuple[Taxonomy, list[dict[str, Any]]]:
    cats = preset("by-content-12").categories
    classes = [ClassDef(c["key"], c.get("en", c["key"]), (c.get("description") or {}).get("en", "")) for c in cats]
    return Taxonomy(classes=classes), cats


# ---------- SigLIP2 text variants (all fixed before any result was seen) ----------
CURATED: dict[str, list[str]] = {
    "people": ["a portrait photo of a person", "a selfie", "a group photo of people", "a photo of a child", "a photo of people posing for the camera"],
    "landscape": ["a landscape photo of mountains", "a photo of the sea and the coast", "a photo of the sky at sunset", "a photo of fields and countryside scenery", "a photo of a lake and forest"],
    "food": ["a photo of a meal on a plate", "a photo of a drink in a cup", "a photo of a dessert", "a photo of food ingredients", "a photo of a dish at a restaurant"],
    "pets": ["a photo of a cat", "a photo of a dog", "a photo of a bird", "a photo of a wild animal", "a photo of a pet with its owner"],
    "documents": ["a photo of a receipt", "a scanned document with text", "a screenshot of a computer or phone screen", "a photo of a whiteboard with writing", "a photo of a printed page or handwritten note"],
    "travel": ["a photo of tourists at a famous landmark", "a photo of a tourist attraction", "a vacation photo at a sightseeing spot", "a photo of a famous monument", "a travel photo of people visiting a temple"],
    "events": ["a photo of a wedding", "a photo of a birthday party", "a photo of a concert", "a photo of a ceremony", "a photo of a festival or parade"],
    "architecture": ["a photo of a building", "a photo of a city street", "a photo of the interior of a room", "a photo of a house facade", "a photo of a skyscraper"],
    "plants": ["a close-up photo of a flower", "a photo of a tree", "a photo of a potted plant", "a photo of green leaves", "a photo of plants in a garden"],
    "transport": ["a photo of a car", "a photo of a motorcycle", "a photo of a train", "a photo of an airplane", "a photo of a boat"],
    "art": ["a photo of a painting", "a photo of a sculpture", "a photo of an art exhibition", "a photo of handmade crafts", "a photo of a drawing or mural"],
    "other": ["a photo of an everyday object", "a photo of a tool", "a photo of a piece of furniture", "a close-up photo of a texture", "a photo of an electronic device"],
}


def text_variants(cats: list[dict[str, Any]]) -> dict[str, dict[str, list[str]]]:
    """variant -> class -> list of texts (one text: that vector; several: mean of unit vectors, re-normalised)."""
    out: dict[str, dict[str, list[str]]] = {k: {} for k in (
        "shipped", "shipped_lower", "registry_template", "photo_of_desc", "r151_B", "zh", "bilingual", "curated", "curated_zh")}
    for c in cats:
        k = c["key"]
        en, zh = c.get("en", k), c.get("zh-TW", k)
        den, dzh = (c.get("description") or {}).get("en", ""), (c.get("description") or {}).get("zh-TW", "")
        shipped = f"{en}. {den}".strip()
        out["shipped"][k] = [shipped]
        out["shipped_lower"][k] = [shipped.lower()]
        out["registry_template"][k] = [f"This is a photo of {en.lower()}."]  # registry embedding.text_template
        out["photo_of_desc"][k] = [f"a photo of {den.lower()}"]
        out["r151_B"][k] = [shipped, f"a photo of {en}", f"a photo of {den}", f"an image mainly showing {en}"]
        out["zh"][k] = [f"{zh}。{dzh}"]
        out["bilingual"][k] = [shipped, f"{zh}。{dzh}"]
        out["curated"][k] = CURATED[k]
        out["curated_zh"][k] = [*CURATED[k], f"{zh}。{dzh}"]
    return out


# ---------- VLM prompt variants ----------
DEFS: dict[str, str] = {
    "people": "People are the main subject: portraits, selfies, group shots, children. NOT this: an animal is the focus even though a person holds it -> pets; a ceremony, party or concert -> events; tourists posing at a famous landmark -> travel.",
    "landscape": "Natural scenery with no dominant man-made subject: mountains, sea, sky, fields, forests. NOT this: a close view of one flower or plant -> plants; a skyline or building -> architecture.",
    "food": "Prepared meals, drinks, desserts, or raw ingredients shown as food. NOT this: kitchen tools, empty tableware or packaging without food -> other.",
    "pets": "Animals of any kind (pets, wildlife, birds, insects) are the main subject, even if a person is also in the frame.",
    "documents": "Content meant to be read: receipts, invoices, letters, forms, book pages, whiteboards, slides, and screenshots of software or phones. NOT this: a painting or poster shown as artwork -> art.",
    "travel": "Sightseeing: famous landmarks and tourist attractions, or people visiting them. NOT this: an ordinary building or street with no tourist context -> architecture; pure nature -> landscape.",
    "events": "Organised occasions: birthdays, weddings, parties, concerts, ceremonies, parades, festivals, sports events.",
    "architecture": "Buildings, facades, streets, bridges and interior rooms as the subject. NOT this: a famous tourist landmark with visitors -> travel.",
    "plants": "Flowers, trees, leaves, houseplants or gardens in close view. NOT this: wide natural scenery -> landscape.",
    "transport": "Vehicles as the subject: cars, motorcycles, bicycles, buses, trains, planes, boats; stations and airports dominated by vehicles.",
    "art": "Artworks: paintings, drawings, sculptures, murals, crafts, museum or gallery exhibits.",
}
DEFS_OTHER = "other: everyday objects, tools, furniture, electronics, textures, or anything that fits none of the above."
VARIANTS = ("shipped", "defs", "top2", "classify_only")


class EvalAdapter(LlamaCppServerAdapter):
    """The shipped adapter; only the request body changes for the non-shipped variants. Logs go to a file."""

    log_path: Path | None = None

    async def load(self, opts: LoadOptions, reporter: Any = None) -> None:  # same as the parent, but keeps the log
        import httpx

        log = open(self.log_path, "wb") if self.log_path else subprocess.DEVNULL  # noqa: SIM115
        self.proc = subprocess.Popen(self.args(), stdout=log, stderr=subprocess.STDOUT)
        t0 = time.monotonic()
        async with httpx.AsyncClient(timeout=2.0) as c:
            while True:
                if self.proc.poll() is not None:
                    raise RuntimeError(f"llama-server exited with {self.proc.returncode}; see {self.log_path}")
                try:
                    if (await c.get(self.base_url + "/health")).status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                if time.monotonic() - t0 > self.load_timeout_s:
                    self.close()
                    raise RuntimeError("llama-server did not become ready")
                await asyncio.sleep(0.2)
        self.loaded = True
        self.load_seconds = time.monotonic() - t0

    def variant_body(self, variant: str, req: BatchRequest, item: ImageInput, cats: CategoryMap) -> dict[str, Any]:
        body = self._payload(req, item, cats, retry=False)  # shipped body: system prompt, image, sampling, logprobs
        if variant == "defs":
            p = render_fused_prompt(cats, self.caption, descriptions=DEFS)
            body["messages"][1]["content"][1]["text"] = p.user.replace("只輸出 JSON。", DEFS_OTHER + "\n只輸出 JSON。")
        elif variant == "top2":
            schema = fused_schema(cats)
            schema["properties"]["second_category"] = {"type": "string", "enum": list(cats.keys)}
            schema["required"] = [*schema["required"], "second_category"]
            body["response_format"]["json_schema"]["schema"] = schema
            body["messages"][1]["content"][1]["text"] = body["messages"][1]["content"][1]["text"].replace(
                "只輸出 JSON。", "second_category：第二可能的類別，必須與 category 不同。\n只輸出 JSON。")
        elif variant == "classify_only":
            choices = "、".join(cats.keys)
            desc = req.variables["descriptions"]
            text = (f"category 只能從下列類別選一個；都不符合或無法判斷時選 other：{choices}\n類別說明：\n"
                    + "\n".join(f"{k}: {desc[k]}" for k in cats.keys if k in desc)
                    + "\nconfidence：你對 category 的把握，只能是 high、medium 或 low。\n只輸出 JSON。")
            body["messages"][1]["content"][1]["text"] = text
            body["response_format"]["json_schema"]["schema"] = {
                "type": "object",
                "properties": {"category": {"type": "string", "enum": list(cats.keys)},
                               "confidence": {"type": "string", "enum": ["high", "medium", "low"]}},
                "required": ["category", "confidence"], "additionalProperties": False}
            body["max_tokens"] = 48
        return body


# ---------- shared helpers ----------
def load_items(work: Path, manifest: Path) -> list[tuple[dict[str, str], ImageInput]]:
    out = []
    with manifest.open(encoding="utf-8") as f:
        for row in csv.DictReader(f):
            raw = (work / "images" / row["file"]).read_bytes()
            pic = Image.open(io.BytesIO(raw)).convert("RGB")
            pic.thumbnail((1024, 1024))
            buf = io.BytesIO()
            pic.save(buf, "JPEG", quality=90)
            out.append((row, ImageInput(item_id=row["file"], content_hash=hashlib.sha256(raw).hexdigest(), data=buf.getvalue())))
    return out


class VramProbe:
    """Whole-GPU memory.used from nvidia-smi (WDDM gives no per-process number); other apps share this GPU."""

    def __init__(self) -> None:
        self.baseline = self.read()
        self.peak = self.baseline
        self._stop = threading.Event()
        self._t = threading.Thread(target=self._loop, daemon=True)
        self._t.start()

    @staticmethod
    def read() -> int:
        r = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True, check=False)
        return int(r.stdout.strip().splitlines()[0])

    def _loop(self) -> None:
        while not self._stop.wait(0.5):
            self.peak = max(self.peak, self.read())

    def done(self) -> dict[str, int]:
        self._stop.set()
        self._t.join()
        return {"baseline_mib": self.baseline, "peak_mib": self.peak, "delta_mib": self.peak - self.baseline}


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        while b := f.read(1 << 22):
            h.update(b)
    return h.hexdigest()


def embedder() -> OrtEmbedAdapter:
    snap = _snap("onnx-community/siglip2-so400m-patch14-384-ONNX")
    from opagent_registry.loader import load_registry  # as load_local does since 2026-12-22 (ADR-0083)

    t = (load_registry().models["siglip2-so400m-384"].spec.embedding or {}).get("zero_shot_temperature")
    return OrtEmbedAdapter(str(snap / "onnx/vision_model_fp16.onnx"), str(snap / "onnx/text_model_fp16.onnx"), 1152,
                           providers=_providers(), tokenizer=siglip_tokenizer(snap / "tokenizer.json"), max_batch=32,
                           zero_shot_temperature=t)


def make_vlm(work: Path, key: str, server: Path, parallel: int, log: Path, extra: list[str]) -> EvalAdapter:
    m = models(work)[key]
    a = EvalAdapter([str(server)], str(m["weights"]), str(m["mmproj"]), parallel=parallel, ctx_per_slot=4096,
                    has_gpu=True, extra_args=[*device_args(server, os.environ), *extra], load_timeout_s=600)
    a.log_path = log
    return a


# ---------- commands ----------
async def cmd_embed(a: argparse.Namespace) -> None:
    work = Path(a.work)
    items = load_items(work, Path(a.manifest))
    tax, cats = taxonomy()
    variants = text_variants(cats)
    emb = embedder()
    probe = VramProbe()
    t0 = time.monotonic()
    await emb.load(LoadOptions())
    load_s = time.monotonic() - t0
    await emb.run_batch(BatchRequest(task_type="embed", items=[items[0][1]]))  # warm-up, not timed
    vecs, lat = {}, {}
    for row, img in items:
        t = time.perf_counter()
        o = await emb.run_batch(BatchRequest(task_type="embed", items=[img]))
        lat[row["file"]] = (time.perf_counter() - t) * 1000
        vecs[row["file"]] = o[0].embedding
    texts = sorted({t for v in variants.values() for ts in v.values() for t in ts})
    tv = await emb.embed_texts(texts)
    vram = probe.done()
    out = work / "out"
    out.mkdir(exist_ok=True)
    (out / "embed.json").write_text(json.dumps({
        "providers": emb.providers, "onnxruntime": __import__("onnxruntime").__version__, "load_s": load_s, "vram": vram,
        "latency_ms": lat, "image_vecs": vecs, "text_vecs": {t: [float(x) for x in v] for t, v in zip(texts, tv, strict=True)},
        "variants": variants, "temperature": tax.temperature}), encoding="utf-8")
    print("embed done", len(items), "median ms", float(np.median(list(lat.values()))), vram)


async def cmd_embed_text(a: argparse.Namespace) -> None:
    """Text side only, with the tokenizer as the app has it now (added 2026-12-22 after the lowercase fix): the image
    vectors, latencies and variants of the earlier ``embed.json`` are reused and that file is left as it was."""
    out = Path(a.work) / "out"
    before = json.loads((out / "embed.json").read_text(encoding="utf-8"))
    emb = embedder()
    await emb.load(LoadOptions())
    texts = sorted(before["text_vecs"])
    tv = await emb.embed_texts(texts)
    after = {t: [float(x) for x in v] for t, v in zip(texts, tv, strict=True)}
    cos = lambda x, y: float(np.dot(x, y) / (np.linalg.norm(x) * np.linalg.norm(y)))  # noqa: E731
    same_as_lower = {t: cos(after[t], before["text_vecs"][t.lower()]) for t in texts if t.lower() in before["text_vecs"]}
    moved = {t: cos(after[t], before["text_vecs"][t]) for t in texts if t != t.lower()}
    tag = a.tag or "after"
    (out / f"embed-{tag}.json").write_text(json.dumps({
        **{k: before[k] for k in ("providers", "onnxruntime", "latency_ms", "image_vecs", "variants", "temperature")},
        "text_vecs": after, "reused_images_from": "embed.json",
        "check": {"min_cos_vs_old_vector_of_lowercased_text": min(same_as_lower.values()),
                  "n_compared": len(same_as_lower), "mixed_case_texts": len(moved),
                  "median_cos_mixed_case_new_vs_old": float(np.median(list(moved.values())))}}), encoding="utf-8")
    print("embed-text done", len(texts), "min cos vs old lower-cased vector", min(same_as_lower.values()),
          "| mixed-case texts", len(moved), "median cos new vs old", float(np.median(list(moved.values()))))


async def cmd_vlm(a: argparse.Namespace) -> None:
    work = Path(a.work)
    items = load_items(work, Path(a.manifest))
    tax, _ = taxonomy()
    out = work / "out"
    out.mkdir(exist_ok=True)
    server = Path(a.server) if a.server else BUNDLED_LLAMA
    name = f"vlm-{a.model}-{a.variant}{a.tag}"
    probe = VramProbe()
    vlm = make_vlm(work, a.model, server, a.parallel, out / f"{name}.server.log", a.extra or [])
    real = [c.id for c in tax.classes if c.id != "other"]
    variables = {"categories": [*real, "other"], "hints": [],
                 "descriptions": {c.id: c.prompt for c in tax.classes if c.id in real}}  # what Cascade.run sends
    cats = CategoryMap(keys=[*real, "other"])
    rows: dict[str, Any] = {}
    try:
        await vlm.load(LoadOptions())
        import httpx

        async def one(img: ImageInput) -> dict[str, Any]:
            req = BatchRequest(task_type="classify", items=[img], variables=variables, generation_params={"seed": SEED})
            t = time.perf_counter()
            if a.variant == "shipped":
                try:
                    o = (await vlm.run_batch(req))[0]
                    r = {"category": o.category, "p": o.confidence, "confidence_source": o.raw.get("confidence_source"),
                         "retried": o.raw.get("retried"), "flags": o.raw.get("flags"), "content": o.raw.get("content")}
                except Exception as e:  # noqa: BLE001
                    r = {"category": None, "p": None, "error": f"{type(e).__name__}: {e}"[:300]}
            else:
                async with httpx.AsyncClient(timeout=120) as client:
                    try:
                        raw, lp = await vlm._post(client, vlm.variant_body(a.variant, req, img, cats))
                        obj = json.loads(raw)
                        cat = obj.get("category") if obj.get("category") in cats.keys else None
                        p = category_probability(lp, cat or "", cats.keys)
                        r = {"category": cat, "p": p, "second": obj.get("second_category"),
                             "self_report": obj.get("confidence"), "content": raw}
                    except Exception as e:  # noqa: BLE001
                        r = {"category": None, "p": None, "error": f"{type(e).__name__}: {e}"[:300]}
            r["latency_ms"] = (time.perf_counter() - t) * 1000
            return r

        await one(items[0][1])  # warm-up, not recorded
        for i, (row, img) in enumerate(items):
            rows[row["file"]] = await one(img)
            if i % 20 == 0:
                print(name, i, rows[row["file"]]["category"], round(rows[row["file"]]["latency_ms"]), flush=True)
    finally:
        vram = probe.done()
        cmdline = vlm.args()
        vlm.close()
    m = models(work)[a.model]
    ver = subprocess.run([str(server), "--version"], capture_output=True, text=True, check=False)
    (out / f"{name}.json").write_text(json.dumps({
        "model": a.model, "variant": a.variant, "server": str(server), "server_version": (ver.stdout + ver.stderr).strip(),
        "cmdline": cmdline, "load_s": getattr(vlm, "load_seconds", None), "vram": vram, "seed": SEED, "temperature": 0.2,
        "files": {k: {"path": str(p), "bytes": p.stat().st_size, "sha256": sha256(p)} for k, p in m.items()},
        "rows": rows}, ensure_ascii=False), encoding="utf-8")
    lat = [r["latency_ms"] for r in rows.values()]
    print(name, "done; errors", sum(1 for r in rows.values() if r.get("error")), "median ms", float(np.median(lat)), vram)


async def cmd_cascade(a: argparse.Namespace) -> None:
    """The shipped Cascade class end to end (default Policy, concurrent mode), no rules input (no EXIF in this set)."""
    work = Path(a.work)
    items = load_items(work, Path(a.manifest))
    tax, _ = taxonomy()
    out = work / "out"
    server = Path(a.server) if a.server else BUNDLED_LLAMA
    probe = VramProbe()
    emb = embedder()
    name = f"cascade-{'fast' if a.no_vlm else a.model}{'-' + a.tag if a.tag else ''}"  # untagged = the first run
    vlm = None if a.no_vlm else make_vlm(work, a.model, server, a.parallel, out / f"{name}.server.log", a.extra or [])
    rows = {}
    try:
        cas = Cascade(emb, vlm, mode=a.mode)
        t0 = time.monotonic()
        res = await cas.run([Item(img, {}) for _, img in items], tax)
        total = time.monotonic() - t0
        for (row, _), r in zip(items, res, strict=True):
            rows[row["file"]] = {"decision": r.outcome.decision, "category": r.outcome.category, "confidence": r.outcome.confidence,
                                 "source": r.outcome.source, "reason": r.outcome.reason, "stages": r.stages, "error": r.error}
    finally:
        vram = probe.done()
        if vlm is not None:
            vlm.close()
    (out / f"{name}.json").write_text(json.dumps(
        {"model": None if a.no_vlm else a.model, "mode": a.mode, "total_s": total, "n": len(items), "vram": vram, "events": cas.events, "rows": rows},
        ensure_ascii=False), encoding="utf-8")
    print("cascade done", total, vram, cas.events)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["embed", "embed-text", "vlm", "cascade"])
    ap.add_argument("--work", default="C:/t/clf-eval")
    ap.add_argument("--manifest", default=str(Path(__file__).with_name("manifest.csv")))
    ap.add_argument("--model", default="qwen3-vl-8b")
    ap.add_argument("--variant", default="shipped", choices=VARIANTS)
    ap.add_argument("--server", default="")
    ap.add_argument("--parallel", type=int, default=1)
    ap.add_argument("--tag", default="")
    ap.add_argument("--mode", default="concurrent", choices=["concurrent", "sequential"], help="cascade: sequential unloads SigLIP2 before the VLM loads (the app's VRAM_SEQUENTIAL mode)")
    ap.add_argument("--no-vlm", action="store_true", help="cascade: embedding stage only (fast mode); writes cascade-fast[-tag].json")
    ap.add_argument("--extra", action="append", default=[], help="extra llama-server arg, repeatable: --extra=--reasoning --extra=off")
    a = ap.parse_args()
    asyncio.run({"embed": cmd_embed, "embed-text": cmd_embed_text, "vlm": cmd_vlm, "cascade": cmd_cascade}[a.cmd](a))


if __name__ == "__main__":
    main()
