"""A few extra comparisons quoted in the report (run after analyze.py)."""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

from analyze import Emb, boot_ci, metrics, split, top

work = Path(sys.argv[1] if len(sys.argv) > 1 else "C:/t/clf-eval")
rows = list(csv.DictReader(open(Path(__file__).with_name("manifest.csv"), encoding="utf-8")))
truth = {r["file"]: r["label"] for r in rows}
tune, held = split(rows)
emb = Emb(json.loads((work / "out" / "embed.json").read_text(encoding="utf-8")))
real_all = [f for f in sorted(truth) if truth[f] != "other"]
real_held = [f for f in held if truth[f] != "other"]
cur = {f: top(emb.scores(f, "curated")) for f in truth}
low = {f: top(emb.scores(f, "shipped_lower")) for f in truth}
ship = {f: top(emb.scores(f, "shipped")) for f in truth}
vlm = {f: r.get("category") or "other" for f, r in json.loads((work / "out" / "vlm-qwen3-vl-8b-shipped.json").read_text(encoding="utf-8"))["rows"].items()}
for name, fs in (("held 11-class", real_held), ("all 11-class", real_all)):
    print(name, "n", len(fs), "shipped", round(metrics(fs, truth, ship)["acc"], 3), "lower", round(metrics(fs, truth, low)["acc"], 3),
          "curated", round(metrics(fs, truth, cur)["acc"], 3), "vlm", round(metrics(fs, truth, vlm)["acc"], 3))
    print("  curated - lower", round(metrics(fs, truth, cur)["acc"] - metrics(fs, truth, low)["acc"], 3), boot_ci(fs, truth, cur, low))
    print("  curated - vlm  ", round(metrics(fs, truth, cur)["acc"] - metrics(fs, truth, vlm)["acc"], 3), boot_ci(fs, truth, cur, vlm))
    print("  lower - shipped", round(metrics(fs, truth, low)["acc"] - metrics(fs, truth, ship)["acc"], 3), boot_ci(fs, truth, low, ship))
amb = {r["file"] for r in rows if " vs " in r["hard_case"]}
for name, p in (("vlm shipped", vlm), ("siglip curated argmax", cur)):
    a = [f for f in truth if f in amb]
    c = [f for f in truth if f not in amb]
    print(name, "ambiguous", sum(p[f] == truth[f] for f in a), len(a), "clear", sum(p[f] == truth[f] for f in c), len(c))

# wrong auto-accepts under the shipped rule (offline cascade), candidate model minus shipped model, paired bootstrap
import numpy as np
from analyze import BOOT_N, BOOT_SEED, cascade_outs

files = sorted(truth)


def wrong_accept(model: str) -> np.ndarray:
    vr = json.loads((work / "out" / f"vlm-{model}-shipped.json").read_text(encoding="utf-8"))["rows"]
    outs, _ = cascade_outs(files, emb, vr)
    return np.array([float(outs[f].decision == "accepted" and outs[f].category != truth[f]) for f in files])


base = wrong_accept("qwen3-vl-8b")
rng = np.random.default_rng(BOOT_SEED)
idx = rng.integers(0, len(files), size=(BOOT_N, len(files)))
for m in ("qwen35-9b", "qwen35-4b", "gemma4-12b", "gemma4-e4b", "minicpm-v46"):
    d = wrong_accept(m) - base
    means = d[idx].mean(1)
    print("wrong auto-accept rate", m, round(float(wrong_accept(m).mean()), 3), "vs", round(float(base.mean()), 3),
          "diff", round(float(d.mean()), 3), [round(float(np.percentile(means, 2.5)), 3), round(float(np.percentile(means, 97.5)), 3)])
