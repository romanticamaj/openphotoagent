import { render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSettle } from "./useSettle";

// jsdom has no layout: each element says itself where it stands
const animate = vi.fn();
beforeEach(() => {
  animate.mockReset();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  HTMLElement.prototype.animate = animate;
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return Number(this.dataset.top ?? 0); });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

type State = "asking" | "answered" | "settled";
function Page({ state, held = 150, top = 210 }: { state: State; held?: number; top?: number }) {
  const { waiting, grid } = useSettle(state);
  return (
    <div>
      {state === "asking" ? <div ref={waiting} data-top={held} /> : null}
      <div ref={grid} data-top={top} />
    </div>
  );
}

it("[MOTION-066] 結果上方的列數和上次不同時，照片從佔位格的位置滑到新位置，不是跳過去；只滑一次", () => {
  const page = render(<Page state="asking" />);
  page.rerender(<Page state="settled" />); // the first answer on the page: they come in where they are
  expect(animate).not.toHaveBeenCalled();
  page.rerender(<Page state="asking" />);
  page.rerender(<Page state="answered" top={180} />); // the filters the words asked for are not on the page yet
  expect(animate).not.toHaveBeenCalled();
  page.rerender(<Page state="settled" />);
  expect(animate).toHaveBeenCalledTimes(1);
  expect(animate.mock.calls[0][0]).toEqual([{ transform: "translateY(-60px)" }, { transform: "none" }]);
  expect(animate.mock.calls[0][1].duration).toBeLessThanOrEqual(280);
  page.rerender(<Page state="settled" top={250} />); // more rows later, without a question: nothing waited anywhere
  expect(animate).toHaveBeenCalledTimes(1);
  page.rerender(<Page state="asking" held={250} />);
  page.rerender(<Page state="settled" top={190} />); // the next question glides again
  expect(animate.mock.calls[1][0][0]).toEqual({ transform: "translateY(60px)" });
});

it("[MOTION-066] 位置相同、要求減少動態時都不移動", () => {
  const page = render(<Page state="settled" />);
  page.rerender(<Page state="asking" held={210} />);
  page.rerender(<Page state="settled" />);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  page.rerender(<Page state="asking" />);
  page.rerender(<Page state="settled" />);
  expect(animate).not.toHaveBeenCalled();
});
