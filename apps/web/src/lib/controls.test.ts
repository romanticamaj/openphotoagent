// Round 156, the native controls: default disclosure triangles, raw checkboxes and a legend sitting in its fieldset's
// border, each a little different on every page. One look for each, drawn once in studio.css for the whole app.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = `${process.cwd()}/src`;
const read = (f: string) => readFileSync(join(root, f), "utf-8");
// comments go, except the one-line labels that name a media block
const flat = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, (c) => (/^\/\* [a-z ]+ \*\/$/.test(c) ? c : "")).replace(/\s+/g, " ");
const studio = flat(read("studio.css"));
function walk(dir: string, ext: string, out: string[] = []): string[] {
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(p, ext, out);
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}
const sheets = ["styles.css", "studio.css", ...walk("features", ".css"), ...walk("components", ".css")];

describe("one disclosure, one checkbox, one fieldset", () => {
  it("[SHELL-007] 每個可展開的列（details › summary）都是同一個樣子：不畫瀏覽器的三角形，前面是一個箭頭，展開時轉 90°；hover 與鍵盤焦點看得出來；轉動 150 ms 且只在沒有要求減少動態時", () => {
    expect(studio).toContain(":where(summary) { list-style: none; border-radius: var(--radius-sm); }");
    expect(studio).toContain(":where(summary)::-webkit-details-marker { display: none; }");
    const chevron = studio.match(/:where\(summary\)::before \{([^}]*)\}/)?.[1] ?? "";
    expect(chevron).toMatch(/content: "";/);
    expect(chevron).toMatch(/border-right: 1\.5px solid currentColor; border-bottom: 1\.5px solid currentColor;/);
    expect(chevron).toMatch(/rotate: -45deg;/);
    expect(studio).toContain(":where(details[open]) > :where(summary)::before { rotate: 45deg; }");
    expect(studio).toContain(":where(summary):hover { color: var(--text); }");
    expect(studio).toContain(":where(summary):focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }");
    expect(studio).toContain("@media (prefers-reduced-motion: no-preference) { /* controls */ :where(summary)::before { transition: rotate 150ms var(--ease-out); } }");
    expect(studio.match(/summary\)::before \{[^}]*transition/g)).toHaveLength(1);
    // no page draws a marker of its own or brings the native one back
    for (const file of sheets) expect(flat(read(file)), file).not.toMatch(/summary[^{}]*\{[^}]*list-style(-type)?:\s*(?!\s|none)/);
  });

  it("[SHELL-008] 核取方塊全站一個樣子：18 px、強調色、看得到的焦點外框；沒有頁面另外給它 16 px", () => {
    expect(studio).toContain(':where(input[type="checkbox"]) { flex: none; width: 18px; height: 18px; accent-color: var(--accent); }');
    expect(studio).toContain(':where(input[type="checkbox"]):focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }');
    for (const file of sheets.filter((f) => f !== "studio.css")) {
      for (const m of flat(read(file)).matchAll(/([^{}]*checkbox[^{}]*)\{([^}]*)\}/g)) {
        expect(m[2], `${file}: ${m[1].trim()}`).not.toMatch(/(^|[;\s])(width|height):\s*(1[0-7]px|0?\.\d+rem|1rem)/);
      }
    }
  });

  it("[SHELL-009] fieldset 的標題不騎在邊框上：legend 是框內的第一行（整列寬、下方留白），框線與留白由各頁決定", () => {
    expect(studio).toContain(":where(fieldset) { min-width: 0; }");
    expect(studio).toContain(":where(fieldset) > :where(legend) { float: left; width: 100%; padding: 0; margin-bottom: 8px; font-weight: 600; }");
    expect(studio).toContain(":where(fieldset) > :where(legend) + * { clear: both; }");
    // 工作區設定 no longer pads its legend to cut the border
    expect(read("features/mcp/IntegrationsPage.tsx")).not.toMatch(/<legend className="px-1/);
  });
});

