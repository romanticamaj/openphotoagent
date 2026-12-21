// UX audit 153: a plan that was approved, undone or discarded still read 「整理計畫待核准 · 等你核准」 in 活動, and the
// drawer had no way to close it with the mouse.
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { ActivityCenter } from "./ActivityCenter";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

/** A job row as GET /operations sends it once the plan has moved on: the job itself still says awaiting_approval. */
const row = (id: string, plan_status: string, extra: Record<string, unknown> = {}) => ({
  id, type: "job.label", status: "succeeded", finished_at: "2026-12-21T21:55:00+08:00",
  subject: { kind: "job", id, job_status: "awaiting_approval", plan_id: `p-${id}`, photos: 20, target: "sorted", plan_kind: "by-date", plan_status, ...extra },
});
const rows = () => [...screen.getByRole("list", { name: "最近完成" }).querySelectorAll("li")];

describe("a plan row after its plan moved on", () => {
  it.each([
    ["undone", {}, "已復原"],
    ["applied", {}, "已完成"],
    ["superseded", {}, "已被取代"],
    ["discarded", { outcome: "discarded" }, "已捨棄"],
  ] as const)("[ACT-UI-024] 計畫是 %s 時，那一列不再請人核准，寫的是計畫現在的狀態，按下去仍會開啟那份計畫", (status, extra, label) => {
    const open = vi.fn();
    render(<ActivityCenter open ops={[]} recent={[row("j1", status, extra)]} onClose={() => {}} onOpenPlan={open} />);
    const li = rows()[0]!;
    expect(li.textContent).not.toMatch(/待核准|等你核准/);
    expect(li.textContent).toContain(label);
    fireEvent.click(li.querySelector("button")!);
    expect(open).toHaveBeenCalledWith("p-j1");
  });

  it("[ACT-UI-024] 還是草稿的計畫仍然寫「等你核准」", () => {
    render(<ActivityCenter open ops={[]} recent={[row("j1", "draft")]} onClose={() => {}} onOpenPlan={() => {}} />);
    // under 「需要你」, where a waiting plan belongs, and no longer under 「最近完成」 as well (ACT-UI-030, round 155-4)
    expect(screen.getByRole("region", { name: "需要你" }).querySelector("li")!.textContent).toMatch(/整理計畫待核准.*等你核准/);
  });
});

describe("closing the drawer", () => {
  it("[ACT-UI-025] 抽屜有一個「關閉活動」按鈕，按下就關閉；它排在各列之後，Tab 第一站仍是第一列", () => {
    const onClose = vi.fn();
    render(<ActivityCenter open ops={[]} recent={[row("j1", "undone")]} onClose={onClose} onOpenPlan={() => {}} />);
    const drawer = screen.getByRole("dialog", { name: "活動" });
    const close = screen.getByRole("button", { name: "關閉活動" });
    expect(drawer.contains(close)).toBe(true);
    const stops = [...drawer.querySelectorAll("button")];
    expect(stops[0]!.textContent).toContain("20 張");
    expect(stops.at(-1)).toBe(close);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
