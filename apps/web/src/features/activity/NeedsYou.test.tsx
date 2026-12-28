// UX audit 155: with a plan waiting for approval, the top bar read 「活動：沒有活動」 and the plan sat under 「最近完成」;
// and Ctrl+J opened the drawer behind an open modal dialog.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: { operations: async (q: string) => (q.includes("status=active") ? [] : s.rows) },
}));

import { ActivityCenter } from "./ActivityCenter";
import { ActivityButton } from "./ActivityHost";
import { needsYou } from "./model";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});
afterEach(() => document.body.querySelectorAll("[data-fake-modal]").forEach((el) => el.remove()));

const plan = (id: string, plan_status: string, extra: Record<string, unknown> = {}) => ({
  id, type: "job.label", status: "succeeded", finished_at: "2026-12-21T21:55:00+08:00",
  subject: { kind: "job", id, job_status: "awaiting_approval", plan_id: `p-${id}`, photos: 20, target: "sorted", plan_kind: "by-date", plan_status, ...extra },
});
const scan = { id: "s1", type: "scan", status: "succeeded", finished_at: "2026-12-21T21:50:00+08:00" };

describe("plans that wait for the person", () => {
  it("[ACT-UI-038] 回歸：只寫入一部分的計畫寫出實際張數；還在執行的計畫不列在「最近完成」", () => {
    const run = { id: "a1", type: "output.apply", status: "paused", progress: { done: 4, total: 20 }, subject: { kind: "task", run_of: "p-j3" } };
    render(<ActivityCenter open ops={[run as never]} recent={[plan("j1", "applied", { written: 4 }), plan("j2", "applied"), plan("j3", "applying")]} onClose={() => {}} onOpenPlan={() => {}} />);
    const rows = within(screen.getByRole("list", { name: "最近完成" })).getAllByRole("listitem").map((r) => r.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("20 張中的 4 張 → sorted");
    expect(rows[1]).toContain(" · 20 張 → sorted");
  });

  it("[ACT-UI-027] 等你核准的計畫列在最上面的「需要你」，寫出哪一種、幾張、到哪裡，按下開啟那份計畫；已核准或已復原的不算", () => {
    const open = vi.fn();
    render(<ActivityCenter open ops={[]} recent={[scan, plan("j1", "draft"), plan("j2", "applied"), plan("j3", "undone")]} onClose={() => {}} onOpenPlan={open} />);
    const group = screen.getByRole("region", { name: "需要你" });
    const rows = within(group).getAllByRole("button");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toMatch(/整理計畫待核准.*依日期.*20 張 → sorted.*等你核准/);
    fireEvent.click(rows[0]!);
    expect(open).toHaveBeenCalledWith("p-j1");
    // above everything else in the drawer: its row is the first Tab stop
    const drawer = screen.getByRole("dialog", { name: "活動" });
    expect(drawer.querySelector("button")).toBe(rows[0]);
    expect(group.compareDocumentPosition(screen.getByRole("list", { name: "最近完成" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("[ACT-UI-035] 回歸：等你核准的計畫還有照片沒回答時，寫出還有幾張", () => {
    render(<ActivityCenter open ops={[]} recent={[plan("j1", "draft", { reviews_pending: 15 })]} onClose={() => {}} onOpenPlan={() => {}} />);
    expect(within(screen.getByRole("region", { name: "需要你" })).getByRole("button").textContent).toContain("還有 15 張待確認");
  });

  it("[ACT-UI-027] 沒有等你核准的計畫時沒有「需要你」；同一份計畫只列一次", () => {
    const { rerender } = render(<ActivityCenter open ops={[]} recent={[scan, plan("j2", "applied")]} onClose={() => {}} onOpenPlan={() => {}} />);
    expect(screen.queryByRole("region", { name: "需要你" })).toBeNull();
    expect(needsYou([plan("a", "draft"), plan("b", "draft", { plan_id: "p-a" }), plan("c", "draft", { plan_id: undefined })])).toHaveLength(1);
    // the server did not say where the plan stands: the job's own awaiting_approval still counts
    expect(needsYou([plan("a", undefined as never)])).toHaveLength(1);
    rerender(<ActivityCenter open ops={[]} recent={[plan("a", "draft"), plan("b", "draft")]} onClose={() => {}} onOpenPlan={() => {}} />);
    expect(within(screen.getByRole("region", { name: "需要你" })).getAllByRole("button")).toHaveLength(2);
  });

  it("[ACT-UI-028] 回歸：有計畫等你核准時，頂列的「活動」按鈕有數字，名稱也說出來，不再是「沒有活動」（UX 稽核 155）", async () => {
    s.rows = [scan, plan("j1", "draft"), plan("j2", "draft"), plan("j3", "applied")];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ActivityButton onToggle={() => {}} /></QueryClientProvider>);
    const button = screen.getByTestId("activity-button");
    await waitFor(() => expect(button.getAttribute("aria-label")).toBe("活動：2 個計畫等你核准"));
    const badge = button.querySelector(".activity-badge")!;
    expect(badge.textContent).toBe("2");
    // the button is named by aria-label, so the number is not read a second time; the badge carries no aria-hidden of
    // its own because the icon must stay the button's only hidden child (A11Y-006)
    expect(button.hasAttribute("aria-label")).toBe(true);
    expect(button.querySelectorAll('[aria-hidden="true"]').length).toBe(1);
  });

  it("[ACT-UI-028] 沒有等待中的計畫時沒有數字，名稱照舊", async () => {
    s.rows = [scan, plan("j3", "applied")];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><ActivityButton onToggle={() => {}} /></QueryClientProvider>);
    const button = screen.getByTestId("activity-button");
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(button.getAttribute("aria-label")).toBe("活動：沒有活動");
    expect(button.querySelector(".activity-badge")).toBeNull();
  });
});

describe("Ctrl+J behind a modal dialog", () => {
  it("[ACT-UI-026] 回歸：有強制回應的對話框（例如燈箱）開著時，Ctrl+J 不會在它後面打開活動；關掉後照常（UX 稽核 155）", () => {
    const onToggle = vi.fn();
    render(<ActivityCenter open={false} ops={[]} onClose={() => {}} onToggle={onToggle} />);
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("data-fake-modal", "");
    document.body.append(modal);
    fireEvent.keyDown(window, { key: "j", ctrlKey: true });
    expect(onToggle).not.toHaveBeenCalled();
    modal.remove();
    fireEvent.keyDown(window, { key: "j", ctrlKey: true });
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

describe("the drawer beside the page", () => {
  it("[ACT-UI-029] 回歸：寬螢幕時活動與問 AI 一樣，頁面讓出 420 px，不蓋住「選取照片」；較窄時兩者都是同寬的側板；讓出的動作只在沒有要求減少動態時才有過場（UX 稽核 155：一個推開、一個蓋住）", () => {
    const css = readFileSync(`${process.cwd()}/src/studio.css`, "utf-8");
    expect(css).toMatch(/@media \(min-width: 1100px\)\s*\{\s*\.shell:has\(> \.activity-center\) > \.page\s*\{\s*margin-right:\s*min\(420px, 100vw\);/);
    expect(css).toMatch(/\.activity-center, \.ask-panel\s*\{[^}]*width:\s*min\(420px, 100vw\)/);
    const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference) {"));
    expect(motion).toMatch(/\.shell > \.page\s*\{[^}]*transition:\s*margin-right 1[0-9]{2}ms/);
    expect(css.slice(0, css.indexOf("@media (prefers-reduced-motion: no-preference) {"))).not.toMatch(/transition:\s*margin-right/);
  });
});
