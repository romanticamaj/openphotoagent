import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import i18n from "../../lib/i18n";
import { PlanPage } from "./PlanPage";

const api = vi.hoisted(() => ({ plan: vi.fn(), approve: vi.fn(), discardPlan: vi.fn(), undo: vi.fn(), retryUndo: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
}));

beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("zh-TW");
});

function draft(ops: string[], overrides: Record<string, unknown> = {}) {
  return {
    id: "p", job_id: "j", status: "draft", origin: "mcp", summary: { copy: 1, folders: 1, total: ops.length },
    actions: ops.map((action, i) => ({
      id: String(i), asset_id: "x", action, src_alias: "photos", src_rel: "trip/a.jpg",
      dst_alias: action === "trash" ? "photos" : "sorted", dst_rel: "trip/a.jpg", status: "planned", conflict: "none",
    })),
    ...overrides,
  };
}

function show(ops: string[], overrides: Record<string, unknown> = {}) {
  api.plan.mockResolvedValue(draft(ops, overrides));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = (id: string) => <QueryClientProvider client={client}><PlanPage planId={id} /></QueryClientProvider>;
  const view = render(page("p"));
  return (id: string) => view.rerender(page(id));
}

function noApproval() {
  const approve = screen.queryByRole("button", { name: "核准並開始" });
  if (approve) {
    expect(approve.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(approve);
  }
  expect(api.approve).not.toHaveBeenCalled();
}

function integrationLink() {
  expect(screen.getByRole("link", { name: /AI 整合/ }).getAttribute("href")).toBe("/settings/integrations");
}

it("[ORG-040] 從活動打開已有正式決策的提案，進入核准清單，不能改用一般按鈕", async () => {
  show(["copy"], { approval_blocker: "APPROVAL_REQUIRED" });
  await screen.findByTestId("plan-summary");
  noApproval();
  expect(screen.getByRole("alert").textContent).toContain("原核准申請");
  expect(screen.queryByRole("button", { name: "捨棄計畫" })).toBeNull();
  integrationLink();
});

it.each([
  ["symlink", "符號連結"], ["hardlink", "硬連結"], ["write_xmp", "XMP"], ["sidecar_xmp", "XMP"],
  ["sidecar_json", "JSON"], ["unknown", "未知動作"],
])("[ORG-041] 舊提案 %s 顯示真正動作，不假裝會複製也不會送出", async (action, label) => {
  show([action]);
  const summary = await screen.findByTestId("plan-summary");
  expect(summary.textContent).toContain(label);
  expect(summary.textContent).not.toContain("複製");
  expect(screen.getByRole("alert").textContent).toContain("不支援");
  integrationLink();
  noApproval();
});

it("[ORG-041] 空白提案不能核准", async () => {
  show([]);
  await screen.findByTestId("plan-summary");
  noApproval();
  expect(screen.getByRole("alert").textContent).toContain("沒有可執行的動作");
});

it("[ORG-042] 一般移至垃圾桶不承諾保留代表張，顯示實際垃圾桶相對位置", async () => {
  show(["trash"], { summary: { trash: 1, folders: 1, total: 1 } });
  expect((await screen.findByTestId("plan-summary")).textContent).toBe("將移到垃圾桶 1 個檔案，可隨時復原");
  expect(screen.getByTestId("plan-tree").textContent).toContain("photos/.opagent-trash/p/trip");
});

it("[ORG-042] 只有重複照片清理明示保留代表張", async () => {
  show(["trash"], { origin: undefined, summary: { trash: 1, kind: "cleanup", total: 1 } });
  expect((await screen.findByTestId("plan-summary")).textContent).toContain("保留每組的代表張");
  expect(screen.getByRole("button", { name: "核准並開始" })).toBeTruthy();
});

it("[ORG-043] 本機複製含 JSON 與 CSV 都能在核准前看到，不受 MCP 限制", async () => {
  show(["copy", "sidecar_json", "sidecar_csv"], { origin: undefined });
  const summary = await screen.findByTestId("plan-summary");
  expect(summary.textContent).toContain("複製 1 張");
  expect(summary.textContent).toContain("JSON");
  expect(summary.textContent).toContain("CSV");
  fireEvent.click(screen.getByRole("button", { name: "核准並開始" }));
  await waitFor(() => expect(api.approve).toHaveBeenCalledWith("p", {}));
});

it.each([
  ["TOKEN_REVOKED", "授權已失效"], ["PLAN_STALE", "重新提案"], ["APPROVAL_REQUIRED", "原核准申請"],
])("[ORG-044] 檢視後權限改變 %s，移動確認框關閉並指引回 AI 整合", async (code, message) => {
  api.approve.mockRejectedValue(new ApiError(409, code === "PLAN_STALE" ? { detail: { code } } : { code }));
  show(["move"]);
  fireEvent.click(await screen.findByRole("button", { name: "核准並開始" }));
  expect(api.approve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "移動" }));
  await waitFor(() => expect(api.approve).toHaveBeenCalledWith("p", { move_confirmed: true, confirm_text: undefined }));
  const note = await screen.findByRole("alert");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(note.textContent).toContain(message);
  integrationLink();
  expect(screen.queryByRole("button", { name: "核准並開始" })).toBeNull();
  expect(api.approve).toHaveBeenCalledTimes(1);
});

