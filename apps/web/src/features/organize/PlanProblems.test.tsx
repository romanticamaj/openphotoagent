// Adversarial review 2026-12-27: 「10 個失敗」 and 「1 個略過」 did not say which files or why, and after the cause was
// put right there was nothing to press. A plan page in another tab went on saying 「待核准」.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { ApiError } from "../../lib/api";
import { PlanPage } from "./PlanPage";

const nav = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({ plan: vi.fn(), approve: vi.fn(), discardPlan: vi.fn(), undo: vi.fn(), retryUndo: vi.fn(), cancelJob: vi.fn(), retryPlan: vi.fn(), operations: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>, useNavigate: () => nav }));

beforeEach(async () => {
  vi.resetAllMocks();
  api.operations.mockResolvedValue([]);
  await i18n.changeLanguage("zh-TW");
});

type Row = [status: string, error?: string | null, conflict?: string];
function plan(status: string, rows: Row[], over: Record<string, unknown> = {}) {
  const actions = rows.map(([s, error, conflict], i) => ({
    id: String(i), asset_id: `x${i}`, action: "copy", src_alias: "photos", src_rel: `trip/${i}.jpg`,
    dst_alias: "sorted", dst_rel: `2023/${i}.jpg`, status: s, conflict: conflict ?? "none", error: error ?? null,
  }));
  const n = (s: string) => actions.filter((a) => a.status === s).length;
  return { id: "p", job_id: "j", status, summary: { copy: rows.length, folders: 1, total: rows.length }, retryable: 0,
    outcome: status === "draft" ? null : { done: n("done"), renamed: 0, same_skipped: 0, skipped: n("skipped"), failed: n("failed") }, actions, ...over };
}
function show(data: unknown) {
  api.plan.mockResolvedValue(data);
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PlanPage planId="p" /></QueryClientProvider>);
}

it("[ORG-UI-114] 失敗與略過依原因分組，列出是哪些檔案、怎麼處理，不露出代碼", async () => {
  show(plan("partially_applied", [["done"], ["failed", "PATH_VIOLATION"], ["failed", "PATH_VIOLATION"], ["skipped", "PLAN_STALE"], ["failed", "SOMETHING_NEW"]]));
  const box = await screen.findByRole("region", { name: "沒有整理的檔案" });
  const groups = within(box).getAllByTestId("problem-group");
  expect(groups).toHaveLength(3);
  expect(groups[0]!.textContent).toContain("目的地不能使用");
  expect(groups[0]!.textContent).toContain("photos/trip/1.jpg");
  expect(groups[0]!.textContent).toContain("photos/trip/2.jpg");
  expect(groups[1]!.textContent).toContain("原檔在建立計畫後改變或不見了");
  expect(groups[1]!.textContent).toContain("photos/trip/3.jpg");
  expect(box.textContent).not.toMatch(/PATH_VIOLATION|PLAN_STALE|SOMETHING_NEW/);
});

it("[ORG-UI-114] 內容相同而略過的不是問題；全部成功時沒有這一區", async () => {
  show(plan("applied", [["done"], ["skipped", null, "exists_same"]]));
  await screen.findByTestId("outcome");
  expect(screen.queryByRole("region", { name: "沒有整理的檔案" })).toBeNull();
});

it("[ORG-UI-115] 「重試」建立一份新的計畫並帶過去核准，不直接動檔案", async () => {
  api.retryPlan.mockResolvedValue({ plan_id: "p2", job_id: "j2", count: 2 });
  show(plan("partially_applied", [["done"], ["failed", "PATH_VIOLATION"], ["failed", "FS_FILE_LOCKED"]], { retryable: 2 }));
  fireEvent.click(await screen.findByRole("button", { name: "重試這 2 個檔案" }));
  await waitFor(() => expect(nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p2" } }));
  expect(api.retryPlan).toHaveBeenCalledWith("p");
  expect(api.approve).not.toHaveBeenCalled();
});

it("[ORG-UI-118] 回歸：已由另一份計畫處理的，帶到那一份，不再叫人重試", async () => {
  show(plan("partially_applied", [["done"], ["failed", "PATH_VIOLATION"]], { retried: { plan_id: "p2", status: "applied" } }));
  const box = await screen.findByRole("region", { name: "沒有整理的檔案" });
  expect(within(box).getByRole("link", { name: "已由另一份計畫處理，查看結果" })).toBeTruthy();
  expect(within(box).queryByRole("button", { name: /重試/ })).toBeNull();
});

it("[ORG-UI-119] 回歸：沒有拍攝日期的照片依檔案時間分類，核准前說得出有幾張", async () => {
  const p = plan("draft", [["planned"], ["planned"], ["planned"]]);
  p.actions = p.actions.map((a, i) => ({ ...a, date_source: i ? "mtime" : "exif_offset" }) as never);
  show(p);
  expect((await screen.findByTestId("plan-undated")).textContent).toContain("2 張沒有拍攝日期");
});

it("[ORG-UI-120] 依內容分的計畫，核准前說有幾張還沒確定分類，會放到「其他」", async () => {
  const p = plan("draft", [["planned"], ["planned"]]);
  show({ ...p, summary: { ...p.summary, unsure: 1 } });
  expect((await screen.findByTestId("plan-unsure")).textContent).toContain("1 張還沒有確定的分類");
});

it("[ORG-UI-116] 回歸：另一個分頁核准後，這一頁會跟上；晚按的「捨棄計畫」說得出原因，不露出 {status}", async () => {
  show(plan("draft", [["planned"]]));
  const discard = await screen.findByRole("button", { name: "捨棄計畫" });
  api.discardPlan.mockRejectedValue(new ApiError(409, { code: "PLAN_NOT_DRAFT", status: "applied" }));
  api.plan.mockResolvedValue(plan("applied", [["done"]]));
  await act(async () => { fireEvent.click(discard); });
  await screen.findByTestId("done-title"); // the refused button reads the plan again
  expect(document.body.textContent).not.toContain("{status}");
});
