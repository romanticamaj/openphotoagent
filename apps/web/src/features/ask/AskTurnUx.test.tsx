// UX audit 152: a 0 answer that offered a 20+ search read as a contradiction, an organize request ended in a text
// link, turns were plain 「你：…」 lines with their step rows always open, and the panel covered the page's controls.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const fake = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, search, className, ...rest }: { to: string; children: ReactNode; search?: { q?: string }; className?: string; "aria-label"?: string }) => (
    <a href={to} data-q={search?.q} className={className} aria-label={rest["aria-label"]}>{children}</a>
  ),
}));
vi.mock("../../lib/api", async (orig) => {
  const real = await orig<typeof import("../../lib/api")>();
  return { ...real, api: { ...real.api, search: fake.search }, mediaUrl: (id: string) => `/m/${id}` };
});

import type { Step, Turn } from "./stream";
import { TurnView } from "./AskPanel";

const step = (id: string, label: string, over: Partial<Step> = {}): Step => ({ id, kind: "tool", label, status: "ok", elapsed_ms: 200, ...over });
const turn = (over: Partial<Turn>): Turn => ({
  question: "找貓的照片",
  turnId: "t1",
  mode: "local",
  intent: "retrieval",
  path: null,
  steps: [step("s1", "理解問題"), step("s2", "搜尋照片", { elapsed_ms: 400 }), step("s3", "整理回答", { elapsed_ms: 0 })],
  filters: { applied: { tags_any: ["animal.cat"] }, text: "", explain: [], names: { "animal.cat": "貓" } },
  photos: { total: 0, items: [], role: "candidates" },
  text: "找不到符合條件的照片。",
  cards: [],
  notices: [],
  suggest: [{ q: "貓", n: 20 }],
  status: "completed",
  ...over,
});
const hits = (n: number) => ({ items: Array.from({ length: n }, (_, i) => ({ asset_id: `h${i}`, ch: null })), total: n });

beforeEach(async () => {
  fake.search.mockReset();
  fake.search.mockRejectedValue(new Error("offline"));
  await i18n.changeLanguage("zh-TW");
});

