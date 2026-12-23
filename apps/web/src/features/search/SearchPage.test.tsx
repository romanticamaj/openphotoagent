import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const s = vi.hoisted(() => ({ result: null as unknown, calls: 0, last: null as unknown, nav: null as unknown as (a: unknown) => void }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    search: (b: unknown) => {
      s.calls += 1;
      s.last = b;
      return s.result ? Promise.resolve(s.result) : new Promise(() => undefined); // still searching unless set
    },
    searchIndex: async () => ({ total: 10, searchable: 10 }),
    preset: async () => ({ categories: [{ key: "plants", name: "植物" }] }),
    roots: async () => [],
  },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => (a: unknown) => s.nav?.(a),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { BatchBar, SearchPage } from "./SearchPage";

describe("search while it runs (audit round 40)", () => {
  it("[SRCH-UI-020] 回歸：第一次搜尋還沒回來時，顯示正在搜尋與佔位格（驗證第 40 輪：約 3 秒什麼都沒有）", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="海邊" />
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("status", { name: "搜尋中" })).textContent).toContain("正在搜尋");
    expect(screen.getByTestId("search-skeleton").getAttribute("aria-busy")).toBe("true");
  });
});

describe("「可能相關」 apart from the count (ADR-0047)", () => {
  it("[SRCH-UI-029] 沒有確定符合時說「沒有確定符合的照片」，下面收起「可能相關 N 張」，不算進張數", async () => {
    s.result = {
      items: [],
      facets: {},
      total: 0,
      next_cursor: null,
      degraded: [],
      possible_total: 2,
      possible: [
        { asset_id: "p1", ch: null, caption: null, taken_at: null, matched_by: ["image_vector"] },
        { asset_id: "p2", ch: null, caption: null, taken_at: null, matched_by: ["image_vector"] },
      ],
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="吃飯" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("沒有確定符合的照片")).toBeTruthy();
    const box = screen.getByTestId("possible");
    expect(box.tagName).toBe("DETAILS");
    expect(box.querySelector("summary")?.textContent).toContain("可能相關 2 張");
    expect(box.querySelectorAll("img")).toHaveLength(2);
    // tiles in flow, not stacked: the shared .tile class is absolutely positioned on the timeline (audit round 68)
    for (const b of box.querySelectorAll("button")) expect((b as HTMLElement).style.position).toBe("relative");
    s.result = null;
  });
});


describe("nothing found has a next step (audit round 69)", () => {
  it("[SRCH-UI-030] 回歸：找不到時列出查詢裡找得到照片的詞與張數，可直接點（驗證第 69 輪：19 個查詢只剩一句「找不到」）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [], suggest: [{ q: "山", n: 3 }] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="爬山" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("找不到符合的照片")).toBeTruthy();
    const box = screen.getByTestId("suggest");
    expect(box.textContent).toContain("試試");
    expect(screen.getByRole("button", { name: "山（3 張以上）" })).toBeTruthy();
    s.result = null;
  });
});

describe("a dead end is not a dead end (audit round 70)", () => {
  it("[SRCH-UI-031] 回歸：找不到時可以把同一句話拿去問 AI；建議詞的張數是下限（驗證第 70 輪：23 個查詢沒有下一步；山 說 1 開出 2）", async () => {
    const asked = vi.fn();
    window.addEventListener("opa:ask", (e) => asked((e as CustomEvent<string>).detail));
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [], suggest: [{ q: "山", n: 1 }] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="爬山" />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("button", { name: "山（1 張以上）" })).toBeTruthy();
    screen.getByRole("button", { name: "問 AI「爬山」" }).click();
    expect(asked).toHaveBeenCalledWith("爬山");
    s.result = null;
  });
});

describe("part of the question unanswered (audit round 73)", () => {
  it("[SRCH-UI-033] 回歸：有字被放下、仍有照片時，也可以把整句拿去問 AI（驗證第 73 輪：游泳池玩水、搭飛機沒有問 AI）", async () => {
    s.result = {
      items: [{ asset_id: "a1", ch: null, score: 1, matched_by: ["fulltext"], category: null, tags: [], caption: "泳池", taken_at: null }],
      facets: {}, total: 1, next_cursor: null, degraded: [], possible_total: 0, possible: [], relaxed: ["玩水"],
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="游泳池玩水" />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("button", { name: "問 AI「游泳池玩水」" })).toBeTruthy();
    s.result = null;
  });
});

