// Sparse months share rows (audit round 152): one thumbnail a month left ~900 px of every row empty.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { single } from "./layout";
import { PhotoGrid } from "./PhotoGrid";
import * as timeline from "./timeline";
import { TimelineModel } from "./timeline";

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
    getVirtualItems: () => fake.items.slice(0, count), measure: vi.fn(), getTotalSize: () => 2000, scrollToIndex: fake.scrollToIndex,
  }),
}));

describe("sparse months flow together", () => {
  it("[VIEW-080] months that do not fill a row share one; a month with a full row keeps its own block", () => {
    // 936 px wide: three one-photo months (252 px each), then a full month, then two more sparse ones
    const p = timeline.flowMonths([252, 252, 252, 5000, 252, 300], 936);
    expect(p.slice(0, 3).map((x) => x.flow)).toEqual([true, true, true]);
    expect(p.slice(0, 3).map((x) => x.lead)).toEqual([0, 0, 0]);
    expect(p[0].x).toBe(0);
    expect(p[1].x).toBe(252 + timeline.FLOW_GAP);
    expect(p[2].x).toBe(2 * (252 + timeline.FLOW_GAP));
    expect(p[3]).toMatchObject({ flow: false, lead: 3, x: 0 });
    expect(p[4]).toMatchObject({ flow: true, lead: 4, x: 0 }); // after a block: a new row
    expect(p[5]).toMatchObject({ flow: true, lead: 4, x: 252 + timeline.FLOW_GAP });
    // a row that is full wraps: four 252 px months do not fit in 936 px
    const wrapped = timeline.flowMonths([252, 252, 252, 252], 936);
    expect(wrapped.map((x) => x.lead)).toEqual([0, 0, 0, 3]);
    expect(wrapped[3].x).toBe(0);
    // a narrow month keeps room for its label
    expect(timeline.flowMonths([40, 40], 936)[1].x).toBe(timeline.FLOW_MIN + timeline.FLOW_GAP);
    // unmeasured (width 0): nothing flows
    expect(timeline.flowMonths([252, 252], 0).every((x) => !x.flow)).toBe(true);
    // one natural-size row, never stretched
    const row = single([1.5, 1], 180);
    expect(row.rows).toHaveLength(1);
    // Changed in UX round 156-7: 272 and 452 carried the library's own 2 px gap. Every photo grid shares one gap now
    // (TILE_GAP, 4 px: VIEW-123), so the second tile starts at 270 + 4.
    expect(row.rows[0].tiles.map((t) => [t.x, t.w])).toEqual([[0, 270], [274, 180]]);
    expect(row.width).toBe(454);
  });

  it("[VIEW-081] a shared row takes its height once; the scrubber jumps to the row of the month asked for", () => {
    const B = [{ month: "2024-12", count: 1 }, { month: "2024-11", count: 1 }, { month: "2024-10", count: 400 }, { month: "2024-09", count: 1 }];
    const m = new TimelineModel(B, 936, 180, [300, 300, 4000, 300]);
    const changed = m.setFlow(timeline.flowMonths([252, 252, 99999, 252], 936), 236);
    expect(changed).toBe(true);
    expect([m.height(0), m.height(1), m.height(2), m.height(3)]).toEqual([236, 0, 4000, 236]);
    expect(m.total()).toBe(236 + 4000 + 236);
    expect(m.anchor(1)).toBe(0); // 2024-11 sits in the first row
    expect(m.lead(1)).toBe(0);
    expect(m.anchor(3)).toBe(4236);
    expect(m.visibleMonth(0, 800, "2024-11")).toBe(1); // the slider stays on the month asked for
    expect(m.visibleMonth(0, 800, null)).toBe(0);
    expect(m.setFlow(timeline.flowMonths([252, 252, 99999, 252], 936), 236)).toBe(false); // nothing changed
    // a month that turns out to fill a row gets its own height back
    m.setFlow(timeline.flowMonths([252, 99999, 99999, 252], 936), 236);
    expect(m.height(1)).toBe(300);
    m.setHeight(1, 520);
    expect(m.height(1)).toBe(520);
  });

  it("[VIEW-092] 回歸：a shared row coming into view mounts every month in it, not only the first and the overscan", () => {
    // three months to a row; the virtualizer sees the first with the row's height and the others with none, starting
    // where the row ends: while the row was only partly in view the third month was left out (a hole in the row)
    const B = Array.from({ length: 7 }, (_, i) => ({ month: `2024-${String(12 - i).padStart(2, "0")}`, count: i === 0 ? 400 : 1 }));
    const m = new TimelineModel(B, 936, 180);
    m.setFlow(timeline.flowMonths([99999, 252, 252, 252, 252, 252, 252], 936), 236);
    expect(m.span(1, 1)).toEqual([1, 3]); // the row's first month in view: the whole row
    expect(m.span(0, 2)).toEqual([0, 3]);
    expect(m.span(3, 4)).toEqual([1, 6]); // a range that starts or ends inside a row reaches both ends of it
    expect(m.span(0, 0)).toEqual([0, 0]); // a month with a block of its own: itself
    // before the rows are known nothing is widened
    expect(new TimelineModel(B, 936, 180).span(1, 2)).toEqual([1, 2]);
  });
});

