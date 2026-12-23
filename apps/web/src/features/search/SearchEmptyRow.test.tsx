// Round 155-4: with nothing found, 「用原句找相似畫面」 sat left-aligned between the centred hint and its centred
// next steps. It is one of the next steps: the same row, on a phone too.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { SearchPage } from "./SearchPage";

const mock = vi.hoisted(() => ({ search: vi.fn(), visualSuggestions: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, size: string) => `/m/${id}/${size}`,
  api: { ...mock, searchIndex: async () => ({ total: 10, searchable: 10 }), preset: async () => ({ categories: [] }), roots: async () => [] },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(), Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
const page = { items: [], total: 0, facets: {}, degraded: [], next_cursor: null };
const hit = { asset_id: "a", matched_by: ["tag"], caption: "沙灘", tags: [], taken_at: null, score: 0.9 };
function open(q: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryData(["capabilities"], { single_user: true, deployment: "desktop" });
  return render(<QueryClientProvider client={client}><SearchPage q={q} /></QueryClientProvider>);
}
beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("zh-TW");
  mock.search.mockResolvedValue(page);
});

describe("nothing found: the next steps are one row", () => {
  it("[SRCH-UI-082] 回歸：找不到時「用原句找相似畫面」與其他下一步在空狀態下方的同一列，置中；手機沒有另一套排法（UX 稽核 155 第 4 輪：夾在中間、靠左）", async () => {
    open("海邊的浪");
    const trigger = await screen.findByRole("button", { name: "用原句找相似畫面" });
    const row = screen.getByTestId("empty-next");
    expect(row.contains(trigger)).toBe(true);
    expect(within(row).getByRole("button", { name: /瀏覽|探索/ })).toBeTruthy();
    expect(within(row).getByRole("button", { name: /問 AI/ })).toBeTruthy();
    // the row comes right after the hint
    expect(screen.getByTestId("empty-state").nextElementSibling).toBe(row);
    // the region and its name are still there for a screen reader
    expect(within(row).getByRole("region", { name: "相似參考" }).contains(trigger)).toBe(true);
    const css = readFileSync(`${process.cwd()}/src/studio.css`, "utf-8").replace(/\s+/g, " ");
    expect(css).toMatch(/\.empty-next \{[^}]*display: flex;[^}]*flex-wrap: wrap;[^}]*justify-content: center;/);
    // the two groups dissolve into the row; what the trigger opens takes a row of its own below
    expect(css).toMatch(/\.empty-next > :is\(\.visual-references, \[data-testid="suggest"\]\) \{ display: contents; \}/);
    expect(css).toMatch(/\.empty-next \.visual-references > div:not\(\[hidden\]\) \{[^}]*flex: 1 0 100%;[^}]*order: 1;/);
    const rule = css.indexOf(".empty-next {");
    expect(css.lastIndexOf("@media", rule)).toBeLessThan(css.lastIndexOf("}", rule)); // not inside a width query
  });

  it("[SRCH-UI-082] 有結果時維持原樣：按鈕在結果下方自己一列，沒有這個列", async () => {
    mock.search.mockResolvedValue({ ...page, items: [hit], total: 1 });
    open("海邊的浪");
    await screen.findByRole("gridcell");
    expect(screen.getByRole("button", { name: "用原句找相似畫面" })).toBeTruthy();
    expect(screen.queryByTestId("empty-next")).toBeNull();
  });
});