describe("no sure match, some possible (audit round 75)", () => {
  it("[SRCH-UI-034] 沒有確定符合、只有可能相關時，也可以把整句拿去問 AI", async () => {
    s.result = {
      items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 1,
      possible: [{ asset_id: "p1", ch: null, caption: null, taken_at: null, matched_by: ["image_vector"] }],
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="彈跳床" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("沒有確定符合的照片")).toBeTruthy();
    expect(screen.getByRole("button", { name: "問 AI「彈跳床」" })).toBeTruthy();
    s.result = null;
  });
});

describe("one search per query (audit round 76)", () => {
  it("[SRCH-UI-035] 回歸：規則解析後不再重搜同一個答案（驗證第 76 輪：每個查詢打兩次 /search，等待時間加倍）", async () => {
    s.calls = 0;
    s.result = {
      items: [{ asset_id: "a1", ch: null, score: 1, matched_by: ["tag"], category: null, tags: [], caption: "貓", taken_at: null }],
      facets: {}, total: 1, next_cursor: null, degraded: [], possible_total: 0, possible: [],
      planner: { source: "rules", confidence: 0.6, explain: [], text: "貓", filters: {}, unapplied: [] },
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="貓" />
      </QueryClientProvider>,
    );
    await screen.findByText("1 張");
    await new Promise((r) => setTimeout(r, 50));
    expect(s.calls).toBe(1);
    s.result = null;
  });
});

describe("one way to say none (audit round 76)", () => {
  it("[SRCH-UI-036] 回歸：只有可能相關時，標題旁不再寫「0 張」（驗證第 76 輪）", async () => {
    s.result = {
      items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 1,
      possible: [{ asset_id: "p1", ch: null, caption: null, taken_at: null, matched_by: ["image_vector"] }],
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="博物館" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("沒有確定符合的照片")).toBeTruthy();
    expect(screen.queryByTestId("result-count")).toBeNull();
    s.result = null;
  });
});

describe("a theme's photos (audit round 80)", () => {
  it("[SRCH-UI-037] 回歸：/search 帶 tag 與 year 時，以該標籤與年份篩選，不靠文字（回憶主題的「看全部」）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="" tag="activity.soccer" year="2025" />
      </QueryClientProvider>,
    );
    await screen.findByText("找不到符合的照片");
    const b = s.last as { q: unknown; filters: Record<string, unknown> };
    expect(b.q).toBeNull();
    expect(b.filters).toMatchObject({ tags_all: ["activity.soccer"], taken_from: "2025-01-01", taken_to: "2025-12-31" });
    s.result = null;
  });
});

describe("edited photos", () => {
  it("[EDIT-009] 編輯過的照片在搜尋結果裡照編輯畫出（裁切與濾鏡）", async () => {
    const hit = { asset_id: "e1", ch: null, score: 1, matched_by: ["fulltext"], category: null, tags: [], caption: "花", taken_at: null, ed: { v: 1, exposure: 0.5, crop: { x: 0, y: 0, w: 0.5, h: 1 } } };
    s.result = { items: [hit], facets: {}, total: 1, next_cursor: null, degraded: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="花" />
      </QueryClientProvider>,
    );
    const tile = (await screen.findAllByTestId("search-result"))[0]!;
    const inner = tile.querySelector<HTMLElement>("[data-edit-inner]");
    expect(inner?.style.width).toBe("200%");
    expect(inner?.style.filter).toMatch(/#opa-e-/);
    s.result = null;
  });
});

describe("an event's page", () => {
  it("[SRCH-UI-065] 回歸：活動的「看全部」頁標題用卡片的名稱（驗證第 144～145 輪：「「2026年6月22日」的搜尋結果」）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="2026年6月22日" title="6/22 · 運動場" />
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("6/22 · 運動場"));
    s.result = null;
  });
});

describe("few hits", () => {
  it("[SRCH-UI-066] 回歸：只找到一兩張時，也在結果上方列出「也可以試試」的相關詞（驗證第 147～148 輪：跳房子 1 張、沒有下一步）", async () => {
    const hit = { asset_id: "h1", ch: null, score: 1, matched_by: ["fulltext"], category: null, tags: [], caption: "跳房子", taken_at: null };
    s.result = { items: [hit], facets: {}, total: 1, next_cursor: null, degraded: [], suggest: [{ q: "遊樂場", n: 14 }] } as never;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="跳房子" />
      </QueryClientProvider>,
    );
    const chip = await screen.findByRole("button", { name: "遊樂場（14 張以上）" });
    expect(screen.getByText("也可以試試：")).toBeTruthy();
    expect(chip.closest("[data-testid='suggest-more']")).toBeTruthy(); // above the results, not the 0 page's
    s.result = null;
  });
});

