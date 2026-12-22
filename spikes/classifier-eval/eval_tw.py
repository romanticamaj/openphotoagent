"""Taiwan evaluation set: stage-1 scores, routing analysis, a VLM subset, and a linear-head experiment.

    python eval_tw.py embed     # SigLIP2 image vectors + text vectors (shipped texts and the five-sentence variant)
    python eval_tw.py vlm       # shipped Qwen3-VL-8B path on a stratified random subset (resumable)
    python eval_tw.py analyze   # tables -> <work>/out/analysis_tw.json, tables_tw.md
    python eval_tw.py head      # experiment: logistic regression on frozen image vectors (not a product path)

Reuses run_eval.py for the taxonomy, the label texts, the embedder, image preparation and the VLM launch.
Nothing here changes shipped defaults. Outputs stay outside the repo; `results/tables_tw.md` is copied by hand.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import hashlib
import io
import json
import math
import random
import subprocess
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import numpy as np

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
LABELS = ["people", "landscape", "food", "pets", "documents", "travel", "events", "architecture", "plants", "transport", "art", "other"]
REAL = LABELS[:-1]
T0 = 0.02  # shipped zero-shot temperature for SigLIP2 so400m (ADR-0083)
SEED = 20261222
N_SPLITS = 200
VLM_PER_CLASS = 36


CANDIDATES = {"five_other_gap036": "five sentences + other, cosine gap>=0.036 (from the 120-image set)",
              "five_gap029": "five sentences, cosine gap>=0.029 (from the 120-image set)",
              "shipped_p80": "shipped texts, p1>=0.80", "shipped_gap05": "shipped texts, cosine gap>=0.05"}


def manifest() -> list[dict[str, str]]:
    with (HERE / "manifest_tw.csv").open(encoding="utf-8") as f:
        return list(csv.DictReader(f))


def prepare(path: Path) -> tuple[bytes, str]:
    """Same as apps/worker agent._prepare and run_eval.load_items: RGB, long side 1024, JPEG quality 90."""
    from PIL import Image

    raw = path.read_bytes()
    pic = Image.open(io.BytesIO(raw)).convert("RGB")
    pic.thumbnail((1024, 1024))
    buf = io.BytesIO()
    pic.save(buf, "JPEG", quality=90)
    return buf.getvalue(), hashlib.sha256(raw).hexdigest()


# ---------------------------------------------------------------- embed
async def cmd_embed(a: argparse.Namespace) -> None:
    from opagent_inference.types import BatchRequest, ImageInput, LoadOptions
    from run_eval import VramProbe, embedder, taxonomy, text_variants

    work = Path(a.work)
    out = work / "out"
    out.mkdir(exist_ok=True)
    rows = manifest()
    tax, cats = taxonomy()
    variants = {k: v for k, v in text_variants(cats).items() if k in ("shipped", "curated")}
    emb = embedder()
    probe = VramProbe()
    await emb.load(LoadOptions())
    items = []
    for r in rows:
        data, h = prepare(work / "images" / r["file"])
        items.append(ImageInput(item_id=r["file"], content_hash=h, data=data))
    await emb.run_batch(BatchRequest(task_type="embed", items=[items[0]]))  # warm-up
    lat = []
    for it in items[:200]:  # one at a time, to time a single image
        t = time.perf_counter()
        await emb.run_batch(BatchRequest(task_type="embed", items=[it]))
        lat.append((time.perf_counter() - t) * 1000)
    vecs = []
    t0 = time.monotonic()
    for i in range(0, len(items), 16):
        o = await emb.run_batch(BatchRequest(task_type="embed", items=items[i:i + 16]))
        vecs += [x.embedding for x in o]
        if i % 320 == 0:
            print("embedded", i, flush=True)
    batch_s = time.monotonic() - t0
    texts = sorted({t for v in variants.values() for ts in v.values() for t in ts})
    tv = await emb.embed_texts(texts)
    np.savez(out / "embed_tw.npz", files=np.array([r["file"] for r in rows]), vecs=np.asarray(vecs, dtype=np.float32))
    (out / "embed_tw_text.json").write_text(json.dumps({
        "providers": emb.providers, "temperature_registry": getattr(emb, "zero_shot_temperature", None), "taxonomy_temperature": tax.temperature,
        "single_latency_ms": {"median": float(np.median(lat)), "p90": float(np.percentile(lat, 90)), "n": len(lat)},
        "batch16_ms_per_image": batch_s * 1000 / len(items), "vram": probe.done(),
        "variants": variants, "text_vecs": {t: [float(x) for x in v] for t, v in zip(texts, tv, strict=True)}}), encoding="utf-8")
    print("embed done", len(items), "single median ms", float(np.median(lat)), "batch ms/img", batch_s * 1000 / len(items))


# ---------------------------------------------------------------- vlm subset
def vlm_subset(rows: list[dict[str, str]]) -> list[dict[str, str]]:
    by: dict[str, list[dict[str, str]]] = defaultdict(list)
    for r in rows:
        by[r["label"]].append(r)
    out = []
    for lab in LABELS:
        rs = sorted(by.get(lab, []), key=lambda r: r["file"])
        random.Random(f"{SEED}:vlm:{lab}").shuffle(rs)
        out += rs[:VLM_PER_CLASS]
    return out


async def cmd_vlm(a: argparse.Namespace) -> None:
    from opagent_inference.types import BatchRequest, ImageInput, LoadOptions
    from run_eval import BUNDLED_LLAMA, SEED as REQ_SEED, VramProbe, make_vlm, models, sha256, taxonomy

    work = Path(a.work)
    out = work / "out"
    sub = vlm_subset(manifest())
    tax, _ = taxonomy()
    dst = out / "vlm_tw.json"
    if a.accepted:
        # second pass, kept apart from the random subset: every photo a candidate stage-1 rule would accept, so that
        # "does the VLM give the same category?" can be answered without any label
        d = Data(work)
        fams = rule_families(d)
        m = np.zeros(d.n, dtype=bool)
        for k in CANDIDATES.values():
            m |= fams[k](np.array([], dtype=int))[0]
        have = set(json.loads(dst.read_text(encoding="utf-8"))["rows"])
        sub = [r for i, r in enumerate(d.rows) if m[i] and r["file"] not in have]
        dst = out / "vlm_tw_accepted.json"
    done: dict[str, Any] = json.loads(dst.read_text(encoding="utf-8"))["rows"] if dst.exists() else {}
    probe = VramProbe()
    vlm = make_vlm(Path(a.models_work), "qwen3-vl-8b", BUNDLED_LLAMA, 1, out / "vlm_tw.server.log", [])
    real = [c.id for c in tax.classes if c.id != "other"]
    variables = {"categories": [*real, "other"], "hints": [],
                 "descriptions": {c.id: c.prompt for c in tax.classes if c.id in real}}  # what Cascade.run sends
    try:
        await vlm.load(LoadOptions())

        async def one(img: ImageInput) -> dict[str, Any]:
            req = BatchRequest(task_type="classify", items=[img], variables=variables, generation_params={"seed": REQ_SEED})
            t = time.perf_counter()
            try:
                o = (await vlm.run_batch(req))[0]
                r = {"category": o.category, "p": o.confidence, "confidence_source": o.raw.get("confidence_source"),
                     "retried": o.raw.get("retried"), "content": o.raw.get("content")}
            except Exception as e:  # noqa: BLE001
                r = {"category": None, "p": None, "error": f"{type(e).__name__}: {e}"[:300]}
            r["latency_ms"] = (time.perf_counter() - t) * 1000
            return r

        first = True
        for i, row in enumerate(sub):
            if row["file"] in done and not done[row["file"]].get("error"):
                continue
            data, h = prepare(work / "images" / row["file"])
            img = ImageInput(item_id=row["file"], content_hash=h, data=data)
            if first:
                await one(img)  # warm-up, not recorded
                first = False
            done[row["file"]] = await one(img)
            if i % 25 == 0:
                print(i, len(sub), row["label"], done[row["file"]]["category"], round(done[row["file"]]["latency_ms"]), flush=True)
                dst.write_text(json.dumps({"rows": done}, ensure_ascii=False), encoding="utf-8")
    finally:
        vram = probe.done()
        cmdline = vlm.args()
        vlm.close()
    m = models(Path(a.models_work))["qwen3-vl-8b"]
    ver = subprocess.run([str(BUNDLED_LLAMA), "--version"], capture_output=True, text=True, check=False)
    dst.write_text(json.dumps({
        "model": "qwen3-vl-8b", "variant": "shipped", "server_version": (ver.stdout + ver.stderr).strip(),
        "cmdline": [str(c) for c in cmdline], "load_s": getattr(vlm, "load_seconds", None), "vram": vram,
        "files": {k: {"name": p.name, "bytes": p.stat().st_size, "sha256": sha256(p)} for k, p in m.items()},
        "rows": done}, ensure_ascii=False), encoding="utf-8")
    lat = [r["latency_ms"] for r in done.values()]
    print("vlm done", len(done), "errors", sum(1 for r in done.values() if r.get("error")), "median ms", float(np.median(lat)), vram)


# ---------------------------------------------------------------- analysis helpers
def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (float("nan"), float("nan"))
    ph = k / n
    d = 1 + z * z / n
    c = ph + z * z / (2 * n)
    h = z * math.sqrt(ph * (1 - ph) / n + z * z / (4 * n * n))
    return (max(0.0, (c - h) / d), min(1.0, (c + h) / d))


class Data:
    def __init__(self, work: Path) -> None:
        out = work / "out"
        z = np.load(out / "embed_tw.npz")
        self.rows = manifest()
        files = [str(f) for f in z["files"]]
        assert files == [r["file"] for r in self.rows], "manifest and embeddings out of step: rerun embed"
        v = z["vecs"].astype(np.float64)
        self.X = v / np.linalg.norm(v, axis=1, keepdims=True)
        self.meta = json.loads((out / "embed_tw_text.json").read_text(encoding="utf-8"))
        self.y = np.array([LABELS.index(r["label"]) for r in self.rows])
        self.suspect = np.array([bool(r["suspect"]) for r in self.rows])
        self.direct = np.array([r["direct"] == "1" for r in self.rows])  # own categories name the label's subject
        self.uploader = np.array([r["group"] for r in self.rows])  # uploader, or the author for import-bot uploads
        self.author = np.array([r["author"] or r["uploader"] for r in self.rows])
        self.raw_uploader = np.array([r["uploader"] for r in self.rows])
        self.n = len(self.rows)
        txt = {k: np.asarray(x, dtype=np.float64) for k, x in self.meta["text_vecs"].items()}
        unit = lambda x: x / np.linalg.norm(x)  # noqa: E731
        V = self.meta["variants"]

        def cv(variant: str, classes: list[str]) -> np.ndarray:
            return np.stack([unit(np.mean([unit(txt[t]) for t in V[variant][c]], axis=0)) for c in classes])

        # prompt set -> (class list, cosine matrix n x k)
        self.sets = {
            "shipped": (REAL, self.X @ cv("shipped", REAL).T),
            "curated5": (REAL, self.X @ cv("curated", REAL).T),
            "curated5+other": (LABELS, self.X @ cv("curated", LABELS).T),
        }
        self.feat = {p: self._feat(cl, S) for p, (cl, S) in self.sets.items()}

    @staticmethod
    def _feat(classes: list[str], S: np.ndarray, T: float = T0) -> dict[str, np.ndarray]:
        z = S / T
        z = z - z.max(axis=1, keepdims=True)
        P = np.exp(z)
        P /= P.sum(axis=1, keepdims=True)
        order = np.argsort(-S, axis=1, kind="stable")
        i1, i2 = order[:, 0], order[:, 1]
        r = np.arange(len(S))
        top = np.array([LABELS.index(classes[i]) for i in i1])
        return {"top": top, "p1": P[r, i1], "pm": P[r, i1] - P[r, i2], "s1": S[r, i1], "gap": S[r, i1] - S[r, i2], "P": P}


def group_split(d: Data, seed: int, mask: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Halves stratified by label and grouped by uploader: no uploader appears in both halves. Uploaders are visited in
    a seeded random order (largest first within the shuffle is NOT used, to keep splits varied) and each goes to the
    half that is currently behind for that uploader's labels."""
    rng = random.Random(seed)
    idx_by_up: dict[str, list[int]] = defaultdict(list)
    for i in np.flatnonzero(mask):
        idx_by_up[d.uploader[i]].append(int(i))
    ups = sorted(idx_by_up)
    rng.shuffle(ups)
    cnt = np.zeros((2, len(LABELS)))
    side: dict[str, int] = {}
    for u in ups:
        lab = Counter(int(d.y[i]) for i in idx_by_up[u])
        diff = sum(n * (cnt[0, c] - cnt[1, c]) for c, n in lab.items())
        s = 1 if diff > 0 else 0 if diff < 0 else rng.randrange(2)
        side[u] = s
        for c, n in lab.items():
            cnt[s, c] += n
    cal = np.array([i for u in ups if side[u] == 0 for i in idx_by_up[u]])
    held = np.array([i for u in ups if side[u] == 1 for i in idx_by_up[u]])
    return cal, held


