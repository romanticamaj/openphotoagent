"""Turn run_eval.py outputs into tables (accuracy, macro-F1, confusion, coverage, latency, bootstrap intervals).

    python analyze.py --work C:/t/clf-eval            # writes <work>/out/results.json and results.md

Decisions are made with the repo's own pure functions (opagent_core.decide). Tuning is done on the tune half only;
every number quoted as "held-out" comes from images that took no part in any choice.
"""

from __future__ import annotations

import argparse
import csv
import itertools
import json
import random
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import numpy as np
from opagent_core.decide import Policy, Stage, VlmResult, decide, route_embedding, temperature_softmax

SPLIT_SEED = 20261222
BOOT_SEED = 7
BOOT_N = 10000
LABELS = ["people", "landscape", "food", "pets", "documents", "travel", "events", "architecture", "plants", "transport", "art", "other"]
REAL = LABELS[:-1]


def split(rows: list[dict[str, str]]) -> tuple[list[str], list[str]]:
    by: dict[str, list[str]] = defaultdict(list)
    for r in rows:
        by[r["label"]].append(r["file"])
    rng = random.Random(SPLIT_SEED)
    tune, held = [], []
    for lab in sorted(by):
        fs = sorted(by[lab])
        rng.shuffle(fs)
        h = (len(fs) + 1) // 2
        tune += fs[:h]
        held += fs[h:]
    return sorted(tune), sorted(held)


def unit(v: np.ndarray) -> np.ndarray:
    return v / (np.linalg.norm(v) or 1.0)


class Emb:
    def __init__(self, d: dict[str, Any]) -> None:
        self.img = {k: unit(np.asarray(v, dtype=float)) for k, v in d["image_vecs"].items()}
        self.txt = {k: unit(np.asarray(v, dtype=float)) for k, v in d["text_vecs"].items()}
        self.variants = d["variants"]
        self.lat = d["latency_ms"]

    def scores(self, f: str, variant: str = "shipped", t: float = 0.05, mode: str = "mean", with_other: bool = False) -> dict[str, float]:
        """Cosine per class -> softmax(s/T), as cascade._scores does when a class has no example photos."""
        ids = [c for c in (LABELS if with_other and "other" in self.variants[variant] and variant.startswith("curated") else REAL)]
        raw = []
        for c in ids:
            vs = [self.txt[x] for x in self.variants[variant][c]]
            raw.append(float(self.img[f] @ unit(np.mean(vs, axis=0))) if mode == "mean" else max(float(self.img[f] @ v) for v in vs))
        return dict(zip(ids, temperature_softmax(raw, t), strict=True))


def final_label(o: Any) -> str:
    return o.category if o.decision in ("accepted", "needs_review") and o.category else "other"


def top(sc: dict[str, float]) -> str:
    return max(sorted(sc), key=lambda k: sc[k])


def metrics(files: list[str], truth: dict[str, str], pred: dict[str, str]) -> dict[str, Any]:
    acc = sum(pred[f] == truth[f] for f in files) / len(files)
    f1s = []
    for c in LABELS:
        tp = sum(pred[f] == c and truth[f] == c for f in files)
        fp = sum(pred[f] == c and truth[f] != c for f in files)
        fn = sum(pred[f] != c and truth[f] == c for f in files)
        if tp + fp + fn:
            f1s.append(2 * tp / (2 * tp + fp + fn))
    return {"n": len(files), "acc": acc, "macro_f1": float(np.mean(f1s))}


def confusion(files: list[str], truth: dict[str, str], pred: dict[str, str]) -> dict[str, dict[str, int]]:
    m: dict[str, Counter[str]] = {c: Counter() for c in LABELS}
    for f in files:
        m[truth[f]][pred[f]] += 1
    return {c: dict(m[c]) for c in LABELS}


def boot_ci(files: list[str], truth: dict[str, str], a: dict[str, str], b: dict[str, str] | None = None) -> list[float]:
    """95 % percentile interval of accuracy(a) [- accuracy(b)], paired resampling of images."""
    rng = np.random.default_rng(BOOT_SEED)
    x = np.array([float(a[f] == truth[f]) - (float(b[f] == truth[f]) if b else 0.0) for f in files])
    idx = rng.integers(0, len(x), size=(BOOT_N, len(x)))
    means = x[idx].mean(1)
    return [float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))]


