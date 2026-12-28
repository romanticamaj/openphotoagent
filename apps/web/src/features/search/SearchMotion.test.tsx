// 搜尋時的動畫 and the motion pass's styles (ADR-0081 補充): the field shows a question is on its way, the placeholders
// shimmer in reading order, and every keyframe and transition of the pass lives where reduced motion switches it off.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => undefined, useLocation: () => ({ pathname: "/search", search: { q: "海邊" } }) }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, variant: string) => `/m/${id}/${variant}`,
  api: { preflight: async () => ({ blockers: [], warnings: [], ready: true }) },
}));

import { SearchBar } from "./SearchBar";
import { SearchSkeleton } from "./SearchLoading";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, "utf-8").replace(/\/\*[\s\S]*?\*\//g, (c) => (/^\/\* [a-z ]+ \*\/$/.test(c) ? c : "")).replace(/\s+/g, " ");
/** The stylesheet without its `prefers-reduced-motion: no-preference` blocks: what a person who asked for less motion gets. */
function withoutMotion(css: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const start = css.slice(at).search(/@media \(prefers-reduced-motion: ?no-preference\) ?\{/);
    if (start < 0) return out + css.slice(at);
    out += css.slice(at, at + start);
    let i = css.indexOf("{", at + start) + 1;
    for (let depth = 1; depth > 0; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
    at = i;
  }
}
function block(css: string, label: string): string {
  const start = css.indexOf(`@media (prefers-reduced-motion: no-preference) { /* ${label} */`);
  expect(start).toBeGreaterThan(-1);
  let i = css.indexOf("{", start) + 1;
  for (let depth = 1; depth > 0; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
  return css.slice(start, i);
}

describe("searching", () => {
  it("[MOTION-040] 查詢還沒回來時搜尋框標記為忙碌（底邊有一道掃過的光），回來後取消；載入更多不算。佔位格依閱讀順序帶著自己的序號", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SearchBar /><SearchSkeleton references={false} /></QueryClientProvider>);
    const form = screen.getByRole("search");
    expect(form.dataset.busy).toBeUndefined();
    let answer: (value: unknown) => void = () => {};
    void client.fetchQuery({ queryKey: ["search", { q: "海邊" }], queryFn: () => new Promise((r) => (answer = r)) });
    await waitFor(() => expect(form.dataset.busy).toBe("true"));
    await act(async () => { answer({ items: [] }); await Promise.resolve(); });
    await waitFor(() => expect(form.dataset.busy).toBeUndefined());
    // the same question asked again in the background (a refetch) already has its answer on screen
    void client.refetchQueries({ queryKey: ["search"] });
    expect(form.dataset.busy).toBeUndefined();
    const tiles = [...screen.getByTestId("search-skeleton").children] as HTMLElement[];
    expect(tiles).toHaveLength(18);
    expect(tiles.map((el) => el.style.getPropertyValue("--i"))).toEqual(Array.from({ length: 18 }, (_, i) => String(i)));
  });

  it("[MOTION-041] 換了查詢：剛才的照片在原來的格子裡淡出（裝飾用、不給螢幕閱讀器），不是整片消失；沒有上一批或不允許動態時沒有", () => {
    const ghost = [{ id: "a1", ch: null }, { id: "a2", ch: null }];
    const view = render(<SearchSkeleton references ghost={ghost} />);
    const imgs = [...view.container.querySelectorAll<HTMLImageElement>("img.search-ghost")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual(["/m/a1/t256", "/m/a2/t256"]);
    expect(imgs.every((i) => i.getAttribute("aria-hidden") === "true" && i.alt === "")).toBe(true);
    const tiles = [...screen.getByTestId("search-skeleton").children];
    expect(imgs[0].parentElement).toBe(tiles[0]);
    expect(imgs[1].parentElement).toBe(tiles[1]);
    view.unmount();
    const plain = render(<SearchSkeleton references />);
    expect(plain.container.querySelector("img")).toBeNull();
    // the page hands them over only where motion is allowed
    expect(readFileSync(`${process.cwd()}/src/features/search/SearchPage.tsx`, "utf-8")).toContain("ghost={allowsMotion() ? lastShown.current : undefined}");
  });

  it("[MOTION-075] 佔位格離開時，說出照片當時有多亮；沒有上一批照片時是全亮", () => {
    const real = window.getComputedStyle;
    const styles = vi.spyOn(window, "getComputedStyle").mockImplementation((el, p) => (el instanceof Element && el.classList.contains("search-ghost") ? ({ opacity: "0.7" } as CSSStyleDeclaration) : real(el, p)));
    const lit = { current: 1 };
    const view = render(<SearchSkeleton references={false} ghost={[{ id: "a1", ch: null }]} lit={lit} />);
    view.unmount();
    expect(lit.current).toBe(0.7);
    render(<SearchSkeleton references={false} lit={lit} />).unmount();
    expect(lit.current).toBe(1);
    styles.mockRestore();
    // a quick answer does not dim them at all
    expect(readFileSync(`${process.cwd()}/src/studio.css`, "utf-8")).toMatch(/\.search-ghost \{[^}]*animation: ghost-out var\(--motion-slow\) var\(--ease-in\) var\(--motion-base\) both/);
  });
});

describe("the motion pass's styles", () => {
  const studio = read("src/studio.css");
  const base = read("src/styles.css");
  const organize = read("src/features/organize/organize.css");
  const NEW_FRAMES = ["panel-out", "dialog-in", "dialog-out", "dialog-fade-out", "toast-in", "toast-out", "field-sweep", "ghost-out", "tile-develop"];

  it("[MOTION-042] 時間與緩動只定義一次：--motion-fast／base／slow 與三條緩動曲線；這一輪的規則都用它們，不寫死毫秒", () => {
    for (const [token, value] of [["--motion-fast", "120ms"], ["--motion-base", "200ms"], ["--motion-slow", "280ms"]]) {
      expect(base.split(`${token}: ${value};`)).toHaveLength(2);
      expect((studio + organize).includes(`${token}:`)).toBe(false);
    }
    for (const ease of ["--ease-out", "--ease-in", "--ease-move"]) expect(base.split(`${ease}: cubic-bezier(`)).toHaveLength(2);
    const pass = block(studio, "motion pass");
    const rules = pass.replace(/@keyframes [^{]+\{(?:[^{}]*\{[^{}]*\})+ ?\}/g, "");
    // a literal time appears only as a stagger step inside calc(), or the sweep's own period
    const literal = (rules.match(/(?<![\w-])[\d.]+m?s\b/g) ?? []);
    expect(literal.sort()).toEqual(["1.1s", "150ms", "20ms", "45ms", "60ms"]);
    expect(rules).toMatch(/var\(--motion-(fast|base|slow)\)/);
  });

  it("[MOTION-071] 進度條在兩次回報之間平滑前進，不是每一兩秒跳一格；減少動態時直接到位", () => {
    expect(block(studio, "motion pass")).toContain(".op-fill { transition: transform var(--motion-slow) var(--ease-out); }");
    expect(withoutMotion(studio)).not.toContain(".op-fill {");
    expect(read("src/features/activity/OperationProgress.tsx")).toMatch(/className="op-fill /);
  });

  it("[MOTION-043] 這一輪加的每一個 keyframes、animation 與 transition 都在 prefers-reduced-motion: no-preference 裡；要求減少動態的人拿到的樣式裡沒有它們", () => {
    const quiet = withoutMotion(studio);
    for (const name of NEW_FRAMES) {
      expect(studio).toContain(`@keyframes ${name} {`);
      expect(quiet).not.toContain(name);
    }
    const pass = block(studio, "motion pass");
    for (const selector of [".activity-center[data-exiting], .ask-panel[data-exiting] {", '[role="dialog"][aria-modal="true"].fixed[data-exiting] {', ".toast[data-timed][data-exiting] {", ".fold-away[data-exiting] {", ".studio-search[data-busy]::after {", ".search-ghost {", ".lb-more {", ".facet-chip {"]) {
      expect(pass).toContain(selector);
    }
    // outside it, the same selectors carry no animation or transition
    expect(quiet).not.toMatch(/\[data-exiting\][^{}]*\{[^}]*(animation|transition)/);
    expect(quiet).not.toMatch(/\.fold-away[^{}]*\{[^}]*(animation|transition)/);
    expect(quiet).not.toMatch(/\.lb-more[^{}]*\{[^}]*transition/);
    expect(withoutMotion(organize)).not.toMatch(/org-fly-in|org-land/);
  });

  it("[MOTION-044] 離場中的東西不擋操作：[data-exiting] 一律不接滑鼠（不論有沒有動態）；收合的橫幅、淡出的舊照片在沒有動態時不佔位置", () => {
    const quiet = withoutMotion(studio);
    expect(quiet).toContain("[data-exiting] { pointer-events: none; }");
    expect(quiet).toContain(".search-ghost { display: none; }");
    expect(quiet).toMatch(/\.studio-results \.tile\[data-enter\]::before \{[^}]*opacity: 0;[^}]*pointer-events: none;/);
    const pass = block(studio, "motion pass");
    expect(pass).toMatch(/\.lb-more\[hidden\] \{[^}]*pointer-events: none;/);
    expect(pass).toMatch(/\.studio-search\[data-busy\]::after \{[^}]*pointer-events: none;/);
  });

  it("[MOTION-045] 按鈕按下時縮到 .98（120 ms），不可用的按鈕不動；零權重，不蓋掉任何元件自己的規則。面板與對話框的進出、搜尋結果顯影各用自己的節奏", () => {
    const pass = block(studio, "motion pass");
    expect(pass).toContain(':where(button, [role="button"], .chip, .facet-chip):where(:not([aria-disabled="true"])) { transition: scale var(--motion-fast) var(--ease-out); }');
    expect(pass).toContain(':where(button, [role="button"], .chip, .facet-chip):where(:not([aria-disabled="true"])):active { scale: .98; }');
    expect(pass).toMatch(/\.activity-center\[data-exiting\], \.ask-panel\[data-exiting\] \{ animation: panel-out var\(--motion-base\) var\(--ease-in\) both; \}/);
    expect(pass).toMatch(/\[role="dialog"\]\[aria-modal="true"\]\.fixed > \* \{ animation: dialog-in var\(--motion-base\) var\(--ease-out\); \}/);
    expect(pass).toMatch(/\.studio-results \.tile\[data-enter\]::before \{ animation: tile-develop var\(--motion-slow\) var\(--ease-out\) both; animation-delay: calc\(var\(--enter, 0\) \* 20ms \+ 60ms\); \}/);
    expect(pass).toMatch(/\.search-progress \.search-skeleton \{ animation-delay: calc\(var\(--i, 0\) \* 45ms\); \}/);
    // the page takes its room back as the panel starts to leave, not after
    expect(pass).toContain(".shell:has(> [data-exiting]):not(:has(> :is(.ask-panel, .activity-center):not([data-exiting]))) > .page { margin-right: 0; }");
  });
});
