// The page's own chrome (audit round 152): the tab had no icon (favicon.ico 404), and the Lightbox ran off a phone.
import { describe, expect, it } from "vitest";

const read = async (path: string) => (await import("node:fs")).readFileSync(`${process.cwd()}/${path}`, "utf-8");

describe("page chrome", () => {
  it("[VIEW-088] the tab has the brand mark as its icon: an SVG in public/, linked from index.html", async () => {
    const html = await read("index.html");
    expect(html).toMatch(/<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg" \/>/);
    const svg = await read("public/favicon.svg");
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toContain("#121212"); // charcoal
    expect((svg.match(/rotate\(/g) ?? []).length).toBe(6); // the six blades of StudioMark
    expect(svg).not.toMatch(/<script|href=/); // nothing fetched, nothing run
  });

  it("[VIEW-089] the Lightbox fits a phone: its photo column may shrink, the filmstrip shows no scroll bar, the photo has air", async () => {
    const css = (await read("src/styles.css")).replace(/\s+/g, " ");
    expect(css).toContain(".lightbox { grid-template-columns: minmax(0, 1fr) auto; }");
    expect(css).toContain(".lightbox .filmstrip { scrollbar-width: none; }");
    expect(css).toContain(".lightbox .filmstrip::-webkit-scrollbar { display: none; }");
    expect(css).toContain(".lightbox .stage { margin: 24px; }");
    expect(css).toContain(".lb-bar .icon-button { width: 36px; height: 36px; }");
  });

  it("[VIEW-101] the page keeps room for its scroll bar, and page titles are one size unless a page sets its own", async () => {
    const css = (await read("src/styles.css")).replace(/\s+/g, " ");
    // content moved 5 px sideways when a page grew long enough to scroll (audit round 153)
    expect(css).toMatch(/\.page \{[^}]*scrollbar-gutter: stable;/);
    // the photo desk scrolls inside itself (the scrubber is its bar): no strip is kept beside it
    expect(css).toContain(".page:has(> .photo-desk) { scrollbar-gutter: auto; }");
    // h1 measured 18, 20 or 29 px across routes: one size and weight, at zero class specificity so a page's own rule wins
    expect(css).toContain(":where(.page h1:not(.sr-only)) { font-size: clamp(22px, 2vw, 30px); font-weight: 650; line-height: 1.28; }");
    expect(css).toMatch(/\.not-found \{[^}]*text-align: center;/);
  });
});

describe("the Lightbox's bar (UX audit 155)", () => {
  it("[VIEW-107] 資訊面板開啟時工具列仍橫跨整個寬度，「資訊」按鈕不會跟著移動 380 px；工具列與底片列晚背景一步淡入，只在沒有要求減少動態時", async () => {
    const css = (await read("src/styles.css")).replace(/\s+/g, " ");
    expect(css).toContain(".lightbox > .lb-bar { grid-column: 1 / -1; }");
    const at = css.indexOf("@media (prefers-reduced-motion: no-preference) { /* lightbox motion */");
    const motion = css.slice(at);
    expect(motion).toMatch(/\.lightbox \.lb-bar, \.lightbox \.filmstrip \{ animation: lb-chrome-in 1[0-9]{2}ms [^;]* 1[0-9]{2}ms backwards; \}/);
    expect(motion).toContain("@keyframes lb-chrome-in { from { opacity: 0; } }");
    expect(css.slice(0, at)).not.toContain("lb-chrome-in");
  });

  it("[VIEW-108] 窄螢幕或觸控時，上一張／下一張與工具列按鈕至少有 44×44 的可按範圍，看起來的大小不變", async () => {
    const css = (await read("src/styles.css")).replace(/\s+/g, " ");
    const touch = css.slice(css.indexOf("@media (max-width: 720px), (pointer: coarse) { /* lightbox targets */"));
    expect(css).toContain("@media (max-width: 720px), (pointer: coarse) { /* lightbox targets */");
    // not the rows of 更多動作: their ::after is the row's name (VIEW-102)
    expect(touch).toMatch(/\.lightbox \.stage > button::after, \.lb-bar \.icon-button:not\(\.lb-more \*\)::after, \.lb-bar > button::after \{[^}]*width: max\(100%, 44px\); height: max\(100%, 44px\);/);
    expect(touch).toMatch(/\.lb-bar \.icon-button:not\(\.lb-more \*\), \.lb-bar > button \{ position: relative; \}/);
  });
});