def coverage(files: list[str], truth: dict[str, str], outs: dict[str, Any]) -> list[dict[str, float]]:
    rows = []
    for t in (0.0, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.99):
        cov = [f for f in files if outs[f].decision != "other" and outs[f].confidence >= t]
        ok = sum(outs[f].category == truth[f] for f in cov)
        rows.append({"threshold": t, "covered": len(cov) / len(files), "accuracy": ok / len(cov) if cov else float("nan"), "n": len(cov)})
    return rows


def accepted(files: list[str], truth: dict[str, str], outs: dict[str, Any]) -> dict[str, float]:
    acc = [f for f in files if outs[f].decision == "accepted"]
    rev = [f for f in files if outs[f].decision == "needs_review"]
    return {"auto_accepted": len(acc) / len(files), "accepted_acc": sum(outs[f].category == truth[f] for f in acc) / len(acc) if acc else float("nan"),
            "needs_review": len(rev) / len(files), "other": 1 - (len(acc) + len(rev)) / len(files),
            "wrong_auto_accepted": sum(outs[f].category != truth[f] for f in acc)}


def lat(xs: list[float]) -> dict[str, float]:
    return {"median_ms": float(np.median(xs)), "p90_ms": float(np.percentile(xs, 90))}


def vlm_res(row: dict[str, Any]) -> VlmResult:
    return VlmResult(row.get("category") or "other", float(row["p"]) if row.get("p") is not None else 0.0)


def cascade_outs(files: list[str], emb: Emb, vlm_rows: dict[str, Any], policy: Policy = Policy(), variant: str = "shipped",
                 t: float = 0.05, mode: str = "mean", discount: bool = True) -> tuple[dict[str, Any], set[str]]:
    outs, routed = {}, set()
    for f in files:
        sc = emb.scores(f, variant, t, mode)
        r = route_embedding(Stage(sc), 0, policy)
        if r.route == "accept":
            outs[f] = decide(emb=Stage(sc), policy=policy)
        else:
            routed.add(f)
            v = vlm_res(vlm_rows[f])
            outs[f] = decide(emb=Stage(sc), vlm=v, policy=policy) if discount else decide(vlm=v, policy=policy)
    return outs, routed


