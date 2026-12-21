// Round 155-4, the shell's motion: clicks swallowed for ~250 ms after the Lightbox closed (the view-transition overlay
// took them), and the grid reflowing through three column counts while 問 AI or 活動 opened (the page's margin was
// animated).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(`${process.cwd()}/src/studio.css`, "utf-8").replace(/\/\*[\s\S]*?\*\//g, (c) => (/^\/\* [a-z ]+ \*\/$/.test(c) ? c : "")).replace(/\s+/g, " ");
function block(label: string): string {
  const start = css.indexOf(`@media (prefers-reduced-motion: no-preference) { /* ${label} */`);
  expect(start).toBeGreaterThan(-1);
  let i = css.indexOf("{", start) + 1;
  for (let depth = 1; depth > 0; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
  return css.slice(start, i);
}
const pass = block("motion pass");

describe("the shell's motion", () => {
  it("[MOTION-054] 回歸：view transition 進行中，覆蓋層不接滑鼠，點擊落在真正的頁面上（UX 稽核 155 第 4 輪：關閉燈箱後約 250 ms 內的點擊被吃掉）", () => {
    expect(pass).toContain("::view-transition, ::view-transition-group(*), ::view-transition-image-pair(*), ::view-transition-old(*), ::view-transition-new(*) { pointer-events: none; }");
  });

  it("[MOTION-055] 問 AI 與活動以 transform 滑入；頁面讓出的空間一步到位（開啟時在開始、關閉時在結束），不逐格改變寬度", () => {
    // the panels come in from the side: transform and opacity only
    expect(pass).toMatch(/\.activity-center, \.ask-panel \{ animation: panel-in var\(--motion-base\) var\(--ease-out\) both; \}/);
    const frames = pass.match(/@keyframes panel-in \{[^{}]*\{([^{}]*)\}/)?.[1] ?? "";
    expect(frames).toMatch(/transform: translateX\(/);
    expect([...frames.matchAll(/([a-z-]+):/g)].map((m) => m[1]).sort()).toEqual(["opacity", "transform"]);
    // the page's margin is never interpolated: one step at the end (closing)…
    const page = css.match(/\.shell > \.page \{[^}]*transition: ([^;]+);/)?.[1] ?? "";
    expect(page).toMatch(/^margin-right 1\d\dms step-end$/);
    // …and at the start while a panel is open or opening
    expect(pass).toContain(".shell:has(> :is(.ask-panel, .activity-center):not([data-exiting])) > .page { transition-timing-function: step-start; }");
    // nothing else animates the page's or a panel's width or margin
    expect(css).not.toMatch(/transition:[^;]*\b(width|margin-right|margin)\b[^;]*var\(--ease/);
    expect(css).not.toMatch(/\.(activity-center|ask-panel)[^{}]*\{[^}]*animation: result-in/);
  });
});
