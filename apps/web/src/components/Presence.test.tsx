// Exits (ADR-0081 補充, motion pass): what leaves the screen leaves in a short move and is out of the way while it does.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../lib/i18n";
import { MOTION, useRouteFade } from "../lib/motion";
import { ActivityCenter } from "../features/activity/ActivityCenter";
import { withCloseTransition } from "../features/viewer/transition";
import { Collapse, Toast } from "./Presence";

vi.mock("../lib/api", async (original) => ({
  ...(await original<typeof import("../lib/api")>()),
  api: { assistantSettings: async () => ({ provider: "local" }), askSuggestions: async () => ({ suggestions: [] }) },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
import { AskPanel } from "../features/ask/AskPanel";

const prefers = (reduce: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce") ? reduce : !reduce, media: q, addEventListener() {}, removeEventListener() {} }));

beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete (document as { startViewTransition?: unknown }).startViewTransition;
});

describe("panels leave as they came", () => {
  it("[MOTION-030] 活動面板關閉：離場的 200 ms 內還在、標記離場、不接鍵盤滑鼠（inert），焦點立刻回到「活動」；之後卸載", () => {
    prefers(false);
    const button = document.createElement("button");
    button.dataset.testid = "activity-button";
    document.body.append(button);
    const ui = (open: boolean) => <ActivityCenter open={open} ops={[]} onClose={() => {}} />;
    const view = render(ui(true));
    const panel = screen.getByRole("dialog", { name: "活動" });
    expect(document.activeElement).toBe(panel);
    view.rerender(ui(false));
    expect(panel.isConnected).toBe(true);
    expect(panel.dataset.exiting).toBe("true");
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(button);
    act(() => { vi.advanceTimersByTime(MOTION.base); });
    expect(panel.isConnected).toBe(false);
  });

  it("[MOTION-031] 減少動態時活動面板關閉就立刻不見，焦點一樣回到「活動」", () => {
    prefers(true);
    const button = document.createElement("button");
    button.dataset.testid = "activity-button";
    document.body.append(button);
    const ui = (open: boolean) => <ActivityCenter open={open} ops={[]} onClose={() => {}} />;
    const view = render(ui(true));
    const panel = screen.getByRole("dialog", { name: "活動" });
    view.rerender(ui(false));
    expect(panel.isConnected).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it("[MOTION-032] 問 AI 面板離場中：標記離場、inert，Esc 不會再關一次", () => {
    const onClose = vi.fn();
    const ui = (closing: boolean) => <QueryClientProvider client={new QueryClient()}><AskPanel open closing={closing} onClose={onClose} local /></QueryClientProvider>;
    const view = render(ui(false));
    const panel = screen.getByTestId("ask-panel");
    expect(panel.dataset.exiting).toBeUndefined();
    view.rerender(ui(true));
    expect(screen.getByTestId("ask-panel")).toBe(panel);
    expect(panel.dataset.exiting).toBe("true");
    expect(panel.hasAttribute("inert")).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    view.rerender(ui(false));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("banners and toasts", () => {
  it("[MOTION-033] 收起的橫幅：先標記離場（高度收合、inert），200 ms 後才卸載；減少動態時立刻卸載", () => {
    prefers(false);
    const view = render(<Collapse open><p>內容</p></Collapse>);
    const box = screen.getByText("內容").closest(".fold-away") as HTMLElement;
    expect(box.dataset.exiting).toBeUndefined();
    view.rerender(<Collapse open={false}><p>內容</p></Collapse>);
    expect(box.isConnected).toBe(true);
    expect(box.dataset.exiting).toBe("true");
    expect(box.hasAttribute("inert")).toBe(true);
    act(() => { vi.advanceTimersByTime(MOTION.base); });
    expect(screen.queryByText("內容")).toBeNull();
    prefers(true);
    const again = render(<Collapse open><p>第二個</p></Collapse>);
    again.rerender(<Collapse open={false}><p>第二個</p></Collapse>);
    expect(screen.queryByText("第二個")).toBeNull();
  });

  it("[MOTION-034] 提示訊息在消失前 200 ms 開始離場，消失的時間不變（3 秒）；減少動態時沒有離場階段", () => {
    prefers(false);
    const onDone = vi.fn();
    render(<Toast text="已複製" onDone={onDone} />);
    const toast = screen.getByRole("status");
    expect(toast.className).toContain("toast");
    act(() => { vi.advanceTimersByTime(3000 - MOTION.base - 1); });
    expect(toast.dataset.exiting).toBeUndefined();
    act(() => { vi.advanceTimersByTime(1); });
    expect(toast.dataset.exiting).toBe("true");
    expect(onDone).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(MOTION.base); });
    expect(onDone).toHaveBeenCalledTimes(1);
    prefers(true);
    const quiet = vi.fn();
    const view = render(<Toast text="靜" onDone={quiet} />);
    act(() => { vi.advanceTimersByTime(2999); });
    expect(view.getByText("靜").dataset.exiting).toBeUndefined();
    act(() => { vi.advanceTimersByTime(1); });
    expect(quiet).toHaveBeenCalledTimes(1);
  });
});

describe("closing the Lightbox", () => {
  type Doc = { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
  function scene(tileOnScreen: boolean) {
    const stage = document.createElement("div");
    stage.dataset.testid = "lightbox-stage";
    const tile = document.createElement("button");
    tile.dataset.asset = "a1";
    const img = document.createElement("img");
    tile.append(img);
    img.getBoundingClientRect = () => (tileOnScreen ? { top: 100, left: 100, bottom: 240, right: 240, width: 140, height: 140 } : { top: 5000, left: 100, bottom: 5140, right: 240, width: 140, height: 140 }) as DOMRect;
    document.body.append(tile, stage);
    return { stage, img };
  }
  const NAME = "view-transition-name";

  it("[MOTION-035] 縮圖還在畫面上：照片縮回它的縮圖（舞台與縮圖先後用同一個名字），結束後名字清掉", async () => {
    prefers(false);
    let finish = () => {};
    const finished = new Promise<void>((r) => (finish = r));
    const seen: string[] = [];
    const { stage, img } = scene(true);
    (document as Doc).startViewTransition = (cb) => {
      seen.push(`before:${stage.style.getPropertyValue(NAME)}`);
      cb();
      seen.push(`after:${img.style.getPropertyValue(NAME)}`);
      return { finished };
    };
    const update = vi.fn(() => stage.remove());
    withCloseTransition(update, '[data-asset="a1"]');
    expect(update).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["before:opa-photo", "after:opa-photo"]);
    finish();
    await finished;
    await Promise.resolve();
    expect(img.style.getPropertyValue(NAME)).toBe("");
  });

  it("[MOTION-036] 縮圖不在畫面上（或沒有）：不借名字，整個檢視器淡出；減少動態或沒有 View Transitions 時直接關閉", () => {
    prefers(false);
    const { stage, img } = scene(false);
    const start = vi.fn((cb: () => void) => { cb(); return { finished: Promise.resolve() }; });
    (document as Doc).startViewTransition = start;
    const update = vi.fn();
    withCloseTransition(update, '[data-asset="a1"]');
    expect(start).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(stage.style.getPropertyValue(NAME)).toBe("");
    expect(img.style.getPropertyValue(NAME)).toBe("");
    withCloseTransition(update, null);
    expect(start).toHaveBeenCalledTimes(2);
    prefers(true);
    withCloseTransition(update, '[data-asset="a1"]');
    expect(start).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledTimes(3);
    prefers(false);
    delete (document as Doc).startViewTransition;
    withCloseTransition(update, '[data-asset="a1"]');
    expect(update).toHaveBeenCalledTimes(4);
  });

  it("[MOTION-037] 關閉不攔方向鍵：回到格線後馬上可以用鍵盤移動", () => {
    prefers(false);
    scene(true);
    (document as Doc).startViewTransition = (cb) => { cb(); return { finished: Promise.resolve() }; };
    withCloseTransition(() => document.querySelector("[data-testid=lightbox-stage]")?.remove(), '[data-asset="a1"]');
    const key = new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true, bubbles: true });
    window.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(false);
  });
});

describe("changing page", () => {
  it("[MOTION-038] 換頁時主要區域淡入 120 ms（只動不透明度，不留填充）；第一頁、同一頁與減少動態時不動", () => {
    prefers(false);
    const main = document.createElement("main");
    main.animate = vi.fn();
    const ref = { current: main };
    const { rerender } = renderHook(({ path }) => useRouteFade(path, ref), { initialProps: { path: "/" } });
    expect(main.animate).not.toHaveBeenCalled();
    rerender({ path: "/" });
    expect(main.animate).not.toHaveBeenCalled();
    rerender({ path: "/organize" });
    expect(main.animate).toHaveBeenCalledTimes(1);
    expect(main.animate).toHaveBeenCalledWith([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION.fast, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    prefers(true);
    rerender({ path: "/search" });
    expect(main.animate).toHaveBeenCalledTimes(1);
  });
});
