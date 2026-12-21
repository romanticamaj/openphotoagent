"""Before/after for the 2026-12-22 fixes (docs/research/classifier-eval-2026-12.md, section "套用後").

    python run_eval.py embed-text --work C:/t/clf-eval     # text vectors with the fixed tokenizer -> embed-after.json
    python after_fix.py --work C:/t/clf-eval               # -> <work>/out/after-fix.json and after-fix.md

"Today" is the earlier run: embed.json (text not lowercased), T=0.05, and the embedding-only rule as it was (accept at
p >= accept whatever the route). "After" uses embed-after.json and the repo's current decide(). The temperature is
chosen on the tune half by a rule fixed beforehand: the sharpest T of the grid with no wrong first-stage accept there.
Nothing is re-inferred: image vectors and the VLM answers are the stored ones.
"""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path
from typing import Any

import numpy as np
from analyze import BOOT_N, BOOT_SEED, Emb, final_label, split, vlm_res
from opagent_core.decide import Outcome, Policy, Stage, decide, route_embedding

GRID = (0.05, 0.04, 0.03, 0.025, 0.02, 0.015, 0.0125, 0.01, 0.0091, 0.005)  # 0.0091 = 1 / exp(logit_scale 4.6995)
POL = Policy()


def legacy_embed_only(sc: dict[str, float]) -> Outcome:
    """decide(emb=...) before CORE-THR-022."""
    r = route_embedding(Stage(sc), 0, POL)
    if r.p >= POL.accept:
        return Outcome("accepted", r.category, r.p, "embedding")
    if r.p < POL.min_confidence:
        return Outcome("other", None, r.p, "embedding")
    return Outcome("needs_review", r.category, r.p, "embedding", "low_confidence")


def boot(x: np.ndarray, stat: str = "sum") -> list[float]:
    rng = np.random.default_rng(BOOT_SEED)
    idx = rng.integers(0, len(x), size=(BOOT_N, len(x)))
    v = x[idx].sum(1) if stat == "sum" else x[idx].mean(1)
    return [float(np.percentile(v, 2.5)), float(np.percentile(v, 97.5))]


