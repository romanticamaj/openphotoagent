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
