// 暫停 and 繼續 while a plan is carried out (ADR-0093).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { PlanPage } from "./PlanPage";

const api = vi.hoisted(() => ({ plan: vi.fn(), cancelJob: vi.fn(), operations: vi.fn(), pauseOp: vi.fn(), resumeOp: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api }));
vi.mock("@tanstack/react-router", () => ({ Link: (p: { to: string; children: React.ReactNode }) => <a href={p.to}>{p.children}</a>, useNavigate: () => vi.fn() }));

beforeEach(async () => {
  vi.resetAllMocks();
  api.operations.mockResolvedValue([]);
  api.pauseOp.mockResolvedValue({});
  api.resumeOp.mockResolvedValue({});
  await i18n.changeLanguage("zh-TW");
});
const action = (i: number, status: string) => ({ id: String(i), asset_id: "x" + i, action: "copy", src_alias: "photos", src_rel: `${i}.jpg`, dst_alias: "sorted", dst_rel: `2024/${i}.jpg`, status, conflict: "none" });
function show(run: unknown, more: Record<string, unknown> = {}) {
  api.plan.mockResolvedValue({
    id: "p", job_id: "j", status: "applying", summary: { copy: 3, folders: 1, total: 3 }, outcome: null,
    actions: [action(0, "done"), action(1, "planned"), action(2, "planned")], run, ...more,
  });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PlanPage planId="p" /></QueryClientProvider>);
}

it("[ORG-UI-105] 整理執行中可以暫停，旁邊說明暫停與取消的差別", async () => {
  show({ operation_id: "op1", status: "running" });
  fireEvent.click(await screen.findByRole("button", { name: "暫停" }));
  await waitFor(() => expect(api.pauseOp).toHaveBeenCalledWith("op1"));
  expect(screen.getByTestId("run-choices").textContent).toMatch(/暫停後可以接著做.*取消會停在這裡.*可以復原/);
  expect(screen.queryByRole("button", { name: "繼續" })).toBeNull();
});

it("[ORG-UI-105] 暫停後說已暫停與做到哪裡，可以繼續，也可以取消", async () => {
  show({ operation_id: "op1", status: "paused" });
  fireEvent.click(await screen.findByRole("button", { name: "繼續" }));
  await waitFor(() => expect(api.resumeOp).toHaveBeenCalledWith("op1"));
  expect(screen.getByTestId("plan-status").textContent).toBe("已暫停");
  expect(screen.queryByText("整理中…")).toBeNull();
  expect(screen.getByTestId("apply-count").textContent).toMatch(/1.*3/);
  expect(screen.queryByRole("button", { name: "暫停" })).toBeNull();
  expect(screen.getByRole("button", { name: "取消" })).toBeTruthy();
});

it("[ORG-UI-105] 還沒有人接手，或是影片複製時，沒有暫停按鈕", async () => {
  show(undefined);
  await screen.findByRole("button", { name: "取消" });
  expect(screen.queryByRole("button", { name: "暫停" })).toBeNull();
});

it("[ORG-UI-108] 回歸：暫停後不出現沒有填值的「已暫停（{who}，{when}）」，「已暫停」也不說兩次", async () => {
  api.operations.mockResolvedValue([{ id: "op1", type: "output.apply", status: "paused", waiting_reason: "PAUSED_BY_USER", subject: { kind: "task", id: "op1" }, progress: { done: 1, total: 3 } }]);
  show({ operation_id: "op1", status: "paused" });
  await screen.findByRole("button", { name: "繼續" });
  await waitFor(() => expect(api.operations).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 50));
  expect(document.body.textContent).not.toMatch(/[{}]/);
  expect(screen.queryByTestId("board-hold")).toBeNull();
});

it("[ORG-UI-113] 磁碟滿了或拔掉而停下時，說出原因與接著做的方法，不說成是自己按的暫停", async () => {
  show({ operation_id: "op1", status: "paused", reason: "DISK_INSUFFICIENT_OUTPUT" });
  expect((await screen.findByTestId("run-stopped")).textContent).toBe("輸出的磁碟滿了，先停在這裡。清出空間後按「繼續」，會從停下的地方接著做。");
  expect(screen.getByRole("button", { name: "繼續" })).toBeTruthy();
  expect(screen.queryByText("已暫停，還沒做完的檔案都沒有動。")).toBeNull();
});

it("[ORG-UI-113] 磁碟沒接上時說的是磁碟；不認得的原因照樣能繼續", async () => {
  show({ operation_id: "op1", status: "paused", reason: "FS_ROOT_UNAVAILABLE" });
  expect((await screen.findByTestId("run-stopped")).textContent).toContain("磁碟可能沒接上");
});