describe("the grid with a sparse library", () => {
  const months = [{ month: "2024-12", count: 1 }, { month: "2024-11", count: 2 }, { month: "2024-10", count: 1 }];
  const photo = (id: string, taken_at: string) => ({ id, w: 200, h: 200, thumbhash: null, taken_at, flags: [] });
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const onOpen = vi.fn();
  const open = () => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
      <PhotoGrid onOpen={onOpen} />
    </QueryClientProvider>,
  );
  beforeEach(async () => {
    await i18n.changeLanguage("zh-TW");
    vi.resetAllMocks();
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => (f(0), 0));
    Element.prototype.scrollIntoView = vi.fn();
    fake.buckets.mockResolvedValue({ buckets: months });
    fake.bucket.mockImplementation(async (month: string) => ({
      assets: month === "2024-11" ? [photo("b1", "2024-11-12T10:00:00"), photo("b2", "2024-11-03T10:00:00")] : [photo(month === "2024-12" ? "a1" : "c1", `${month}-19T10:00:00`)],
    }));
    const h = timeline.flowHeight(timeline.timelineSize(1000, "standard").target);
    fake.items = [
      { key: "0", index: 0, start: 0, end: h, size: h, lane: 0 },
      { key: "1", index: 1, start: h, end: h, size: 0, lane: 0 },
      { key: "2", index: 2, start: h, end: h, size: 0, lane: 0 },
    ];
  });
  afterEach(() => {
    if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    vi.unstubAllGlobals();
  });

  it("[VIEW-082] three sparse months sit side by side in one row, each under its own month name", async () => {
    open();
    await waitFor(() => expect(document.querySelectorAll("[data-asset]")).toHaveLength(4));
    const sections = [...document.querySelectorAll<HTMLElement>("section[data-month]")];
    expect(sections.map((s) => s.dataset.flow)).toEqual(["true", "true", "true"]);
    expect(new Set(sections.map((s) => s.style.top))).toEqual(new Set(["0px"]));
    const lefts = sections.map((s) => parseFloat(s.style.left));
    expect(lefts[0]).toBe(0);
    expect(lefts[1]).toBeGreaterThan(lefts[0]);
    expect(lefts[2]).toBeGreaterThan(lefts[1] + 2 * 180); // 2024-11 has two photos
    expect(lefts[2] + parseFloat(sections[2].style.width)).toBeLessThanOrEqual(936);
    expect(sections.map((s) => s.querySelector("[role=columnheader]")?.textContent)).toEqual(["2024 年 12 月", "2024 年 11 月", "2024 年 10 月"]);
    // one row of tiles a month: the two days of 2024-11 are not split onto rows of their own
    expect(document.querySelector(".day-header")).toBeNull();
    expect(sections[1].querySelectorAll("[role=gridcell]")).toHaveLength(2);
    expect(screen.getByTestId("photo-grid").getAttribute("data-settled")).toBe("true");
  });

  it("[VIEW-083] the keyboard walks across months in a shared row and opens the photo it is on", async () => {
    open();
    await waitFor(() => expect(document.querySelectorAll("[data-asset]")).toHaveLength(4));
    const tile = (id: string) => document.querySelector<HTMLElement>(`[data-asset="${id}"]`)!;
    act(() => tile("a1").focus());
    fireEvent.keyDown(tile("a1"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(tile("b1"));
    fireEvent.keyDown(tile("b1"), { key: "ArrowRight" });
    fireEvent.keyDown(tile("b2"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(tile("c1"));
    // a month later in the same row scrolls to the row, not past it
    expect(fake.scrollToIndex.mock.calls.every(([i]) => i === 0)).toBe(true);
    fireEvent.keyDown(tile("c1"), { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith({ bucket: 2, index: 0 }, expect.objectContaining({ total: 4 }));
    // ↓ from a row's month leaves the row: there is none below, so focus stays
    act(() => tile("a1").focus());
    fireEvent.keyDown(tile("a1"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(tile("a1"));
  });
});
