// Shared rows fill the width (audit round 153): tiles stayed at the size setting's width and left ~123 px dead at 1440,
// 245 px beside the Ask AI panel, 60 px on a phone. The column count now follows the container; the row is scaled to fit.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { fitRow } from "./layout";
import { PhotoGrid } from "./PhotoGrid";
import * as timeline from "./timeline";
import { FLOW_GAP, HEADER_H, TimelineModel, fluidMonths } from "./timeline";

const fake = vi.hoisted(() => ({
  buckets: vi.fn(), bucket: vi.fn(),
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
    getVirtualItems: () => fake.items.slice(0, count), measure: vi.fn(), getTotalSize: () => 2000, scrollToIndex: vi.fn(),
  }),
}));

const right = (p: timeline.Place) => p.x + p.w;

describe("shared rows fill the container", () => {
  it("[VIEW-093] the column count follows the width and the row is scaled to end exactly at the right edge", () => {
    // 1440 desktop: 1131 px for twenty one-photo months of 240 px (target 180). Four or five to a row, never a hole
    const wide = fluidMonths(Array(20).fill(240), 1131, 180);
    const first = wide.filter((p) => p.lead === 0);
    expect(first.length).toBeGreaterThanOrEqual(4);
    expect(right(first[first.length - 1])).toBeCloseTo(1131, 6);
    expect(first[1].x).toBeCloseTo(first[0].w + FLOW_GAP, 6);
    expect(first[0].h! / 180).toBeCloseTo(first[0].w / 240, 6); // the aspect ratio is kept
    expect(first[0].h!).toBeGreaterThanOrEqual(180 * 0.8);
    expect(first[0].h!).toBeLessThanOrEqual(180 * 1.25);
    // beside the Ask AI panel (741 px): three slightly smaller tiles, not two with 245 px empty
    const narrow = fluidMonths(Array(20).fill(240), 741, 180);
    expect(narrow.filter((p) => p.lead === 0)).toHaveLength(3);
    expect(right(narrow[2])).toBeCloseTo(741, 6);
    expect(narrow[3]).toMatchObject({ lead: 3, x: 0 });
    // a phone (342 px, 150 px tiles at target 112): two columns that end at the edge
    const phone = fluidMonths(Array(5).fill(150), 342, 112);
    expect(phone.map((p) => p.lead)).toEqual([0, 0, 2, 2, 4]);
    expect(right(phone[1])).toBeCloseTo(342, 6);
    // the last row keeps the size of the rows above instead of blowing one photo up to the full width
    expect(phone[4].w).toBeCloseTo(phone[0].w, 6);
    expect(phone[4].h).toBeCloseTo(phone[0].h!, 6);
    // a single short row is stretched by a quarter at most
    const lone = fluidMonths([240, 240], 1131, 180);
    expect(lone[0].h).toBe(225);
    expect(right(lone[1])).toBeLessThan(1131);
    // a month that fills the width keeps its own block, and the row before it ends there
    const mixed = fluidMonths([240, 5000, 240], 741, 180);
    expect(mixed[1]).toMatchObject({ flow: false, x: 0, w: 741, lead: 1 });
    expect(mixed[2]).toMatchObject({ flow: true, x: 0, lead: 2 });
    // a narrow month keeps room for its name, and the row still ends at the edge
    const slim = fluidMonths([40, 240, 240, 240, 240], 741, 180);
    const row = slim.filter((p) => p.lead === 0);
    expect(row[0].w).toBe(timeline.FLOW_MIN);
    expect(row[0].fit).toBe(false);
    expect(right(row[row.length - 1])).toBeCloseTo(741, 6);
    // unmeasured: nothing flows
    expect(fluidMonths([240, 240], 0, 180).every((p) => !p.flow)).toBe(true);
  });

  it("[VIEW-094] a month's photos are fitted into its place; each shared row has its own height", () => {
    const row = fitRow([1.5, 1], 502, 200);
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0].height).toBe(200);
    expect(row.rows[0].tiles.map((t) => [t.x, t.w])).toEqual([[0, 300], [302, 200]]);
    expect(row.width).toBe(502);
    expect(fitRow([], 100, 200).rows).toHaveLength(0);

    const B = Array.from({ length: 5 }, (_, i) => ({ month: `2024-${String(12 - i).padStart(2, "0")}`, count: 1 }));
    const m = new TimelineModel(B, 342, 112);
    const places = fluidMonths(Array(5).fill(150), 342, 112);
    expect(m.setFlow(places, timeline.flowHeight(112))).toBe(true);
    const h = timeline.flowHeight(places[0].h!);
    expect(h).toBeGreaterThan(timeline.flowHeight(112)); // the row grew with its tiles
    expect([m.height(0), m.height(1), m.height(2), m.height(3)]).toEqual([h, 0, h, 0]);
    expect(m.anchor(3)).toBe(h);
    expect(m.setFlow(places, timeline.flowHeight(112))).toBe(false);
  });
});

