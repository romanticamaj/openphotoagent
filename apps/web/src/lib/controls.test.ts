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
    "features/models/models.css: .model-select-fields button": "stands in a row of 40 px fields and lines up with them",
    "features/models/models.css: .model-fields button": "stands in a row of 40 px fields and lines up with them",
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
    expect(touch).toContain(":is(.facet-chip, .on-this-day > div:first-child button, #search-why, .touch-link) { position: relative; }");
    // side by side: taller only, so no chip takes its neighbour's press
    expect(touch).toContain(":is(.facet-chip, .on-this-day > div:first-child button, .touch-link)::after { content: \"\"; position: absolute; top: 50%; left: 0; width: 100%; height: max(100%, 44px); translate: 0 -50%; }");
    // 查看模型 already draws its narrow-screen arrow in ::after
    expect(touch).toContain("#search-why::before { content: \"\"; position: absolute; top: 50%; left: 50%; width: max(100%, 44px); height: max(100%, 44px); translate: -50% -50%; }");
    // the chips' row scrolls sideways and clips: it gives the taller target room inside its own box
    expect(touch).toContain(".facet-row { padding-block: 10px; margin-block: -10px; }");
    // a checkbox is pressed through its label
    expect(touch).toContain('.connections label:has(> input[type="checkbox"]) { min-height: 44px; }');
    expect(flat(read("features/explore/classification.css"))).toMatch(/@media \(max-width: ?720px\), ?\(pointer: ?coarse\) \{ \.classify-check \{ width: ?2\.75rem; height: ?2\.75rem; \} \}/);
    expect(read("features/videos/VideosPage.tsx").match(/<Link to="\/models" className="touch-link">/g)).toHaveLength(2);
  });

  it("[VIEW-116] 數字與單位、時間不在中間斷行：「VRAM 15.9 GB」「上午 03:01」各自在一個不換行的 span 裡（UX 稽核 156：390 px 時斷成兩行）", () => {
    const models = read("features/models/ModelsPage.tsx");
    expect(models).toMatch(/<span className="whitespace-nowrap">\{t\("models\.vram", \{ gb: memory\(hw\.vram_gb\) \}\)\}<\/span>/);
    expect(models).toMatch(/<span className="whitespace-nowrap">\{t\("models\.ram", \{ gb: memory\(hw\.ram_gb\) \}\)\}<\/span>/);
    expect(read("features/activity/ActivityCenter.tsx")).toMatch(/<span className="whitespace-nowrap">\{new Date\(op\.finished_at\)\.toLocaleTimeString\(/);
    expect(read("features/system/DoctorPage.tsx")).toMatch(/data-testid="doctor-checked-at" className="tnum whitespace-nowrap"/);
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
