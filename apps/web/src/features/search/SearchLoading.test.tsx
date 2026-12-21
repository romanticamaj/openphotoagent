// UX audit 155: 90 ms after submitting a search the page was blank with no title, and the placeholder tiles began
// 118 px above where the photos then appeared.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    search: () => new Promise(() => undefined), // still searching
    searchIndex: async () => ({ total: 10, searchable: 10 }),
    preset: async () => ({ categories: [] }),
    roots: async () => [],
    capabilities: async () => ({ single_user: true }),
  },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => undefined,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { SearchLoading } from "./SearchLoading";
import { SearchPage } from "./SearchPage";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const css = readFileSync("src/studio.css", "utf8");

describe("a search that has not answered yet", () => {
  it("[SRCH-UI-078] 回歸：搜尋中標題（含查詢）已經在；佔位格上方先留出篩選列與說明列的位置，結果出現時格線不往下跳（UX 稽核 155：跳 118 px）", async () => {
    render(<QueryClientProvider client={new QueryClient()}><SearchPage q="beach" /></QueryClientProvider>);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("「beach」的搜尋結果");
    const skeleton = await screen.findByTestId("search-skeleton");
    const reserve = screen.getByTestId("search-reserve");
    expect(reserve.getAttribute("aria-hidden")).toBe("true");
    expect(reserve.querySelector(".search-reserve-facets")).toBeTruthy();
    expect(reserve.querySelector(".search-reserve-reason")).toBeTruthy();
    expect(reserve.compareDocumentPosition(skeleton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reserve.closest(".search-progress")).toBe(skeleton.closest(".search-progress"));
    // the rows are as tall as the ones they stand for, 16 px apart as the page's own rows are
    expect(css).toMatch(/\.search-reserve\s*\{[^}]*display:\s*grid;[^}]*gap:\s*16px;[^}]*margin:\s*-10px 0 16px/);
    expect(css).toMatch(/\.search-reserve-facets\s*\{[^}]*height:\s*24px/);
    expect(css).toMatch(/\.search-reserve-ref\s*\{[^}]*height:\s*36px/);
    expect(css).toMatch(/\.search-reserve-reason\s*\{[^}]*height:\s*20px/);
  });

  it("[SRCH-UI-079] 回歸：搜尋頁的程式還在載入時，頁面已有相同位置的標題文字與佔位格，不是空白（UX 稽核 155：90 ms 時整頁空白）；它不是標題元素，焦點等真正的標題", () => {
    const { rerender } = render(<SearchLoading q="beach" />);
    const title = screen.getByText("「beach」的搜尋結果");
    expect(title.className).toContain("page-title");
    expect(title.closest(".page-shell.studio-results")).toBeTruthy();
    expect(screen.queryByRole("heading")).toBeNull(); // arriving focus goes to the page's own h1 (VIEW-054)
    expect(screen.getByTestId("search-skeleton").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status", { name: "搜尋中" })).toBeTruthy();
    expect(screen.getByTestId("search-reserve").querySelector(".search-reserve-ref")).toBeTruthy();
    rerender(<SearchLoading q="beach" title="海邊的回憶" />);
    expect(screen.getByText("海邊的回憶")).toBeTruthy();
    rerender(<SearchLoading q="" />);
    expect(screen.getByText("搜尋結果")).toBeTruthy();
    expect(screen.getByTestId("search-reserve").querySelector(".search-reserve-ref")).toBeNull(); // nothing to look alike to
  });
});
