// Finding photos by where they were taken (ADR-0095): what the page says and what it asks for next.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { bodyFor, chipLabel, chipsFrom, searchParams, takenIn } from "./searchPlan";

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
  place: { name: "台南", label: "台南", by_position: 1120, by_words: 500, unknown: 3200, words_too: false }, place_none: null, ...over,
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
    s.result = page({ place: { name: "中山區", label: "中山區（台北市、基隆市）", by_position: 12, by_words: 0, unknown: 0, words_too: false }, planner: planner({ filters: { place: { name: "中山區" } }, explain: ["「中山區」→ 地點"] }) });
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
    s.result = page({ place: null, planner: planner({ filters: {}, explain: [], text: "淡水夕陽", place_offers: ["淡水"] }) });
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

  it("[SRCH-UI-104] 回歸：移除地點、改用文字時，網址裡的年份和標籤都還在", async () => {
    const one = show("台灣的照片", { year: "2026", tag: "art" });
    s.result = page();
    fireEvent.click(await screen.findByRole("button", { name: "改用文字「台南」搜尋" }));
    expect(s.nav.at(-1)).toEqual({ to: "/search", search: { q: "台灣的照片", tag: "art", year: "2026", words: "1" } });
    one.unmount();
    show("台南的貓", { year: "2026" });
    fireEvent.click(await screen.findByRole("button", { name: "移除 地點：台南" }));
    expect(s.nav.at(-1)).toEqual({ to: "/search", search: { q: "貓", year: "2026" } });
  });

  it("[SRCH-UI-104] 回歸：只有地點時，移除它就回到照片頁，不是一頁沒有條件的搜尋；「照片」兩個字不當成要找的字", async () => {
    s.result = page({ planner: planner({ text: "" }) });
    show("台南的照片");
    fireEvent.click(await screen.findByRole("button", { name: "移除 地點：台南" }));
    expect(s.nav.at(-1)).toEqual({ to: "/" });
  });

  it("[SRCH-UI-104] 回歸：查詢只有日期和地點又沒有照片時，不提供會列出整個圖庫的「清除篩選條件」", async () => {
    s.result = page({ items: [], total: 0, place: { name: "台南", label: "台南", by_position: 0, by_words: 0, unknown: 0, words_too: false }, planner: planner({ text: "" }) });
    show("去年在台南");
    expect(await screen.findByText("地點：台南")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "清除篩選條件" })).toBeNull();
    expect(screen.getByTestId("place-note").textContent).toContain("在「台南」沒有符合其他條件的照片。");
    // …and whatever takes the last chip away, a query is never sent as nothing
    expect(bodyFor("去年在台南", [], { text: "", place: true })).toEqual({ q: "去年在台南", filters: {} });
  });

  it("[SRCH-UI-108] 回歸：查詢只剩日期時移除它，回到照片頁，不是網址空白的整個圖庫；年份標籤等其他條件留著", async () => {
    const dated = { filters: { taken_at: { from: "2025-01-01", to: "2026-01-01" } }, explain: ["「去年」→ 2025"], text: "" };
    s.result = page({ place: null, planner: planner(dated) });
    const one = show("去年");
    fireEvent.click(await screen.findByRole("button", { name: /^移除 .*2025/ }));
    expect(s.nav.at(-1)).toEqual({ to: "/" });
    one.unmount();
    show("去年", { tag: "art" });
    fireEvent.click(await screen.findByRole("button", { name: /^移除 .*2025/ }));
    expect(s.nav.at(-1)).toEqual({ to: "/search", search: { q: "", tag: "art" } });
  });

  it("[SRCH-UI-105] 有別的字時，沒有位置資訊的張數不說成是符合這些字的", async () => {
    s.result = page({ total: 6, place: { name: "台南", label: "台南", by_position: 4, by_words: 2, unknown: 30, words_too: true } });
    show("台南的貓");
    expect((await screen.findByTestId("place-note")).textContent).toContain("4 張依拍攝位置、2 張依資料夾或說明文字找到。沒有位置資訊的照片（30 張）沒有列入。");
  });

  it("[SRCH-UI-105] 兩個地點時兩個都提供，按下只留那一個", async () => {
    s.result = page({ place: null, planner: planner({ filters: {}, explain: [], text: "東京 巴黎", place_offers: ["東京", "巴黎"] }) });
    show("東京到巴黎");
    fireEvent.click(await screen.findByRole("button", { name: "只看在巴黎拍的" }));
    expect(s.nav.at(-1)).toEqual({ to: "/search", search: { q: "在巴黎拍的照片" } });
    expect(screen.getByRole("button", { name: "只看在東京拍的" })).toBeTruthy();
  });

  it("[SRCH-UI-106] 狀態說明不含按鈕；按下「改用文字」後焦點到標題，不掉到頁面", async () => {
    show("台南的貓");
    const b = await screen.findByRole("button", { name: "改用文字「台南」搜尋" });
    expect(b.closest('[role="status"]')).toBeNull();
    expect(b.className).toContain("place-action");
    fireEvent.click(b);
    await waitFor(() => expect(document.activeElement?.id).toBe("search-h"));
  });

  it("[SRCH-UI-107] 回歸：網址帶年份時，選項按鈕仍在", async () => {
    const plain = page({ place: null, planner: planner({ filters: {}, explain: [], text: "淡水夕陽", place_offers: ["淡水"] }) });
    const second = { ...plain, planner: undefined };
    s.result = plain;
    show("淡水夕陽", { year: "2026" });
    await screen.findByRole("button", { name: "只看在淡水拍的" });
    s.result = second; // the search that follows, with the year, is not planned again
    await waitFor(() => expect(s.bodies.length).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 50));
    fireEvent.click(screen.getByRole("button", { name: "只看在淡水拍的" }));
    expect(s.nav.at(-1)).toEqual({ to: "/search", search: { q: "在淡水拍的 夕陽", year: "2026" } });
  });

  it("[SRCH-UI-107] 回歸：從兩個地點選一個時，其他的字還在；英文地名的寫法", () => {
    expect(takenIn("台北和東京的貓", "台北", ["台北", "東京"])).toBe("在台北拍的 貓");
    expect(takenIn("從東京到巴黎", "巴黎", ["東京", "巴黎"])).toBe("在巴黎拍的照片");
    expect(takenIn("cats in tokyo and paris", "paris", ["tokyo", "paris"])).toBe("cats from Paris");
    expect(takenIn("Taipei", "taipei", ["taipei"])).toBe("photos from Taipei");
  });

  it("[SRCH-UI-107] 否定的地點：說明還看不懂，不假裝套用了", async () => {
    s.result = page({ place: null, planner: planner({ filters: {}, explain: [], text: "不是 台北", place_not: "台北" }) });
    show("不是在台北拍的");
    expect(await screen.findByText("還不能排除地點，所以沒有套用「台北」；下面是依文字找到的。")).toBeTruthy();
  });
});