describe("one title a memory", () => {
  it("[SRCH-UI-064] 回歸：主題的「看全部」頁標題和卡片一樣（驗證第 143 輪：卡片「今年的白板」，打開的頁面寫「2026 的白板」）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [], tag_names: { "object.whiteboard": "白板" }, today: "2026-11-18" } as never;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="" tag="object.whiteboard" year="2026" />
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("今年的白板"));
    s.result = null;
  });
});

describe("a theme's chip is named (audit round 81)", () => {
  it("[SRCH-UI-038] 回歸：從主題來的標籤晶片顯示名稱「手工」，不是 activity.crafts", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [], tag_names: { "activity.crafts": "手工" } };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="" tag="activity.crafts" year="2026" />
      </QueryClientProvider>,
    );
    await screen.findByText("找不到符合的照片");
    expect(screen.getByText("手工")).toBeTruthy();
    expect(screen.queryByText("activity.crafts")).toBeNull();
    // the page is the theme's, not 「搜尋結果」 (audit round 83)
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("2026 的手工");
    s.result = null;
  });
});

describe("a theme's title is its chips' (audit round 84)", () => {
  it("[SRCH-UI-039] 回歸：移除主題的標籤或年份晶片後，標題回到「搜尋結果」", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [], tag_names: { "activity.crafts": "手工" } };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="" tag="activity.crafts" year="2026" />
      </QueryClientProvider>,
    );
    await screen.findByText("找不到符合的照片");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("2026 的手工");
    screen.getByRole("button", { name: "移除 手工" }).click();
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("搜尋結果"));
    s.result = null;
  });
});

describe("a theme's filters live in the address (audit round 85)", () => {
  it("[SRCH-UI-040] 回歸：移除從網址來的標籤或年份晶片，網址跟著改（驗證第 85 輪：重新整理又出現、上一頁跳回分類）", async () => {
    const went: unknown[] = [];
    s.nav = (a) => went.push(a);
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [], tag_names: { "activity.crafts": "手工" } };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="" tag="activity.crafts" year="2026" />
      </QueryClientProvider>,
    );
    await screen.findByText("找不到符合的照片");
    screen.getByRole("button", { name: "移除 手工" }).click();
    expect(went).toEqual([{ to: "/search", search: { q: "", year: "2026" } }]);
    s.result = null;
    s.nav = null as unknown as (a: unknown) => void;
  });
});

describe("load more keeps your place (audit round 85)", () => {
  it("[SRCH-UI-041] 回歸：按「載入更多」後焦點到第一張新照片（驗證第 85 輪：焦點掉到頁面）", async () => {
    const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: ["tag"], category: null, tags: [], caption: id, taken_at: null });
    s.result = { items: [hit("a1"), hit("a2")], facets: {}, total: 3, next_cursor: "c1", degraded: [], possible_total: 0, possible: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="貓" />
      </QueryClientProvider>,
    );
    const more = await screen.findByRole("button", { name: /載入更多/ });
    s.result = { items: [hit("a3")], facets: {}, total: 3, next_cursor: null, degraded: [], possible_total: 0, possible: [] };
    more.click();
    await waitFor(() => expect((document.activeElement as HTMLElement | null)?.dataset.asset).toBe("a3"), { timeout: 3000 }); // a page and a frame: slow under a full run
    s.result = null;
  });
});

describe("what browsing folds, and where focus goes (audit round 86)", () => {
  it("[SRCH-UI-042] 回歸：瀏覽時說出幾張近似重複收在代表照片裡（驗證第 86 輪：845 張的圖庫寫 665 張）", async () => {
    const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: [], category: null, tags: [], caption: id, taken_at: null });
    s.result = { items: [hit("a1")], facets: {}, total: 665, collapsed: 180, next_cursor: null, degraded: [], possible_total: 0, possible: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="" tag="activity.crafts" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/另有 180 張近似重複/)).toBeTruthy();
    s.result = null;
  });

  it("[SRCH-UI-043] 回歸：移除晶片後焦點不掉到頁面（驗證第 86 輪：焦點到 BODY）", async () => {
    s.nav = () => undefined;
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [], tag_names: { "activity.crafts": "手工" } };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="" tag="activity.crafts" year="2026" />
      </QueryClientProvider>,
    );
    await screen.findByText("找不到符合的照片");
    const x = screen.getByRole("button", { name: "移除 手工" });
    x.focus();
    x.click();
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("移除 2026"));
    s.result = null;
    s.nav = null as unknown as (a: unknown) => void;
  });
});

