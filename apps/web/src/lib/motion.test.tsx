// Motion's shared pieces (ADR-0081 補充, motion pass): one answer to "may this move?", an exit that keeps its element
// until the exit is over, and a counter that rolls to the real number. None of them waits for animationend.
import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type After, allowsMotion, countAt, MOTION, reducedMotion, useCountUp, usePresence } from "./motion";

function prefers(reduce: boolean | null) {
  if (reduce === null) return vi.stubGlobal("matchMedia", undefined);
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce") ? reduce : !reduce, media: q, addEventListener() {}, removeEventListener() {} }));
}

/** A hand-held clock: the helper is injectable, so nothing here depends on real or fake timers. */
function manual() {
  const waiting: Array<{ ms: number; fn: () => void; cancelled: boolean }> = [];
  const after: After = (ms, fn) => {
    const entry = { ms, fn, cancelled: false };
    waiting.push(entry);
    return () => { entry.cancelled = true; };
  };
  return { after, waiting, fire: () => act(() => waiting.splice(0).forEach((w) => !w.cancelled && w.fn())) };
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("may this move?", () => {
  it("[MOTION-001] 沒有 matchMedia（jsdom、舊 WebView）或要求減少動態時不動；只有明確沒有要求時才動", () => {
    prefers(null);
    expect(allowsMotion()).toBe(false);
    expect(reducedMotion()).toBe(false); // the Lightbox's own check keeps its meaning (VIEW-007)
    prefers(true);
    expect(allowsMotion()).toBe(false);
    expect(reducedMotion()).toBe(true);
    prefers(false);
    expect(allowsMotion()).toBe(true);
    expect(MOTION).toEqual({ fast: 120, base: 200, slow: 280 });
  });
});

describe("usePresence", () => {
  function Panel({ open, after }: { open: boolean; after: After }) {
    const { mounted, exiting } = usePresence(open, 180, after);
    return mounted ? <aside data-testid="panel" data-exiting={exiting || undefined} /> : null;
  }

  it("[MOTION-002] 關閉後元素留到離場動畫結束才卸載，期間標記為離場中；結束後不在畫面上", () => {
    prefers(false);
    const clock = manual();
    const view = render(<Panel open after={clock.after} />);
    const el = screen.getByTestId("panel");
    expect(el.dataset.exiting).toBeUndefined();
    view.rerender(<Panel open={false} after={clock.after} />);
    // the same element, never unmounted and mounted again in between
    expect(screen.getByTestId("panel")).toBe(el);
    expect(el.dataset.exiting).toBe("true");
    expect(clock.waiting.map((w) => w.ms)).toEqual([180]);
    clock.fire();
    expect(screen.queryByTestId("panel")).toBeNull();
  });

  it("[MOTION-003] 減少動態時關閉立刻卸載，不排任何計時", () => {
    prefers(true);
    const clock = manual();
    const view = render(<Panel open after={clock.after} />);
    view.rerender(<Panel open={false} after={clock.after} />);
    expect(screen.queryByTestId("panel")).toBeNull();
    expect(clock.waiting).toEqual([]);
  });

  it("[MOTION-004] 離場途中再打開：取消卸載，元素不換、不再標記離場", () => {
    prefers(false);
    const clock = manual();
    const view = render(<Panel open after={clock.after} />);
    const el = screen.getByTestId("panel");
    view.rerender(<Panel open={false} after={clock.after} />);
    view.rerender(<Panel open after={clock.after} />);
    expect(screen.getByTestId("panel")).toBe(el);
    expect(el.dataset.exiting).toBeUndefined();
    expect(clock.waiting[0].cancelled).toBe(true);
    clock.fire();
    expect(screen.getByTestId("panel")).toBe(el);
  });

  it("[MOTION-005] 預設的計時用 setTimeout：假計時器下也會卸載，不等 animationend", () => {
    prefers(false);
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => usePresence(open, 180), { initialProps: { open: true } });
    rerender({ open: false });
    expect(result.current).toEqual({ mounted: true, exiting: true });
    act(() => { vi.advanceTimersByTime(179); });
    expect(result.current.mounted).toBe(true);
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current).toEqual({ mounted: false, exiting: false });
  });
});

describe("useCountUp", () => {
  it("[MOTION-006] 滾動的數字不超過兩端，最後一格正好是真正的數字（往上、往下都是）", () => {
    expect(countAt(10, 250, 0)).toBe(10);
    expect(countAt(10, 250, 1)).toBe(250);
    expect(countAt(10, 250, 7)).toBe(250);
    expect(countAt(250, 10, 1)).toBe(10);
    let last = 10;
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const v = countAt(10, 250, p);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(last);
      expect(v).toBeLessThanOrEqual(250);
      last = v;
    }
    expect(countAt(3, 3, 0.4)).toBe(3);
  });

  describe("in a component", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "performance", "Date"] }));

    it("[MOTION-007] 第一次顯示就是真正的數字；數字變了才滾動，結束時停在真正的數字", () => {
      prefers(false);
      const { result, rerender } = renderHook(({ n }) => useCountUp(n, 200), { initialProps: { n: 12 } });
      expect(result.current).toBe(12);
      rerender({ n: 240 });
      act(() => { vi.advanceTimersByTime(100); });
      expect(result.current).toBeGreaterThan(12);
      expect(result.current).toBeLessThan(240);
      act(() => { vi.advanceTimersByTime(400); });
      expect(result.current).toBe(240);
    });

    it("[MOTION-008] 減少動態時數字直接換成新的，不經過中間值", () => {
      prefers(true);
      const { result, rerender } = renderHook(({ n }) => useCountUp(n, 200), { initialProps: { n: 12 } });
      rerender({ n: 240 });
      expect(result.current).toBe(240);
    });
  });
});
