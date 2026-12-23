// Round 156, the words of 「找不到」: an empty library was told to drop filters it never had, and 「用原句找相似畫面」
// stood right under 「以文搜圖暫時無法使用」.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ search: vi.fn(), index: vi.fn(), visualSuggestions: vi.fn(), nav: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: { search: s.search, searchIndex: s.index, visualSuggestions: s.visualSuggestions, preset: async () => ({ categories: [] }), roots: async () => [] },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => s.nav,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { SearchPage } from "./SearchPage";

const none = { items: [], facets: {}, total: 0, next_cursor: null, degraded: [] as string[], possible_total: 0, possible: [] };
const hit = { asset_id: "a", matched_by: ["fulltext"], caption: "沙灘", tags: [], taken_at: null, score: 0.9, ch: null, category: null };
function show(props: Parameters<typeof SearchPage>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["capabilities"], { single_user: true, deployment: "desktop" });
  return render(<QueryClientProvider client={client}><SearchPage {...props} /></QueryClientProvider>);
}
beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("zh-TW");
  s.search.mockResolvedValue(none);
  s.index.mockResolvedValue({ total: 20, searchable: 20 });
});

describe("nothing found says what is true", () => {
  it("[EMPTY-011] 回歸：圖庫是空的時候搜尋不到，說的是「圖庫裡還沒有照片」並帶到匯入，不叫人拿掉篩選條件（UX 稽核 156）", async () => {
    s.index.mockResolvedValue({ total: 0, searchable: 0 });
    show({ q: "海邊" });
    const box = await screen.findByTestId("empty-state");
    await waitFor(() => expect(box.querySelector("h2")?.textContent).toBe("圖庫裡還沒有照片"));
    expect(box.textContent).toContain("匯入照片之後就能在這裡搜尋。");
    expect(box.textContent).not.toContain("篩選條件");
    fireEvent.click(within(box).getByRole("button", { name: "匯入照片" }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/import" });
    expect(screen.queryByTestId("empty-next")).toBeNull(); // no other words to try in a library with nothing in it
  });

  it("[EMPTY-014] 圖庫是空的時候不說「以文搜圖暫時無法使用」：那裡沒有東西可搜，只指向匯入；圖庫有照片時照舊說（UX 稽核 156-7）", async () => {
    s.index.mockResolvedValue({ total: 0, searchable: 0 });
    s.search.mockResolvedValue({ ...none, degraded: ["semantic"] });
    const empty = show({ q: "海邊" });
    const box = await screen.findByTestId("empty-state");
    await waitFor(() => expect(box.querySelector("h2")?.textContent).toBe("圖庫裡還沒有照片"));
    expect(screen.queryByText(/以文搜圖暫時無法使用/)).toBeNull();
    empty.unmount();
    s.index.mockResolvedValue({ total: 20, searchable: 20 });
    show({ q: "海邊" });
    expect(await screen.findByText(/以文搜圖暫時無法使用/)).toBeTruthy();
  });

  it("[EMPTY-012] 回歸：沒有套用篩選條件時，建議裡不提「拿掉篩選條件」；有套用時才提（UX 稽核 156）", async () => {
    const plain = show({ q: "海邊" });
    const box = await screen.findByTestId("empty-state");
    expect(box.querySelector("h2")?.textContent).toBe("找不到符合的照片");
    expect(box.textContent).toContain("換個說法，或少打幾個字再試一次。");
    expect(box.textContent).not.toContain("篩選條件");
    plain.unmount();
    show({ q: "", year: "2024" });
    const filtered = await screen.findByTestId("empty-state");
    expect(filtered.textContent).toContain("拿掉篩選條件");
    expect(within(filtered).getByRole("button", { name: "清除篩選條件" })).toBeTruthy();
  });

  it("[SRCH-UI-090] 回歸：以文搜圖暫時無法使用時，不再提供「用原句找相似畫面」（它用的是同一個功能）；可用時照舊（UX 稽核 156：兩者上下相鄰）", async () => {
    s.search.mockResolvedValue({ ...none, items: [hit], total: 1, degraded: ["image_vector"] });
    const down = show({ q: "海邊的浪" });
    expect(await screen.findByText("以文搜圖暫時無法使用，只顯示文字結果")).toBeTruthy();
    await screen.findByRole("gridcell");
    expect(screen.queryByRole("button", { name: "用原句找相似畫面" })).toBeNull();
    down.unmount();
    s.search.mockResolvedValue({ ...none, items: [hit], total: 1 });
    show({ q: "海邊的浪" });
    expect(await screen.findByRole("button", { name: "用原句找相似畫面" })).toBeTruthy();
  });
});

describe("the count over the results", () => {
  it("[MOTION-059] 回歸：結果第一次出現時張數直接是真正的數字，不從 0 滾上去（UX 稽核 156：4 → 20 看起來廉價）；之後同一個搜尋的數字變了才滾動", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: !q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));
    const seen: string[] = [];
    s.search.mockResolvedValue({ ...none, items: [hit], total: 20 });
    show({ q: "海邊" });
    const count = await screen.findByTestId("result-count");
    seen.push(count.textContent ?? "");
    expect(seen[0]).toContain("20"); // the first thing drawn, not 0 or 4
    vi.unstubAllGlobals();
  });
});
