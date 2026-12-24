import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const s = vi.hoisted(() => ({ search: vi.fn(), analyze: vi.fn(), total: 12 }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    search: s.search,
    analyzeSource: s.analyze,
    sources: async () => [{ id: "s1", root_alias: "a", sub_path: "" }, { id: "s2", root_alias: "b", sub_path: "" }],
    buckets: async () => ({ buckets: [{ month: "2024-04", count: s.total }] }),
    preset: async () => ({
      categories: [
        { key: "landscape", name: "風景" },
        { key: "food", name: "美食" },
      ],
    }),
  },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));

import { ExplorePage } from "./ExplorePage";

const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: [], category: "food", tags: [], caption: null, taken_at: null });
const result = (items: unknown[], facets = {}) => ({ items, facets, total: items.length, next_cursor: null, degraded: [] });
const ui = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ExplorePage />
    </QueryClientProvider>,
  );

describe("seeing what the AI found (ADR-0029)", () => {
  it("[DEMO-010] explains that pre-labelled teaching examples are not measured model predictions", async () => {
    document.documentElement.dataset.opaDemo = "readonly";
    try {
      s.total = 12;
      s.search.mockResolvedValue(result([hit("food")], { category: { food: 12 }, tags: {} }));
      ui();
      const summary = await screen.findByTestId("explore-summary");
      await waitFor(() => expect(summary.textContent).toMatch(/12.*預先分類/));
      expect(summary.textContent).not.toContain("已分析");
    } finally {
      delete document.documentElement.dataset.opaDemo;
    }
  });
  it("[IMP-020] 分類與數量一眼看得到，多到少排列，並標出還沒分析的張數", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue(result([hit("a")], { category: { food: 3, landscape: 7 }, tags: { 海邊: 2 } }));
    ui();
    const chips = await screen.findAllByRole("button", { pressed: false });
    await waitFor(() => expect(screen.getByRole("button", { name: /風景/ })).toBeTruthy());
    const names = chips.map((c) => c.textContent);
    expect(names.findIndex((n) => n?.includes("風景"))).toBeLessThan(names.findIndex((n) => n?.includes("美食")));
    expect(screen.getByRole("button", { name: /海邊/ })).toBeTruthy();
    expect(screen.getByTestId("explore-summary").textContent).toContain("10");
    expect(screen.getByTestId("explore-summary").textContent).toContain("2");
  });

  it("[IMP-020] 點分類就篩選照片", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue(result([hit("a")], { category: { food: 3 } }));
    ui();
    fireEvent.click(await screen.findByRole("button", { name: /美食/, pressed: false }));
    await waitFor(() => expect(s.search.mock.calls.some(([b]) => b.filters?.category === "food")).toBe(true));
    expect(await screen.findByRole("button", { name: /美食/, pressed: true })).toBeTruthy();
  });

  it("[IMP-020] 還沒有分析結果時說明，並帶去匯入", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue(result([], {}));
    ui();
    await screen.findByText(/還沒有分析結果/);
    expect(screen.getByRole("link", { name: "匯入照片" }).getAttribute("href")).toBe("/import");
  });
  it("[EXPLORE-013] 還沒有分析結果時是共用的置中空狀態（圖示、標題、一句話、一個動作），頁面標題仍是「分類」；不再是一個靠左的 h1（UX 稽核 156-7）", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue(result([], {}));
    const view = ui();
    const box = await screen.findByTestId("empty-state");
    expect(box.querySelector("h2")?.textContent).toBe("還沒有分析結果");
    expect(box.querySelector("p")?.textContent).toBe("匯入資料夾後，AI 會分析每張照片，結果會顯示在這裡。");
    expect(box.querySelector("svg")).toBeTruthy();
    expect(view.container.querySelector("h1")?.textContent).toBe("分類");
    const acts = box.querySelectorAll("a, button");
    expect(acts).toHaveLength(1);
    // drawn as the shared button, at the shared height (the Link is a stand-in here: read from the source)
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(`${process.cwd()}/src/features/library/ExplorePage.tsx`, "utf-8")).toMatch(/<Link to="\/import" className="btn btn-md /);
  });
});

describe("the words the AI wrote (ADR-0029)", () => {
  it("[IMP-021] 每張照片都看得到 AI 的說明文字", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue(result([{ ...hit("a"), caption: "一盤中式炒菜配白飯" }], { category: { food: 3 } }));
    ui();
    expect(await screen.findByText("一盤中式炒菜配白飯")).toBeTruthy();
  });

  it("[IMP-022] 標籤顯示名稱，不顯示內部代號", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue({ ...result([hit("a")], { category: { food: 3 }, tags: { "people.child": 4 } }), tag_names: { "people.child": "小孩" } });
    ui();
    expect(await screen.findByRole("button", { name: /小孩/ })).toBeTruthy();
    expect(screen.queryByText("people.child")).toBeNull();
  });

  it("[IMP-023] 沒分析的照片一鍵補上，每個來源各跑一次", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue(result([hit("a")], { category: { food: 3 } }));
    s.analyze.mockReset();
    s.analyze.mockResolvedValue({ job_id: "j" });
    ui();
    fireEvent.click(await screen.findByRole("button", { name: /分析剩下的 9 張/ }));
    await waitFor(() => expect(s.analyze).toHaveBeenCalledTimes(2));
    expect(s.analyze.mock.calls.map(([id]) => id)).toEqual(["s1", "s2"]);
  });

  it("[IMP-025] 回歸：選的分類在網址裡，可以分享、重新整理後還在（驗證第 1 輪）", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue(result([hit("a")], { category: { food: 3 } }));
    const onPick = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ExplorePage initial={{ kind: "category", value: "food" }} onPick={onPick} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(s.search.mock.calls.some(([b]) => b.filters?.category === "food")).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: /美食/, pressed: true }));
    expect(onPick).toHaveBeenLastCalledWith(null); // a second click clears it, and the URL follows
  });

  it("[IMP-026] 回歸：分類頁先列概念，不列「地板」「坐姿」這類泛用標籤（驗證第 1 輪）", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue({
      ...result([hit("a")], { category: { food: 3 }, tags: { 地板: 187, "people.child": 166, 坐姿: 68, "object.blocks": 33 } }),
      tag_names: { "people.child": "小孩", "object.blocks": "積木" },
    });
    ui();
    expect(await screen.findByRole("button", { name: /小孩/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /積木/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /地板/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /坐姿/ })).toBeNull();
  });

  it("[IMP-038] 回歸：兩列有標題「類別」「標籤」；選了一個後照片上方寫出它與張數（驗證第 55 輪：分不出類別與標籤）", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue(result([hit("a")], { category: { food: 3 }, tags: { 海邊: 2 } }));
    ui();
    expect(await screen.findByRole("heading", { name: "類別" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "標籤" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /美食/, pressed: false }));
    expect((await screen.findByRole("heading", { name: /美食/ })).textContent).toContain("3 張");
  });

  it("[IMP-039] 回歸：已分析的張數不把重複照片收起來，與匯入頁一致（驗證第 56 輪：845/845 對 665 + 180）", async () => {
    s.search.mockReset();
    s.search.mockResolvedValue(result([hit("a")], { category: { food: 3 } }));
    ui();
    await waitFor(() => expect(s.search).toHaveBeenCalled());
    const facets = s.search.mock.calls.map(([b]) => b).find((b) => b.facets?.includes("category"));
    expect(facets?.collapse_duplicates).toBe(false); // 20 groups of 10 copies hid 180 analysed photos from the count
  });
});

