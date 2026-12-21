// UX audit 153: the search box drew two focus rings, a quick re-search flashed the placeholders for ~190 ms, and
// the list under an empty box had nothing in it for someone who has not searched yet.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const loc = vi.hoisted(() => ({ value: { pathname: "/", search: {} as Record<string, unknown> } }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate, useLocation: () => loc.value }));
vi.mock("../../lib/api", () => ({ api: { preflight: async () => ({ blockers: [], warnings: [], ready: true }) } }));

import { SearchBar } from "./SearchBar";

const KEY = "opa.search.recent";
const css = readFileSync("src/studio.css", "utf8");
const start = (pathname = "/") => {
  loc.value = { pathname, search: {} };
  render(<QueryClientProvider client={new QueryClient()}><SearchBar /></QueryClientProvider>);
  return screen.getByRole("searchbox") as HTMLInputElement;
};

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});
beforeEach(() => {
  localStorage.removeItem(KEY);
  navigate.mockClear();
});

describe("the search box, focused", () => {
  it("[SRCH-UI-074] 搜尋框取得焦點時只畫一個外框：由輸入框自己畫，外層只變邊框顏色、不再畫第二圈", () => {
    expect(css).toMatch(/\.search-field input:focus-visible\s*\{[^}]*outline:\s*(none|0)[^}]*box-shadow:/);
    expect(css).toMatch(/\.studio-search:has\(\.search-field input:focus-visible\)\s*\{[^}]*border-color:/);
    expect(css).not.toMatch(/\.studio-search:has\(\.search-field input:focus-visible\)\s*\{[^}]*box-shadow:/);
    expect(css).not.toMatch(/\.studio-search:focus-within\s*\{/); // a focused 照片／影片 button has its own ring
  });

  it("[SRCH-UI-075] 佔位格等 150 ms 才出現，很快回來的搜尋不閃；給螢幕閱讀器的「正在搜尋」不等", () => {
    expect(css).toMatch(/@keyframes search-late\s*\{\s*from\s*\{\s*visibility:\s*hidden/);
    expect(css).toMatch(/\.studio-results \.search-progress\s*\{[^}]*animation:\s*search-late 0s [a-z-]+ 150ms backwards/);
    expect(css).toMatch(/\.studio-results \.search-progress\s*>\s*\[role="status"\]\s*\{[^}]*visibility:\s*visible/);
  });
});

describe("an empty box with no recent searches", () => {
  const examples = () => screen.getByRole("group", { name: "搜尋範例" });

  it("[SRCH-UI-076] 沒有搜尋紀錄時，空的搜尋框取得焦點會列出 3～4 個標明是範例的搜尋；按一個就搜尋", () => {
    const input = start();
    expect(screen.queryByRole("group", { name: "搜尋範例" })).toBeNull(); // not before the box is used
    fireEvent.focus(input);
    const list = examples();
    expect(list.textContent).toContain("範例");
    const items = within(list).getAllByRole("button");
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(items.length).toBeLessThanOrEqual(4);
    expect(screen.queryByRole("button", { name: "清除搜尋紀錄" })).toBeNull(); // nothing of the user's to clear
    const word = items[0]!.textContent!;
    fireEvent.click(items[0]!);
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ to: "/search", search: { q: word } });
    expect(screen.queryByRole("group", { name: "搜尋範例" })).toBeNull();
  });

  it("[SRCH-UI-077] 範例在打字後收起；↓ 進入範例，Esc 收起並回到搜尋框", () => {
    const input = start();
    input.focus();
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(examples().contains(document.activeElement)).toBe(true);
    expect(fireEvent.keyDown(document.activeElement!, { key: "Escape" })).toBe(false);
    expect(screen.queryByRole("group", { name: "搜尋範例" })).toBeNull();
    expect(document.activeElement === input).toBe(true);
    fireEvent.click(input);
    expect(examples()).toBeTruthy();
    fireEvent.change(input, { target: { value: "夕" } });
    expect(screen.queryByRole("group", { name: "搜尋範例" })).toBeNull();
  });

  it("[SRCH-UI-077] 有搜尋紀錄時只列紀錄，不混入範例", () => {
    localStorage.setItem(KEY, JSON.stringify(["貓"]));
    fireEvent.focus(start());
    expect(screen.getByRole("group", { name: "最近的搜尋" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "搜尋範例" })).toBeNull();
  });

  it("[SRCH-UI-077] 影片搜尋不列照片的範例", () => {
    fireEvent.focus(start("/videos"));
    expect(screen.queryByRole("group", { name: "搜尋範例" })).toBeNull();
  });
});
