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
  it("[SRCH-UI-074] 搜尋框取得焦點時只有一個指示：由輸入框自己畫外框，外層的邊框顏色不變、也不畫第二圈（UX 稽核 155：外框與琥珀色邊框同時出現）", () => {
    expect(css).toMatch(/\.search-field input:focus-visible\s*\{[^}]*outline:\s*(none|0)[^}]*box-shadow:/);
    expect(css).not.toMatch(/\.studio-search:has\(\.search-field input:focus-visible\)\s*\{[^}]*border-color:/);
    expect(css).not.toMatch(/\.studio-search:has\(\.search-field input:focus-visible\)\s*\{[^}]*box-shadow:/);
    expect(css).not.toMatch(/\.studio-search:focus-within\s*\{/); // a focused 照片／影片 button has its own ring
  });

  it("[SRCH-UI-083] 焦點外框跟著搜尋框的圓角（與外層同心：13 − 5 = 8 px），文字離外框 8 px；圓角與留白平常就在，取得焦點時文字不移動（UX 稽核 155 第 4 輪：方框、文字貼邊）", () => {
    const base = css.match(/\.search-field input\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(base).toMatch(/padding-inline:\s*8px/);
    expect(base).toMatch(/border-radius:\s*8px/);
    const focus = css.match(/\.search-field input:focus-visible\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(focus).toMatch(/box-shadow:\s*0 0 0 2px var\(--focus-ring\)/); // still the one ring, on the input itself
    expect(focus).not.toMatch(/border-radius|padding/);
    expect(css).toMatch(/\.studio-search\s*\{[^}]*padding:\s*4px;[^}]*border-radius:\s*13px/);
  });

  it("[SRCH-UI-075] 佔位格等 150 ms 才出現，很快回來的搜尋不閃；給螢幕閱讀器的「正在搜尋」不等", () => {
    expect(css).toMatch(/@keyframes search-late\s*\{\s*from\s*\{\s*visibility:\s*hidden/);
    expect(css).toMatch(/\.studio-results \.search-progress\s*\{[^}]*animation:\s*search-late 0s [a-z-]+ 150ms backwards/);
    expect(css).toMatch(/\.studio-results \.search-progress\s*>\s*\[role="status"\]\s*\{[^}]*visibility:\s*visible/);
  });
});

describe("the top bar on a phone", () => {
  const touch = css.slice(css.indexOf("@media (max-width: 720px), (pointer: coarse) {"));

  it("[SRCH-UI-080] 回歸：窄螢幕或觸控時搜尋框的字是 16 px，iOS 聚焦時不會放大頁面（UX 稽核 155：14 px）", () => {
    expect(css).toContain("@media (max-width: 720px), (pointer: coarse) {");
    expect(touch).toMatch(/\.search-field input\s*\{[^}]*font-size:\s*16px/);
  });

  it("[SRCH-UI-081] 回歸：窄螢幕或觸控時頂列的按鈕至少有 44×44 的可按範圍，看起來的大小不變（UX 稽核 155：30～36 px）", () => {
    const targets = /\.topbar :is\(\.nav-toggle, \.studio-ask, \[data-testid="activity-button"\], \.scope-toggle button, \.search-field button:not\(#search-why\)\)/;
    expect(touch).toMatch(new RegExp(`${targets.source}\\s*\\{[^}]*position:\\s*relative`));
    expect(touch).toMatch(new RegExp(`${targets.source}::after\\s*\\{[^}]*width:\\s*max\\(100%, 44px\\);[^}]*height:\\s*max\\(100%, 44px\\)`));
    // 照片／影片 sit 2 px apart: taller only, or each would take the other's presses
    expect(touch).toMatch(/\.topbar \.scope-toggle button::after\s*\{[^}]*width:\s*100%/);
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