def run(files: list[str], truth: dict[str, str], emb: Emb, vr: dict[str, Any], t: float, legacy: bool) -> dict[str, Any]:
    cas, fast, first = {}, {}, set()
    for f in files:
        sc = emb.scores(f, "shipped", t)
        r = route_embedding(Stage(sc), 0, POL)
        fast[f] = legacy_embed_only(sc) if legacy else decide(emb=Stage(sc), policy=POL)
        if r.route == "accept":
            first.add(f)
            cas[f] = decide(emb=Stage(sc), policy=POL)
        else:
            cas[f] = decide(emb=Stage(sc), vlm=vlm_res(vr[f]), policy=POL)
    out: dict[str, Any] = {"T": t, "n": len(files)}
    for name, o in (("cascade", cas), ("fast", fast)):
        ok = np.array([float(final_label(o[f]) == truth[f]) for f in files])
        wrong = np.array([float(o[f].decision == "accepted" and o[f].category != truth[f]) for f in files])
        out[name] = {
            "acc": float(ok.mean()), "acc_ci": boot(ok, "mean"),
            "accepted": sum(o[f].decision == "accepted" for f in files),
            "needs_review": sum(o[f].decision == "needs_review" for f in files),
            "other": sum(o[f].decision == "other" for f in files),
            "wrong_auto_accepts": int(wrong.sum()), "wrong_auto_accepts_ci": boot(wrong),
            "_ok": ok, "_wrong": wrong,
        }
    out["cascade"]["vlm_fraction"] = 1 - len(first) / len(files)
    out["cascade"]["first_stage_accepts"] = len(first)
    out["cascade"]["first_stage_wrong"] = sum(cas[f].category != truth[f] for f in first)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", default="C:/t/clf-eval")
    ap.add_argument("--manifest", default=str(Path(__file__).with_name("manifest.csv")))
    a = ap.parse_args()
    out = Path(a.work) / "out"
    rows = list(csv.DictReader(open(a.manifest, encoding="utf-8")))
    truth = {r["file"]: r["label"] for r in rows}
    tune, held = split(rows)
    before = Emb(json.loads((out / "embed.json").read_text(encoding="utf-8")))
    after = Emb(json.loads((out / "embed-after.json").read_text(encoding="utf-8")))
    vr = json.loads((out / "vlm-qwen3-vl-8b-shipped.json").read_text(encoding="utf-8"))["rows"]
    sets = {"tune": tune, "held": held}
    today = {k: run(v, truth, before, vr, 0.05, legacy=True) for k, v in sets.items()}
    grid = {t: {k: run(v, truth, after, vr, t, legacy=False) for k, v in sets.items()} for t in GRID}
    safe = [t for t in GRID if grid[t]["tune"]["cascade"]["first_stage_wrong"] == 0 and grid[t]["tune"]["fast"]["wrong_auto_accepts"] == 0]
    chosen = min(safe)
    res: dict[str, Any] = {"rule": "sharpest T with no wrong first-stage accept on the tune half", "chosen_T": chosen, "today": today, "grid": {}}
    for t in GRID:
        for k in sets:
            g, b = grid[t][k], today[k]
            for mode in ("cascade", "fast"):
                g[mode]["acc_diff_vs_today"] = g[mode]["acc"] - b[mode]["acc"]
                g[mode]["acc_diff_ci"] = boot(g[mode]["_ok"] - b[mode]["_ok"], "mean")
                g[mode]["wrong_diff_vs_today"] = g[mode]["wrong_auto_accepts"] - b[mode]["wrong_auto_accepts"]
                g[mode]["wrong_diff_ci"] = boot(g[mode]["_wrong"] - b[mode]["_wrong"])
        res["grid"][str(t)] = grid[t]

    def strip(o: Any) -> Any:
        if isinstance(o, dict):
            return {k: strip(v) for k, v in o.items() if not k.startswith("_")}
        return o

    (out / "after-fix.json").write_text(json.dumps(strip(res), indent=1), encoding="utf-8")
    ci = lambda c, pct=False: f"[{c[0] * (100 if pct else 1):.{1 if pct else 0}f}, {c[1] * (100 if pct else 1):.{1 if pct else 0}f}]"  # noqa: E731
    lines = [f"chosen on tune: T={chosen}", ""]
    for k in ("tune", "held"):
        n = len(sets[k])
        lines += [f"### {k} ({n})", "", "| setting | cascade acc [95%] | to VLM | first-stage accepts (wrong) | wrong auto-accepts [95%] | diff vs today [95%] | fast acc | fast accepted / review / other | fast wrong accepts |", "|---|---|---|---|---|---|---|---|---|"]
        b = today[k]
        lines.append(f"| today (no lowercase, T=0.05) | {b['cascade']['acc']:.1%} {ci(b['cascade']['acc_ci'], True)} | {b['cascade']['vlm_fraction']:.0%} | {b['cascade']['first_stage_accepts']} ({b['cascade']['first_stage_wrong']}) | {b['cascade']['wrong_auto_accepts']} {ci(b['cascade']['wrong_auto_accepts_ci'])} | — | {b['fast']['acc']:.1%} | {b['fast']['accepted']} / {b['fast']['needs_review']} / {b['fast']['other']} | {b['fast']['wrong_auto_accepts']} |")
        for t in GRID:
            g = grid[t][k]
            c, f = g["cascade"], g["fast"]
            lines.append(f"| lowercase, T={t}{' (chosen)' if t == chosen else ''} | {c['acc']:.1%} {ci(c['acc_ci'], True)} | {c['vlm_fraction']:.0%} | {c['first_stage_accepts']} ({c['first_stage_wrong']}) | {c['wrong_auto_accepts']} {ci(c['wrong_auto_accepts_ci'])} | {c['wrong_diff_vs_today']:+d} {ci(c['wrong_diff_ci'])} | {f['acc']:.1%} | {f['accepted']} / {f['needs_review']} / {f['other']} | {f['wrong_auto_accepts']} |")
        lines.append("")
    (out / "after-fix.md").write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