it("[ORG-045] 更換計畫時上一次移動確認不會帶進下一份草稿", async () => {
  const change = show(["move"]);
  fireEvent.click(await screen.findByRole("button", { name: "核准並開始" }));
  fireEvent.click(screen.getByRole("checkbox"));
  api.plan.mockResolvedValue(draft(["move"], { id: "another" }));
  change("another");
  await screen.findByTestId("plan-summary");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.approve).not.toHaveBeenCalled();
});

it("[ORG-045] 舊草稿已被新版本取代，說明回到整理查對，不再顯示英文狀態碼", async () => {
  show([], { status: "superseded", origin: undefined });
  expect((await screen.findByTestId("plan-status")).textContent).toContain("已被取代");
  expect(screen.getByRole("link", { name: "回到整理" }).getAttribute("href")).toBe("/organize");
  noApproval();
});

it("[ORG-046] 唯讀來源在草稿與二次確認都說明會保留原檔，仍須確認原提案移動總數", async () => {
  show(["move", "move"], { read_only_moves: 1 });
  const summary = await screen.findByTestId("plan-summary");
  expect(summary.textContent).toContain("移動 2 張");
  expect(summary.textContent).toContain("1 張來自唯讀來源");
  fireEvent.click(screen.getByRole("button", { name: "核准並開始" }));
  expect(screen.getByRole("dialog").textContent).toContain("1 張來自唯讀來源");
  expect(screen.getByRole("button", { name: "移動" }).getAttribute("aria-disabled")).toBe("true");
  expect(api.approve).not.toHaveBeenCalled();
});

it("[ASK-COPY-004] 內建複製草稿待人工審閱，不混同外部權杖", async () => {
  show(["copy"], { origin: "assistant" });
  await screen.findByTestId("plan-summary");
  expect(screen.queryByText(/內建.*複製草稿/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "核准並開始" })).toBeTruthy();
  expect(api.approve).not.toHaveBeenCalled();
});
it.each(["move", "trash", "sidecar_json", "stale"])("[ASK-COPY-004] 內建計畫 %s 不顯示核准或外部整合入口", async (op) => {
  show([op === "stale" ? "copy" : op], { origin: "assistant", approval_blocker: op === "stale" ? "PLAN_STALE" : undefined });
  await screen.findByTestId("plan-summary");
  noApproval();
  expect(screen.getByRole("alert").textContent).not.toContain("AI 整合");
  expect(screen.getByRole("link", { name: /整理/ }).getAttribute("href")).toBe("/organize");
});

it("[ORG-SPACE-008] 同磁碟的合計用量與單一目的地分開顯示", async () => {
  const row = {
    root: "sorted", required_bytes: 1024 ** 3, shared_required_bytes: 2 * 1024 ** 3,
    queued_bytes: 1024 ** 3, free_bytes: 2 * 1024 ** 3, insufficient: true,
  };
  show(["copy"], { output_space: [row] });
  await screen.findByTestId("plan-summary");
  const report = screen.getByRole("region", { name: /輸出空間/ });
  expect(report.textContent).toMatch(/sorted.*1.*GB.*共用磁碟.*2.*GB.*已排程/);
  expect(report.textContent).toContain("不足");
  noApproval();
});

it("[ORG-SPACE-004] 核准前可重新檢查輸出空間，不自動送出", async () => {
  const row = { root: "sorted", required_bytes: 1024 ** 3, queued_bytes: 4000, free_bytes: 2048, insufficient: true };
  show(["copy"], { output_space: [row] });
  await screen.findByTestId("plan-summary");
  const report = screen.queryByRole("region", { name: /輸出空間/ });
  expect(report?.textContent).toMatch(/sorted.*GB.*KB/);
  expect(report?.textContent).toContain("已排程");
  expect(report?.textContent).toContain("不足");
  noApproval();
  expect(screen.getByRole("button", { name: "捨棄計畫" })).toBeTruthy();
  api.plan.mockResolvedValue(draft(["copy"], { output_space: [{ ...row, free_bytes: 2 * 1024 ** 3, insufficient: false }] }));
  fireEvent.click(screen.getByRole("button", { name: /重新檢查空間/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "核准並開始" }).getAttribute("aria-disabled")).toBeNull());
  expect(api.approve).not.toHaveBeenCalled();
});
it("[ORG-SPACE-004] 未回報容量不等於 0，不誤報保證可寫", async () => {
  show(["copy"], { output_space: [{ root: "sorted", required_bytes: 50000, queued_bytes: 0, free_bytes: null, insufficient: false }] });
  await screen.findByTestId("plan-summary");
  expect(screen.queryByText(/無法取得可用空間/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "核准並開始" })).toBeTruthy();
});
it("[ORG-SPACE-004] 審閱後容量變動的 409 顯示修復動作，不能連點核准", async () => {
  const row = { root: "sorted", required_bytes: 7000, queued_bytes: 0, free_bytes: 2000, insufficient: true };
  api.approve.mockRejectedValue(new ApiError(409, { code: "PREFLIGHT_BLOCKED", blockers: [
    { code: "DISK_INSUFFICIENT_OUTPUT", details: row },
  ] }));
  show(["copy"]);
  await screen.findByTestId("plan-summary");
  fireEvent.click(screen.getByRole("button", { name: "核准並開始" }));
  await screen.findByRole("button", { name: /重新檢查空間/ });
  expect(screen.getByRole("region", { name: /輸出空間/ }).textContent).toContain("不足");
  expect(screen.getByRole("button", { name: "核准並開始" }).getAttribute("aria-disabled")).toBe("true");
  expect(api.approve).toHaveBeenCalledTimes(1);
});

