// 環境檢查 (UX audit 155): when every check passes the page says so in one card instead of leaving 80 % blank;
// when something needs attention, that comes first.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ roots: vi.fn(), doctor: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api: { roots: s.roots, doctor: s.doctor } }));
vi.mock("../../components/ProblemCard", () => ({ ProblemCard: ({ problem }: { problem: { code: string } }) => <div data-testid="problem">{problem.code}</div> }));

import { DoctorPage } from "./DoctorPage";

const ok = (n: number) => Array.from({ length: n }, (_, i) => ({ check_id: `check.${i}`, status: "ok", code: null, params: {}, fixes: [] }));
beforeEach(async () => {
  vi.clearAllMocks();
  s.roots.mockResolvedValue([{ alias: "photos", mode: "ro", worker_id: "w" }]);
  await i18n.changeLanguage("zh-TW");
});
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DoctorPage /></QueryClientProvider>);

it("[EMPTY-010] 每一項檢查都通過：一張「一切正常」的摘要卡寫出通過幾項，逐項清單收在卡片下方", async () => {
  s.doctor.mockResolvedValue({ results: ok(18) });
  show();
  const card = await screen.findByTestId("doctor-all-good");
  const box = within(card).getByTestId("empty-state");
  expect(within(box).getByRole("heading", { level: 2 }).textContent).toBe("一切正常");
  expect(box.textContent).toContain("18 項檢查都通過");
  expect(screen.getByTestId("doctor-summary").textContent).toBe("18 正常 · 0 注意 · 0 需處理");
  const list = within(card).getByText(/正常 \(18\)/).closest("details")!;
  expect(list.open).toBe(false);
  expect(list.querySelectorAll("li")).toHaveLength(18);
});

it("[EMPTY-010] 有需要處理或注意的項目時不說一切正常：問題排在最前面，正常的收在最後", async () => {
  s.doctor.mockResolvedValue({ results: [...ok(3), { check_id: "gpu.driver", status: "fail", code: "GPU_DRIVER_OLD", params: {}, fixes: [] }, { check_id: "disk", status: "warn", code: "DISK_LOW", params: {}, fixes: [] }] });
  const view = show();
  await screen.findAllByTestId("problem");
  expect(screen.queryByTestId("doctor-all-good")).toBeNull();
  expect(screen.queryByTestId("empty-state")).toBeNull();
  const order = [...view.container.querySelectorAll("h2, details > summary")].map((x) => x.textContent!.trim());
  expect(order).toEqual(["● 需處理", "⚠ 注意", "✓ 正常 (3)"]);
});

it("[EMPTY-010] 還沒有檢查結果時（載入中、沒有 Worker）不宣稱一切正常", async () => {
  s.roots.mockResolvedValue([]);
  show();
  await screen.findByTestId("doctor-summary");
  expect(screen.queryByTestId("doctor-all-good")).toBeNull();
});