def thr_for_rate(score: np.ndarray, wrong: np.ndarray, target: float, min_acc: int = 30) -> float:
    """Most permissive threshold t (accept when score >= t) whose wrong share among accepted is <= target on these
    samples, with at least `min_acc` accepted; inf when there is none."""
    o = np.argsort(-score, kind="stable")
    s, w = score[o], wrong[o].astype(float)
    cum = np.cumsum(w)
    n = np.arange(1, len(s) + 1)
    ok = (cum / n <= target) & (n >= min_acc)
    ok &= np.append(s[1:] < s[:-1], True)  # only cut between distinct scores
    k = np.flatnonzero(ok)
    return float(s[k[-1]]) if len(k) else float("inf")


def rule_families(d: Data) -> dict[str, Any]:
    """name -> fit(cal_idx) -> (accept mask over all images, predicted label index, description)."""
    F = d.feat
    fam: dict[str, Any] = {}

    def fixed(p: str, cond: Any, desc: str) -> Any:
        m = cond(F[p]) & (F[p]["top"] != LABELS.index("other"))
        return lambda cal: (m, F[p]["top"], desc)

    fam["shipped rule (p1>=0.90, margin>=0.15)"] = fixed("shipped", lambda f: (f["p1"] >= 0.90) & (f["pm"] >= 0.15), "fixed")
    for t in (0.80, 0.95, 0.99):
        fam[f"shipped texts, p1>={t:.2f}"] = fixed("shipped", lambda f, t=t: f["p1"] >= t, "fixed")
    for t in (0.5, 0.8, 0.95):
        fam[f"shipped texts, margin>={t:.2f}"] = fixed("shipped", lambda f, t=t: f["pm"] >= t, "fixed")
    for t in (0.03, 0.05, 0.07):
        fam[f"shipped texts, cosine gap>={t:.2f}"] = fixed("shipped", lambda f, t=t: f["gap"] >= t, "fixed")
    fam["five sentences, cosine gap>=0.029 (from the 120-image set)"] = fixed("curated5", lambda f: f["gap"] >= 0.029, "fixed")
    fam["five sentences + other, cosine gap>=0.036 (from the 120-image set)"] = fixed("curated5+other", lambda f: f["gap"] >= 0.036, "fixed")
    for t in (0.05, 0.07):
        fam[f"five sentences + other, cosine gap>={t:.2f}"] = fixed("curated5+other", lambda f, t=t: f["gap"] >= t, "fixed")

    def calibrated(p: str, key: str, target: float) -> Any:
        def fit(cal: np.ndarray) -> Any:
            f = F[p]
            not_other = f["top"] != LABELS.index("other")
            c = cal[not_other[cal]]
            th = thr_for_rate(f[key][c], f["top"][c] != d.y[c], target)
            return ((f[key] >= th) & not_other, f["top"], f"{key}>={th:.4f}")
        return fit

    names = {"p1": "p1", "pm": "margin", "gap": "cosine gap"}
    for p, pn in (("shipped", "shipped texts"), ("curated5", "five sentences"), ("curated5+other", "five sentences + other")):
        for key in ("p1", "pm", "gap"):
            for target in (0.01, 0.02):
                fam[f"{pn}, {names[key]} chosen on calibration (<= {target:.0%} wrong there)"] = calibrated(p, key, target)

    def percls(p: str, target: float) -> Any:
        def fit(cal: np.ndarray) -> Any:
            f = F[p]
            th = np.full(len(LABELS), np.inf)
            for c in range(len(REAL)):
                ci = cal[f["top"][cal] == c]
                if len(ci):
                    th[c] = thr_for_rate(f["gap"][ci], d.y[ci] != c, target, min_acc=15)
            return (f["gap"] >= th[f["top"]], f["top"], "per-class gap")
        return fit

    fam["five sentences + other, per-class cosine gap chosen on calibration (<= 1% wrong there)"] = percls("curated5+other", 0.01)
    fam["shipped texts, per-class cosine gap chosen on calibration (<= 1% wrong there)"] = percls("shipped", 0.01)
    return fam


