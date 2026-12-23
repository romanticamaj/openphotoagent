// The activity list in the user's words (UX audit 152): no bare 「掃描 ×4／套用／復原」, and a plan row follows its plan.
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import i18n from "../../lib/i18n";
import { ActivityCenter } from "./ActivityCenter";
import { opStatusKey, opTypeKey, planStateKey } from "./model";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const at = "2026-12-21T20:36:00+08:00";
const waiting = (plan_status?: string) => ({
  id: "j1", type: "job.label", status: "succeeded", finished_at: at,
  subject: { kind: "job", id: "j1", job_kind: "organize", job_status: "awaiting_approval", plan_id: "p1", photos: 20, target: "sorted", ...(plan_status ? { plan_status } : {}) },
});
const rows = () => [...screen.getByRole("list", { name: "最近完成" }).querySelectorAll("li")].map((li) => li.textContent ?? "");

describe("a plan row follows its plan", () => {
  it("[ACT-UI-022] 計畫已不是草稿（已核准、已復原、已被取代）時，那一列不再寫「待核准 · 等你核准」，改寫計畫真正的狀態", () => {
    expect(opTypeKey(waiting("undone"))).toBe("job.label");
    expect(planStateKey(waiting("undone"))).toBe("organize.planStatus.undone");
    expect(planStateKey(waiting("draft"))).toBeNull();
    expect(planStateKey(waiting())).toBeNull();
    // still a draft, or a server that does not say: the row waits as before (ACT-017, ACT-018)
    expect(opTypeKey(waiting("draft"))).toBe("job.planWaiting");
    expect(opStatusKey(waiting())).toBe("awaitingApproval");
    render(<ActivityCenter open ops={[]} recent={[waiting("undone")]} onClose={() => {}} onOpenPlan={() => {}} />);
    expect(rows()[0]).toContain("已復原");
    expect(rows()[0]).not.toMatch(/待核准|等你核准|完成/);
    expect(screen.getByRole("button", { name: /20 張 → sorted/ })).toBeTruthy(); // still the way to the plan
  });
});

describe("rows in plain words", () => {
  it("[ACT-UI-023] 最近完成不寫內部名稱：連續的掃描合成一列並寫次數，套用與復原寫出是整理的哪一步", () => {
    const op = (id: string, type: string) => ({ id, type, status: "succeeded", finished_at: at });
    render(<ActivityCenter open ops={[]} recent={[op("u", "output.undo"), op("a", "output.apply"), op("s1", "scan"), op("s2", "scan"), op("s3", "scan"), waiting(), op("s4", "scan")]} onClose={() => {}} />);
    const list = rows();
    expect(list).toHaveLength(5);
    expect(list[0]).toContain("復原整理");
    expect(list[1]).toContain("寫入整理的檔案");
    expect(list[2]).toContain("掃描資料夾 · 3 次");
    expect(list[4]).toContain("掃描資料夾");
    expect(list[4]).not.toContain("次");
  });
});
