// Finding photos by where they were taken (ADR-0095): what the page says and what it asks for next.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { bodyFor, chipLabel, chipsFrom, searchParams } from "./searchPlan";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const s = vi.hoisted(() => ({ result: null as unknown, bodies: [] as Array<Record<string, unknown>>, nav: [] as unknown[] }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    search: async (b: Record<string, unknown>) => (s.bodies.push(b), s.result),
    searchIndex: async () => ({ total: 10, searchable: 10 }),
    preset: async () => ({ categories: [] }),
    roots: async () => [],
  },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => (a: unknown) => s.nav.push(a),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { SearchPage } from "./SearchPage";

const hit = (id: string) => ({ asset_id: id, ch: null, score: 0, matched_by: ["filter"], category: null, tags: [], caption: null, taken_at: null });
const planner = (over: object = {}) => ({ source: "rules", confidence: 0.8, explain: ["「台南」→ 地點"], text: "貓", filters: { place: { name: "台南" } }, unapplied: [], ...over });
const page = (over: object = {}) => ({
  items: [hit("a"), hit("b")], facets: {}, total: 1620, next_cursor: null, degraded: [], planner: planner(),
  place: { name: "台南", label: "台南", by_position: 1120, by_words: 500, unknown: 3200 }, place_none: null, ...over,
});
const show = (q: string, props: object = {}) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SearchPage q={q} {...props} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  s.bodies.length = 0;
  s.nav.length = 0;
  s.result = page();
});

describe("a place in the search (ADR-0095)", () => {
  it("[SRCH-UI-098] 地點是可以移除的標籤；說出依位置與依文字各幾張、有幾張沒有位置資訊", async () => {
    show("台南的貓");
    const chip = await screen.findByText("地點：台南");
    expect(chip.closest("ul")?.getAttribute("aria-label")).toBeTruthy();
    expect(screen.getByTestId("place-note").textContent).toBe("1,120 張依拍攝位置、500 張依資料夾或說明文字找到。另有 3,200 張沒有位置資訊，無法判斷。改用文字「台南」搜尋");
    fireEvent.click(screen.getByRole("button", { name: "移除 地點：台南" }));
    expect(s.nav).toEqual([{ to: "/search", search: { q: "貓" } }]);
  });

  it("[SRCH-UI-098] 同名的地方寫出是哪幾個；數量是 0 的不提", async () => {
    s.result = page({ place: { name: "中山區", label: "中山區（台北市、基隆市）", by_position: 12, by_words: 0, unknown: 0 }, planner: planner({ filters: { place: { name: "中山區" } }, explain: ["「中山區」→ 地點"] }) });
    show("中山區的貓");
    expect(await screen.findByText("地點：中山區（台北市、基隆市）")).toBeTruthy();
    expect(screen.getByTestId("place-note").textContent).toBe("12 張依拍攝位置找到。改用文字「中山區」搜尋");
  });

  it("[SRCH-UI-099] 「改用文字搜尋」寫進網址，重新整理也一樣，而且真的當成文字送出", async () => {
    show("台南的貓");
    fireEvent.click(await screen.findByRole("button", { name: "改用文字「台南」搜尋" }));
    expect(s.nav).toEqual([{ to: "/search", search: { q: "台南的貓", words: "1" } }]);
    expect(searchParams({ q: "台南", words: 1 })).toEqual({ q: "台南", words: "1" });
    expect(searchParams({ q: "台南", words: "x" })).toEqual({ q: "台南" });
    s.bodies.length = 0;
    s.result = page({ place: null, planner: planner({ filters: {}, explain: [], text: "台南 貓" }) });
    show("台南的貓", { words: "1" });
    await waitFor(() => expect(s.bodies.length).toBeGreaterThan(0));
    expect(s.bodies.every((b) => b.place_as_words === true)).toBe(true);
  });

  it("[SRCH-UI-100] 改了別的標籤，地點仍在送出的條件裡（漏送就會悄悄變成全部照片）", () => {
    const p = planner() as never;
    const chips = chipsFrom(p);
    expect(chips).toEqual([{ kind: "place", value: "台南" }]);
    expect(bodyFor("台南的貓", [...chips, { kind: "tag", value: "art" }], { text: "貓" })).toEqual({ q: "貓", filters: { tags_all: ["art"], place: "台南" } });
    expect(chipLabel(i18n.t.bind(i18n) as never, chips[0]!, {})).toBe("地點：台南");
  });

  it("[SRCH-UI-101] 不確定是不是地點時只提供選項；按下才只看那裡拍的", async () => {
    s.result = page({ place: null, planner: planner({ filters: {}, explain: [], text: "淡水夕陽", place_offer: "淡水" }) });
    show("淡水夕陽");
    fireEvent.click(await screen.findByRole("button", { name: "只看在淡水拍的" }));
    expect(s.nav).toEqual([{ to: "/search", search: { q: "在淡水拍的 夕陽" } }]);
    expect(screen.queryByTestId("place-note")).toBeNull();
  });

  it("[SRCH-UI-102] 圖庫沒有在那裡拍的照片時說出來，並說明下面是依文字找的", async () => {
    s.result = page({ place: null, place_none: "京都", planner: planner({ filters: {}, explain: [], text: "京都" }) });
    show("京都的照片");
    expect(await screen.findByText("沒有位置在「京都」的照片，下面是依文字找到的。")).toBeTruthy();
    s.result = page({ place: null, place_none: "日本", items: [], total: 0, planner: planner({ filters: {}, explain: [], text: "日本" }) });
    show("日本的照片");
    expect(await screen.findByText("沒有位置在「日本」的照片。")).toBeTruthy();
  });
});
