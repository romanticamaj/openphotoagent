"""Score every fixed stage-1 rule of the report against HUMAN labels.

    python apply_human_labels.py                       # reads ./human_labels_tw.csv
    python apply_human_labels.py C:/Users/me/Downloads/human_labels_tw.csv

Needs the repo's .venv (numpy) and the cached embeddings under <work>/out, like `eval_tw.py analyze`.
"wrong" = the rule accepts the photo and its stage-1 answer is not the human's category. Photos marked 不確定
(unsure) are counted apart and left out of the rate. A rule's numbers are complete only when every photo it
accepts has a human answer; the 'labelled' column says how many do.
"""
from __future__ import annotations

import argparse
import csv
import sys
from pathlib import Path

import numpy as np
from eval_tw import LABELS, Data, rule_families, wilson

HERE = Path(__file__).parent


def read_labels(path: Path) -> dict[str, str]:
    with path.open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    bad = sorted({r["human_label"] for r in rows if r["human_label"] not in (*LABELS, "unsure")})
    if bad:
        sys.exit(f"unknown human_label values: {bad}")
    return {r["file"]: r["human_label"] for r in rows}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("labels", nargs="?", default=str(HERE / "human_labels_tw.csv"))
    ap.add_argument("--work", default="C:/t/clf-eval/tw")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    human = read_labels(Path(a.labels))
    d = Data(Path(a.work))
    unknown = set(human) - {r["file"] for r in d.rows}
    if unknown:
        sys.exit(f"{len(unknown)} files in the labels are not in manifest_tw.csv, e.g. {sorted(unknown)[:3]}")
    h = np.array([LABELS.index(human[r["file"]]) if human.get(r["file"]) in LABELS else -1 for r in d.rows])
    unsure = np.array([human.get(r["file"]) == "unsure" for r in d.rows])
    n_lab = int((h >= 0).sum())
    agree = int((h[h >= 0] == d.y[h >= 0]).sum())
    print(f"human labels: {n_lab} with a category, {int(unsure.sum())} unsure; tree label equals the human label on "
          f"{agree}/{n_lab}" + (f" = {agree / n_lab:.1%}" if n_lab else ""))
    print()
    print("| rule | accepted | labelled | unsure | wrong vs human | rate [Wilson 95%] | <=2% and upper <=5% | wrong vs tree label (same photos) |")
    print("|---|---|---|---|---|---|---|---|")
    for name, fit in rule_families(d).items():
        if "chosen on calibration" in name:  # thresholds fitted on tree labels: not a fixed rule
            continue
        acc, pred, _ = fit(np.array([], dtype=int))
        n_acc = int(acc.sum())
        m = acc & (h >= 0)
        n, k = int(m.sum()), int((pred[m] != h[m]).sum())
        kt = int((pred[m] != d.y[m]).sum())
        u = int((acc & unsure).sum())
        if n:
            lo, hi = wilson(k, n)
            rate = f"{k / n:.1%} [{lo:.1%}, {hi:.1%}]"
            verdict = ("yes" if k / n <= 0.02 and hi <= 0.05 else "no") if n + u == n_acc else "incomplete"
        else:
            rate, verdict = "-", "incomplete" if n_acc else "-"
        print(f"| {name} | {n_acc} | {n} | {u} | {k} | {rate} | {verdict} | {kt} |")


if __name__ == "__main__":
    main()
