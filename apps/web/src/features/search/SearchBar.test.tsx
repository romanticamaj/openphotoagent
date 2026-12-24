import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const loc = vi.hoisted(() => ({ value: { pathname: "/search", search: { q: "大象" } as Record<string, unknown> } }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate, useLocation: () => loc.value }));
vi.mock("../../lib/api", () => ({ api: { preflight: async () => ({ blockers: [], warnings: [], ready: true }) } }));

import { SearchBar } from "./SearchBar";

const ui = () => (
  <QueryClientProvider client={new QueryClient()}>
    <SearchBar />
  </QueryClientProvider>
);

describe("the top search box", () => {
  it("[SRCH-UI-010] 回歸：顯示目前的搜尋；離開搜尋頁就清空（驗證第 1 輪：換頁後還留著「大象」）", () => {
    const { rerender } = render(ui());
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("大象");
    loc.value = { pathname: "/people", search: {} };
    rerender(ui());
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
  });
  it.each(["/search", "/videos"])("[STUDIO-QUERY-001] emptying %s then submitting clears stale hits", (pathname) => {
    const params = pathname === "/videos" ? { source: "s", from: "2025-01-01", date_basis: "created" } : {};
    navigate.mockClear();
    loc.value = { pathname, search: { ...params, q: "貓" } };
    render(ui());
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.submit(input.closest("form")!);
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: pathname, search: { ...params, q: "" } });
    expect(screen.getByRole("button", { name: "清除搜尋" })).toBeTruthy();
  });
});

describe("recent searches under the empty box (UX audit 152)", () => {
  const KEY = "opa.search.recent";
  const start = (recent: string[] | null, search: Record<string, unknown> = {}) => {
    localStorage.removeItem(KEY);
    if (recent) localStorage.setItem(KEY, JSON.stringify(recent));
    navigate.mockClear();
    loc.value = { pathname: "/", search };
    render(ui());
    return screen.getByRole("searchbox") as HTMLInputElement;
  };
  const saved = () => JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[];

  it("[SRCH-UI-071] 送出的搜尋記在這台裝置上（最新在前、不重複、最多 8 筆）；空的搜尋框取得焦點時列出，點一筆就搜尋", () => {
    const input = start(["a", "b", "c", "d", "e", "f", "g", "h"]);
    expect(screen.queryByRole("group", { name: "最近的搜尋" })).toBeNull(); // not before the box is used
    fireEvent.change(input, { target: { value: "  海邊 " } });
    fireEvent.submit(input.closest("form")!);
    expect(saved()).toEqual(["海邊", "a", "b", "c", "d", "e", "f", "g"]);
    fireEvent.change(input, { target: { value: "c" } });
    fireEvent.submit(input.closest("form")!);
    expect(saved()).toEqual(["c", "海邊", "a", "b", "d", "e", "f", "g"]);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.focus(input);
    const list = screen.getByRole("group", { name: "最近的搜尋" });
    expect([...list.querySelectorAll("li")].map((x) => x.textContent)).toEqual(saved());
    navigate.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "海邊" }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: "/search", search: { q: "海邊" } });
    expect(saved()[0]).toBe("海邊");
    expect(screen.queryByRole("group", { name: "最近的搜尋" })).toBeNull();
  });

  it("[SRCH-UI-072] 沒有紀錄就不開；打了字就收起；↓ 打開並進入清單，Esc 只收起清單、不清掉打的字，焦點回到搜尋框", () => {
    const none = start(null);
    fireEvent.focus(none);
    expect(screen.queryByRole("group", { name: "最近的搜尋" })).toBeNull();
    cleanup();
    const input = start(["貓", "狗"]);
    input.focus();
    fireEvent.focus(input);
    expect(screen.getByRole("group", { name: "最近的搜尋" })).toBeTruthy();
    fireEvent.change(input, { target: { value: "夕陽" } });
    expect(screen.queryByRole("group", { name: "最近的搜尋" })).toBeNull();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("貓");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("狗");
    const esc = fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(esc).toBe(false); // handled here: the browser does not clear the search field
    expect(screen.queryByRole("group", { name: "最近的搜尋" })).toBeNull();
    expect(input.value).toBe("夕陽");
    expect(document.activeElement === input).toBe(true);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
    expect(input.value).toBe("夕陽");
    expect(navigate).not.toHaveBeenCalled();
    // Ctrl+K still focuses the box (STUDIO-002)
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(window, { ctrlKey: true, key: "k" });
    expect(document.activeElement === input).toBe(true);
  });

  it("[SRCH-UI-073] 「清除搜尋紀錄」清掉這台裝置上的紀錄並收起清單，不搜尋也不送出任何東西", () => {
    const input = start(["貓", "狗"]);
    fireEvent.focus(input);
    fireEvent.click(screen.getByRole("button", { name: "清除搜尋紀錄" }));
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(screen.queryByRole("group", { name: "最近的搜尋" })).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.focus(input);
    expect(screen.queryByRole("group", { name: "最近的搜尋" })).toBeNull();
  });
});
