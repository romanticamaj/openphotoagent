"""Print the markdown tables of docs/research/classifier-eval-2026-12.md from <work>/out/results.json."""

from __future__ import annotations

import json
import sys
from pathlib import Path

R = json.loads((Path(sys.argv[1] if len(sys.argv) > 1 else "C:/t/clf-eval") / "out" / "results.json").read_text(encoding="utf-8"))


def pct(x: float) -> str:
    return "—" if x != x else f"{100 * x:.1f}%"


def ci(c: list[float], signed: bool = False) -> str:
    f = "{:+.1f}" if signed else "{:.1f}"
    return f"[{f.format(100 * c[0])}, {f.format(100 * c[1])}]"


def ms(x: float) -> str:
    return f"{x:,.0f}"


print("### T1 baseline and models (all / held-out)\n")
print("| 方法 | 全部 120 張：正確率 [95% 區間] | macro-F1 | 保留組 59 張：正確率 | 自動接受比例（其中正確） | 自動接受但錯 | 送 VLM 比例 | 每張中位數／p90（ms） | VRAM 增量（MiB） |")
print("|---|---|---|---|---|---|---|---|---|")
b = R["baseline"]["siglip_alone"]
print(f"| SigLIP2 單獨（現行門檻） | {pct(b['all']['acc'])} {ci(b['all']['acc_ci'])} | {b['all']['macro_f1']:.3f} | {pct(b['held']['acc'])} | {pct(b['all']['auto_accepted'])}（{pct(b['all']['accepted_acc'])}） | {b['all']['wrong_auto_accepted']} | 0% | {ms(b['latency']['median_ms'])}／{ms(b['latency']['p90_ms'])} | 見內文 |")
print(f"| SigLIP2 單獨（只看第一名，不套門檻，11 類） | {pct(b['all']['argmax_acc_real_only'])}（109 張） | | {pct(b['held']['argmax_acc_real_only'])} | | | | | |")
for n, m in R["models"].items():
    v, c = m["vlm_alone"], m["cascade"]
    print(f"| {n}：VLM 單獨 | {pct(v['all']['raw_acc'])} {ci(v['all']['raw_acc_ci'])} | {v['all']['raw_macro_f1']:.3f} | {pct(v['held']['raw_acc'])} | {pct(v['all']['auto_accepted'])}（{pct(v['all']['accepted_acc'])}） | {v['all']['wrong_auto_accepted']} | 100% | {ms(m['vlm_latency']['median_ms'])}／{ms(m['vlm_latency']['p90_ms'])} | {m['vram']['delta_mib']}（峰值 {m['vram']['peak_mib']}） |")
    print(f"| {n}：串接（現行規則） | {pct(c['all']['acc'])} {ci(c['all']['acc_ci'])} | {c['all']['macro_f1']:.3f} | {pct(c['held']['acc'])} | {pct(c['all']['auto_accepted'])}（{pct(c['all']['accepted_acc'])}） | {c['all']['wrong_auto_accepted']} | {pct(c['all']['vlm_fraction'])} | {ms(m['cascade_latency']['median_ms'])}／{ms(m['cascade_latency']['p90_ms'])} | |")
    print(f"<!-- {n}: errors={m['errors']} load_s={m['load_s']} conf={m['confidence_sources']} -->")

if "real_cascade" in R:
    print("\n### real cascade\n")
    print(json.dumps(R["real_cascade"], ensure_ascii=False))

print("\n### T2 diff vs shipped Qwen3-VL-8B (paired bootstrap)\n")
print("| 比較 | 全部 120 張差距 [95% 區間] | 保留組差距 [95% 區間] |")
print("|---|---|---|")
for k, v in R.get("diff_vs_shipped", {}).items():
    print(f"| {k} | {100 * v['all']['diff']:+.1f} {ci(v['all']['ci'], True)} | {100 * v['held']['diff']:+.1f} {ci(v['held']['ci'], True)} |")

print("\n### T3 SigLIP2 text variants (argmax over 11 classes; images labelled other excluded)\n")
print("| 文字寫法／合併方式 | 調整組（55 張） | 保留組（54 張） | 保留組與現行差距 [95% 區間] |")
print("|---|---|---|---|")
for k, v in R["siglip_variants"]["table"].items():
    print(f"| {k} | {pct(v['tune_argmax_real'])} | {pct(v['held_argmax_real'])} | {100 * v['held_diff_vs_shipped']:+.1f} {ci(v['held_diff_ci'], True)} |")
print("chosen:", R["siglip_variants"]["chosen_on_tune"])
print("curated+other (12 classes):", {k: (pct(v["acc"]), round(v["macro_f1"], 3)) for k, v in R["siglip_variants"]["curated_with_other_class"].items()})

