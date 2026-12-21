// Round 156: a facet chosen on /search stayed out of the address, so a reload or 上一頁 lost it. The applied facets
// are search params now: validated on the way in (the address is untrusted input), written when a facet is chosen.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const s = vi.hoisted(() => ({ result: null as unknown, bodies: [] as unknown[], went: [] as unknown[] }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    search: (b: unknown) => {
      s.bodies.push(b);
      return Promise.resolve(s.result);
    },
    searchIndex: async () => ({ total: 10, searchable: 10 }),
    preset: async () => ({ categories: [] }),
    roots: async () => [],
  },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => (a: unknown) => s.went.push(a),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { SearchPage } from "./SearchPage";
import { searchParams, withFacet } from "./searchPlan";

const hit = (id: string) => ({ asset_id: id, ch: null, score: 1, matched_by: ["tag"], category: null, tags: [], caption: id, taken_at: null });
const page = (extra: object = {}) => ({ items: [hit("a1")], facets: { tags: { beach: 3, "people.child": 2 }, year: { "2024": 2, "2023": 1 } }, total: 1, next_cursor: null, degraded: [], possible_total: 0, possible: [], ...extra });
const show = (props: Parameters<typeof SearchPage>[0]) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SearchPage {...props} />
    </QueryClientProvider>,
  );

afterEach(() => {
  s.result = null;
  s.bodies = [];
  s.went = [];
});