describe("three button sizes", () => {
  /** A selector that ends at something pressed: a button, a link drawn as one, or a class named as one. */
  const pressed = (selector: string) =>
    selector.split(",").some((part) => /((^|[\s>+~(,])(button|a)(?![\w-])|\.btn\b|-action\b|-primary\b|-switch\b|-import\b|-back\b)[^\s>+~]*$/.test(part.trim()));
  /** Controls that keep a height of their own, each with its reason. A new button does not belong here. */
  const SPECIAL: Record<string, string> = {
    "styles.css: .filmstrip button": "a thumbnail of the filmstrip, not a button with a label",
    'styles.css: .toolbar :is(button, input, select):not(:is(.trash-popover, [role="menu"], [role="dialog"], [role="listbox"], .toast) *)': "2rem is --control-sm; the literal is pinned by SRCH-UI-057",
    "styles.css: .labels-popover button": "2rem is --control-sm; the literal is pinned by SRCH-UI-057",
    "studio.css: .sidenav a": "a row of the navigation, sized with the rail",
    // Changed in UX round 156-7: two entries for the 模型 page's 40 px rows stood here. 40 is not a size of the scale
    // (the reviewer still counted eight heights); those rows are --control-md now, fields and buttons alike (SHELL-016)
    "features/models/models.css: .model-rating .model-action": "a link inside a line of text",
    "features/onboarding/first-look.css: .first-steps .first-start": "the one call to action of the first run",
  };

  it("[SHELL-012] 按鈕只有三種高度：sm 32、md 36、lg 44，定義一次；共用的 Button 有 size；樣式表不再自己寫按鈕高度（UX 稽核 156：30～44 px 七種）", () => {
    expect(studio).toMatch(/:root \{[^}]*--control-sm: 32px; --control-md: 36px; --control-lg: 44px;/);
    expect(studio).toContain(".btn-sm { min-height: var(--control-sm); } .btn-md { min-height: var(--control-md); } .btn-lg { min-height: var(--control-lg); }");
    const offenders: string[] = [];
    for (const file of sheets) {
      for (const m of read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = m[1].trim().replace(/\s+/g, " ");
        if (!pressed(selector) || `${file}: ${selector}` in SPECIAL) continue;
        for (const d of m[2].matchAll(/(?<![-\w])(min-height|height)\s*:\s*([^;]+)/g)) {
          const v = d[2].trim();
          const px = /^[\d.]+px$/.test(v) ? parseFloat(v) : /^[\d.]+rem$/.test(v) ? parseFloat(v) * 16 : null;
          if (px !== null && px >= 26 && px <= 48) offenders.push(`${file}: ${selector} { ${d[1]}: ${v} }`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("fields stand on the same scale as buttons", () => {
  const rulesOf = (file: string) => [...read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim().replace(/\s+/g, " "), body: m[2] }));
  /** A selector that ends at a field: a select, or an input that takes text (not a checkbox, radio or slider). */
  const field = (selector: string) =>
    selector.split(",").some((part) => /(^|[\s>+~(,])(select|input)(?![\w-])[^\s>+~]*$/.test(part.trim()) && !/checkbox|radio|range/.test(part));
  /** Fields that keep a size of their own, each with its reason. */
  const OWN_FIELD: Record<string, string> = {
    "studio.css: .search-field input": "30 px inside the 13 px search box, pinned by SRCH-UI-083",
    'styles.css: .toolbar :is(button, input, select):not(:is(.trash-popover, [role="menu"], [role="dialog"], [role="listbox"], .toast) *)': "2rem is --control-sm; the literal is pinned by SRCH-UI-057",
    "features/ask/assistant.css: .ask-panel form:not(.ask-draft) input, .ask-panel .ask-draft input": "44 px is --control-lg: the question field is the panel's one large control",
  };

  it("[SHELL-016] 共用的 Button 不論有沒有邊框都是同一個高度（稽核 156-7：「核准並開始」36 px 旁的「捨棄計畫」38 px）；畫成按鈕的連結也是；功能頁不再用 py-*／min-h-* 自己湊按鈕高度", () => {
    // the height is the scale's min-height; the block padding is small enough that a 1 px border does not add to it
    expect(studio).toContain(".btn { box-sizing: border-box; padding-block: 4px; }");
    expect(studio).toContain("a.btn { display: inline-flex; align-items: center; justify-content: center; }");
    const files = [...walk("features", ".tsx"), ...walk("components", ".tsx"), "router.tsx"].filter((f) => !/\.(test|stories)\./.test(f) && f !== "components/Button.tsx");
    const adHoc: string[] = [];
    for (const f of files) {
      for (const m of read(f).matchAll(/<(button|select|Link|a)\b[^>]*?className="([^"]*)"/g)) {
        const cls = m[2].split(/\s+/);
        if (cls.includes("btn")) continue;
        // drawn as a button (a fill or a border) and given a height by padding, or any control with a literal height
        const drawn = cls.some((c) => /^bg-\[var\(--(accent|danger)\)\]$/.test(c) || c === "border");
        if ((drawn && cls.some((c) => /^py-/.test(c))) || cls.some((c) => /^(min-)?h-(\d|\[)/.test(c))) adHoc.push(`${f}: <${m[1]} className="${m[2]}">`);
      }
    }
    expect(adHoc).toEqual([]);
  });

  it("[SHELL-017] 下拉選單與文字欄位和旁邊的按鈕同一個高度（--control-md，工具列裡 --control-sm），樣子只畫一次；功能頁的樣式表不再給它們自己的高度或上下留白（稽核 156-7：29／39／41 px）；radio 與核取方塊同一個大小、強調色與焦點外框", () => {
    const FIELD = ':where(select, input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"], [type="hidden"])):not(:where(.search-field *, .ask-photo-field *))';
    expect(studio).toContain(`${FIELD} { box-sizing: border-box; min-height: var(--control-md); }`);
    expect(studio).toContain(":where(select) { padding-block: 0; padding-inline: 10px; border: 1px solid var(--border); border-radius: var(--radius-sm); background-color: var(--surface); color: var(--text); }");
    expect(studio).toContain(":where(select):focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }");
    expect(studio).toContain(".toolbar :where(select, input), :where(select, input).control-sm { min-height: var(--control-sm); }");
    expect(studio).toContain(':where(input[type="radio"]) { flex: none; width: 18px; height: 18px; accent-color: var(--accent); }');
    expect(studio).toContain(':where(input[type="radio"]):focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }');
    const offenders: string[] = [];
    for (const file of sheets) {
      for (const { selector, body } of rulesOf(file)) {
        if (!field(selector) || `${file}: ${selector}` in OWN_FIELD) continue;
        for (const d of body.matchAll(/(?<![-\w])(min-height|height)\s*:\s*([^;]+)/g)) {
          const v = d[2].trim();
          const px = /^[\d.]+px$/.test(v) ? parseFloat(v) : /^[\d.]+rem$/.test(v) ? parseFloat(v) * 16 : null;
          if (px !== null && px >= 26 && px <= 48) offenders.push(`${file}: ${selector} { ${d[1]}: ${v} }`);
        }
        // a select's height is the scale's: block padding would add to it (39 and 41 px came from here)
        if (/select/.test(selector)) {
          for (const d of body.matchAll(/(?<![-\w])padding(-block)?\s*:\s*([^;]+)/g)) {
            const block = d[2].trim().split(/\s+/)[0];
            if (!/^0(px|rem)?$/.test(block)) offenders.push(`${file}: ${selector} { ${d[0].trim()} }`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
    // no page sizes a radio of its own
    for (const file of sheets.filter((f) => f !== "studio.css")) {
      for (const { selector, body } of rulesOf(file)) {
        if (/radio/.test(selector)) expect(body, `${file}: ${selector}`).not.toMatch(/(^|[;\s])(width|height):\s*1[0-7]px/);
      }
    }
  });
});

describe("the radius tokens", () => {
  /** Corners that are not one of the tokens, each with its reason. */
  const OWN_RADIUS: Record<string, string> = {
    "studio.css: .studio-search": "13 px: the search box, pinned with its inner 8 px by SRCH-UI-083 (concentric: 13 − 1 − 4)",
    "studio.css: .search-field input": "8 px: concentric with the search box, pinned by SRCH-UI-083",
  };

  it("[SHELL-014] 圓角只用 --radius-photo／sm／md／lg（4、6、10、16 px）或整圓；樣式表不再寫 5～17 px 的其他數字，元件也不用 rounded-lg／rounded-xl（UX 稽核 156：4～14 px 十幾種）", () => {
    const offenders: string[] = [];
    for (const file of sheets) {
      for (const m of read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = m[1].trim().replace(/\s+/g, " ");
        if (`${file}: ${selector}` in OWN_RADIUS) continue;
        for (const d of m[2].matchAll(/(?<![-\w])border-radius\s*:\s*([^;]+)/g)) {
          const odd = d[1].split(/[\s/]+/).filter((v) => /^[\d.]+px$/.test(v)).map(parseFloat).filter((n) => n >= 3 && n <= 20);
          if (odd.length) offenders.push(`${file}: ${selector} { border-radius: ${d[1].trim()} }`);
        }
      }
    }
    expect(offenders).toEqual([]);
    const inTsx = [...walk("features", ".tsx"), ...walk("components", ".tsx")]
      .filter((f) => !/\.(test|stories)\./.test(f))
      .filter((f) => /\brounded-(md|lg|xl|2xl|\[\d+px\])(?![\w-])/.test(read(f)));
    expect(inTsx).toEqual([]);
  });
});

describe("a phone, or any touch screen", () => {
  const touch = studio.slice(studio.indexOf("@media (max-width: 720px), (pointer: coarse) { /* touch targets */"));

  it("[VIEW-115] 觸控或窄螢幕時可按範圍 ≥ 44 px、畫出來的大小不變：篩選晶片、「今天先不看」、「查看模型」、整合頁與分類頁的核取方塊（UX 稽核 156：24、32、16、16、18 px）", () => {
    // Changed in UX round 156-8 (the reviewer measured the chips' targets at 30 px): these three assertions had
    // .facet-chip in the ::after rule and gave its row 10 px of padding for the overlay. The row scrolls sideways,
    // which clips the overlay whatever the padding; a chip is 44 px tall itself on a touch screen now (SHELL-019).
    expect(touch).toContain(":is(.on-this-day > div:first-child button, #search-why, .touch-link) { position: relative; }");
    // side by side: taller only, so no button takes its neighbour's press
    expect(touch).toContain(":is(.on-this-day > div:first-child button, .touch-link)::after { content: \"\"; position: absolute; top: 50%; left: 0; width: 100%; height: max(100%, 44px); translate: 0 -50%; }");
    // 查看模型 already draws its narrow-screen arrow in ::after
    expect(touch).toContain("#search-why::before { content: \"\"; position: absolute; top: 50%; left: 50%; width: max(100%, 44px); height: max(100%, 44px); translate: -50% -50%; }");
    expect(touch).toContain(".facet-chip { min-height: var(--control-lg); }");
    expect(touch).not.toContain(".facet-row {");
    // a checkbox is pressed through its label
    expect(touch).toContain('.connections label:has(> input[type="checkbox"]) { min-height: 44px; }');
    expect(flat(read("features/explore/classification.css"))).toMatch(/@media \(max-width: ?720px\), ?\(pointer: ?coarse\) \{ \.classify-check \{ width: ?2\.75rem; height: ?2\.75rem; \} \}/);
    expect(read("features/videos/VideosPage.tsx").match(/<Link to="\/models" className="touch-link">/g)).toHaveLength(2);
  });

  it("[VIEW-116] 數字與單位、時間不在中間斷行：「VRAM 15.9 GB」「上午 03:01」各自在一個不換行的 span 裡（UX 稽核 156：390 px 時斷成兩行）", () => {
    const models = read("features/models/ModelsPage.tsx");
    expect(models).toMatch(/<span className="whitespace-nowrap">\{t\("models\.vram", \{ gb: memory\(hw\.vram_gb\) \}\)\}<\/span>/);
    expect(models).toMatch(/<span className="whitespace-nowrap">\{t\("models\.ram", \{ gb: memory\(hw\.ram_gb\) \}\)\}<\/span>/);
    // Changed in UX round 156-7: this read `new Date(op.finished_at).toLocaleTimeString(` in the span. The time is
    // written by the shared date module now (I18N-013); the span that keeps it on one line is what this test is about.
    expect(read("features/activity/ActivityCenter.tsx")).toMatch(/<span className="whitespace-nowrap">\{formatDate\(op\.finished_at, "time", /);
    expect(read("features/system/DoctorPage.tsx")).toMatch(/data-testid="doctor-checked-at" className="tnum whitespace-nowrap"/);
  });
});

describe("every control on a touch screen", () => {
  const every = studio.slice(studio.indexOf("@media (max-width: 720px), (pointer: coarse) { /* every control */"));
  // the selection bar is excluded and its buttons are 44 px themselves: an overlay there inflated scrollHeight, which
  // ASK-COPY-005 measures for wrapped text
  const CONTROL = '.shell :where(button, summary, a, label:has(> input:is([type="checkbox"], [type="radio"]))):not(:where(.tile, .share-hold, #search-why, .lightbox *, .timeline-batch *, :is(p, dd, figcaption, .page-lede) > a, a.text-link))';

  it("[SHELL-015] 觸控或窄螢幕時，頁框裡每個按鈕、連結、可展開的列與核取方塊的標籤都有 ≥ 44 px 高的可按範圍（同一組規則、畫出來的大小不變），只有圖示的按鈕寬也 ≥ 44 px；文字裡的連結除外；資料夾列與下拉選單本身 44 px 高（UX 稽核 156-7：34×34、30×32、24×19、65×18、18×18、30 px 高）", () => {
    expect(every.startsWith("@media (max-width: 720px), (pointer: coarse) { /* every control */ @layer base {")).toBe(true);
    // in the base layer: a control that says where it stands (absolute, sticky) or draws its own ::after keeps it
    expect(every).toContain(`${CONTROL} { position: relative; }`);
    expect(every).toContain(`${CONTROL}::after { content: ""; position: absolute; top: 50%; left: 0; width: 100%; height: max(100%, 44px); translate: 0 -50%; }`);
    // side by side they stay as wide as drawn; an icon alone gets the width too
    expect(every).toContain('.shell :where(.icon-button, .panel-close, .chip-remove):not(:where(.lightbox *))::after { left: 50%; width: max(100%, 44px); translate: -50% -50%; }');
    // a control inside another's target (a link in a checkbox's label) is still the one pressed
    expect(every).toContain(".shell :where(summary, label) :where(a, button, select, input, textarea) { position: relative; z-index: 1; }");
    // rows of a list would overlap each other's targets: they are 44 px themselves, as is a select
    expect(every).toContain(".shell :where(.folder-row, select) { min-height: var(--control-lg); }");
    expect(every).toContain(".shell .timeline-batch :where(button, a) { min-height: var(--control-lg); }");
    // the one rule set: no second generic block
    expect(studio.match(/\/\* every control \*\//g)).toHaveLength(1);
  });

  it("[ACT-UI-033] 活動列右側的「狀態 · 時間」不在中間斷行（UX 稽核 156-7：「等你核准 · 上午05:02」斷成兩行）", () => {
    expect(read("features/activity/ActivityCenter.tsx")).toMatch(/const when = \(\s*<span className="tnum whitespace-nowrap text-xs text-\[var\(--text-muted\)\]">/);
  });
});

describe("a photo tile", () => {
  it("[VIEW-117] 圖庫與搜尋結果的縮圖用同一個圓角（--tile-radius，定義一次；手機上一起變小），不再一邊 6 px 一邊 8 px（UX 稽核 156）", () => {
    expect(studio).toMatch(/:root \{[^}]*--tile-radius: var\(--radius-sm\);/);
    expect(studio).toContain(".studio-results .tile { border-radius: var(--tile-radius);");
    const desk = flat(read("features/viewer/photo-desk.css"));
    expect(desk).toContain(".desk-scroll .tile { border-radius: var(--tile-radius);");
    expect(desk).not.toMatch(/\.desk-scroll \.tile \{ border-radius: var\(--radius-/);
    expect(studio).toMatch(/@media \(max-width: 720px\) \{ :root \{ --bar-height: 56px; --tile-radius: var\(--radius-photo\); \}/);
    expect(sheets.map((f) => flat(read(f)).match(/--tile-radius\s*:/g)?.length ?? 0).reduce((a, b) => a + b, 0)).toBe(2);
  });
});

describe("the last controls off the scale", () => {
  const styles = flat(read("styles.css"));
  const rule = (sheet: string, selector: string) => {
    const at = sheet.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThan(-1);
    return sheet.slice(at, sheet.indexOf("}", at) + 1);
  };

  it("[SHELL-018] 資料夾卡片上的動作（「整理這個資料夾」42 px、「重新分析」35 px）是 --control-md，資料夾列（30 px）與篩選晶片（24 px）是 --control-sm；整理頁不再用上下留白把按鈕撐高（UX 稽核 156-8）", () => {
    const action = rule(styles, ".library-folder-action");
    expect(action).toContain("box-sizing: border-box;");
    expect(action).toContain("min-height: var(--control-md);");
    expect(action).toContain("padding: 4px 12px;");
    const organize = flat(read("features/organize/organize.css"));
    expect(organize).toMatch(/\.org-sources \.library-folder-action \{[^}]*padding-inline: ?\.9rem;/);
    expect(organize).not.toMatch(/\.org-sources \.library-folder-action \{[^}]*padding(-block)?:/);
    expect(rule(styles, ".folder-row")).toContain("min-height: var(--control-sm);");
    const chip = rule(styles, ".facet-chip");
    expect(chip).toContain("display: inline-flex; align-items: center;");
    expect(chip).toContain("min-height: var(--control-sm);");
    expect(chip).toContain("padding: 0 0.6rem;");
  });

  it("[SHELL-019] 觸控或窄螢幕時，篩選晶片本身 44 px 高（橫向捲動的那一列會把疊上去的可按範圍裁掉，實測只剩 30 px），頂端的搜尋框也是 44 px（實測 30 px）（UX 稽核 156-8）", () => {
    const touch = studio.slice(studio.indexOf("@media (max-width: 720px), (pointer: coarse) { /* touch targets */"));
    expect(touch.slice(0, touch.indexOf("/* every control */"))).toContain(".facet-chip { min-height: var(--control-lg); }");
    const bar = studio.slice(studio.indexOf("@media (max-width: 720px), (pointer: coarse) { .search-field input {"));
    expect(bar.startsWith("@media (max-width: 720px), (pointer: coarse) { .search-field input { font-size: 16px; height: var(--control-lg); }")).toBe(true);
  });

  it("[SHELL-020] 核取方塊、radio 與下拉選單不用瀏覽器的外觀：自己畫勾、圓點與箭頭（顏色都來自 token），有焦點外框與停用的樣子；強制色彩模式下交還給瀏覽器（UX 稽核 156-8：三種控制項仍是 appearance: auto）", () => {
    const BOX = ':where(input[type="checkbox"], input[type="radio"])';
    expect(studio).toContain(`${BOX} { appearance: none; display: inline-grid; place-content: center; margin: 0; border: 1.5px solid var(--text-muted); background-color: var(--surface); vertical-align: middle; }`);
    expect(studio).toContain(':where(input[type="checkbox"]) { border-radius: var(--radius-photo); }');
    expect(studio).toContain(':where(input[type="radio"]) { border-radius: 50%; }');
    // the mark is there, unseen, until the control is on
    expect(studio).toContain(`${BOX}::before { content: ""; scale: 0; }`);
    expect(studio).toContain(':where(input[type="checkbox"])::before { width: 10px; height: 10px; background-color: var(--accent-fg); clip-path: polygon(14% 44%, 0 65%, 40% 100%, 100% 18%, 84% 4%, 38% 68%); }');
    expect(studio).toContain(':where(input[type="radio"])::before { width: 8px; height: 8px; border-radius: 50%; background-color: var(--accent); }');
    expect(studio).toContain(`${BOX}:checked::before, :where(input[type="checkbox"]):indeterminate::before { scale: 1; }`);
    expect(studio).toContain(':where(input[type="checkbox"]):is(:checked, :indeterminate) { border-color: var(--accent); background-color: var(--accent); }');
    expect(studio).toContain(':where(input[type="checkbox"]):indeterminate::before { height: 2px; clip-path: none; }');
    expect(studio).toContain(':where(input[type="radio"]):checked { border-color: var(--accent); }');
    // off: by the attribute, or said to assistive technology while it stays focusable
    expect(studio).toContain(`:where(input[type="checkbox"], input[type="radio"], select):is(:disabled, [aria-disabled="true"]) { opacity: .5; cursor: not-allowed; }`);
    // a select that drops down: the arrow is two gradients in the text's muted colour, with room kept for it
    const SELECT = ":where(select:not([multiple], [size]))";
    expect(studio).toContain(`${SELECT} { appearance: none; padding-inline-end: 28px; background-image: linear-gradient(45deg, transparent 50%, var(--text-muted) 50%), linear-gradient(135deg, var(--text-muted) 50%, transparent 50%); background-position: right 14px center, right 9px center; background-size: 5px 5px; background-repeat: no-repeat; }`);
    // the focus rings stay the ones SHELL-008 and SHELL-017 pin; forced colours get the browser's own controls back
    expect(studio).toContain(`@media (forced-colors: active) { /* native controls */ ${BOX}, ${SELECT} { appearance: auto; background-image: none; } ${BOX}::before { display: none; } }`);
    // nothing draws a control in a colour of its own
    const drawn = studio.slice(studio.indexOf(`${BOX} { appearance: none;`), studio.indexOf("@media (forced-colors: active) { /* native controls */"));
    expect(drawn).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|oklch\(/i);
  });

  it("[SHELL-022] 下拉選單的箭頭真的畫得出來：功能頁的樣式不用 background／padding 簡寫蓋掉它（簡寫會清掉箭頭的 background-image 與留給箭頭的 padding-inline-end，「語言」「外觀」「輸出位置」看起來像文字欄位）；由右至左的語言箭頭在另一邊（UX 稽核 156-9）", () => {
    const offenders: string[] = [];
    for (const file of sheets) {
      for (const m of read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = m[1].trim().replace(/\s+/g, " ");
        if (!/(^|[\s>+~(,])select(?![\w-])/.test(selector)) continue;
        for (const d of m[2].matchAll(/(?<![-\w])(background|padding)\s*:\s*([^;]+)/g)) offenders.push(`${file}: ${selector} { ${d[1]}: ${d[2].trim()} }`);
      }
    }
    expect(offenders).toEqual([]);
    // the arrow follows the end of the line: on the left where text runs right to left
    expect(studio).toContain(":where(select:not([multiple], [size])):dir(rtl) { background-position: left 9px center, left 14px center; }");
    // …and forced colours still hand the whole control back (SHELL-020)
    expect(studio.indexOf(":dir(rtl) { background-position")).toBeLessThan(studio.indexOf("@media (forced-colors: active) { /* native controls */"));
  });

  it("[SHELL-023] 觸控或窄螢幕時，這五個控制項本身就有 44 px（不靠疊上去的可按範圍；篩選條件那一列會把它裁掉，其餘四個量到的仍是畫出來的大小）：清除搜尋 24×19、篩選條件的 × 24×24、「了解並設定」18 px、「管理資料夾」20 px、選單按鈕 34×34（UX 稽核 156-9）", () => {
    const at = studio.indexOf("@media (max-width: 720px), (pointer: coarse) { /* real sizes */");
    expect(at).toBeGreaterThan(-1);
    const real = studio.slice(at, studio.indexOf("} }", at) + 3);
    expect(real).not.toContain("@layer"); // unlayered: the bar's own rules (padding, min-width: 24px) do not win
    expect(real).toContain(".topbar .nav-toggle { box-sizing: border-box; align-items: center; justify-content: center; min-width: var(--control-lg); min-height: var(--control-lg); }");
    expect(real).toContain(".search-field button:not(#search-why) { display: inline-grid; place-items: center; min-width: var(--control-lg); min-height: var(--control-lg); }");
    // the applied filters: the chip is as tall as the choices beside it (SHELL-019), and its × is a 44 px square
    expect(real).toContain(".active-chips > li { min-height: var(--control-lg); }");
    expect(real).toContain(".active-chips .chip-remove { width: var(--control-lg); height: var(--control-lg); margin-right: -12px; }");
    // a link that stands alone (not in a sentence) is a row 44 px tall
    expect(real).toContain(".touch-row { display: inline-flex; align-items: center; min-height: var(--control-lg); }");
    expect(read("features/people/FaceOptInCard.tsx")).toMatch(/<Link to="\/settings\/faces" className="underline touch-row">\{t\("faces\.learnMore"\)\}/);
    expect(read("features/system/SettingsPage.tsx")).toMatch(/<Link to="\/import" className="touch-row inline-flex items-center gap-1 text-sm underline">\{t\("studio\.manage"\)\}/);
    // drawn no bigger on a desktop: the class does nothing outside the query
    expect(studio.replace(real, "")).not.toContain(".touch-row");
  });

  it("[SHELL-024] 歡迎頁的按鈕也在同一組高度上（實測 46／44／42／37／34 px 五種）：主要動作與範例搜尋列是 lg，切換範例是 md，分類是 sm，不用上下留白另外撐高（UX 稽核 156-9）", () => {
    const first = flat(read("features/onboarding/first-look.css"));
    expect(rule(first, ".first-steps .first-start")).toContain("min-height: var(--control-lg);");
    expect(rule(first, ".sample-query")).toContain("min-height: var(--control-lg); padding: 4px 14px;");
    expect(rule(first, ".sample-switch")).toContain("min-height: var(--control-md); padding: 0 12px;");
    expect(rule(first, ".sample-filters button")).toContain("padding: 0 clamp(9px, 1.3cqi, 15px); min-height: var(--control-sm);");
    expect(first).not.toMatch(/min-height: ?\d+px/);
  });

  it("[SHELL-025] 整理完成頁的「試試搜尋」和旁邊的「復原」同一個高度（實測 38 與 36 px）：畫成按鈕的連結也是 --control-md，上下留白不再把它撐高（UX 稽核 156-10）", () => {
    const organize = flat(read("features/organize/organize.css"));
    expect(organize).toContain(".org-primary-link, .org-quiet-link { box-sizing:border-box; display:inline-flex; align-items:center; min-height:var(--control-md); padding:4px 1rem;");
    expect(organize).not.toMatch(/\.org-(primary|quiet)-link[^{]*\{[^}]*padding:\s*\.5rem/);
  });

  it("[SHELL-026] 觸控或窄螢幕時這五種控制項本身就有 44 px（疊上去的可按範圍被裁掉或擋到旁邊）：「今天先不看」60×40、下拉選單 36 高、照片／影片切換與縮圖大小 32 寬、側邊導覽的連結 38 高（UX 稽核 156-10）", () => {
    const at = studio.indexOf("@media (max-width: 720px), (pointer: coarse) { /* real sizes */");
    const real = studio.slice(at, studio.indexOf("} }", at) + 3);
    // the rule in the base layer (SHELL-015) lost to the unlayered 36 px of SHELL-017
    expect(real).toContain(".shell select { min-height: var(--control-lg); }");
    expect(real).toContain(".topbar .scope-toggle button { min-width: var(--control-lg); }");
    // rows 2 px apart: an overlay would take the neighbour's press, so the row itself is 44 px
    expect(real).toContain(".sidenav a { min-height: var(--control-lg); }");
    expect(real).toContain(".on-this-day > div:first-child button { min-height: var(--control-lg); }");
    const desk = flat(read("features/viewer/photo-desk.css"));
    const from = desk.indexOf("@media (max-width: 720px), (pointer: coarse) { /* real sizes */");
    expect(from).toBeGreaterThan(-1);
    const sizes = desk.slice(from, desk.indexOf("} }", from) + 3);
    expect(sizes).toContain(".photo-desk .desk-sizes button { width: var(--control-lg); }");
    // the one-line note was 44 px at most and cut its own button to 40: it has room for 44 and its own 2 px above and below
    expect(sizes).toContain(".photo-desk .on-this-day[data-compact] { max-height: 48px; }");
    expect(sizes).toContain(".photo-desk .on-this-day[data-compact] > div:first-child button { min-height: var(--control-lg); }");
  });
});