function interrupted(error: string, retry = true) {
  const { actions } = draft(["copy", "move"]);
  return {
    status: "undoing",
    actions: [
      { ...actions[0], status: "undone" },
      { ...actions[1], status: "conflict", error, src_rel: "trip/rest.jpg", dst_rel: "by-year/rest.jpg" },
    ],
    undo_progress: { state: "blocked", restored: 1, total: 2, conflicts: 1, can_retry: retry, blocker: error },
  };
}
it("[OUT-UNDO-019] names the conflict and both paths without claiming completion or polling forever", async () => {
  show(["copy", "move"], interrupted("UNDO_SOURCE_OCCUPIED"));
  const report = await screen.findByRole("region", { name: /復原需要處理/ });
  expect(report.textContent).toMatch(/已復原 1.*2.*1.*待處理/);
  expect(report.textContent).toContain("photos/trip/rest.jpg");
  expect(report.textContent).toContain("sorted/by-year/rest.jpg");
  expect(report.textContent).toContain("原位置已有其他檔案");
  expect(report.textContent).not.toContain("trip/a.jpg");
  expect(screen.queryByTestId("undone-title")).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 670));
  expect(api.plan).toHaveBeenCalledTimes(1);
  expect(api.retryUndo).not.toHaveBeenCalled();
});
it.each(["UNDO_JOURNAL_MISSING", "UNDO_BACKUP_MISSING", "APPROVAL_REQUIRED"])(
  "[OUT-UNDO-019] no automatic retry, approval or fake completion for %s", async (reason) => {
    show(["copy", "move"], interrupted(reason, false));
    const report = await screen.findByRole("region", { name: /復原需要處理/ });
    expect(report.textContent).toMatch(/紀錄|備份|核准/);
    expect(report.textContent).not.toContain(reason);
    expect(screen.queryByRole("button", { name: /重試未完成|核准並開始/ })).toBeNull();
    expect(screen.getByRole("button", { name: /重新檢查狀態/ })).toBeTruthy();
  });
it("[OUT-UNDO-020] only one explicit retry after an unavailable drive returns", async () => {
  let finish!: (value: unknown) => void;
  api.retryUndo.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  show(["copy", "move"], interrupted("UNDO_SOURCE_UNAVAILABLE"));
  const retry = await screen.findByRole("button", { name: /重試未完成/ });
  expect(api.undo).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(retry.getAttribute("aria-disabled")).toBe("true"));
  fireEvent.click(retry);
  expect(api.retryUndo).toHaveBeenCalledExactlyOnceWith("p");
  api.plan.mockResolvedValue(draft(["copy", "move"], { status: "undone" }));
  finish(draft(["copy", "move"], { status: "undoing" }));
  expect(await screen.findByTestId("undone-title")).toBeTruthy();
  expect(api.undo).not.toHaveBeenCalled();
});
it("[OUT-UNDO-020] a concurrent retry rechecks status without submitting again", async () => {
  api.retryUndo.mockRejectedValue(new ApiError(409, { code: "UNDO_NOT_BLOCKED" }));
  show(["copy", "move"], interrupted("UNDO_TARGET_MODIFIED"));
  const retry = await screen.findByRole("button", { name: /重試未完成/ });
  api.plan.mockResolvedValue(draft(["copy", "move"], { status: "undone" }));
  fireEvent.click(retry);
  expect(await screen.findByTestId("undone-title")).toBeTruthy();
  expect(api.retryUndo).toHaveBeenCalledTimes(1);
});
it("[OUT-UNDO-021] an offline or outdated original worker cannot be bypassed", async () => {
  show(["copy", "move"], interrupted("PLAN_WORKER_UNAVAILABLE", false));
  const report = await screen.findByRole("region", { name: /復原需要處理/ });
  expect(report.textContent).toMatch(/更新.*重新連.*原先整理/);
  expect(report.textContent).not.toContain("PLAN_WORKER_UNAVAILABLE");
  expect(screen.queryByRole("button", { name: /重試未完成|核准並開始/ })).toBeNull();
  expect(api.retryUndo).not.toHaveBeenCalled();
});