def summarize(files: list[str], truth: dict[str, str], outs: dict[str, Any]) -> dict[str, Any]:
    pred = {f: final_label(outs[f]) for f in files}
    return {**metrics(files, truth, pred), "acc_ci": boot_ci(files, truth, pred), **accepted(files, truth, outs)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", default="C:/t/clf-eval")
    ap.add_argument("--manifest", default=str(Path(__file__).with_name("manifest.csv")))
    a = ap.parse_args()
    out = Path(a.work) / "out"
    rows = list(csv.DictReader(open(a.manifest, encoding="utf-8")))
    truth = {r["file"]: r["label"] for r in rows}
    files = sorted(truth)
    tune, held = split(rows)
    emb = Emb(json.loads((out / "embed.json").read_text(encoding="utf-8")))
    vlms = {p.stem[4:]: json.loads(p.read_text(encoding="utf-8")) for p in sorted(out.glob("vlm-*.json"))}
    R: dict[str, Any] = {"n": len(files), "tune_n": len(tune), "held_n": len(held), "label_counts": dict(Counter(truth.values())),
                         "split_seed": SPLIT_SEED, "bootstrap": {"n": BOOT_N, "seed": BOOT_SEED}}
    sets = {"all": files, "tune": tune, "held": held}

    # ---- 1. shipped pipeline ----
    base: dict[str, Any] = {}
    e_outs = {f: decide(emb=Stage(emb.scores(f))) for f in files}
    e_top = {f: top(emb.scores(f)) for f in files}
    base["siglip_alone"] = {k: {**summarize(v, truth, e_outs), "argmax_acc": metrics(v, truth, e_top)["acc"],
                                "argmax_acc_real_only": metrics([f for f in v if truth[f] != "other"], truth, e_top)["acc"]} for k, v in sets.items()}
    base["siglip_alone"]["latency"] = lat(list(emb.lat.values()))
    base["siglip_alone"]["coverage"] = coverage(files, truth, e_outs)
    base["siglip_alone"]["confusion"] = confusion(files, truth, {f: final_label(e_outs[f]) for f in files})
    base["siglip_alone"]["confusion_argmax"] = confusion(files, truth, e_top)
    R["baseline"] = base
    R["models"] = {}
    preds_for_diff: dict[str, dict[str, str]] = {}
    for name, d in vlms.items():
        vr = d["rows"]
        v_outs = {f: decide(vlm=vlm_res(vr[f])) for f in files}
        v_raw = {f: vr[f].get("category") or "other" for f in files}
        c_outs, routed = cascade_outs(files, emb, vr)
        c_pred = {f: final_label(c_outs[f]) for f in files}
        preds_for_diff[name + "|vlm"] = v_raw
        preds_for_diff[name + "|cascade"] = c_pred
        entry = {
            "errors": sum(1 for f in files if vr[f].get("error")),
            "confidence_sources": dict(Counter(str(vr[f].get("confidence_source")) for f in files)),
            "vlm_alone": {k: {**summarize(v, truth, v_outs), "raw_acc": metrics(v, truth, v_raw)["acc"], "raw_macro_f1": metrics(v, truth, v_raw)["macro_f1"],
                              "raw_acc_ci": boot_ci(v, truth, v_raw)} for k, v in sets.items()},
            "vlm_latency": lat([vr[f]["latency_ms"] for f in files]),
            "vlm_coverage": coverage(files, truth, v_outs),
            "vlm_confusion": confusion(files, truth, v_raw),
            "cascade": {k: {**summarize(v, truth, c_outs), "vlm_fraction": len(routed & set(v)) / len(v)} for k, v in sets.items()},
            "cascade_latency": lat([emb.lat[f] + (vr[f]["latency_ms"] if f in routed else 0.0) for f in files]),
            "cascade_coverage": coverage(files, truth, c_outs),
            "cascade_confusion": confusion(files, truth, c_pred),
            "vram": d["vram"], "load_s": d.get("load_s"), "server_version": d.get("server_version"), "files": d.get("files"), "cmdline": d.get("cmdline"),
        }
        if d["variant"] == "top2":
            entry["top2_hit"] = {k: sum(truth[f] in (vr[f].get("category"), vr[f].get("second")) for f in v) / len(v) for k, v in sets.items()}
        R["models"][name] = entry
    ref = "qwen3-vl-8b-shipped"
    if ref + "|vlm" in preds_for_diff:
        R["diff_vs_shipped"] = {}
        for k, p in preds_for_diff.items():
            if k.startswith(ref):
                continue
            kind = k.split("|")[1]
            b = preds_for_diff[f"{ref}|{kind}"]
            R["diff_vs_shipped"][k] = {s: {"diff": metrics(v, truth, p)["acc"] - metrics(v, truth, b)["acc"], "ci": boot_ci(v, truth, p, b)} for s, v in sets.items()}

    # real Cascade class run, if present: must agree with the offline composition
    for p in sorted(out.glob("cascade-*.json")):
        d = json.loads(p.read_text(encoding="utf-8"))
        pred = {f: (d["rows"][f]["category"] if d["rows"][f]["decision"] != "other" and d["rows"][f]["category"] else "other") for f in files}
        key = f"{d['model']}-shipped"
        same = sum(pred[f] == preds_for_diff[f"{key}|cascade"][f] for f in files) if f"{key}|cascade" in preds_for_diff else None
        R.setdefault("real_cascade", {})[d["model"]] = {
            **metrics(files, truth, pred), "held": metrics(held, truth, pred), "total_s": d["total_s"], "vram": d["vram"], "events": d["events"],
            "routed_to_vlm": sum(1 for f in files if d["rows"][f]["stages"].get("route") == "vlm"),
            "decisions": dict(Counter(d["rows"][f]["decision"] for f in files)),
            "same_label_as_offline_composition": same, "errors": sum(1 for f in files if d["rows"][f].get("error"))}

    # ---- 2a. SigLIP2 text variants: choose on tune (argmax accuracy on the 11 real classes), report held-out ----
    real = {k: [f for f in v if truth[f] != "other"] for k, v in sets.items()}
    sig: dict[str, Any] = {}
    for variant, mode in itertools.product(emb.variants, ("mean", "max")):
        if mode == "max" and all(len(v) == 1 for v in emb.variants[variant].values()):
            continue
        p = {f: top(emb.scores(f, variant, 0.05, mode)) for f in files}
        o = {f: decide(emb=Stage(emb.scores(f, variant, 0.05, mode))) for f in files}
        sig[f"{variant}/{mode}"] = {
            "tune_argmax_real": metrics(real["tune"], truth, p)["acc"], "held_argmax_real": metrics(real["held"], truth, p)["acc"],
            "held_diff_vs_shipped": metrics(real["held"], truth, p)["acc"] - metrics(real["held"], truth, e_top)["acc"],
            "held_diff_ci": boot_ci(real["held"], truth, p, e_top),
            "all_diff_vs_shipped": metrics(real["all"], truth, p)["acc"] - metrics(real["all"], truth, e_top)["acc"],
            "all_diff_ci": boot_ci(real["all"], truth, p, e_top),
            "held_shipped_decision": summarize(held, truth, o)}
    best_sig = max(sig, key=lambda k: (sig[k]["tune_argmax_real"], k == "shipped/mean"))
    R["siglip_variants"] = {"table": sig, "chosen_on_tune": best_sig}
    # explicit "other" prototype (curated texts): argmax over 12
    p_o = {f: top(emb.scores(f, "curated", 0.05, "mean", with_other=True)) for f in files}
    R["siglip_variants"]["curated_with_other_class"] = {s: metrics(v, truth, p_o) for s, v in sets.items()}
    R["siglip_variants"]["shipped_argmax_all12"] = {s: metrics(v, truth, e_top) for s, v in sets.items()}

    # ---- 2b. VLM prompt variants (same model): choose on tune by raw category accuracy ----
    pv = {n: d for n, d in vlms.items() if n.startswith("qwen3-vl-8b-")}
    if ref in pv:
        tab = {}
        b = preds_for_diff[ref + "|vlm"]
        for n in pv:
            p = preds_for_diff[n + "|vlm"]
            tab[n] = {"tune": metrics(tune, truth, p)["acc"], "held": metrics(held, truth, p)["acc"],
                      "held_diff_vs_shipped": metrics(held, truth, p)["acc"] - metrics(held, truth, b)["acc"], "held_diff_ci": boot_ci(held, truth, p, b),
                      "all_diff_ci": boot_ci(files, truth, p, b), "all": metrics(files, truth, p)["acc"],
                      "latency": R["models"][n]["vlm_latency"]}
        R["vlm_prompt_variants"] = {"table": tab, "chosen_on_tune": max(tab, key=lambda k: (tab[k]["tune"], k == ref))}

    # ---- 2c. fusion / thresholds (shipped VLM answers; nothing is re-inferred) ----
    if ref in vlms:
        vr = vlms[ref]["rows"]
        b_outs, b_routed = cascade_outs(files, emb, vr)
        b_pred = {f: final_label(b_outs[f]) for f in files}
        grid = []
        lat_v = {f: vr[f]["latency_ms"] for f in files}
        for variant, t, tau, mg in itertools.product(("shipped", "shipped_lower", "photo_of_desc", "curated"), (0.005, 0.01, 0.02, 0.03, 0.05),
                                                     (0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.99), (0.0, 0.15, 0.3)):
            pol = Policy(tau_high_no_examples=tau, margin=mg)
            o, routed = cascade_outs(files, emb, vr, pol, variant=variant, t=t)
            p = {f: final_label(o[f]) for f in files}
            grid.append({"variant": variant, "T": t, "tau": tau, "margin": mg, "tune_acc": metrics(tune, truth, p)["acc"],
                         "tune_vlm_fraction": len(routed & set(tune)) / len(tune),
                         "held_acc": metrics(held, truth, p)["acc"], "held_vlm_fraction": len(routed & set(held)) / len(held),
                         "held_diff_ci": boot_ci(held, truth, p, b_pred), "held": summarize(held, truth, o),
                         "held_latency": lat([emb.lat[f] + (lat_v[f] if f in routed else 0.0) for f in held]),
                         "held_mean_ms": float(np.mean([emb.lat[f] + (lat_v[f] if f in routed else 0.0) for f in held]))})
        shipped_tune = metrics(tune, truth, b_pred)["acc"]
        best_acc = max(grid, key=lambda g: (g["tune_acc"], -g["tune_vlm_fraction"]))
        ok = [g for g in grid if g["tune_acc"] >= shipped_tune]
        cheapest = min(ok, key=lambda g: (g["tune_vlm_fraction"], -g["tune_acc"]))
        per_variant = {}
        for variant in ("shipped", "shipped_lower", "photo_of_desc", "curated"):
            gv = [g for g in grid if g["variant"] == variant and g["tune_acc"] >= shipped_tune]
            if gv:
                per_variant[variant] = min(gv, key=lambda g: (g["tune_vlm_fraction"], -g["tune_acc"]))
        # embedding alone (no VLM: the fast mode), shipped Policy, text variant and temperature chosen on tune
        eg = []
        e_pred = {f: final_label(e_outs[f]) for f in files}
        for variant, t in itertools.product(emb.variants, (0.005, 0.01, 0.02, 0.03, 0.05)):
            o = {f: decide(emb=Stage(emb.scores(f, variant, t))) for f in files}
            p = {f: final_label(o[f]) for f in files}
            eg.append({"variant": variant, "T": t, "tune_acc": metrics(tune, truth, p)["acc"], "tune": accepted(tune, truth, o),
                       "held": summarize(held, truth, o), "held_diff_ci_vs_shipped": boot_ci(held, truth, p, e_pred),
                       "held_diff_vs_shipped": metrics(held, truth, p)["acc"] - metrics(held, truth, e_pred)["acc"]})
        R["embedding_alone_grid"] = {"table": eg, "chosen_on_tune": max(eg, key=lambda g: g["tune_acc"]),
                                     "max_p_shipped": {"median": float(np.median([max(emb.scores(f).values()) for f in files])),
                                                       "max": float(max(max(emb.scores(f).values()) for f in files))}}
        # accept rule: no 0.8 discount on disagreement / VLM judged alone
        n_outs, _ = cascade_outs(files, emb, vr, discount=False)
        # accept threshold sweep with the shipped routing
        acc_sweep = []
        for acc_t in (0.6, 0.7, 0.8, 0.9, 0.95):
            o, _ = cascade_outs(files, emb, vr, Policy(accept=acc_t))
            acc_sweep.append({"accept": acc_t, "tune": accepted(tune, truth, o), "held": accepted(held, truth, o)})
        R["fusion"] = {
            "shipped": {"tune": {**summarize(tune, truth, b_outs), "vlm_fraction": len(b_routed & set(tune)) / len(tune)},
                        "held": {**summarize(held, truth, b_outs), "vlm_fraction": len(b_routed & set(held)) / len(held)}},
            "best_accuracy_on_tune": best_acc, "cheapest_no_worse_on_tune": cheapest, "cheapest_no_worse_per_text_variant": per_variant,
            "vlm_judged_alone_when_routed": {"tune": summarize(tune, truth, n_outs), "held": summarize(held, truth, n_outs)},
            "accept_threshold_sweep": acc_sweep,
            "vlm_always": {"held": R["models"][ref]["vlm_alone"]["held"], "held_diff_ci_vs_cascade": boot_ci(held, truth, {f: final_label(decide(vlm=vlm_res(vr[f]))) for f in files}, b_pred)},
        }
        t2 = vlms.get("qwen3-vl-8b-top2")
        if t2:
            tr = t2["rows"]
            res = []
            for th in (0.3, 0.5, 0.7, 0.9):
                p = {}
                for f in files:
                    sc = emb.scores(f)
                    e1 = top(sc)
                    c = tr[f].get("category") or "other"
                    p[f] = e1 if (c != e1 and tr[f].get("second") == e1 and sc[e1] >= th) else c
                res.append({"emb_p_min": th, "tune": metrics(tune, truth, p)["acc"], "held": metrics(held, truth, p)["acc"],
                            "held_diff_ci_vs_top2_alone": boot_ci(held, truth, p, {f: tr[f].get("category") or "other" for f in files})})
            R["fusion"]["top2_tiebreak_by_embedding"] = res

    (out / "results.json").write_text(json.dumps(R, indent=1, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: R[k] for k in ("n", "tune_n", "held_n", "label_counts")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
