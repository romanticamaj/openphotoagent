"""Write one local HTML page for labelling the photos in needs_human_check_tw.csv by hand.

    python review_tw.py --set p80          # the 119 photos the rule "shipped texts, p1 >= 0.80" accepts
    python review_tw.py --set all          # all 818 rows
    python review_tw.py --set p80 --limit 20 --out C:/t/clf-eval/tw/try.html

Standard library only. The page is written OUTSIDE the repository (default <work>/review.html) and points at the
cached thumbnails in <work>/images by relative path; no image is embedded or copied. Answers stay in the browser's
localStorage (keyed by set and manifest hash) until 「下載結果」 exports human_labels_tw.csv.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).parent

# Copy of apps/api/src/opagent_api/presets/builtin/by-content-12.yaml (key, zh-TW name, zh-TW description), in the
# product's order. The spike must not import the product, and a labelling page must not move when the preset does.
CATEGORIES = [
    ("people", "人物", "以人物為主角的照片，包含自拍與合照"),
    ("landscape", "風景", "山、海、天空、田野等自然景觀"),
    ("food", "美食", "餐點、飲料、甜點與食材"),
    ("pets", "動物", "貓狗等寵物與野生動物"),
    ("documents", "文件與截圖", "收據、文件、白板與螢幕截圖"),
    ("travel", "旅行", "景點、地標與旅途中的照片"),
    ("events", "活動", "生日、婚禮、聚會、演唱會與典禮"),
    ("architecture", "建築", "建築物、街景與室內空間"),
    ("plants", "植物", "花、樹與各種植物"),
    ("transport", "交通", "汽車、機車、火車、飛機與船"),
    ("art", "藝術", "畫作、展覽、手作與藝術品"),
    ("other", "其他", "以上皆不符合或無法判斷"),
]
KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "Q", "W"]
SETS = {"p80": "shipped_p80", "all": None}


def vlm_answers(work: Path) -> dict[str, dict[str, object]]:
    out: dict[str, dict[str, object]] = {}
    for name in ("vlm_tw.json", "vlm_tw_accepted.json"):
        p = work / "out" / name
        if p.exists():
            rows = json.loads(p.read_text(encoding="utf-8"))["rows"]
            out.update({k: v for k, v in rows.items() if not v.get("error")})
    return out


def image_ref(img: Path, out: Path) -> str:
    """Relative URL from the page to the image; a file: URL when they are on different drives."""
    try:
        return Path(os.path.relpath(img, out.parent)).as_posix()
    except ValueError:
        return img.resolve().as_uri()


def build(which: str, limit: int | None, work: Path, out: Path) -> tuple[int, int]:
    manifest_bytes = (HERE / "manifest_tw.csv").read_bytes()
    sha = hashlib.sha256(manifest_bytes).hexdigest()[:16]
    with (HERE / "manifest_tw.csv").open(encoding="utf-8", newline="") as f:
        man = {r["file"]: r for r in csv.DictReader(f)}
    with (HERE / "needs_human_check_tw.csv").open(encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    want = SETS[which]
    if want:
        rows = [r for r in rows if want in r["accepted_by"].split(";")]
    if limit:
        rows = rows[:limit]
    vlm = vlm_answers(work)
    items, missing = [], 0
    for r in rows:
        m = man[r["file"]]
        img = work / "images" / r["file"]
        if not img.exists():
            missing += 1
        v = vlm.get(r["file"])
        items.append({
            "f": r["file"], "h": m["sha256_of_thumbnail"], "src": image_ref(img, out), "tree": r["tree_label"],
            "s1": r["stage1_answer_shipped_texts"], "s5": r["stage1_answer_five_sentences_other"],
            "vlm": (v.get("category") or "other") if v else None, "vp": round(float(v.get("p") or 0.0), 2) if v else None,
            "title": m["title"].removeprefix("File:"), "url": m["page_url"], "credit": f"{m['author']} · {m['licence']}",
            "suspect": r["suspect"],
        })
    data = {"set": which, "sha": sha, "cats": [{"k": k, "zh": zh, "d": d, "key": key} for (k, zh, d), key in zip(CATEGORIES, KEYS, strict=True)],
            "items": items}
    blob = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(PAGE.replace("/*DATA*/null", blob), encoding="utf-8", newline="\n")
    return len(items), missing


PAGE = r"""<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>照片類別人工確認</title>
<style>
:root{--bg:#14161a;--panel:#1c1f25;--line:#2c313a;--text:#e6e3dc;--dim:#9aa0aa;--accent:#e0b060;--ok:#8fbf8f;color-scheme:dark}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{background:var(--bg);color:var(--text);font:16px/1.5 "Microsoft JhengHei UI","Microsoft JhengHei","PingFang TC","Noto Sans TC",system-ui,sans-serif;display:grid;grid-template-columns:minmax(0,1fr) 400px;overflow:hidden}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
main{display:flex;flex-direction:column;min-width:0;height:100vh;padding:16px}
#stage{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;background:#0d0e11;border-radius:8px}
#photo{max-width:100%;max-height:100%;object-fit:contain;display:block}
#missing{color:var(--dim)}
#caption{padding-top:10px;color:var(--dim);font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#caption a{color:var(--dim)}
aside{background:var(--panel);border-left:1px solid var(--line);height:100vh;overflow-y:auto;padding:20px;display:flex;flex-direction:column;gap:18px}
h1{font-size:15px;font-weight:600;margin:0;color:var(--dim)}
h2{font-size:13px;font-weight:600;margin:0 0 8px;color:var(--dim)}
#count{font-size:30px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.2}
#count small{font-size:15px;font-weight:400;color:var(--dim);margin-left:8px}
#bar{height:4px;background:var(--line);border-radius:2px;margin-top:8px}
#bar i{display:block;height:100%;background:var(--accent);border-radius:2px;width:0}
.chips{display:flex;flex-wrap:wrap;gap:8px}
.chip{border:1px solid var(--line);border-radius:999px;padding:3px 12px;font-size:14px}
.chip b{font-weight:600}
.chip span{color:var(--dim);margin-right:6px}
#cats{display:grid;grid-template-columns:1fr 1fr;gap:8px}
button{font:inherit;color:var(--text);background:#252932;border:1px solid var(--line);border-radius:8px;padding:8px 10px;cursor:pointer;text-align:left}
button:hover{border-color:#4a515e}
#cats button{display:flex;align-items:center;gap:10px}
#cats button.chosen{border-color:var(--accent);background:#33301f}
#cats button.tree .name::after{content:"　分類樹";color:var(--dim);font-size:12px}
kbd{font:600 13px/1 ui-monospace,Consolas,monospace;min-width:24px;text-align:center;padding:5px 6px;border-radius:5px;background:#0d0e11;border:1px solid var(--line);color:var(--accent)}
.row{display:flex;gap:8px;flex-wrap:wrap}
.row button{display:flex;align-items:center;gap:8px}
#answer{min-height:24px;font-size:14px;color:var(--ok)}
#left{font-size:13px;color:var(--dim);line-height:1.8}
#msg{font-size:13px;color:var(--dim);min-height:20px}
#desc{font-size:13px;color:var(--dim);margin-top:8px;line-height:1.7}
@media (max-width:900px){body{grid-template-columns:1fr;overflow:auto}main{height:60vh}aside{height:auto;border-left:0}}
</style>
</head>
<body>
<main>
  <div id="stage"><img id="photo" alt=""><div id="missing" hidden>找不到這張圖片</div></div>
  <div id="caption"></div>
</main>
<aside>
  <div>
    <h1 id="setname"></h1>
    <div id="count" aria-live="polite"></div>
    <div id="bar"><i></i></div>
  </div>
  <div>
    <h2>目前的答案</h2>
    <div class="chips" id="chips"></div>
  </div>
  <div>
    <h2>這張照片是哪一類？</h2>
    <div id="cats"></div>
    <div id="answer"></div>
  </div>
  <div class="row">
    <button id="b-ok"><kbd>Enter</kbd>分類樹是對的</button>
    <button id="b-skip"><kbd>S</kbd>不確定</button>
    <button id="b-prev"><kbd>⌫</kbd>上一張</button>
  </div>
  <div>
    <h2>還沒標的（依分類樹）</h2>
    <div id="left"></div>
  </div>
  <div>
    <div class="row">
      <button id="b-export">下載結果</button>
      <button id="b-import">匯入先前的結果</button>
      <input id="file" type="file" accept=".csv,text/csv" hidden>
    </div>
    <div id="msg" aria-live="polite"></div>
    <div id="desc">← → 只換張，不作答。答案存在這個瀏覽器裡，關掉再開會接著做。</div>
  </div>
</aside>
<script>
const D = /*DATA*/null;
const STORE = 'opa-review-tw:' + D.set + ':' + D.sha;
const zh = Object.fromEntries(D.cats.map(c => [c.k, c.zh]));
const byKey = Object.fromEntries(D.cats.map(c => [c.key.toLowerCase(), c.k]));
const valid = new Set([...D.cats.map(c => c.k), 'unsure']);
const $ = id => document.getElementById(id);
let state = {answers: {}, pos: 0};
try { const s = JSON.parse(localStorage.getItem(STORE) || 'null'); if (s && s.answers) state = s; } catch (e) {}
const N = D.items.length;
function save() { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { $('msg').textContent = '無法儲存到瀏覽器，請先下載結果。'; } }
function done() { return D.items.filter(it => state.answers[it.f]).length; }
function name(k) { return k === 'unsure' ? '不確定' : (zh[k] || k); }
function chip(label, value) {
  const c = document.createElement('div'); c.className = 'chip';
  const s = document.createElement('span'); s.textContent = label;
  const b = document.createElement('b'); b.textContent = value;
  c.append(s, b); return c;
}
function render() {
  if (state.pos < 0) state.pos = 0;
  if (state.pos > N) state.pos = N;
  const n = done();
  $('bar').firstElementChild.style.width = (N ? 100 * n / N : 0) + '%';
  const left = {};
  for (const it of D.items) if (!state.answers[it.f]) left[it.tree] = (left[it.tree] || 0) + 1;
  $('left').textContent = D.cats.filter(c => left[c.k]).map(c => c.zh + ' ' + left[c.k]).join('　·　') || '全部標完了';
  const it = D.items[state.pos];
  const end = !it;
  $('photo').hidden = end; $('missing').hidden = true;
  $('chips').replaceChildren();
  for (const b of $('cats').children) b.classList.remove('chosen', 'tree');
  if (end) {
    $('count').textContent = '已到最後';
    const sm = document.createElement('small'); sm.textContent = '已標 ' + n + ' / ' + N; $('count').append(sm);
    $('caption').textContent = n === N ? '全部標完了，請按「下載結果」。' : '還有 ' + (N - n) + ' 張沒標，按 ⌫ 往回。';
    $('answer').textContent = '';
    return;
  }
  $('count').textContent = (state.pos + 1) + ' / ' + N;
  const sm = document.createElement('small'); sm.textContent = '已標 ' + n; $('count').append(sm);
  $('photo').src = it.src; $('photo').alt = it.title;
  const cap = $('caption'); cap.replaceChildren();
  const a = document.createElement('a'); a.href = it.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = it.title; a.tabIndex = -1;
  cap.append(a, '　' + it.credit);
  $('chips').append(chip('分類樹', name(it.tree)), chip('SigLIP2', name(it.s1)));
  if (it.s5 && it.s5 !== it.s1) $('chips').append(chip('SigLIP2 五句', name(it.s5)));
  if (it.vlm) $('chips').append(chip('VLM', name(it.vlm) + (it.vp ? ' ' + Math.round(it.vp * 100) + '%' : '')));
  if (it.suspect) $('chips').append(chip('機械標記', it.suspect));
  const ans = state.answers[it.f];
  for (const b of $('cats').children) {
    if (b.dataset.k === it.tree) b.classList.add('tree');
    if (b.dataset.k === ans) b.classList.add('chosen');
  }
  $('answer').textContent = ans ? '已標：' + name(ans) : '';
  const nx = D.items[state.pos + 1]; if (nx) { new Image().src = nx.src; }
}
function answer(k) {
  const it = D.items[state.pos]; if (!it) return;
  state.answers[it.f] = k; state.pos += 1; save(); render();
}
function go(d) { state.pos += d; save(); render(); }
function csvCell(s) { s = String(s); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function exportCsv() {
  const lines = ['file,sha256_of_thumbnail,human_label,tree_label'];
  for (const it of D.items) { const a = state.answers[it.f]; if (a) lines.push([it.f, it.h, a, it.tree].map(csvCell).join(',')); }
  const blob = new Blob([lines.join('\n') + '\n'], {type: 'text/csv;charset=utf-8'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'human_labels_tw.csv';
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  $('msg').textContent = '已下載 ' + (lines.length - 1) + ' 筆。';
}
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.length > 1 || row[0]) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.length > 1 || row[0]) rows.push(row);
  return rows;
}
function importCsv(text) {
  const rows = parseCsv(text.replace(/^\ufeff/, '')); if (!rows.length) { $('msg').textContent = '檔案是空的。'; return; }
  const head = rows[0]; const fi = head.indexOf('file'), hi = head.indexOf('sha256_of_thumbnail'), li = head.indexOf('human_label');
  if (fi < 0 || li < 0) { $('msg').textContent = '這不是先前下載的結果檔。'; return; }
  const known = Object.fromEntries(D.items.map(it => [it.f, it]));
  let ok = 0, skipped = 0;
  for (const r of rows.slice(1)) {
    const it = known[r[fi]];
    if (!it || !valid.has(r[li]) || (hi >= 0 && r[hi] && r[hi] !== it.h)) { skipped++; continue; }
    state.answers[it.f] = r[li]; ok++;
  }
  const first = D.items.findIndex(it => !state.answers[it.f]); state.pos = first < 0 ? N : first;
  save(); render();
  $('msg').textContent = '已匯入 ' + ok + ' 筆' + (skipped ? '，略過 ' + skipped + ' 筆（不在這一組或內容不符）' : '') + '。';
}
$('setname').textContent = '照片類別人工確認　' + (D.set === 'p80' ? '機率 ≥ 0.80 這一條' : '全部待確認') + '（' + N + ' 張）';
for (const c of D.cats) {
  const b = document.createElement('button'); b.dataset.k = c.k; b.title = c.d;
  const k = document.createElement('kbd'); k.textContent = c.key;
  const s = document.createElement('span'); s.className = 'name'; s.textContent = c.zh;
  b.append(k, s); b.addEventListener('click', () => { b.blur(); answer(c.k); });
  $('cats').append(b);
}
$('b-ok').addEventListener('click', e => { e.currentTarget.blur(); const it = D.items[state.pos]; if (it) answer(it.tree); });
$('b-skip').addEventListener('click', e => { e.currentTarget.blur(); answer('unsure'); });
$('b-prev').addEventListener('click', e => { e.currentTarget.blur(); go(-1); });
$('b-export').addEventListener('click', exportCsv);
$('b-import').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', e => { const f = e.target.files[0]; if (f) f.text().then(importCsv); e.target.value = ''; });
$('photo').addEventListener('error', () => { $('photo').hidden = true; $('missing').hidden = false; });
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const onButton = e.target instanceof HTMLButtonElement;
  if (e.key === 'Enter' || e.key === ' ') { if (onButton) return; if (e.key === 'Enter') { e.preventDefault(); const it = D.items[state.pos]; if (it) answer(it.tree); } return; }
  if (e.key === 'Backspace' || e.key === 'ArrowLeft') { e.preventDefault(); go(-1); return; }
  if (e.key === 'ArrowRight') { e.preventDefault(); go(1); return; }
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); answer('unsure'); return; }
  if (byKey[k]) { e.preventDefault(); answer(byKey[k]); }
});
if (state.pos >= N || state.answers[(D.items[state.pos] || {}).f]) { const first = D.items.findIndex(it => !state.answers[it.f]); state.pos = first < 0 ? N : first; }
render();
</script>
</body>
</html>
"""


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--set", choices=sorted(SETS), default="p80", dest="which")
    ap.add_argument("--limit", type=int)
    ap.add_argument("--work", default="C:/t/clf-eval/tw", help="where fetch_tw.py cached the thumbnails (<work>/images)")
    ap.add_argument("--out", help="default <work>/review.html")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    work = Path(a.work)
    out = Path(a.out) if a.out else work / "review.html"
    if HERE.parent.parent.resolve() in out.resolve().parents:
        sys.exit("refusing to write the page inside the repository: it points at images that must stay outside it")
    n, missing = build(a.which, a.limit, work, out)
    print(f"wrote {out}  photos {n}  images missing {missing}")
    print(f"open  {out.resolve().as_uri()}")


if __name__ == "__main__":
    main()