print("\n### T4 VLM prompt variants\n")
print("| 提示寫法 | 調整組 | 保留組 | 保留組差距 [95% 區間] | 全部差距區間 | 中位數／p90（ms） |")
print("|---|---|---|---|---|---|")
for k, v in R.get("vlm_prompt_variants", {}).get("table", {}).items():
    print(f"| {k} | {pct(v['tune'])} | {pct(v['held'])} | {100 * v['held_diff_vs_shipped']:+.1f} {ci(v['held_diff_ci'], True)} | {ci(v['all_diff_ci'], True)} | {ms(v['latency']['median_ms'])}／{ms(v['latency']['p90_ms'])} |")
print("chosen:", R.get("vlm_prompt_variants", {}).get("chosen_on_tune"))
for n, m in R["models"].items():
    if "top2_hit" in m:
        print("top2 hit:", {k: pct(v) for k, v in m["top2_hit"].items()})

F = R.get("fusion")
if F:
    print("\n### T5 fusion\n")
    print("| 設定 | 調整組正確率 | 保留組正確率 | 與現行差距區間 | 保留組送 VLM | 保留組自動接受（其中正確） | 自動接受但錯 | 保留組平均每張（ms） |")
    print("|---|---|---|---|---|---|---|---|")
    s = F["shipped"]
    print(f"| 現行（shipped 文字、T=0.05、τ=0.90、margin=0.15） | {pct(s['tune']['acc'])} | {pct(s['held']['acc'])} | — | {pct(s['held']['vlm_fraction'])} | {pct(s['held']['auto_accepted'])}（{pct(s['held']['accepted_acc'])}） | {s['held']['wrong_auto_accepted']} | |")

    def row(name: str, g: dict) -> None:
        h = g["held"]
        print(f"| {name}：{g['variant']}、T={g['T']}、τ={g['tau']}、margin={g['margin']} | {pct(g['tune_acc'])} | {pct(g['held_acc'])} | {ci(g['held_diff_ci'], True)} | {pct(g['held_vlm_fraction'])} | {pct(h['auto_accepted'])}（{pct(h['accepted_acc'])}） | {h['wrong_auto_accepted']} | {ms(g['held_mean_ms'])} |")

    row("調整組正確率最高", F["best_accuracy_on_tune"])
    row("調整組不輸現行且最少送 VLM", F["cheapest_no_worse_on_tune"])
    for k, g in F["cheapest_no_worse_per_text_variant"].items():
        row(f"同上，限定文字 {k}", g)
    print("\nVLM judged alone when routed:", {k: (pct(v["acc"]), pct(v["auto_accepted"]), pct(v["accepted_acc"]), v["wrong_auto_accepted"]) for k, v in F["vlm_judged_alone_when_routed"].items()})
    print("accept sweep (held):", [(a["accept"], pct(a["held"]["auto_accepted"]), pct(a["held"]["accepted_acc"]), a["held"]["wrong_auto_accepted"]) for a in F["accept_threshold_sweep"]])
    print("top2 tiebreak:", F.get("top2_tiebreak_by_embedding"))

E = R.get("embedding_alone_grid")
if E:
    g = E["chosen_on_tune"]
    print("\n### T6 embedding alone\n")
    print("max p shipped:", E["max_p_shipped"])
    print("chosen:", g["variant"], g["T"], "tune", pct(g["tune_acc"]), "held", pct(g["held"]["acc"]), ci(g["held"]["acc_ci"]), "diff", f"{100 * g['held_diff_vs_shipped']:+.1f}", ci(g["held_diff_ci_vs_shipped"], True),
          "auto", pct(g["held"]["auto_accepted"]), pct(g["held"]["accepted_acc"]), g["held"]["wrong_auto_accepted"])
    for g in E["table"]:
        if g["variant"] in ("shipped", "shipped_lower", "curated") :
            print("  ", g["variant"], g["T"], "tune", pct(g["tune_acc"]), "held", pct(g["held"]["acc"]), "auto", pct(g["held"]["auto_accepted"]), pct(g["held"]["accepted_acc"]), g["held"]["wrong_auto_accepted"])

print("\n### coverage curves (all 120)\n")
print("siglip shipped:", [(c["threshold"], pct(c["covered"]), pct(c["accuracy"])) for c in R["baseline"]["siglip_alone"]["coverage"]])
for n, m in R["models"].items():
    print(n, "vlm:", [(c["threshold"], pct(c["covered"]), pct(c["accuracy"])) for c in m["vlm_coverage"]])
    print(n, "cascade:", [(c["threshold"], pct(c["covered"]), pct(c["accuracy"])) for c in m["cascade_coverage"]])

print("\n### confusion (rows = truth), shipped VLM alone and SigLIP argmax\n")
for name, cm in (("siglip argmax", R["baseline"]["siglip_alone"]["confusion_argmax"]),
                 *[(n + " vlm", m["vlm_confusion"]) for n, m in R["models"].items() if n.endswith("-shipped")]):
    print(name)
    for t, row_ in cm.items():
        wrong = {k: v for k, v in row_.items() if k != t}
        print(f"  {t}: 正確 {row_.get(t, 0)}/{sum(row_.values())}" + (f"；錯到 {wrong}" if wrong else ""))
