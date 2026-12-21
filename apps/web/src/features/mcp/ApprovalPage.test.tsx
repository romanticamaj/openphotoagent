import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import i18n from "../../lib/i18n";
import { ApprovalPage } from "./ApprovalPage";

const api = vi.hoisted(() => ({ plan: vi.fn(), approval: vi.fn(), decideApproval: vi.fn() }));
const route = vi.hoisted(() => ({ approvalId: "a" }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useParams: () => route,
}));

beforeEach(async () => {
  vi.resetAllMocks();
  route.approvalId = "a";
  await i18n.changeLanguage("zh-TW");
});

function show(action = "copy", count = 1, options: Record<string, unknown> = {}) {
  api.approval.mockImplementation(async (id: string) => ({
    id, plan_id: id + "-plan", kind: "apply", client: "Demo", requested_at: "2026-01-02T01:00:00Z",
    status: "pending", counts: { [action]: count },
  }));
  api.plan.mockImplementation(async (id: string) => ({
    id, origin: "mcp", status: "draft", approval_blocker: "APPROVAL_REQUIRED",
    actions: Array.from({ length: count }, (_, i) => ({
      id: String(i), action, src_alias: "photos", src_rel: i + ".jpg", dst_alias: "sorted", dst_rel: "out/" + i + ".jpg",
    })),
    ...options,
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = () => <QueryClientProvider client={client}><ApprovalPage /></QueryClientProvider>;
  const view = render(page());
  return () => view.rerender(page());
}

const approve = () => screen.getByRole("button", { name: "核准並套用" });
const reject = () => screen.getByRole("button", { name: "拒絕" });

it("[ORG-046] 正式核准仍是原移動總數，已知唯讀來源提示只複製", async () => {
  show("move", 2, { read_only_moves: 1 });
  await screen.findByTestId("approval-actions");
  expect(screen.getByText(/1 張來自唯讀來源/).textContent).toContain("只會複製");
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByRole("checkbox", { name: /移動 2 張/ }));
  expect(approve().getAttribute("aria-disabled")).toBeNull();
});

it("[ORG-047] 明細未取得時可拒絕，不能核准", async () => {
  api.plan.mockImplementationOnce(() => new Promise(() => {}));
  show();
  await screen.findByTestId("approval-requester");
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(approve());
  expect(api.decideApproval).not.toHaveBeenCalled();
  expect(reject().getAttribute("aria-disabled")).toBeNull();
});

it("[ORG-047] 明細載入失敗可重試，且不能繞過原提案動作限制", async () => {
  api.plan.mockRejectedValueOnce(new ApiError(404, {}));
  show("hardlink");
  await screen.findByTestId("approval-requester");
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(await screen.findByRole("button", { name: /重試|再試|重新/ }));
  await screen.findByTestId("approval-actions");
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText(/目前不支援/)).toBeTruthy();
  fireEvent.click(approve());
  expect(api.decideApproval).not.toHaveBeenCalled();
});

it("[ORG-048] 200 筆以後仍能逐批核對，移至垃圾桶顯示真正目的地", async () => {
  show("trash", 201);
  const list = await screen.findByTestId("approval-actions");
  expect(list.querySelectorAll("tr").length).toBe(200);
  fireEvent.click(screen.getByRole("button", { name: /顯示更多檔案/ }));
  expect(list.textContent).toContain("photos/.opagent-trash/a-plan/200.jpg");
  expect(list.querySelectorAll("tr").length).toBe(201);
});

it("[ORG-049] 核准送出期間不再送拒絕，長按 Enter 不觸發重複決策", async () => {
  api.decideApproval.mockImplementation(() => new Promise(() => {}));
  show();
  await screen.findByTestId("approval-actions");
  expect(fireEvent.keyDown(approve(), { key: "Enter", repeat: true })).toBe(false);
  fireEvent.click(approve());
  await waitFor(() => expect(api.decideApproval).toHaveBeenCalledTimes(1));
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  expect(reject().getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(reject());
  expect(api.decideApproval).toHaveBeenCalledTimes(1);
});

it("[ORG-049] 切換申請不沿用上次的移動確認", async () => {
  const change = show("move");
  await screen.findByTestId("approval-actions");
  fireEvent.click(screen.getByRole("checkbox"));
  route.approvalId = "b";
  change();
  await screen.findByTestId("approval-actions");
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  expect(api.decideApproval).not.toHaveBeenCalled();
});

it("[ORG-049] 送出後發現授權失效，提供回 AI 整合連結", async () => {
  api.decideApproval.mockRejectedValue(new ApiError(409, { code: "TOKEN_REVOKED" }));
  show();
  await screen.findByTestId("approval-actions");
  fireEvent.click(approve());
  const note = await screen.findByRole("alert");
  expect(note.textContent).toContain("授權已失效");
  expect(screen.getByRole("link", { name: /AI 整合/ }).getAttribute("href")).toBe("/settings/integrations");
  expect(screen.queryByRole("button", { name: "核准並套用" })).toBeNull();
});

it("[ORG-SPACE-004] 正式核准空間不足仍可拒絕，並可重新檢查", async () => {
  const output_space = [{ root: "sorted", required_bytes: 12345, free_bytes: 4096, queued_bytes: 0, insufficient: true }];
  show("copy", 1, { output_space });
  await screen.findByTestId("approval-actions");
  expect(approve().getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByRole("region", { name: /輸出空間/ }).textContent).toContain("不足");
  expect(screen.getByRole("button", { name: /重新檢查空間/ })).toBeTruthy();
  expect(reject().getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(approve());
  expect(api.decideApproval).not.toHaveBeenCalled();
});
