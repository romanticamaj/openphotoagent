// Round 155-4: a plan waiting for approval was listed under 「需要你」 and again under 「最近完成」 with 「等你核准」.
// It is not finished: where the server says the plan is still a draft, it is listed once, under 「需要你」.
import { render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import i18n from "../../lib/i18n";
import { ActivityCenter } from "./ActivityCenter";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const plan = (id: string, plan_status: string | undefined) => ({
  id, type: "job.label", status: "succeeded", finished_at: "2026-12-21T21:55:00+08:00",
  subject: { kind: "job", id, job_status: "awaiting_approval", plan_id: `p-${id}`, photos: 20, target: "sorted", plan_kind: "by-date", plan_status },
});
const scan = { id: "s1", type: "scan", status: "succeeded", finished_at: "2026-12-21T21:50:00+08:00" };

describe("a plan that waits is not finished", () => {
  it("[ACT-UI-030] 回歸：伺服器說還是草稿的計畫只列在「需要你」，不再出現在「最近完成」；整個抽屜裡它只有一個 Tab 停駐點（UX 稽核 155 第 4 輪）", () => {
    render(<ActivityCenter open ops={[]} recent={[scan, plan("j1", "draft"), plan("j2", "applied")]} onClose={() => {}} onOpenPlan={() => {}} />);
    expect(within(screen.getByRole("region", { name: "需要你" })).getAllByRole("button")).toHaveLength(1);
    const recent = [...screen.getByRole("list", { name: "最近完成" }).querySelectorAll("li")].map((li) => li.textContent ?? "");
    expect(recent).toHaveLength(2);
    expect(recent.join("")).not.toMatch(/等你核准|待核准/);
    const drawer = screen.getByRole("dialog", { name: "活動" });
    expect([...drawer.querySelectorAll("button, a[href], [tabindex='0']")].filter((el) => /20 張 → sorted/.test(el.textContent ?? "") && /等你核准/.test(el.textContent ?? ""))).toHaveLength(1);
  });

  it("[ACT-UI-030] 只有等待中的計畫時沒有「最近完成」這一區；伺服器沒說計畫狀態的舊資料仍留在「最近完成」（ACT-026）", () => {
    const { rerender } = render(<ActivityCenter open ops={[]} recent={[plan("j1", "draft")]} onClose={() => {}} onOpenPlan={() => {}} />);
    expect(screen.getByRole("region", { name: "需要你" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "最近完成" })).toBeNull();
    expect(screen.queryByText("最近完成")).toBeNull();
    rerender(<ActivityCenter open ops={[]} recent={[plan("j1", undefined)]} onClose={() => {}} onOpenPlan={() => {}} />);
    expect(screen.getByRole("list", { name: "最近完成" }).querySelectorAll("li")).toHaveLength(1);
  });

  it("[ACT-UI-031] 「需要你」的標題與卡片之間用抽屜一般的區塊間距（8 px 以上），不是 4 px", () => {
    render(<ActivityCenter open ops={[]} recent={[plan("j1", "draft")]} onClose={() => {}} onOpenPlan={() => {}} />);
    const region = screen.getByRole("region", { name: "需要你" });
    expect(region.className).not.toMatch(/space-y-1\b/);
    const css = readFileSync(`${process.cwd()}/src/studio.css`, "utf-8");
    const gap = css.match(/\.activity-center \.needs-you h3\s*\{[^}]*margin-bottom:\s*(\d+)px/);
    expect(Number(gap?.[1] ?? 0)).toBeGreaterThanOrEqual(8);
  });
});
