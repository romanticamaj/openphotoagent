import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n, { switchLanguage } from "../../lib/i18n";
import { navSections } from "../../lib/nav";
import { pageTitleKey } from "../../lib/pageTitle";
import { SettingsPage } from "../system/SettingsPage";
import { SearchBar } from "./SearchBar";
import { SearchPage } from "./SearchPage";

const state = vi.hoisted(() => ({
  path: "/search", model: true, nav: vi.fn(), search: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useLocation: () => ({ pathname: state.path, search: { q: "海邊" } }),
  useNavigate: () => state.nav,
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    preflight: async () => ({ blockers: state.model ? [] : [{ code: "MODEL_NOT_INSTALLED" }] }),
    roots: async () => [{ alias: "Pictures", mode: "ro" }],
    searchIndex: async () => ({ searchable: 50, total: 100 }),
    search: state.search,
    preset: async () => ({ categories: [] }),
  },
}));
const ui = (child: React.ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{child}</QueryClientProvider>
);
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  state.model = true;
  state.path = "/search";
  vi.clearAllMocks();
});
afterEach(() => localStorage.removeItem("opa.language"));

describe("media workspace", () => {
  it("[STUDIO-001] videos and assistant connections are discoverable without face opt-in", () => {
    const links = navSections(false).flatMap((s) => s.items.map((i) => i.to));
    expect(links).toContain("/videos");
    expect(links).toContain("/settings/integrations");
    expect(links).not.toContain("/people");
    expect(pageTitleKey("/videos")).toBe("nav.videos");
    expect(pageTitleKey("/settings/integrations")).toBe("nav.integrations");
  });
  it("[STUDIO-002] keyboard search selects the editable query and respects a modal", () => {
    ui(<SearchBar />);
    const input = screen.getByRole("searchbox") as HTMLInputElement;
    fireEvent.keyDown(window, { ctrlKey: true, key: "k" });
    expect(document.activeElement === input).toBe(true);
    expect(input.selectionEnd! - input.selectionStart!).toBe(2);
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    modal.tabIndex = -1;
    document.body.append(modal);
    try {
      modal.focus();
      fireEvent.keyDown(window, { metaKey: true, key: "k" });
      expect(document.activeElement === modal).toBe(true);
    } finally {
      modal.remove();
    }
  });
  it("[STUDIO-003] video filename search stays available while the photo model is missing", async () => {
    state.model = false;
    state.path = "/videos";
    ui(<SearchBar />);
    const input = screen.getByRole("searchbox") as HTMLInputElement;
    expect(input.value).toBe("海邊");
    expect(input.disabled).toBe(false);
    fireEvent.submit(input.form!);
    expect(state.nav).toHaveBeenCalledWith(expect.objectContaining({ to: "/videos", search: expect.objectContaining({ q: "海邊" }) }));
    fireEvent.click(screen.getByRole("button", { name: "搜尋照片" }));
    expect(state.nav).toHaveBeenLastCalledWith({ to: "/search", search: { q: "海邊" } });
  });
  it("[STUDIO-004] settings link to real destinations and remember explicit language choices", async () => {
    ui(<SettingsPage />);
    const paths = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(paths).toEqual(expect.arrayContaining(["/settings/assistant", "/models", "/system/doctor", "/settings/integrations", "/settings/faces", "/import"]));
    await act(async () => { await switchLanguage("en"); });
    expect(localStorage.getItem("opa.language")).toBe("en");
    const mod = await import("../../lib/i18n");
    expect(mod.initialLanguage("?lang=zh-TW", "en")).toBe("zh-TW");
    expect(mod.initialLanguage("", "zh-TW")).toBe("en");
  });
  it("[STUDIO-005] a failed query has a retry path, not zero photos, and motion is optional", async () => {
    state.search.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ items: [], facets: {}, total: 0, next_cursor: null, degraded: [] });
    ui(<SearchPage q="海邊" />);
    expect(screen.getByTestId("search-skeleton").closest(".search-progress")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "重試搜尋" })).toBeTruthy(), { timeout: 3500 });
    expect(screen.queryByTestId("result-count")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重試搜尋" }));
    expect(await screen.findByText("找不到符合的照片")).toBeTruthy();
    expect(state.search).toHaveBeenCalledTimes(3);
    const css = readFileSync("src/studio.css", "utf8");
    expect(css).toMatch(/prefers-reduced-motion:\s*no-preference[^}]*\.search-progress/);
  });
});

it("[STUDIO-GRID-006] a small set of photos uses detailed previews and preserves the result count", async () => {
  state.search.mockResolvedValue({ items: ["a", "b"].map((asset_id) => ({ asset_id, tags: [], matched_by: ["image_vector"], score: .9 })),
    facets: {}, total: 2, next_cursor: null, degraded: [] });
  ui(<SearchPage q="海邊" />);
  const tiles = await screen.findAllByTestId("search-result");
  expect(tiles).toHaveLength(2);
  expect(tiles[0].closest('[role="grid"]')?.getAttribute("data-count")).toBe("2");
  expect(tiles[0].querySelector("img")?.src).toContain("variant=t512");
});
it("[STUDIO-GRID-007] image scope and the default photos folder have distinct names", async () => {
  await i18n.changeLanguage("en");
  ui(<SearchBar local />);
  expect(screen.queryByRole("button", { name: /search images/i })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /photos/i })).toBeNull();
  expect(screen.getByRole("searchbox", { name: "Search photos" })).toBeTruthy();
});
