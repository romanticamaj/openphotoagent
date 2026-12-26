import { render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useGlide } from "./useGlide";

// jsdom has no layout: two columns of 100 × 80, in the order the children stand in
const animate = vi.fn();
let width = 200;
beforeEach(() => {
  width = 200;
  animate.mockReset();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  HTMLElement.prototype.animate = animate;
  const nth = (el: Element) => [...(el.parentElement?.children ?? [])].indexOf(el);
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) { return (nth(this) % 2) * 100; });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return Math.floor(nth(this) / 2) * 80; });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => width);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Grid({ ids }: { ids: string[] }) {
  return <div ref={useGlide(ids)}>{ids.map((id) => <i key={id} data-id={id} />)}</div>;
}
const enter = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("i")].map((el) => el.style.getPropertyValue("--enter"));

it("[MOTION-062] 換查詢時，兩次都有的影片從原處滑到新位置，新的依序出現", () => {
  const page = render(<Grid ids={["a", "b", "c"]} />);
  expect(animate).not.toHaveBeenCalled(); // the first answer: nothing was anywhere before
  expect(enter(page.container)).toEqual(["0", "1", "2"]);
  page.rerender(<Grid ids={["c", "x", "a", "y"]} />);
  const moved = animate.mock.calls.map(([frames], i) => [(animate.mock.contexts[i] as HTMLElement).dataset.id, frames[0].transform]);
  expect(moved).toEqual([["c", "translate(0px, 80px)"], ["a", "translate(0px, -80px)"]]);
  expect(animate.mock.calls[0][0]).toEqual([expect.objectContaining({ zIndex: 1, backgroundColor: "var(--bg)" }), expect.objectContaining({ zIndex: 1, transform: "none" })]);
  expect(animate.mock.calls[0][1].duration).toBeLessThanOrEqual(280);
  expect(enter(page.container)).toEqual(["2", "0", "0", "1"]); // only the new ones wait their turn
});

it("[MOTION-062] 同樣的結果、減少動態、視窗改了寬度時都不移動", () => {
  const page = render(<Grid ids={["a", "b"]} />);
  page.rerender(<Grid ids={["a", "b"]} />);
  width = 400; // the columns are others now: where a card stood says nothing
  page.rerender(<Grid ids={["b", "a"]} />);
  expect(animate).not.toHaveBeenCalled();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  page.rerender(<Grid ids={["a", "b"]} />);
  expect(animate).not.toHaveBeenCalled();
});

it("[MOTION-064] 回歸：快速連打時不會有一格全空：新的卡片一開始就看得到；標題不畫外框", () => {
  const css = readFileSync("src/features/videos/videos.css", "utf8");
  expect(css).toMatch(/\.film-grid > :not\(\.film-skeleton\) \{ animation: film-in /);
  const from = css.match(/@keyframes film-in \{ from \{ opacity: ([\d.]+);/);
  expect(Number(from?.[1])).toBeGreaterThanOrEqual(0.3);
  expect(css).toMatch(/\.films h1:focus-visible \{ outline: none; \}/);
});

it("[MOTION-065] 回歸：要斜著穿過別的卡片的影片改為淡入，不滑動（快速改查詢時兩張卡片與檔名疊在一起）", () => {
  const page = render(<Grid ids={["a", "b", "c", "d"]} />);
  animate.mockClear();
  page.rerender(<Grid ids={["b", "c", "d"]} />); // b and d one to the left in their row; c up into another row and column
  const frames = Object.fromEntries(animate.mock.calls.map(([f], n) => [(animate.mock.contexts[n] as HTMLElement).dataset.id, f]));
  expect(frames.b[0].transform).toBe("translate(100px, 0px)");
  expect(frames.d[0].transform).toBe("translate(100px, 0px)");
  expect(frames.c.every((f: Keyframe) => !("transform" in f))).toBe(true);
  expect(Number(frames.c[0].opacity)).toBeGreaterThanOrEqual(0.3); // seen from its first frame, as a new one is (MOTION-064)
});

it("[VID-UI-035] 手機上還沒選影片時，不佔一列說明最多能選幾支（選滿時會說）", () => {
  const css = readFileSync("src/features/videos/video-copy.css", "utf8");
  expect(css).toMatch(/@media \(max-width: 640px\) \{ \.video-choice\[data-active="false"\] \{ display: none; \} \}/);
});

it("[VID-UI-036] 手機上「管理索引」與「篩選」在同一列，不各佔一列", () => {
  const page = readFileSync("src/features/videos/VideosPage.tsx", "utf8").replace(/\s+/g, " ");
  const head = page.slice(page.indexOf('<div className="film-head">'));
  const inHead = head.slice(0, head.indexOf('id="film-filters"'));
  expect(inHead.indexOf('t("film.manage")')).toBeGreaterThan(0);
  expect(inHead.indexOf("film-fold")).toBeLessThan(inHead.lastIndexOf("</div>"));
  const css = readFileSync("src/features/videos/videos.css", "utf8");
  expect(css).toMatch(/\.film-head > header \{ flex: 1 1 100%; \}/);
});