describe("the grid fills its width", () => {
  const months = Array.from({ length: 6 }, (_, i) => ({ month: `2024-${String(12 - i).padStart(2, "0")}`, count: 1 }));
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  beforeEach(async () => {
    await i18n.changeLanguage("zh-TW");
    vi.resetAllMocks();
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fake.buckets.mockResolvedValue({ buckets: months });
    fake.bucket.mockImplementation(async (month: string) => ({
      assets: [{ id: `p${month}`, w: 400, h: 300, thumbhash: null, taken_at: `${month}-19T10:00:00`, flags: [] }],
    }));
    fake.items = months.map((_, i) => ({ key: String(i), index: i, start: 0, end: 0, size: 0, lane: 0 }));
  });
  afterEach(() => {
    if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    vi.unstubAllGlobals();
  });

  it("[VIEW-095] six one-photo months in 936 px: four tiles end at the right edge, the rest start a row below at the same size", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
        <PhotoGrid onOpen={vi.fn()} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(document.querySelectorAll("[data-asset]")).toHaveLength(6));
    const sections = [...document.querySelectorAll<HTMLElement>("section[data-month]")];
    const px = (s: string) => parseFloat(s);
    // 4 × 240 + 3 × 16 = 1008 > 936: scaled by 0.925 rather than three tiles and 184 px of nothing
    expect(sections.slice(0, 4).map((s) => s.style.top)).toEqual(["0px", "0px", "0px", "0px"]);
    expect(px(sections[3].style.left) + px(sections[3].style.width)).toBeCloseTo(936, 3);
    const tile = sections[0].querySelector<HTMLElement>("[data-asset]")!;
    expect(px(tile.style.width)).toBeCloseTo(px(sections[0].style.width), 3);
    expect(px(tile.style.width) / px(tile.style.height)).toBeCloseTo(4 / 3, 2);
    const rowH = HEADER_H + px(tile.style.height) + 12;
    expect(px(sections[0].style.height)).toBeCloseTo(rowH, 3);
    // the second row starts under the first, at its real height
    expect(px(sections[4].style.top)).toBeCloseTo(rowH, 3);
    expect(px(sections[4].style.left)).toBe(0);
    expect(px(sections[5].querySelector<HTMLElement>("[data-asset]")!.style.height)).toBeCloseTo(px(tile.style.height), 3);
  });

  it("[VIEW-096] 回歸：every month name is a heading again, inside the grid's column header, so headings step through the months", async () => {
    months[0] = { month: "2024-12", count: 900 }; // a month with a block of its own, then sparse ones
    try {
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
          <PhotoGrid onOpen={vi.fn()} />
        </QueryClientProvider>,
      );
      await waitFor(() => expect(document.querySelectorAll("[data-asset]").length).toBeGreaterThanOrEqual(5));
      const heads = [...document.querySelectorAll<HTMLElement>("section[data-month] h2")];
      expect(heads.map((h) => h.textContent)).toEqual(["2024 年 12 月", "2024 年 11 月", "2024 年 10 月", "2024 年 9 月", "2024 年 8 月", "2024 年 7 月"]);
      // the grid's structure is unchanged: row → columnheader → heading
      for (const h of heads) {
        expect(h.parentElement?.getAttribute("role")).toBe("columnheader");
        expect(h.parentElement?.parentElement?.getAttribute("role")).toBe("row");
      }
      expect(document.querySelector("section[data-month='2024-12']")?.hasAttribute("data-flow")).toBe(false);
      expect(document.querySelector("section[data-month='2024-11']")?.getAttribute("data-flow")).toBe("true");
    } finally {
      months[0] = { month: "2024-12", count: 1 };
    }
  });
});