describe("a search page says what it searched (audit round 91)", () => {
  it("[SRCH-UI-044] 回歸：文字查詢的頁面標題帶著查詢字（驗證第 91 輪：只寫「搜尋結果」）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="海邊" />
      </QueryClientProvider>,
    );
    await screen.findByText("找不到符合的照片");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("「海邊」的搜尋結果");
    s.result = null;
  });
});

describe("a theme's title from the start (audit round 92)", () => {
  it("[SRCH-UI-045] 回歸：從主題卡片來時，名稱跟著網址，標題一開始就是「2026 的手工」（驗證第 92 輪：先閃 activity.crafts）", async () => {
    s.result = null; // the answer has not come yet
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="" tag="activity.crafts" year="2026" name="手工" />
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("2026 的手工");
  });
});

describe("load more says when it fails (audit round 102)", () => {
  it("[SRCH-UI-046] 回歸：載入更多失敗時說出來並可重試（驗證第 102 輪：按了沒反應，還寫「還有 324 張」）", async () => {
    const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: ["tag"], category: null, tags: [], caption: id, taken_at: null });
    s.result = { items: [hit("a1")], facets: {}, total: 3, next_cursor: "c1", degraded: [], possible_total: 0, possible: [] };
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SearchPage q="貓" />
      </QueryClientProvider>,
    );
    const more = await screen.findByRole("button", { name: /載入更多/ });
    s.result = Promise.reject(new Error("CURSOR_INVALID")) as unknown;
    (s.result as Promise<unknown>).catch(() => undefined);
    more.click();
    expect(await screen.findByText("沒能載入更多照片", {}, { timeout: 4000 })).toBeTruthy(); // after one retry, ~1 s
    expect(screen.getByRole("button", { name: "重試" })).toBeTruthy();
    // one way to try again, not two buttons (audit round 103)
    expect(screen.queryByRole("button", { name: /載入更多/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "重試" })); // focus goes with it (round 104)
    expect(screen.getByRole("alert").textContent).toBe("沒能載入更多照片"); // the button is not read as part of it (round 106)
    s.result = null;
  });
});

describe("load more shows it is working (audit round 103)", () => {
  it("[SRCH-UI-047] 回歸：載入中按鈕寫「載入中…」；失敗不重試三次才說（驗證第 103 輪：約 7 秒沒有任何反應）", async () => {
    const { searchRetry } = await import("./SearchPage");
    expect(searchRetry).toBeLessThanOrEqual(1);
    const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: ["tag"], category: null, tags: [], caption: id, taken_at: null });
    s.result = { items: [hit("a1")], facets: {}, total: 3, next_cursor: "c1", degraded: [], possible_total: 0, possible: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="貓" />
      </QueryClientProvider>,
    );
    const more = await screen.findByRole("button", { name: /載入更多/ });
    s.result = null; // the next page does not come yet
    more.click();
    expect(await screen.findByRole("button", { name: "載入中…" })).toBeTruthy();
  });
});

describe("retry takes focus and shows it works (audit round 104)", () => {
  it("[SRCH-UI-048] 回歸：載入失敗時焦點到「重試」，重試中寫「重試中…」；載入中再按不會多送（驗證第 104 輪）", async () => {
    let asked = 0;
    const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: ["tag"], category: null, tags: [], caption: id, taken_at: null });
    s.result = { items: [hit("a1")], facets: {}, total: 3, next_cursor: "c1", degraded: [], possible_total: 0, possible: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="貓" />
      </QueryClientProvider>,
    );
    const more = await screen.findByRole("button", { name: /載入更多/ });
    s.result = null; // pending
    const before = s.calls;
    more.click();
    (await screen.findByRole("button", { name: "載入中…" })).click(); // a second press while it loads
    asked = s.calls - before;
    expect(asked).toBe(1);
  });
});

