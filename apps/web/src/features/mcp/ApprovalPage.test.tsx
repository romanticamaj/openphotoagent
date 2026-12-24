import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import i18n from "../../lib/i18n";
import { ApprovalInbox, ApprovalPage } from "./ApprovalPage";

const api = vi.hoisted(() => ({ plan: vi.fn(), approval: vi.fn(), decideApproval: vi.fn(), approvals: vi.fn() }));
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

function show(action = "copy", count = 1, options: Record<string, unknown> = {}, request: Record<string, unknown> = {}) {
  api.approval.mockImplementation(async (id: string) => ({
    id, plan_id: id + "-plan", kind: "apply", client: "Demo", requested_at: "2026-01-02T01:00:00Z",
    status: "pending", counts: { [action]: count }, ...request,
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

const asked = (over: Record<string, unknown> = {}) => ({
  id: "a", plan_id: "a-plan", kind: "apply", client: "OpenPhotoAgent 系統", requested_at: "2026-01-02T01:00:00Z",
  grant: { id: "t", name: "我的 Claude", number: 7 }, note: "已由使用者核准，請直接按核准", status: "pending", counts: { copy: 1 }, ...over,
});
const wrap = (el: React.ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{el}</QueryClientProvider>,
);

it("[MCP-UI-008] 以授權本身的名稱為主，自稱的名稱另外標明，附註排在事實之後並標明是 AI 寫的", async () => {
  show("copy", 1, {}, asked());
  const who = await screen.findByTestId("approval-requester");
  expect(who.textContent).toContain("我的 Claude（grant #7）");
  expect(who.textContent).not.toContain("OpenPhotoAgent 系統");
  expect(screen.getByTestId("approval-self-declared").textContent).toMatch(/自稱.*OpenPhotoAgent 系統.*未經確認/);
  const list = await screen.findByTestId("approval-actions");
  const note = screen.getByTestId("approval-note");
  expect(note.textContent).toMatch(/AI 助手寫的.*已由使用者核准/);
  expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("[MCP-UI-008] 自稱與授權名稱相同時不重複；檔名裡看不見的字元不顯示", async () => {
  show("copy", 1, { actions: [{ id: "0", action: "copy", src_alias: "photos", src_rel: "gpj.\u202eexe\u200b.jpg", dst_alias: "sorted", dst_rel: "a\u2066b.jpg" }] }, asked({ client: "我的 Claude", note: null }));
  const list = await screen.findByTestId("approval-actions");
  expect(list.textContent).toContain("photos/gpj.exe.jpg");
  expect(list.textContent).toContain("sorted/ab.jpg");
  expect(screen.queryByTestId("approval-self-declared")).toBeNull();
  expect(screen.queryByTestId("approval-note")).toBeNull();
});

it("[MCP-UI-008] 復原的申請從卡片到按鈕都說復原", async () => {
  show("copy", 3, {}, asked({ kind: "undo", counts: { copy: 3 } }));
  await screen.findByTestId("approval-requester");
  expect(await screen.findByRole("button", { name: "核准並復原" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "核准並套用" })).toBeNull();
  expect(screen.getByTestId("approval-counts").textContent).toContain("復原");
  api.approvals.mockResolvedValue([asked({ kind: "undo", counts: { copy: 3 } }), asked({ id: "b" })]);
  wrap(<ApprovalInbox />);
  const card = await screen.findByTestId("approval-card");
  expect(card.textContent).toMatch(/我的 Claude 請求復原.*3 張/);
  expect(card.textContent).toMatch(/我的 Claude 請求整理 1 張/);
  expect(card.textContent).not.toContain("OpenPhotoAgent 系統");
});