describe("the facets live in the address", () => {
  it("[SRCH-UI-084] 網址的篩選是不可信的輸入：年份只收四位數字，標籤只收合理的 key（去重、最多 12 個），其他一律丟掉", () => {
    expect(searchParams({ q: "海邊", year: "2024", tag: "beach", tags: "people.child,scene.sea" })).toEqual({ q: "海邊", year: "2024", tag: "beach", tags: "people.child,scene.sea" });
    expect(searchParams({ q: "海邊", year: 2024 })).toEqual({ q: "海邊", year: "2024" }); // the router parses digits as a number
    expect(searchParams({ q: 5, year: "20244", tags: ["a"], evil: "x" })).toEqual({ q: "" });
    expect(searchParams({ q: "x", year: "abcd" })).toEqual({ q: "x" });
    expect(searchParams({ q: "x", year: "2024' OR 1=1" })).toEqual({ q: "x" });
    expect(searchParams({ q: "x", tag: "<img src=x>" })).toEqual({ q: "x" });
    // bad pieces go, good ones stay; a repeat (of the list or of `tag`) is one filter
    expect(searchParams({ q: "x", tag: "beach", tags: "beach,dog,,dog,<b>,cat" })).toEqual({ q: "x", tag: "beach", tags: "dog,cat" });
    expect(searchParams({ q: "x", tags: Array.from({ length: 20 }, (_, i) => `t${i}`).join(",") }).tags?.split(",")).toHaveLength(12);
    expect(searchParams({ q: "x", tags: "a".repeat(65) })).toEqual({ q: "x" });
    // what was there before still passes
    expect(searchParams({ q: "", tag: "activity.crafts", name: "手工", title: "t".repeat(100) })).toEqual({ q: "", tag: "activity.crafts", name: "手工", title: "t".repeat(80) });
    // the route validates with it
    expect(readFileSync(`${process.cwd()}/src/router.tsx`, "utf-8")).toMatch(/path: "\/search",\s*validateSearch: searchParams,/);
  });

  it("[SRCH-UI-085] 選了篩選條件就寫進網址（年份換掉舊的；第一個標籤是 tag，之後的接在 tags），其餘參數不動", () => {
    expect(withFacet({ q: "海邊" }, "year", "2024")).toEqual({ q: "海邊", year: "2024" });
    expect(withFacet({ q: "海邊", year: "2023", tag: "beach" }, "year", "2024")).toEqual({ q: "海邊", year: "2024", tag: "beach" });
    expect(withFacet({ q: "海邊" }, "tag", "beach", "海灘")).toEqual({ q: "海邊", tag: "beach", name: "海灘" });
    expect(withFacet({ q: "海邊", tag: "beach", name: "海灘" }, "tag", "dog")).toEqual({ q: "海邊", tag: "beach", name: "海灘", tags: "dog" });
    expect(withFacet({ q: "海邊", tag: "beach", tags: "dog" }, "tag", "cat")).toEqual({ q: "海邊", tag: "beach", tags: "dog,cat" });
    expect(withFacet({ q: "海邊", tag: "beach", tags: "dog" }, "tag", "dog")).toEqual({ q: "海邊", tag: "beach", tags: "dog" }); // already there
  });

  it("[SRCH-UI-086] 回歸：在搜尋頁選年份或標籤，網址跟著改（UX 稽核 156：選了 2024 網址仍是 /search?q=…，重新整理就不見）", async () => {
    s.result = page();
    show({ q: "", tag: "beach" });
    fireEvent.click(await screen.findByRole("button", { name: /^2024/ }));
    expect(s.went).toEqual([{ to: "/search", search: { q: "", tag: "beach", year: "2024" } }]);
    fireEvent.click(await screen.findByRole("button", { name: /people\.child/ }));
    expect(s.went[1]).toEqual({ to: "/search", search: { q: "", tag: "beach", tags: "people.child" } });
  });

  it("[SRCH-UI-087] 帶著篩選的網址重新載入：有文字的搜尋規劃完後，網址的年份與標籤仍是篩選條件與晶片；移除 tags 裡的標籤時網址跟著改", async () => {
    s.result = page({ planner: { text: "海邊", filters: {}, explain: [] } });
    show({ q: "海邊", year: "2024", tag: "beach", tags: "dog" });
    await waitFor(() => expect((s.bodies.at(-1) as { filters: Record<string, unknown> }).filters).toMatchObject({ tags_all: ["beach", "dog"], taken_from: "2024-01-01", taken_to: "2024-12-31" }));
    const chips = screen.getByRole("list", { name: "篩選條件" });
    expect(chips.textContent).toContain("2024");
    expect(chips.textContent).toContain("dog");
    fireEvent.click(screen.getByRole("button", { name: "移除 dog" }));
    expect(s.went).toEqual([{ to: "/search", search: { q: "海邊", tag: "beach", year: "2024" } }]);
  });

  it("[SRCH-UI-092] 選了的篩選只出現一次：它是篩選列裡的晶片（同一列、排在最前面，不另外多一列把格線往下推），原本的選項不再並排重複；還沒選時那個清單不佔位置（UX 稽核 156-8：選了之後格線下移 46 px）", async () => {
    s.result = page();
    show({ q: "海邊", year: "2024", tag: "beach" });
    const chips = await screen.findByRole("list", { name: "篩選條件" });
    await waitFor(() => expect(chips.textContent).toContain("2024"));
    await waitFor(() => expect(document.querySelector('.facet-chip[data-value="2023"]')).toBeTruthy());
    const row = document.querySelector(".facet-row")!;
    expect(row.firstElementChild).toBe(chips); // in the row, not above it
    expect(chips.className).toBe("active-chips");
    // chosen: said once, by its chip
    expect(row.querySelector('.facet-chip[data-value="2024"]')).toBeNull();
    expect(row.querySelector('.facet-chip[data-value="beach"]')).toBeNull();
    expect(row.querySelector('.facet-chip[data-value="people.child"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: "移除 2024" })).toBeTruthy();
    const css = readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");
    // as tall as the choices beside it, so the row is the same height with or without one
    expect(css).toContain(".active-chips { display: flex; flex: none; gap: 0.5rem; }");
    expect(css).toContain(".active-chips:empty { display: none; }");
    expect(css).toContain(".active-chips > li { box-sizing: border-box; min-height: var(--control-sm); white-space: nowrap; }");
  });

  it("[SRCH-UI-088] 上一頁／下一頁改了網址的篩選：晶片與搜尋跟著網址", async () => {
    s.result = page({ planner: { text: "海邊", filters: {}, explain: [] } });
    const client = new QueryClient();
    const at = (year?: string) => (
      <QueryClientProvider client={client}>
        <SearchPage q="海邊" year={year} />
      </QueryClientProvider>
    );
    const view = render(at("2024"));
    await waitFor(() => expect((s.bodies.at(-1) as { filters: Record<string, unknown> }).filters).toMatchObject({ taken_from: "2024-01-01" }));
    view.rerender(at(undefined)); // 上一頁
    await waitFor(() => expect(screen.getByRole("list", { name: "篩選條件" }).textContent).not.toContain("2024"));
    view.rerender(at("2023"));
    await waitFor(() => expect((s.bodies.at(-1) as { filters: Record<string, unknown> }).filters).toMatchObject({ taken_from: "2023-01-01" }));
    expect(screen.getByRole("list", { name: "篩選條件" }).textContent).toContain("2023");
  });

  it("[SRCH-UI-089] 移除晶片的 × 畫成 24 px 的圓，觸控時可按範圍 44 px（UX 稽核 156：9 × 20 px）", async () => {
    s.result = page();
    show({ q: "", tag: "beach" });
    const x = await screen.findByRole("button", { name: "移除 beach" });
    expect(x.className).toContain("chip-remove");
    const css = readFileSync(`${process.cwd()}/src/studio.css`, "utf-8");
    const rule = css.match(/\.chip-remove\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/width:\s*24px/);
    expect(rule).toMatch(/height:\s*24px/);
    const coarse = css.slice(css.indexOf("@media (max-width: 720px), (pointer: coarse) { /* touch targets */"));
    expect(coarse).toMatch(/\.chip-remove::after[^{]*\{[^}]*width:\s*max\(100%, 44px\);\s*height:\s*max\(100%, 44px\)/);
  });
});