describe("a page that came is said (audit round 105)", () => {
  it("[SRCH-UI-049] 回歸：載入更多成功時唸出「已載入 N 張，共 M 張」（驗證第 105 輪：成功沒有任何提示）", async () => {
    const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: ["tag"], category: null, tags: [], caption: id, taken_at: null });
    s.result = { items: [hit("a1"), hit("a2")], facets: {}, total: 3, next_cursor: "c1", degraded: [], possible_total: 0, possible: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="貓" />
      </QueryClientProvider>,
    );
    const more = await screen.findByRole("button", { name: /載入更多/ });
    s.result = { items: [hit("a3")], facets: {}, total: 3, next_cursor: null, degraded: [], possible_total: 0, possible: [] };
    more.click();
    expect(await screen.findByText("已載入 3 張，共 3 張")).toBeTruthy();
    s.result = null;
  });
});

describe("load more keeps its place when it fails (audit round 109)", () => {
  it("[SRCH-UI-050] 回歸：載入失敗時「載入中…」原地變成「重試」（驗證第 109 輪：按鈕右移 120 px、下移 8 px）", async () => {
    const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: ["tag"], category: null, tags: [], caption: id, taken_at: null });
    s.result = { items: [hit("a1")], facets: {}, total: 3, next_cursor: "c1", degraded: [], possible_total: 0, possible: [] };
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SearchPage q="貓" />
      </QueryClientProvider>,
    );
    const more = await screen.findByRole("button", { name: /載入更多/ });
    const row = more.parentElement;
    s.result = Promise.reject(new Error("CURSOR_INVALID")) as unknown;
    (s.result as Promise<unknown>).catch(() => undefined);
    more.click();
    const retry = await screen.findByRole("button", { name: "重試" }, { timeout: 4000 });
    expect(retry).toBe(more); // the same button, in the same place: only its words change
    expect(retry.parentElement).toBe(row);
    s.result = null;
  });
});

describe("a page that finds nothing can always browse (audit round 120)", () => {
  it("[SRCH-UI-051] 回歸：查無結果時除了問 AI，還能「瀏覽分類」到探索頁（驗證第 120 輪：拔河只剩問 AI）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [] };
    const went: unknown[] = [];
    s.nav = (a: unknown) => went.push(a);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="拔河" />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("button", { name: "問 AI「拔河」" })).toBeTruthy();
    screen.getByRole("button", { name: "瀏覽分類" }).click();
    expect(went).toEqual([{ to: "/explore", search: { category: undefined, tag: undefined } }]);
    s.nav = null as unknown as (a: unknown) => void;
    s.result = null;
  });
});

describe("a page that finds nothing says it once (audit round 123)", () => {
  it("[SRCH-UI-052] 回歸：0 張且有被略過的字時只說一次「找不到符合的照片」，不疊「沒有完全符合」與「沒有照片拍到…」（驗證第 123 輪：旋轉木馬疊三層標題）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [], relaxed: ["旋轉", "木馬"] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="旋轉木馬" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("找不到符合的照片")).toBeTruthy();
    expect(screen.queryByText("沒有完全符合的照片")).toBeNull();
    expect(screen.queryByText(/沒有照片拍到/)).toBeNull();
    expect(screen.getByRole("button", { name: "瀏覽分類" })).toBeTruthy(); // the next steps stay
    s.result = null;
  });

  it("[SRCH-UI-053] 回歸：0 張且有被略過的字時，標題旁仍和其他查無結果頁一樣寫「0 張」（驗證第 124 輪：旋轉木馬等 4 頁沒有張數、留下空位）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [], relaxed: ["旋轉", "木馬"] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="旋轉木馬" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("找不到符合的照片")).toBeTruthy();
    expect((await screen.findByTestId("result-count")).textContent).toBe("0 張");
    expect(screen.queryByText("沒有完全符合的照片")).toBeNull();
    s.result = null;
  });
});

describe("the search selection bar fits one row (audit round 126)", () => {
  it("[SRCH-UI-054] 回歸：標籤與類別不再在欄位上方疊一行標題（以 placeholder 與無障礙名稱表示），按鈕置中對齊；名稱仍可讓輔助工具與 E2E 找到（驗證第 126 輪：1280 px 寬仍兩行）", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BatchBar count={3} makeSelection={async () => ({ id: "s", count: 3 })} onDone={() => undefined} shareIds={["a", "b", "c"]} />
      </QueryClientProvider>,
    );
    const bar = screen.getByTestId("batch-bar");
    fireEvent.click(screen.getByRole("button", { name: "標籤與類別…" })); // in its popover since ADR-0056 addendum 1
    const tag = screen.getByRole("textbox", { name: "標籤" });
    expect(tag.getAttribute("placeholder")).toBe("標籤…");
    expect(screen.getByRole("combobox", { name: "類別" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "類別…" })).toBeTruthy();
    expect(bar.querySelectorAll("label").length).toBe(0); // no stacked caption above a field
    expect(bar.className).toContain("items-center");
  });
});