describe("nothing found, and what to do next", () => {
  it("[ASK-UI-060] 回歸：標籤找不到、關鍵字卻有 20 張以上時，回答說找不到，「下一步」只說「關鍵字搜尋可能相關」，不再說一次找不到，也不說找到（UX 稽核 152：0 張又 20 張以上；稽核 155：找不到說了兩次）", () => {
    render(<TurnView turn={turn({})} onRerun={() => {}} />);
    const next = screen.getByRole("group", { name: "下一步" });
    expect(next.textContent).not.toMatch(/沒有照片|找不到/); // the answer above said it once
    expect(next.querySelectorAll("p")[1]!.textContent).toMatch(/^改用關鍵字搜尋/);
    expect(next.textContent).toContain("可能相關");
    expect(next.textContent).not.toContain("找到");
    expect(within(next).getByText("貓（20 張以上）").closest("a")?.getAttribute("data-q")).toBe("貓");
    // the strict answer stays what the assistant said, before the next step
    expect(screen.getByText("找不到符合條件的照片。").compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("[ASK-UI-060] 沒有標籤條件時也一樣：卡片直接說可以改用關鍵字搜尋，不提標籤", () => {
    render(<TurnView turn={turn({ filters: { applied: {}, text: "沙坑", explain: [] }, suggest: [{ q: "遊樂場", n: 14 }] })} onRerun={() => {}} />);
    const next = screen.getByRole("group", { name: "下一步" });
    expect(next.textContent).not.toMatch(/沒有照片|找不到/);
    expect(next.textContent).toContain("可能相關");
    expect(next.textContent).not.toContain("標籤");
  });

  it("[ASK-UI-061] 建議的關鍵字附上最多 6 張縮圖，連到搜尋頁；標示為可能相關的照片", async () => {
    fake.search.mockResolvedValue(hits(9));
    render(<TurnView turn={turn({})} onRerun={() => {}} />);
    const strip = await screen.findByTestId("ask-next-photos");
    expect(fake.search).toHaveBeenCalledWith(expect.objectContaining({ q: "貓", limit: 6 }));
    expect(strip.querySelectorAll("img")).toHaveLength(6);
    const link = strip.closest("a")!;
    expect(link.getAttribute("href")).toBe("/search");
    expect(link.getAttribute("data-q")).toBe("貓");
    expect(link.getAttribute("aria-label")).toBe("「貓」的關鍵字搜尋，前 6 張可能相關的照片");
  });

  it("[ASK-UI-061] 縮圖拿不到時不顯示空白列，建議仍然可以點", async () => {
    render(<TurnView turn={turn({})} onRerun={() => {}} />);
    await waitFor(() => expect(fake.search).toHaveBeenCalled());
    expect(screen.queryByTestId("ask-next-photos")).toBeNull();
    expect(screen.getByText("貓（20 張以上）")).toBeTruthy();
  });
});

describe("an organize request without a plan", () => {
  it("[ASK-UI-062] 回歸：沒有建立計畫時是一張說明卡，主要按鈕到整理頁；沒有任何核准或執行的按鈕（UX 稽核 152：只有一個文字連結）", () => {
    const onOpen = vi.fn();
    render(<TurnView turn={turn({ suggest: undefined, photos: null, filters: null, text: "沒有建立計畫。", notices: [{ code: "organize_clarify", text: "x", level: "info" }] })} onRerun={() => {}} onOpen={onOpen} />);
    const card = screen.getByTestId("ask-organize-card");
    expect(card.textContent).toContain("問 AI 不會自己搬動或複製檔案");
    const go = within(card).getByRole("link", { name: "開啟整理精靈" });
    expect(go.getAttribute("href")).toBe("/organize");
    expect(go.className).toContain("ask-primary");
    expect(within(card).queryByRole("button")).toBeNull();
  });
});

describe("a turn reads as a conversation", () => {
  it("[ASK-UI-063] 問題與回答是兩個不同的泡泡；「你：」只留給螢幕閱讀器", () => {
    render(<TurnView turn={turn({})} onRerun={() => {}} />);
    const user = screen.getByTestId("ask-user");
    expect(user.className).toContain("ask-bubble");
    expect(user.textContent).toBe("你：找貓的照片");
    expect(within(user).getByText("你：").className).toContain("sr-only");
    const ai = screen.getByTestId("ask-assistant");
    expect(ai.className).toContain("ask-bubble");
    expect(within(ai).getByTestId("ask-answer")).toBeTruthy();
    expect(within(ai).getByText("AI：").className).toContain("sr-only");
  });

  it("[ASK-UI-064] 完成後步驟收成一行摘要（步驟數與總時間），可以用按鈕展開，狀態以 aria-expanded 表示", () => {
    render(<TurnView turn={turn({})} onRerun={() => {}} />);
    const toggle = screen.getByRole("button", { name: "3 個步驟 · 0.6 s" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const list = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(list.hidden).toBe(true);
    expect(within(list).getAllByTestId("ask-step")).toHaveLength(3); // still in the page: only folded
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(list.hidden).toBe(false);
  });

  it("[ASK-UI-064] 執行中步驟是展開的，沒有收合按鈕", () => {
    render(<TurnView turn={turn({ status: "streaming", text: "", suggest: undefined, photos: null, steps: [step("s1", "理解問題"), step("s2", "搜尋照片", { status: "running", elapsed_ms: undefined })] })} onRerun={() => {}} />);
    expect(screen.queryByRole("button", { name: /個步驟/ })).toBeNull();
    expect(screen.getAllByTestId("ask-step")).toHaveLength(2);
    expect(screen.getAllByTestId("ask-step")[0]!.closest("ul")!.hidden).toBe(false);
  });

  it("[ASK-UI-065] 等回答時有「正在處理…」的狀態；回答出現後消失；動畫只在沒有要求減少動態時才有", () => {
    const waiting = turn({ status: "streaming", text: "", suggest: undefined, photos: null });
    const page = render(<TurnView turn={waiting} onRerun={() => {}} />);
    const pending = screen.getByTestId("ask-pending");
    expect(pending.textContent).toBe("正在處理…");
    expect(pending.querySelector(".ask-dots")?.getAttribute("aria-hidden")).toBe("true");
    page.rerender(<TurnView turn={{ ...waiting, text: "找到 3 張。" }} onRerun={() => {}} />);
    expect(screen.queryByTestId("ask-pending")).toBeNull();
    const css = readFileSync(`${process.cwd()}/src/features/ask/assistant.css`, "utf-8");
    const calm = css.replace(/@media \(prefers-reduced-motion: no-preference\)\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, "");
    expect(css).toMatch(/\.ask-dots i\s*\{[^}]*animation:/);
    expect(calm).not.toMatch(/\.ask-dots i\s*\{[^}]*animation:/);
  });
});

describe("the panel beside the page", () => {
  it("[ASK-UI-066] 回歸：寬螢幕時頁面讓出面板的寬度，面板不蓋住縮圖大小與選取照片（UX 稽核 152）；窄螢幕仍是整頁", () => {
    const css = readFileSync(`${process.cwd()}/src/features/ask/assistant.css`, "utf-8");
    expect(css).toMatch(/@media \(min-width: 1100px\)\s*\{\s*\.shell:has\(> \.ask-panel\) > \.page\s*\{\s*margin-right:\s*min\(420px, 100vw\);/);
  });
});

describe("the question field on a phone", () => {
  it("[ASK-UI-073] 回歸：窄螢幕或觸控時問 AI 與「問這張」的輸入框是 16 px，iOS 聚焦時不會放大頁面（UX 稽核 155：14 px）", () => {
    const css = readFileSync(`${process.cwd()}/src/features/ask/assistant.css`, "utf-8");
    const touch = css.slice(css.indexOf("@media (max-width: 720px), (pointer: coarse) {"));
    expect(css).toContain("@media (max-width: 720px), (pointer: coarse) {");
    expect(touch).toMatch(/\.ask-panel input, \.ask-photo-field input\s*\{[^}]*font-size:\s*16px/);
  });
});

describe("the 問這張 field, focused", () => {
  it("[ASK-UI-075] 回歸：「問這張」的輸入框取得焦點時只有一圈：輸入框自己不畫外框，由外層的膠囊畫；送出鈕取得焦點時膠囊不畫（UX 稽核 156：膠囊裡還有一個方框）", () => {
    const css = readFileSync(`${process.cwd()}/src/styles.css`, "utf-8");
    expect(css).toMatch(/\.ask-photo-field input:focus-visible\s*\{\s*outline:\s*none;\s*\}/);
    const ring = css.match(/\.ask-photo-field:has\(input:focus-visible\)\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(ring).toMatch(/outline:\s*2px solid var\(--focus-ring\)/);
    expect(css).not.toMatch(/\.ask-photo-field:focus-within/); // the send button has its own ring
  });
});
