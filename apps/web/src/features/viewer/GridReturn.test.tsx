// Closing the viewer on a photo the timeline is not drawing (an independent review of the touch viewer): open the
// first photo, go to the nineteenth, close. Focus went back to the first tile and the timeline stayed at the top.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { PhotoGrid, type GridApi, type GridPos } from "./PhotoGrid";

const fake = vi.hoisted(() => ({
  buckets: vi.fn(), bucket: vi.fn(), scrollToIndex: vi.fn(),
  items: [] as Array<{ key: string; index: number; start: number; end: number; size: number; lane: number }>,
}));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: { buckets: fake.buckets, bucket: fake.bucket },
}));
vi.mock("../activity/ActivityHost", () => ({ useActivity: () => ({ data: [] }) }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => fake.items.slice(0, count), measure: vi.fn(), getTotalSize: () => 90000, scrollToIndex: fake.scrollToIndex,
  }),
}));

describe("the timeline when the viewer closes on another photo", () => {
  const months = [{ month: "2024-12", count: 400 }, { month: "2024-11", count: 40 }];
  const photo = (id: string, month: string) => ({ id, w: 200, h: 200, thumbhash: null, taken_at: `${month}-19T10:00:00`, flags: [] });
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  let frames: FrameRequestCallback[] = [];
  /** the next animation frame, `n` times */
  const frame = (n = 1) => {
    for (let i = 0; i < n; i++) act(() => frames.splice(0).forEach((f) => f(0)));
  };
  let opened: { pos: GridPos; api: GridApi } | null = null;
  const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (qc: QueryClient, back: string | null) => (
    <QueryClientProvider client={qc}>
      <PhotoGrid onOpen={(pos, api) => (opened = { pos, api })} focusAsset={back} />
    </QueryClientProvider>
  );
  const tile = (id: string) => document.querySelector<HTMLElement>(`[data-asset="${id}"]`);
  /** the scroller as a browser has it: setting scrollTop scrolls, and says so */
  const scrolling = (el: HTMLElement) => {
    let top = 0;
    Object.defineProperty(el, "scrollTop", { configurable: true, get: () => top, set: (v: number) => {
      top = v;
      fireEvent.scroll(el);
    } });
  };
  beforeEach(async () => {
    await i18n.changeLanguage("zh-TW");
    vi.resetAllMocks();
    frames = [];
    opened = null;
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => void (frames[id - 1] = () => undefined));
    Element.prototype.scrollIntoView = vi.fn();
    fake.buckets.mockResolvedValue({ buckets: months });
    fake.bucket.mockImplementation(async (month: string) => ({
      assets: Array.from({ length: month === "2024-12" ? 400 : 40 }, (_, i) => photo(`${month === "2024-12" ? "a" : "b"}${i}`, month)),
    }));
    fake.items = [{ key: "0", index: 0, start: 0, end: 80000, size: 80000, lane: 0 }];
  });
  afterEach(() => {
    if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    vi.unstubAllGlobals();
  });

  it("[VIEW-150] 回歸：燈箱關在同一個月份裡還沒畫出來的照片上，時間軸捲到那一列，焦點落在那張的格子（原本焦點回到開啟時的那一張，時間軸留在頂端）", async () => {
    const qc = client();
    const view = render(ui(qc, null));
    await waitFor(() => expect(tile("a0")).toBeTruthy());
    const grid = screen.getByTestId("photo-grid");
    scrolling(grid);
    expect(tile("a300")).toBeNull(); // far below: its row is not drawn
    act(() => tile("a0")!.focus());
    fireEvent.click(tile("a0")!);
    expect(opened).toBeTruthy();
    view.rerender(ui(qc, "a300")); // the viewer went on to a300 and closed there
    frame(3);
    expect(grid.scrollTop).toBeGreaterThan(1000);
    expect(tile("a300")).toBeTruthy();
    expect(document.activeElement).toBe(tile("a300"));
    expect(tile("a300")!.tabIndex).toBe(0); // the arrows go on from here
    // found: nothing keeps asking for frames
    frame(3);
    expect(frames).toHaveLength(0);
  });

  it("[VIEW-151] 那張照片在還沒掛上的月份裡（燈箱已經讀過它）：先捲到那個月份，格子出現後才給焦點", async () => {
    const qc = client();
    const view = render(ui(qc, null));
    await waitFor(() => expect(tile("a0")).toBeTruthy());
    scrolling(screen.getByTestId("photo-grid"));
    fireEvent.click(tile("a0")!);
    // what the Lightbox does on the way to the 406th photo: the month is read, the timeline has not mounted it
    expect((await opened!.api.at(405))?.asset.id).toBe("b5");
    view.rerender(ui(qc, "b5"));
    frame(2);
    expect(fake.scrollToIndex).toHaveBeenCalledWith(1, { align: "start" });
    expect(tile("b5")).toBeNull();
    // the virtualizer scrolled: the month is mounted now
    fake.items = [{ key: "1", index: 1, start: 80000, end: 81000, size: 1000, lane: 0 }];
    view.rerender(ui(qc, "b5"));
    await waitFor(() => {
      frame();
      expect(tile("b5")).toBeTruthy();
      expect(document.activeElement).toBe(tile("b5"));
    });
  });

  it("[VIEW-152] 格子一直沒出現時不會等下去：約一秒（60 個影格）後焦點落在時間軸本身，鍵盤仍可用；不認得的照片不捲動", async () => {
    const qc = client();
    const view = render(ui(qc, null));
    await waitFor(() => expect(tile("a0")).toBeTruthy());
    const grid = screen.getByTestId("photo-grid");
    fireEvent.click(tile("a0")!);
    await opened!.api.at(405);
    view.rerender(ui(qc, "b5")); // …and the month never mounts
    frame(59);
    expect(document.activeElement).not.toBe(grid);
    frame(3);
    expect(document.activeElement).toBe(grid);
    expect(frames).toHaveLength(0);
    // a photo that is not the timeline's (那年今日 has its own list): left alone
    fake.scrollToIndex.mockClear();
    view.rerender(ui(qc, "zz"));
    frame(3);
    expect(fake.scrollToIndex).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
  });
  it("[VIEW-158] 回到已經畫出來的那張時，把它捲到時間軸的中間（block: center），不是貼在底邊；焦點不另外捲動", async () => {
    const qc = client();
    const view = render(ui(qc, null));
    await waitFor(() => expect(tile("a7")).toBeTruthy());
    const into = vi.mocked(Element.prototype.scrollIntoView);
    into.mockClear();
    const focus = vi.spyOn(tile("a7")!, "focus");
    view.rerender(ui(qc, "a7"));
    frame(2);
    expect(document.activeElement).toBe(tile("a7"));
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(into.mock.contexts).toContain(tile("a7"));
    expect(into).toHaveBeenCalledWith({ block: "center" });
  });
});