describe("Esc from the selection bar keeps focus (audit round 127)", () => {
  it("[SRCH-UI-055] 回歸：焦點在選取列時按 Esc 取消選取，焦點回到結果的照片，不掉到頁面（驗證第 127 輪：第二次 Esc 後焦點在 BODY）", async () => {
    const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: ["fulltext"], category: null, tags: [], caption: "花", taken_at: null });
    s.result = { items: [hit("a1"), hit("a2"), hit("a3")], facets: {}, total: 3, next_cursor: null, degraded: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="花" />
      </QueryClientProvider>,
    );
    const tiles = await screen.findAllByTestId("search-result");
    fireEvent.click(tiles[0]!, { ctrlKey: true });
    fireEvent.click(tiles[1]!, { ctrlKey: true });
    const share = await screen.findByRole("button", { name: "分享 2 張…" });
    share.focus();
    fireEvent.keyDown(share, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("batch-bar")).toBeNull());
    expect(document.activeElement?.getAttribute("data-testid")).toBe("search-result");
    s.result = null;
  });
  it("[SRCH-UI-056] 回歸：在選取列的「標籤…」欄按 Esc：有字先清字，空的就取消選取、焦點回到照片（驗證第 128 輪：按兩次都沒反應）", async () => {
    const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: ["fulltext"], category: null, tags: [], caption: "花", taken_at: null });
    s.result = { items: [hit("a1"), hit("a2"), hit("a3")], facets: {}, total: 3, next_cursor: null, degraded: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="花" />
      </QueryClientProvider>,
    );
    const tiles = await screen.findAllByTestId("search-result");
    fireEvent.click(tiles[0]!, { ctrlKey: true });
    fireEvent.click(tiles[1]!, { ctrlKey: true });
    const trigger = await screen.findByRole("button", { name: "標籤與類別…" });
    fireEvent.click(trigger); // the fields are in a popover (ADR-0056 addendum 1)
    const field = await screen.findByRole("textbox", { name: "標籤" });
    field.focus();
    fireEvent.change(field, { target: { value: "x" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect((field as HTMLInputElement).value).toBe("");
    expect(screen.getByTestId("batch-bar")).toBeTruthy(); // the text went first
    fireEvent.keyDown(field, { key: "Escape" }); // then the popover, back to its button; the selection stays
    expect(screen.queryByRole("textbox", { name: "標籤" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByTestId("batch-bar")).toBeTruthy();
    fireEvent.keyDown(trigger, { key: "Escape" }); // then the selection
    await waitFor(() => expect(screen.queryByTestId("batch-bar")).toBeNull());
    await waitFor(() => expect(document.activeElement?.getAttribute("data-testid")).toBe("search-result"));
    s.result = null;
  });
  it("[SRCH-UI-057] 回歸：選取列是一條工具列：每個控制項同一高度（2rem），間距與左右留白收緊（驗證第 129 輪：1024 px 仍兩行，按鈕高 28／30／38 px 混用）", async () => {
    const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: ["fulltext"], category: null, tags: [], caption: "花", taken_at: null });
    s.result = { items: [hit("a1"), hit("a2"), hit("a3")], facets: {}, total: 3, next_cursor: null, degraded: [] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="花" />
      </QueryClientProvider>,
    );
    const tiles = await screen.findAllByTestId("search-result");
    fireEvent.click(tiles[0]!, { ctrlKey: true });
    const bar = await screen.findByTestId("batch-bar");
    expect(bar.className).toContain("toolbar");
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");
    const rule = css.match(/\.toolbar :is\(button, input, select\)[^{]*\{([^}]*)\}/);
    expect(rule?.[1]).toContain("height: 2rem");
    expect(css).toMatch(/\.toolbar \.icon-button \{[^}]*width: 2rem/);
    s.result = null;
  });
  it("[SRCH-UI-058] 回歸：只有標點的查詢請你輸入字詞，不問 AI「##」（驗證第 130 輪：「##」出現 200 張可能相關）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], no_words: true, suggest: [] } as never;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="##" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("請輸入要找的字或詞，例如「海邊」或「貓」")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /問 AI/ })).toBeNull();
    expect(screen.getByRole("button", { name: /瀏覽/ })).toBeTruthy(); // still a way on
    s.result = null;
  });
  it("[SRCH-UI-060] 回歸：只有標點時標題不重複那些標點、也不寫「0 張」（驗證第 131 輪：「「##」的搜尋結果 · 0 張」）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], no_words: true, suggest: [] } as never;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="##" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("請輸入要找的字或詞，例如「海邊」或「貓」")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("沒有可搜尋的字");
    expect(screen.queryByTestId("result-count")).toBeNull();
    s.result = null;
  });
  it("[SRCH-UI-061] 回歸：網址裡只有空白的查詢就是瀏覽，標題不是「「　」的搜尋結果」（驗證第 131 輪）", async () => {
    s.result = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], suggest: [] } as never;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q={"　 "} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(s.last).toBeTruthy());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("搜尋結果");
    expect((s.last as { q?: string }).q ?? "").toBe("");
    s.result = null;
  });
  it("[SRCH-UI-062] 回歸：彈出框裡 Esc 先清掉選好的類別；關掉再打開時，沒送出的字和類別都不留著（驗證第 131 輪）", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BatchBar count={3} makeSelection={async () => ({ id: "s", count: 3 })} onDone={() => undefined} shareIds={["a", "b", "c"]} />
      </QueryClientProvider>,
    );
    const trigger = screen.getByRole("button", { name: "標籤與類別…" });
    fireEvent.click(trigger);
    await screen.findByRole("option", { name: "植物" });
    const cat = screen.getByRole("combobox", { name: "類別" }) as HTMLSelectElement;
    fireEvent.change(cat, { target: { value: "plants" } });
    expect(cat.value).toBe("plants");
    fireEvent.keyDown(cat, { key: "Escape" });
    expect(cat.value).toBe(""); // the choice first
    expect(screen.getByRole("dialog", { name: "標籤與類別" })).toBeTruthy(); // still open
    fireEvent.change(screen.getByRole("textbox", { name: "標籤" }), { target: { value: "測試字" } });
    fireEvent.click(trigger); // closed without adding
    fireEvent.click(trigger);
    expect((screen.getByRole("textbox", { name: "標籤" }) as HTMLInputElement).value).toBe("");
  });
  it("[SRCH-UI-063] 回歸：彈出框裡的按鈕與欄位同高（驗證第 131 輪：欄位 32 px、加上標籤 38 px）", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");
    expect(css.match(/\.labels-popover button \{([^}]*)\}/)?.[1]).toContain("height: 2rem");
  });
  it("[SRCH-UI-059] 回歸：標籤與類別收在「標籤與類別…」彈出框，選取列本身沒有欄位；打開時焦點到標籤欄（驗證第 130 輪：1024 px 仍兩行）", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BatchBar count={3} makeSelection={async () => ({ id: "s", count: 3 })} onDone={() => undefined} shareIds={["a", "b", "c"]} />
      </QueryClientProvider>,
    );
    const bar = screen.getByTestId("batch-bar");
    expect(bar.querySelectorAll("input, select").length).toBe(0);
    const trigger = screen.getByRole("button", { name: "標籤與類別…" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const pop = screen.getByRole("dialog", { name: "標籤與類別" });
    const field = screen.getByRole("textbox", { name: "標籤" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.change(field, { target: { value: "家庭" } });
    expect(pop.contains(screen.getByRole("button", { name: "加上標籤" }))).toBe(true); // it grows the popover, not the bar
    expect(pop.contains(screen.getByRole("combobox", { name: "類別" }))).toBe(true);
  });
});


