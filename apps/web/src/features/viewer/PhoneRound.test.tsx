// Round 155-4 at 390 px: 「那年今日」 out of line, 「全選」 and 「20 組」 on two lines each, the models page's download
// button 3 px past its card, and three controls shorter than a finger (32, 32 and 18 px).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, v: string) => `/m/${id}/${v}`,
  api: {
    duplicates: async () => ({
      groups: [{ group_id: "g1", reason: "near", members: [{ asset_id: "a", ch: null, rel_path: "x/a.jpg" }, { asset_id: "b", ch: null, rel_path: "x/b.jpg" }], representative: { asset_id: "a" }, reclaimable_bytes: 10 }],
    }),
    roots: async () => [{ alias: "photos", mode: "rw" }],
    sources: async () => [{ root_alias: "photos" }],
  },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
}));

import { DuplicatesPage } from "../duplicates/DuplicatesPage";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});
const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, "utf-8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
const desk = read("src/features/viewer/photo-desk.css");
function coarse(css: string): string {
  const start = css.indexOf("@media (max-width: 720px), (pointer: coarse) {");
  expect(start).toBeGreaterThan(-1);
  let i = css.indexOf("{", start) + 1;
  for (let depth = 1; depth > 0; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
  return css.slice(start, i);
}

describe("a phone", () => {
  it("[VIEW-111] 「那年今日」一行的小提示在手機上也排成一行：名稱、哪一年、照片、「今天先不看」都對齊中線，不沿用單張卡片的格線位置", () => {
    expect(desk).toMatch(/\.photo-desk \.on-this-day\[data-compact\] :is\(h2, \.on-this-day-year-head, ul\) \{ grid-area: auto; align-self: center; \}/);
    // after the phone's single-photo rules, so it wins where both apply
    expect(desk.indexOf(".on-this-day[data-compact] :is(h2")).toBeGreaterThan(desk.indexOf(".on-this-day[data-single] h2"));
  });

  it("[VIEW-112] 重複照片的工具列：「全選」與「N 組」各自不折行，放不下時整個按鈕換到下一列", async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DuplicatesPage /></QueryClientProvider>);
    const all = (await screen.findByRole("checkbox", { name: "全選" })).closest("label")!;
    const bar = all.parentElement!;
    expect(bar.className).toContain("flex-wrap");
    expect(all.className).toMatch(/\bwhitespace-nowrap\b/);
    expect(all.className).toMatch(/\bshrink-0\b/);
    const n = screen.getByText(/1 組/);
    expect(n.className).toMatch(/\bwhitespace-nowrap\b/);
    expect(n.className).toMatch(/\bshrink-0\b/);
  });

  it("[VIEW-113] 模型頁的推薦摘要在窄版面佔滿一列並可縮，下載按鈕不超出卡片", () => {
    const css = read("src/features/models/models.css");
    const narrow = css.slice(css.indexOf("@container (max-width: 550px) {"), css.indexOf("@container (max-width: 365px) {"));
    expect(narrow).toMatch(/\.model-summary \{[^}]*flex: 1 1 100%;[^}]*min-width: 0;/);
    expect(narrow).toMatch(/\.model-summary :is\(\.btn, button\) \{[^}]*max-width: 100%;/);
  });

  it("[VIEW-114] 觸控或窄螢幕：縮圖大小、「稍後」與「了解並設定」的點按範圍至少 44 px 高，畫出來的大小不變（與頂列同一種做法）", () => {
    const touch = coarse(desk);
    const targets = ':is(.desk-sizes button, [data-testid="faces-optin-card"] :is(a, button))';
    expect(touch).toContain(`.photo-desk ${targets} { position: relative; }`);
    expect(touch).toMatch(new RegExp(`\\.photo-desk ${targets.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}::after \\{ content: ""; position: absolute; top: 50%; left: 0; width: 100%; height: max\\(100%, 44px\\); translate: 0 -50%; \\}`));
    // nothing is drawn bigger for it
    expect(touch).not.toMatch(/\.desk-sizes button \{[^}]*height/);
  });
});