def lenient_wrong(pred: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Sensitivity only: travel <-> architecture is not counted as an error (the two trees overlap on Commons)."""
    t, ar = LABELS.index("travel"), LABELS.index("architecture")
    both = np.isin(pred, (t, ar)) & np.isin(y, (t, ar))
    return (pred != y) & ~both


def run_rules(d: Data, mask: np.ndarray, lenient: bool = False) -> dict[str, Any]:
    fams = rule_families(d)
    splits = [group_split(d, 1000 + s, mask) for s in range(N_SPLITS)]
    out: dict[str, Any] = {}
    n_all = int(mask.sum())
    for name, fit in fams.items():
        per = []
        for cal, held in splits:
            acc, pred, desc = fit(cal)
            a = held[acc[held]]
            w = int((lenient_wrong(pred[a], d.y[a]) if lenient else pred[a] != d.y[a]).sum())
            per.append((len(a), len(held), w, desc))
        na = np.array([p[0] for p in per])
        nh = np.array([p[1] for p in per])
        w = np.array([p[2] for p in per])
        rate = np.where(na > 0, w / np.maximum(na, 1), 0.0)
        ub = np.array([wilson(int(k), int(n))[1] if n else 1.0 for k, n in zip(w, na, strict=True)])
        a0, h0, w0, d0 = per[0]
        lo0, hi0 = wilson(w0, a0)
        r: dict[str, Any] = {
            "first_split": {"params": d0, "held": h0, "accepted": a0, "share": a0 / h0, "wrong": w0, "wrong_rate": (w0 / a0 if a0 else None), "wilson95": [lo0, hi0]},
            "share_median": float(np.median(na / nh)), "share_p5": float(np.percentile(na / nh, 5)), "share_p95": float(np.percentile(na / nh, 95)),
            "wrong_rate_median": float(np.median(rate)), "wrong_rate_p95": float(np.percentile(rate, 95)), "pooled_wrong_rate": float(w.sum() / max(1, na.sum())),
            "frac_splits_rate_le_2pct": float(np.mean((rate <= 0.02) & (na > 0))), "frac_splits_upper_le_5pct": float(np.mean(ub <= 0.05)),
            "frac_splits_both": float(np.mean((rate <= 0.02) & (ub <= 0.05) & (na > 0))),
        }
        if "chosen on calibration" not in name:  # no parameter came from this set: the whole set is a clean test
            acc, pred, _ = fit(np.array([], dtype=int))
            a = np.flatnonzero(acc & mask)
            wr = lenient_wrong(pred[a], d.y[a]) if lenient else pred[a] != d.y[a]
            k = int(wr.sum())
            lo, hi = wilson(k, len(a))
            # uploader-cluster bootstrap of the wrong share among accepted (photos of one uploader are not independent)
            ups = sorted(set(d.uploader[a]))
            by = {u: (int((d.uploader[a] == u).sum()), int(wr[d.uploader[a] == u].sum())) for u in ups}
            rng = np.random.default_rng(7)
            nn = np.array([by[u][0] for u in ups])
            ww = np.array([by[u][1] for u in ups])
            bs = []
            for _ in range(2000):
                pick = rng.integers(0, len(ups), len(ups)) if ups else np.array([], dtype=int)
                bs.append(ww[pick].sum() / max(1, nn[pick].sum()))
            r["whole_set"] = {"n": n_all, "accepted": len(a), "share": len(a) / n_all, "wrong": k, "wrong_rate": (k / len(a) if len(a) else None),
                              "wilson95": [lo, hi], "cluster_boot95": [float(np.percentile(bs, 2.5)), float(np.percentile(bs, 97.5))] if ups else None,
                              "wrong_by_true_label": dict(Counter(LABELS[int(t)] for t in d.y[a][wr]).most_common()),
                              "wrong_pairs": dict(Counter(f"{LABELS[int(t)]}->{LABELS[int(p)]}" for t, p in zip(d.y[a][wr], pred[a][wr], strict=True)).most_common(12))}
        out[name] = r
    return out


def stage1_character(d: Data, mask: np.ndarray) -> dict[str, Any]:
    from sklearn.metrics import roc_auc_score

    out: dict[str, Any] = {}
    y = d.y[mask]
    real = y != LABELS.index("other")
    for p, f in d.feat.items():
        top = f["top"][mask]
        ok = top == y
        o: dict[str, Any] = {
            "top1_all": float(ok.mean()), "top1_real11": float(ok[real].mean()), "n": int(mask.sum()),
            "auroc": {k: float(roc_auc_score(ok, f[k][mask])) for k in ("p1", "pm", "gap", "s1")},
            "p1_correct_p10_50_90": [float(x) for x in np.percentile(f["p1"][mask][ok], [10, 50, 90])],
            "p1_wrong_p10_50_90": [float(x) for x in np.percentile(f["p1"][mask][~ok], [10, 50, 90])],
            "gap_correct_p10_50_90": [float(x) for x in np.percentile(f["gap"][mask][ok], [10, 50, 90])],
            "gap_wrong_p10_50_90": [float(x) for x in np.percentile(f["gap"][mask][~ok], [10, 50, 90])],
            "per_class": {}, "confusion": {}}
        for c, lab in enumerate(LABELS):
            n = int((y == c).sum())
            pr = int((top == c).sum())
            o["per_class"][lab] = {"n": n, "recall": (float(ok[y == c].mean()) if n else None), "predicted": pr,
                                   "precision": (float((y[top == c] == c).mean()) if pr else None)}
            o["confusion"][lab] = dict(Counter(LABELS[int(t)] for t in top[y == c]).most_common(4))
        out[p] = o
    return out


def cascade_subset(d: Data, work: Path) -> dict[str, Any] | None:
    from opagent_core.decide import Policy, Stage, VlmResult, decide

    p = work / "out" / "vlm_tw.json"
    if not p.exists():
        return None
    vj = json.loads(p.read_text(encoding="utf-8"))
    vr = {k: v for k, v in vj["rows"].items() if not v.get("error")}
    idx = np.array([i for i, r in enumerate(d.rows) if r["file"] in vr])
    pol = Policy()
    lat = np.array([vr[d.rows[i]["file"]]["latency_ms"] for i in idx])
    sig_ms = d.meta["single_latency_ms"]["median"]
    f = d.feat["shipped"]
    other = LABELS.index("other")

    def final(i: int, accepted_by_stage1: bool, prompt: str = "shipped") -> tuple[str, int]:
        ff = d.feat[prompt]
        if accepted_by_stage1:
            return "accepted", int(ff["top"][i])
        sc = dict(zip(REAL, (float(x) for x in f["P"][i]), strict=True))  # the VLM path keeps the shipped scores
        r = vr[d.rows[i]["file"]]
        o = decide(emb=Stage(sc), vlm=VlmResult(r.get("category") or "other", float(r["p"]) if r.get("p") is not None else 0.0), policy=pol)
        lab = LABELS.index(o.category) if o.decision in ("accepted", "needs_review") and o.category else other
        return o.decision, lab

    def summarise(acc_mask: np.ndarray, prompt: str, sub: np.ndarray) -> dict[str, Any]:
        dec = [final(int(i), bool(acc_mask[i]), prompt) for i in sub]
        lab = np.array([x[1] for x in dec])
        auto = np.array([x[0] == "accepted" for x in dec])
        y = d.y[sub]
        ok = lab == y
        s1 = acc_mask[sub]
        n = len(sub)
        lo, hi = wilson(int(ok.sum()), n)
        wl, wh = wilson(int((auto & ~ok).sum()), int(auto.sum()))
        share_vlm = float((~s1).mean())
        # label-free: among stage-1 accepts, how often does the VLM name a different category for the same photo?
        vc = np.array([LABELS.index(vr[d.rows[int(i)]["file"]].get("category") or "other") for i in sub])
        s1pred = d.feat[prompt]["top"][sub]
        dis = int((s1 & (vc != s1pred)).sum())
        dl, dh = wilson(dis, int(s1.sum()))
        # same, leaving out photos where both models agree and only the tree label differs
        return {"n": n, "accuracy": float(ok.mean()), "accuracy_wilson95": [lo, hi],
                "stage1_vs_vlm_disagree": dis, "stage1_vs_vlm_disagree_wilson95": [dl, dh],
                "stage1_wrong_and_vlm_agrees_with_stage1": int((s1 & ~ok & (vc == s1pred)).sum()),
                "accuracy_lenient_travel_arch": float((~lenient_wrong(lab, y)).mean()),
                "stage1_accepted": int(s1.sum()), "stage1_wrong": int((s1 & ~ok).sum()), "share_to_vlm": share_vlm,
                "auto_accepted": int(auto.sum()), "auto_accepted_wrong": int((auto & ~ok).sum()), "auto_wrong_wilson95": [wl, wh],
                "needs_review": int(sum(x[0] == "needs_review" for x in dec)), "other": int(sum(x[0] == "other" for x in dec)),
                "s_per_1000": (sig_ms + share_vlm * float(lat.mean())) * 1000 / 1000,
                "per_class_accuracy": {LABELS[c]: [int(ok[y == c].sum()), int((y == c).sum())] for c in range(len(LABELS))}}

    fams = rule_families(d)
    pick = {
        "shipped rule": ("shipped rule (p1>=0.90, margin>=0.15)", "shipped"),
        "send everything to the VLM": (None, "shipped"),
        "five sentences, gap>=0.029": ("five sentences, cosine gap>=0.029 (from the 120-image set)", "curated5"),
        "five sentences + other, gap>=0.036": ("five sentences + other, cosine gap>=0.036 (from the 120-image set)", "curated5+other"),
        "five sentences + other, gap>=0.05": ("five sentences + other, cosine gap>=0.05", "curated5+other"),
        "five sentences + other, gap>=0.07": ("five sentences + other, cosine gap>=0.07", "curated5+other"),
        "shipped texts, p1>=0.99": ("shipped texts, p1>=0.99", "shipped"),
    }
    res: dict[str, Any] = {"vlm_latency_ms": {"median": float(np.median(lat)), "mean": float(lat.mean()), "p90": float(np.percentile(lat, 90))},
                           "siglip_single_ms": sig_ms, "errors": len(vj["rows"]) - len(vr), "vram": vj.get("vram"), "load_s": vj.get("load_s"),
                           "rules": {}, "rules_no_suspects": {}}
    for k, (fam, prompt) in pick.items():
        acc = fams[fam](np.array([], dtype=int))[0] if fam else np.zeros(d.n, dtype=bool)
        res["rules"][k] = summarise(acc, prompt, idx)
        res["rules_no_suspects"][k] = summarise(acc, prompt, idx[~d.suspect[idx]])
        res.setdefault("rules_direct_no_suspects", {})[k] = summarise(acc, prompt, idx[~d.suspect[idx] & d.direct[idx]])
    # VLM alone against the tree label, and where it disagrees (a hint at label noise, not a relabel)
    vcat = np.array([LABELS.index(vr[d.rows[i]["file"]].get("category") or "other") for i in idx])
    y = d.y[idx]
    res["vlm_alone"] = {"accuracy": float((vcat == y).mean()), "wilson95": list(wilson(int((vcat == y).sum()), len(idx))),
                        "siglip_top1_same_images": float((f["top"][idx] == y).mean()),
                        "confusion": {LABELS[c]: dict(Counter(LABELS[int(t)] for t in vcat[y == c]).most_common(4)) for c in range(len(LABELS))},
                        "vlm_and_siglip_agree_against_label": int(((vcat == f["top"][idx]) & (vcat != y)).sum())}
    return res


def agreement(d: Data, work: Path) -> dict[str, Any] | None:
    """Label-free check of a stage-1 rule: on the photos it accepts, does the shipped VLM name the same category?
    Where the two agree, skipping the VLM cannot change the category; where they differ, nothing here says who is right."""
    vr: dict[str, Any] = {}
    for name in ("vlm_tw.json", "vlm_tw_accepted.json"):
        p = work / "out" / name
        if p.exists():
            vr.update({k: v for k, v in json.loads(p.read_text(encoding="utf-8"))["rows"].items() if not v.get("error")})
    if not (work / "out" / "vlm_tw_accepted.json").exists():
        return None
    has = np.array([r["file"] in vr for r in d.rows])
    vc = np.array([LABELS.index(vr[r["file"]].get("category") or "other") if r["file"] in vr else -1 for r in d.rows])
    vp = np.array([float(vr[r["file"]].get("p") or 0.0) if r["file"] in vr else 0.0 for r in d.rows])
    out: dict[str, Any] = {"rows": {}}
    other = LABELS.index("other")

    def row(mask: np.ndarray, pred: np.ndarray) -> dict[str, Any]:
        a = np.flatnonzero(mask & has)
        dis = vc[a] != pred[a]
        lab_dis = pred[a] != d.y[a]
        lo, hi = wilson(int(dis.sum()), len(a))
        return {"accepted": int(mask.sum()), "share": float(mask.mean()), "with_vlm_answer": len(a), "vlm_differs": int(dis.sum()), "vlm_differs_wilson95": [lo, hi],
                "vlm_says_other": int((vc[a] == other).sum()), "tree_label_differs": int(lab_dis.sum()),
                "tree_label_differs_but_vlm_agrees_with_stage1": int((lab_dis & ~dis).sum()),
                "all_three_agree": int((~lab_dis & ~dis).sum()), "vlm_confident_and_differs": int((dis & (vp[a] >= 0.8)).sum()),
                "pairs_stage1_to_vlm": dict(Counter(f"{LABELS[int(p)]}->{LABELS[int(v)]}" for p, v in zip(pred[a][dis], vc[a][dis], strict=True)).most_common(8))}

    for prompt, key, grid in (("curated5+other", "gap", (0.036, 0.04, 0.045, 0.05, 0.055, 0.06, 0.07)), ("curated5", "gap", (0.029, 0.04, 0.05, 0.06)),
                              ("shipped", "gap", (0.05, 0.06, 0.07)), ("shipped", "p1", (0.80, 0.85, 0.90))):
        f = d.feat[prompt]
        for t in grid:
            m = (f[key] >= t) & (f["top"] != other)
            out["rows"][f"{prompt} {key}>={t}"] = row(m, f["top"])
            out["rows"][f"{prompt} {key}>={t} | direct, not suspect"] = row(m & d.direct & ~d.suspect, f["top"])
    return out


def cmd_analyze(a: argparse.Namespace) -> None:
    work = Path(a.work)
    d = Data(work)
    allm = np.ones(d.n, dtype=bool)
    clean = ~d.suspect
    direct = clean & d.direct
    res: dict[str, Any] = {
        "n": d.n, "n_suspect": int(d.suspect.sum()), "uploaders": len(set(d.uploader)),
        "counts": {lab: {"n": int((d.y == c).sum()), "suspect": int(((d.y == c) & d.suspect).sum()), "direct_no_suspect": int(((d.y == c) & direct).sum()),
                         "uploaders": len(set(d.uploader[d.y == c]))} for c, lab in enumerate(LABELS)},
        "licence": dict(Counter(r["licence_class"] for r in d.rows)), "licence_detail": dict(Counter(r["licence"] for r in d.rows).most_common()),
        "source": dict(Counter(r["source"] for r in d.rows)),
        "suspect_reasons": dict(Counter(x for r in d.rows for x in r["suspect"].split(";") if x).most_common()),
        "embed_meta": {k: d.meta[k] for k in ("providers", "temperature_registry", "single_latency_ms", "batch16_ms_per_image", "vram")},
        "stage1": {"all": stage1_character(d, allm), "no_suspects": stage1_character(d, clean), "direct_no_suspects": stage1_character(d, direct)},
        "rules": {"all": run_rules(d, allm), "no_suspects": run_rules(d, clean), "direct_no_suspects": run_rules(d, direct),
                  "all_lenient_travel_architecture": run_rules(d, allm, lenient=True)},
        "cascade_subset": cascade_subset(d, work), "agreement": agreement(d, work),
    }
    # What a person should look at first: every photo a candidate stage-1 rule would accept (so the wrong-accept
    # share of that rule can be measured with real labels), flagged when the tree label disagrees. Not a relabel.
    fams = rule_families(d)
    cand = CANDIDATES
    acc = {k: fams[v](np.array([], dtype=int)) for k, v in cand.items()}
    with (HERE / "needs_human_check_tw.csv").open("w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["file", "page_url", "tree_label", "suspect", "direct", "accepted_by", "stage1_answer_shipped_texts", "stage1_answer_five_sentences_other",
                    "five_other_gap", "tree_label_differs", "human_label"])
        for i, r in enumerate(d.rows):
            by = [k for k, (m, _, _) in acc.items() if m[i]]
            if not by and not r["suspect"]:
                continue
            a1, a2 = LABELS[int(d.feat["shipped"]["top"][i])], LABELS[int(d.feat["curated5+other"]["top"][i])]
            differs = any(LABELS[int(acc[k][1][i])] != r["label"] for k in by)
            w.writerow([r["file"], r["page_url"], r["label"], r["suspect"], r["direct"], ";".join(by), a1, a2,
                        f"{d.feat['curated5+other']['gap'][i]:.4f}", int(differs), ""])
    top = np.argsort(-d.feat["shipped"]["p1"])[:60]
    res["most_confident_shipped"] = [{"file": d.rows[int(i)]["file"], "p1": float(d.feat["shipped"]["p1"][i]), "label": d.rows[int(i)]["label"],
                                      "stage1": LABELS[int(d.feat["shipped"]["top"][i])], "title": d.rows[int(i)]["title"][:80],
                                      "own_categories": d.rows[int(i)]["own_categories"][:160], "suspect": d.rows[int(i)]["suspect"]} for i in top]
    c0, h0 = group_split(d, 1000, allm)
    res["first_split_sizes"] = {"cal": len(c0), "held": len(h0), "per_label_cal": dict(Counter(LABELS[int(x)] for x in d.y[c0])),
                                "per_label_held": dict(Counter(LABELS[int(x)] for x in d.y[h0]))}
    (work / "out" / "analysis_tw.json").write_text(json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8")
    write_tables(res, work / "out" / "tables_tw.md")


def pct(x: float | None, nd: int = 1) -> str:
    return "—" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{x * 100:.{nd}f}%"


def write_tables(res: dict[str, Any], path: Path) -> None:
    L = [f"n={res['n']} suspects={res['n_suspect']} uploaders={res['uploaders']} licence={res['licence']} source={res['source']}", "",
         "| label | n | suspect | direct, not suspect | uploaders |", "|---|---|---|---|---|"]
    L += [f"| {k} | {v['n']} | {v['suspect']} | {v['direct_no_suspect']} | {v['uploaders']} |" for k, v in res["counts"].items()]
    for scope in ("all", "no_suspects", "direct_no_suspects"):
        L += ["", f"## stage 1 ({scope})", "", "| texts | top-1 all | top-1 11 real | AUROC p1 / margin / gap | p1 right p10/50/90 | p1 wrong p10/50/90 |", "|---|---|---|---|---|---|"]
        for p, o in res["stage1"][scope].items():
            L.append(f"| {p} | {pct(o['top1_all'])} | {pct(o['top1_real11'])} | {o['auroc']['p1']:.3f} / {o['auroc']['pm']:.3f} / {o['auroc']['gap']:.3f} | "
                     + " / ".join(f"{x:.2f}" for x in o["p1_correct_p10_50_90"]) + " | " + " / ".join(f"{x:.2f}" for x in o["p1_wrong_p10_50_90"]) + " |")
        for p, o in res["stage1"][scope].items():
            L += ["", f"per class, {p}: label n recall | predicted precision | most common answers"]
            for lab, v in o["per_class"].items():
                L.append(f"- {lab}: n={v['n']} recall={pct(v['recall'])} | predicted={v['predicted']} precision={pct(v['precision'])} | {o['confusion'][lab]}")
    for scope, rr in res["rules"].items():
        L += ["", f"## rules ({scope})", "", "### fixed rules, whole set", "",
              "| rule | accepted | share | wrong | wrong share [Wilson 95%] | uploader bootstrap 95% | splits: share med [p5,p95] | splits <=2% | splits upper<=5% | wrong by true label |", "|---|---|---|---|---|---|---|---|---|---|"]
        for k, r in rr.items():
            w = r.get("whole_set")
            if not w:
                continue
            cb = w["cluster_boot95"]
            L.append(f"| {k} | {w['accepted']} | {pct(w['share'])} | {w['wrong']} | {pct(w['wrong_rate'])} [{pct(w['wilson95'][0])}, {pct(w['wilson95'][1])}] | "
                     f"{'[' + pct(cb[0]) + ', ' + pct(cb[1]) + ']' if cb else '—'} | {pct(r['share_median'])} [{pct(r['share_p5'])}, {pct(r['share_p95'])}] | "
                     f"{pct(r['frac_splits_rate_le_2pct'], 0)} | {pct(r['frac_splits_upper_le_5pct'], 0)} | {w['wrong_by_true_label']} |")
        L += ["", "### thresholds chosen on the calibration half, reported on the held-out half (200 splits)", "",
              "| rule | first split: params | accepted/held | wrong [Wilson 95%] | share med [p5,p95] | wrong share med (p95) | pooled | splits <=2% | splits upper<=5% | both |", "|---|---|---|---|---|---|---|---|---|---|"]
        for k, r in rr.items():
            if r.get("whole_set"):
                continue
            f = r["first_split"]
            L.append(f"| {k} | {f['params']} | {f['accepted']}/{f['held']} ({pct(f['share'])}) | {f['wrong']} = {pct(f['wrong_rate'])} [{pct(f['wilson95'][0])}, {pct(f['wilson95'][1])}] | "
                     f"{pct(r['share_median'])} [{pct(r['share_p5'])}, {pct(r['share_p95'])}] | {pct(r['wrong_rate_median'])} ({pct(r['wrong_rate_p95'])}) | {pct(r['pooled_wrong_rate'])} | "
                     f"{pct(r['frac_splits_rate_le_2pct'], 0)} | {pct(r['frac_splits_upper_le_5pct'], 0)} | {pct(r['frac_splits_both'], 0)} |")
    cs = res.get("cascade_subset")
    if cs:
        L += ["", "## cascade on the VLM subset", "", f"VLM latency {cs['vlm_latency_ms']}, SigLIP2 single {cs['siglip_single_ms']:.0f} ms, errors {cs['errors']}, vram {cs['vram']}, load {cs['load_s']}",
              f"VLM alone {pct(cs['vlm_alone']['accuracy'])} {[pct(x) for x in cs['vlm_alone']['wilson95']]}; SigLIP2 top-1 same images {pct(cs['vlm_alone']['siglip_top1_same_images'])}; both agree against the label: {cs['vlm_alone']['vlm_and_siglip_agree_against_label']}", ""]
        for scope in ("rules", "rules_no_suspects", "rules_direct_no_suspects"):
            L += [f"### {scope}", "", "| stage-1 rule | n | accuracy [Wilson 95%] | lenient | stage-1 accepted (wrong vs label; of those the VLM gives the same answer as stage 1) | VLM names another category [Wilson 95%] | to VLM | auto-accepted (wrong) [Wilson 95%] | review / other | s per 1,000 |", "|---|---|---|---|---|---|---|---|---|---|"]
            for k, r in cs[scope].items():
                L.append(f"| {k} | {r['n']} | {pct(r['accuracy'])} [{pct(r['accuracy_wilson95'][0])}, {pct(r['accuracy_wilson95'][1])}] | {pct(r['accuracy_lenient_travel_arch'])} | {r['stage1_accepted']} ({r['stage1_wrong']}; {r['stage1_wrong_and_vlm_agrees_with_stage1']}) | {r['stage1_vs_vlm_disagree']} [{pct(r['stage1_vs_vlm_disagree_wilson95'][0])}, {pct(r['stage1_vs_vlm_disagree_wilson95'][1])}] | {pct(r['share_to_vlm'])} | "
                         f"{r['auto_accepted']} ({r['auto_accepted_wrong']}) [{pct(r['auto_wrong_wilson95'][0])}, {pct(r['auto_wrong_wilson95'][1])}] | {r['needs_review']} / {r['other']} | {r['s_per_1000']:.0f} |")
            L.append("")
        L += ["per class (shipped rule): " + json.dumps(cs["rules"]["shipped rule"]["per_class_accuracy"]), "VLM answers by label: " + json.dumps(cs["vlm_alone"]["confusion"])]
    ag = res.get("agreement")
    if ag:
        L += ["", "## stage-1 accepts against the VLM answer (no label used)", "",
              "| rule | accepted (share) | VLM names another category [Wilson 95%] | of which VLM says other | tree label differs | ...but VLM agrees with stage 1 | most common stage1->VLM |", "|---|---|---|---|---|---|---|"]
        for k, r in ag["rows"].items():
            L.append(f"| {k} | {r['accepted']} ({pct(r['share'])}) | {r['vlm_differs']}/{r['with_vlm_answer']} = {pct(r['vlm_differs'] / max(1, r['with_vlm_answer']))} [{pct(r['vlm_differs_wilson95'][0])}, {pct(r['vlm_differs_wilson95'][1])}] | "
                     f"{r['vlm_says_other']} | {r['tree_label_differs']} | {r['tree_label_differs_but_vlm_agrees_with_stage1']} | {r['pairs_stage1_to_vlm']} |")
    path.write_text("\n".join(L), encoding="utf-8")
    print("\n".join(L))


# ---------------------------------------------------------------- linear head (experiment)
def cmd_head(a: argparse.Namespace) -> None:
    from sklearn.linear_model import LogisticRegression
    from sklearn.model_selection import GroupKFold, cross_val_predict

    work = Path(a.work)
    d = Data(work)
    res: dict[str, Any] = {}
    for scope, mask in (("all", np.ones(d.n, dtype=bool)), ("direct_no_suspects", ~d.suspect & d.direct)):
        rows = []
        for s in range(a.splits):
            cal, held = group_split(d, 5000 + s, mask)
            lr = LogisticRegression(C=a.C, max_iter=3000)
            # threshold for "accept" from out-of-fold probabilities inside the calibration half (grouped by uploader)
            groups = d.uploader[cal]
            oof = cross_val_predict(LogisticRegression(C=a.C, max_iter=3000), d.X[cal], d.y[cal], groups=groups,
                                    cv=GroupKFold(n_splits=5), method="predict_proba")
            classes = np.unique(d.y[cal])
            op = classes[oof.argmax(1)]
            th = thr_for_rate(oof.max(1), op != d.y[cal], 0.01)
            lr.fit(d.X[cal], d.y[cal])
            pr = lr.predict_proba(d.X[held])
            pred = lr.classes_[pr.argmax(1)]
            y = d.y[held]
            acc = (pr.max(1) >= th) & (pred != LABELS.index("other"))
            # stricter view: held-out photos whose author and uploader both never occur in the calibration half
            strict = ~np.isin(d.author[held], d.author[cal]) & ~np.isin(d.raw_uploader[held], d.raw_uploader[cal])
            row = {"n_cal": len(cal), "n_held": len(held), "head_acc": float((pred == y).mean()),
                   "n_strict": int(strict.sum()), "head_acc_strict": float((pred == y)[strict].mean()),
                   "zs_shipped_acc_strict": float((d.feat["shipped"]["top"][held] == y)[strict].mean()),
                   "zs_curated_other_acc_strict": float((d.feat["curated5+other"]["top"][held] == y)[strict].mean()),
                   "accept_n_strict": int((acc & strict).sum()), "accept_wrong_strict": int((acc & strict & (pred != y)).sum()),
                   "zs_shipped_acc": float((d.feat["shipped"]["top"][held] == y).mean()),
                   "zs_curated_other_acc": float((d.feat["curated5+other"]["top"][held] == y).mean()),
                   "accept_thr": th, "accept_share": float(acc.mean()), "accept_n": int(acc.sum()), "accept_wrong": int((acc & (pred != y)).sum())}
            for frac in (0.1, 0.25, 0.5):  # learning curve: fewer calibration uploaders
                ups = sorted(set(d.uploader[cal]))
                random.Random(s).shuffle(ups)
                keep = np.isin(d.uploader[cal], ups[: max(2, int(len(ups) * frac))])
                if len(np.unique(d.y[cal][keep])) < 2:
                    continue
                l2 = LogisticRegression(C=a.C, max_iter=3000).fit(d.X[cal][keep], d.y[cal][keep])
                row[f"head_acc_frac{frac}"] = float((l2.predict(d.X[held]) == y).mean())
                row[f"n_train_frac{frac}"] = int(keep.sum())
            rows.append(row)
            print(scope, s, {k: round(v, 3) if isinstance(v, float) else v for k, v in row.items()}, flush=True)
        agg = {k: [float(np.mean([r[k] for r in rows if k in r])), float(np.std([r[k] for r in rows if k in r]))] for k in rows[0]}
        na = sum(r["accept_n"] for r in rows)
        nw = sum(r["accept_wrong"] for r in rows)
        rate = np.array([r["accept_wrong"] / max(1, r["accept_n"]) for r in rows])
        ub = np.array([wilson(r["accept_wrong"], r["accept_n"])[1] if r["accept_n"] else 1.0 for r in rows])
        agg["accept_pooled_wrong_rate"] = nw / max(1, na)
        agg["accept_pooled_wrong_rate_strict"] = sum(r["accept_wrong_strict"] for r in rows) / max(1, sum(r["accept_n_strict"] for r in rows))
        agg["accept_frac_splits_rate_le_2pct"] = float(np.mean(rate <= 0.02))
        agg["accept_frac_splits_upper_le_5pct"] = float(np.mean(ub <= 0.05))
        agg["diff_head_minus_zs_shipped"] = [float(np.mean([r["head_acc"] - r["zs_shipped_acc"] for r in rows])),
                                             float(np.percentile([r["head_acc"] - r["zs_shipped_acc"] for r in rows], 2.5)),
                                             float(np.percentile([r["head_acc"] - r["zs_shipped_acc"] for r in rows], 97.5))]
        res[scope] = {"splits": len(rows), "C": a.C, "mean_sd": agg, "rows": rows}
    (work / "out" / "head_tw.json").write_text(json.dumps(res, indent=1), encoding="utf-8")
    for scope, r in res.items():
        print(scope, json.dumps(r["mean_sd"], indent=1))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["embed", "vlm", "analyze", "head"])
    ap.add_argument("--work", default="C:/t/clf-eval/tw")
    ap.add_argument("--models-work", default="C:/t/clf-eval")
    ap.add_argument("--accepted", action="store_true", help="vlm: run on every photo a candidate stage-1 rule accepts (label-free agreement)")
    ap.add_argument("--splits", type=int, default=12)
    ap.add_argument("--C", type=float, default=10.0)
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    fn = {"embed": cmd_embed, "vlm": cmd_vlm, "analyze": cmd_analyze, "head": cmd_head}[a.cmd]
    if asyncio.iscoroutinefunction(fn):
        asyncio.run(fn(a))
    else:
        fn(a)


if __name__ == "__main__":
    main()