describe("the results page, quieter (UX audit 152)", () => {
  const hit = (id: string, matched_by: string[]) => ({ asset_id: id, ch: null, score: 1, matched_by, category: null, tags: [], caption: null, taken_at: null });
  const page = (items: unknown[]) => ({ items, facets: {}, total: items.length, next_cursor: null, degraded: [] }) as never;
  const show = (q = "貓") => render(
    <QueryClientProvider client={new QueryClient()}>
      <SearchPage q={q} />
    </QueryClientProvider>,
  );

  it("[SRCH-UI-067] 每張都只靠畫面找到時，「以文搜圖」在結果上方說一次，不在每張照片上重複；有的靠文字時才逐張標示", async () => {
    s.result = page([hit("a", ["image_vector"]), hit("b", ["image_vector", "caption_vector"]), hit("c", ["image_vector"])]);
    const all = show();
    expect((await screen.findByTestId("matched-all")).textContent).toContain("以文搜圖");
    for (const tile of screen.getAllByTestId("search-result")) expect(tile.textContent).not.toContain("以文搜圖");
    all.unmount();
    s.result = page([hit("a", ["image_vector"]), hit("b", ["fulltext", "image_vector"])]);
    show("狗");
    const tiles = await screen.findAllByTestId("search-result");
    expect(tiles.map((x) => x.textContent?.includes("以文搜圖"))).toEqual([true, false]);
    expect(screen.queryByTestId("matched-all")).toBeNull();
    s.result = null;
  });

  it("[SRCH-UI-068] 標題由程式取得焦點時不畫外框；結果頁只有一個捲動容器（看不見的狀態文字不撐高整頁）", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/studio.css", "utf8");
    expect(css).toMatch(/\.studio-results h1:focus(-visible)?\s*\{[^}]*outline:\s*(none|0)/);
    expect(css).toMatch(/\.studio-results\s*\{[^}]*position:\s*relative/);
  });

  it("[SRCH-UI-069] 搜尋中只畫佔位格（「正在搜尋…」留給螢幕閱讀器）；結果前 24 張依序進場，之後的不延遲", async () => {
    s.result = null;
    const busy = show("海");
    const status = await screen.findByRole("status", { name: "搜尋中" });
    expect(status.classList.contains("sr-only")).toBe(true);
    expect(screen.getByTestId("search-skeleton").children.length).toBeGreaterThanOrEqual(12);
    busy.unmount();
    s.result = page(Array.from({ length: 30 }, (_, i) => hit(`h${i}`, ["fulltext"])));
    show("山");
    const tiles = await screen.findAllByTestId("search-result");
    expect(tiles[0].getAttribute("data-enter")).toBe("true");
    expect(tiles[5].style.getPropertyValue("--enter")).toBe("5");
    expect(tiles[23].getAttribute("data-enter")).toBe("true");
    expect(tiles[24].getAttribute("data-enter")).toBeNull();
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/studio.css", "utf8");
    const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"));
    expect(motion).toMatch(/\.tile\[data-enter\][^}]*animation-delay:\s*calc\(var\(--enter[^)]*\)\s*\*\s*20ms\)/);
    expect(css.slice(0, css.indexOf("@media (prefers-reduced-motion: no-preference)"))).not.toMatch(/\.tile\[data-enter\][^}]*animation/);
    expect(css).toMatch(/@keyframes tile-in\s*\{\s*from\s*\{[^}]*translateY\(8px\)/);
    s.result = null;
  });
});

