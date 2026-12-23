// The plan page after the second audit (UX 153): the decision stays in view, a year of month folders is one row,
// the count ticks while files are written, and the keyboard is never dropped on <body>.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { PlanPage } from "./PlanPage";

const api = vi.hoisted(() => ({
  plan: vi.fn(), approve: vi.fn(), discardPlan: vi.fn(), undo: vi.fn(), retryUndo: vi.fn(), cancelJob: vi.fn(), operations: vi.fn(),
}));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
}));

beforeEach(async () => {
  vi.resetAllMocks();
  api.operations.mockResolvedValue([]);
  await i18n.changeLanguage("zh-TW");
});

/** 20 photos by date: twelve months of 2023 and eight of 2024, as the audit's library had. */
function months(status: string, each = "planned", overrides: Record<string, unknown> = {}) {
  const dirs = [
    ...Array.from({ length: 12 }, (_, i) => `2023/2023-${String(i + 1).padStart(2, "0")}`),
    ...Array.from({ length: 8 }, (_, i) => `2024/2024-${String(i + 1).padStart(2, "0")}`),
  ];
  const actions = dirs.map((dir, i) => ({
    id: String(i), seq: i, asset_id: "x" + i, action: "copy", src_alias: "photos", src_rel: `trip/${i}.jpg`,
    dst_alias: "sorted", dst_rel: `${dir}/${i}.jpg`, status: each, conflict: "none",
  }));
  return {
    id: "p", job_id: "j", status, summary: { copy: 20, folders: 20, total: 20 },
    outcome: status === "draft" ? null : { done: each === "done" ? 20 : 0, renamed: 0, same_skipped: 0, skipped: 0, failed: 0 },
    actions,
    ...overrides,
  };
}
function show(data: unknown) {
  api.plan.mockResolvedValue(data);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><PlanPage planId="p" /></QueryClientProvider>);
}
const css = () => readFileSync("src/features/organize/organize.css", "utf8");
function toggle(details: HTMLElement) {
  (details as HTMLDetailsElement).open = !(details as HTMLDetailsElement).open;
  fireEvent(details, new Event("toggle"));
}

it("[ORG-UI-074] 計畫的資料夾依上層收合成群組：20 個月份是 2 列，寫出各有幾個資料夾與檔案，展開才列出月份", async () => {
  show(months("draft"));
  const tree = await screen.findByTestId("plan-tree");
  const groups = within(tree).getAllByTestId("plan-group") as HTMLDetailsElement[];
  expect(groups.map((g) => g.querySelector("summary")?.textContent)).toEqual([
    "sorted/2023 12 個資料夾 · 12 個檔案",
    "sorted/2024 8 個資料夾 · 8 個檔案",
  ]);
  expect(groups.every((g) => g.tagName === "DETAILS" && !g.open)).toBe(true); // a native disclosure: Enter and Space work
  expect(tree.querySelectorAll("summary")).toHaveLength(2); // short by default
  toggle(groups[0]);
  const inside = [...groups[0].querySelectorAll(":scope details summary")].map((x) => x.textContent);
  expect(inside).toHaveLength(12);
  expect(inside[0]).toContain("2023-01");
  expect(groups[0].textContent).toContain("photos/trip/0.jpg"); // the source and name can still be checked
  expect(tree.querySelectorAll("summary")).toHaveLength(14);
});

it("[ORG-UI-075] 核准與復原的按鈕列貼在視窗底部，不必捲過整份清單；清單最後一列不被蓋住", async () => {
  const view = show(months("draft"));
  const bar = await screen.findByTestId("plan-actions");
  expect(bar.className).toContain("org-actionbar");
  expect(within(bar).getByRole("button", { name: "核准並開始" })).toBeTruthy();
  expect(within(bar).getByRole("button", { name: "捨棄計畫" })).toBeTruthy();
  expect(css()).toMatch(/\.org-actionbar\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*0/);
  expect(css()).toMatch(/\.org-plan\s*\{[^}]*padding-block-end:/);
  view.unmount();
  show(months("applied", "done"));
  const after = await screen.findByTestId("plan-actions");
  expect(after.className).toContain("org-actionbar");
  expect(within(after).getByRole("button", { name: "復原" })).toBeTruthy();
});

it("[ORG-UI-076] 套用中的張數讀活動卡同一個來源：動作列還沒更新時，頁面也跟著 18／20 前進", async () => {
  api.operations.mockResolvedValue([
    { id: "t1", type: "output.apply", status: "running", subject: { kind: "task", id: "t1" }, progress: { done: 18, total: 20 } },
  ]);
  show(months("applying"));
  await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已完成 18／20 個檔案"));
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("18");
  expect(api.operations).toHaveBeenCalledWith("status=active");
});

it("[ORG-UI-076] 不是這份計畫的套用（總數不同，或標明是別的計畫）不拿來用，退回動作列的狀態", async () => {
  api.operations.mockResolvedValue([
    { id: "t1", type: "output.apply", status: "running", subject: { kind: "task", id: "t1" }, progress: { done: 5, total: 7 } },
    { id: "t2", type: "output.apply", status: "running", subject: { kind: "task", id: "t2", plan_id: "other" }, progress: { done: 19, total: 20 } },
    { id: "t3", type: "scan", status: "running", subject: null, progress: { done: 9, total: 20 } },
  ]);
  const plan = months("applying");
  plan.actions[0].status = "done";
  show(plan);
  await screen.findByTestId("apply-count");
  await waitFor(() => expect(api.operations).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.getByTestId("apply-count").textContent).toBe("已完成 1／20 個檔案");
});

it("[ORG-UI-077] 核准後焦點到頁面標題，完成後到「整理完成」，復原後到「已復原」；不留在 <body>", async () => {
  api.approve.mockResolvedValue({});
  api.undo.mockResolvedValue({});
  show(months("draft"));
  const approve = await screen.findByRole("button", { name: "核准並開始" });
  approve.focus();
  api.plan.mockResolvedValue(months("applying"));
  fireEvent.click(approve);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 })));
  expect(screen.getByRole("heading", { level: 1 }).getAttribute("tabindex")).toBe("-1");
  api.plan.mockResolvedValue(months("applied", "done"));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("done-title")), { timeout: 3000 });
  fireEvent.click(screen.getByRole("button", { name: "復原" }));
  api.plan.mockResolvedValue(months("undone", "undone", {
    undo_progress: { state: "complete", restored: 20, total: 20, conflicts: 0, can_retry: false, blocker: null },
  }));
  fireEvent.click(screen.getByRole("button", { name: "確定復原" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("undone-title")), { timeout: 3000 });
  // moved by the page, not by the keyboard: no ring around a heading
  expect(css()).toMatch(/\.org-plan \[tabindex="-1"\]:focus\s*\{[^}]*outline:\s*none/);
});

it("[ORG-UI-077] 一開始就已完成的計畫不搶焦點", async () => {
  show(months("applied", "done"));
  await screen.findByTestId("done-title");
  expect(document.activeElement).toBe(document.body);
});
