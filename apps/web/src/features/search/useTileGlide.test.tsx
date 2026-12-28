// Motion review 2026-12-28: of 28 photos that were in both answers 24 came in again, the last 0.9 s after the question.
import { render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTileGlide } from "./useTileGlide";

// jsdom has no layout: three columns of 100 × 80
const animate = vi.fn();
let width = 300;
beforeEach(() => {
  width = 300;
  animate.mockReset();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  HTMLElement.prototype.animate = animate;
  const nth = (el: Element) => [...document.querySelectorAll('[role="gridcell"]')].indexOf(el);
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) { return this.role === "grid" || this.getAttribute("role") === "grid" ? 0 : (nth(this) % 3) * 100; });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return this.getAttribute("role") === "grid" ? 0 : Math.floor(nth(this) / 3) * 80; });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => width);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Grid({ ids }: { ids: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  const entering = useTileGlide(box, ids);
  return <div ref={box} role="grid">{ids.map((id) => <i key={id} role="gridcell" data-id={id} data-enter={entering.get(id)} />)}</div>;
}
const enter = (root: HTMLElement) => Object.fromEntries([...root.querySelectorAll<HTMLElement>("i")].map((el) => [el.dataset.id, el.dataset.enter]));
const moves = () => Object.fromEntries(animate.mock.calls.map(([frames], i) => [(animate.mock.contexts[i] as HTMLElement).dataset.id, frames[0]]));

it("[MOTION-068] 兩次都有的照片不重新進場：從原處滑到新位置；只有新的依序進場，延遲有上限", () => {
  const page = render(<Grid ids={["a", "b", "c", "d"]} />);
  expect(enter(page.container)).toEqual({ a: "0", b: "1", c: "2", d: "3" });
  expect(animate).not.toHaveBeenCalled();
  page.rerender(<Grid ids={[]} />); // the wait: nothing is on the page, where they stood is remembered
  page.rerender(<Grid ids={["b", "x", "c", "y"]} />);
  expect(enter(page.container)).toEqual({ b: undefined, x: "0", c: undefined, y: "1" });
  expect(moves().b.transform).toBe("translate(100px, 0px)");
  expect(moves().c.transform).toBeUndefined(); // stood here before: it only brightens from the dimmed picture
  expect(moves().c.opacity).toBeLessThan(1);
  expect(Object.keys(moves())).toEqual(["b", "c"]);
  // the same answer drawn again changes nothing, and the new ones keep their entrance while it plays
  page.rerender(<Grid ids={["b", "x", "c", "y"]} />);
  expect(enter(page.container)).toEqual({ b: undefined, x: "0", c: undefined, y: "1" });
  expect(animate).toHaveBeenCalledTimes(2);
});

it("[MOTION-068] 很多新的照片時，最後一張不必等：順序最多算到 7", () => {
  const page = render(<Grid ids={Array.from({ length: 24 }, (_, i) => `n${i}`)} />);
  expect(Math.max(...Object.values(enter(page.container)).map(Number))).toBe(7);
});

it("[MOTION-068] 換到別的列又別的欄時在原地淡入，不斜著穿過別的照片；減少動態或欄寬改變時不動", () => {
  const page = render(<Grid ids={["a", "b", "c", "d", "e"]} />);
  page.rerender(<Grid ids={["e", "a"]} />);
  expect(moves().e.transform).toBeUndefined();
  expect(moves().a.transform).toBe("translate(-100px, 0px)");
  animate.mockReset();
  width = 500;
  page.rerender(<Grid ids={["a", "e"]} />);
  expect(animate).not.toHaveBeenCalled();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  page.rerender(<Grid ids={["e", "a"]} />);
  expect(animate).not.toHaveBeenCalled();
});

it("[MOTION-075] 照片從畫面上真正的亮度開始：沒有變暗過的不先壓暗再亮回來", () => {
  function Lit({ ids, from }: { ids: string[]; from: number }) {
    const box = useRef<HTMLDivElement>(null);
    useTileGlide(box, ids, () => from);
    return <div ref={box} role="grid">{ids.map((id) => <i key={id} role="gridcell" data-id={id} />)}</div>;
  }
  const page = render(<Lit ids={["a", "b", "c"]} from={1} />);
  page.rerender(<Lit ids={["b", "x", "c"]} from={1} />);
  expect(moves().b).toMatchObject({ opacity: 1, transform: "translate(100px, 0px)" });
  expect(Object.keys(moves())).toEqual(["b"]); // c stands where it stood, as bright as it was: nothing to do
  animate.mockReset();
  page.rerender(<Lit ids={["x", "b", "c"]} from={0.8} />);
  expect(moves().c.opacity).toBe(0.8);
});