describe("nothing found, as one empty state (UX audit 152)", () => {
  const none = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [], possible_total: 0, possible: [] };
  it("[SRCH-UI-070] 找不到時用共用的空狀態：圖示、標題、一句建議；有篩選條件時主要動作是「清除篩選條件」，沒有時不出現", async () => {
    s.result = { ...none, tag_names: { "activity.crafts": "手工" } };
    const went: unknown[] = [];
    s.nav = (a) => went.push(a);
    const withChips = render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="貓" tag="activity.crafts" year="2026" />
      </QueryClientProvider>,
    );
    const box = await screen.findByTestId("empty-state");
    expect(box.querySelector("svg")?.getAttribute("width")).toBe("48");
    expect(box.querySelector("h2")?.textContent).toBe("找不到符合的照片");
    expect(box.textContent).toContain("換個說法");
    fireEvent.click(screen.getByRole("button", { name: "清除篩選條件" }));
    expect(went).toEqual([{ to: "/search", search: { q: "貓" } }]);
    await waitFor(() => expect(screen.getByRole("list", { name: "篩選條件" }).children).toHaveLength(0));
    expect(screen.queryByRole("button", { name: "清除篩選條件" })).toBeNull();
    expect(screen.getByTestId("suggest")).toBeTruthy(); // the next steps stay (SRCH-UI-034)
    withChips.unmount();
    s.result = { ...none, no_words: true };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPage q="！" />
      </QueryClientProvider>,
    );
    const ask = await screen.findByTestId("empty-state");
    expect(ask.querySelector("h2")?.textContent).toContain("請輸入要找的字或詞");
    expect(ask.textContent).not.toContain("換個說法"); // the title is the advice
    s.result = null;
  });
});
