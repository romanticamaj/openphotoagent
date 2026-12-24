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
  // Changed in UX round 156-7 (the reviewer rejected the closed list): with nothing to fix, what passed is the
  // page's content, so it is open under the card. It was `false`.
  expect(list.open).toBe(true);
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

it("[DOC-025] 一切正常時摘要卡是主角：用白話寫出檢查了哪些方面與檢查時間，「重新檢查」在卡片裡（整頁只有一個），逐項清單收在下面（UX 稽核 155 第 4 輪）", async () => {
  const ids = ["gpu.driver", "gpu.vram", "runtime.llamacpp", "disk.db", "fs.roots", "db.health", "worker.link"];
  s.doctor.mockResolvedValue({ results: ids.map((check_id) => ({ check_id, status: "ok", code: null, params: {}, fixes: [] })) });
  const view = show();
  const card = await screen.findByTestId("doctor-all-good");
  // right under the page's title: nothing between them
  expect(view.container.querySelector("h1")!.parentElement!.nextElementSibling).toBe(card);
  expect(within(card).getByTestId("doctor-checked").textContent).toBe("檢查了顯示卡與驅動程式、模型的執行環境、磁碟空間與資料夾、資料庫與搜尋索引、本機引擎。");
  expect(within(card).getByTestId("doctor-checked-at").textContent).toMatch(/^\S*\d{1,2}:\d{2}\S* 檢查$/);
  expect(within(card).getByTestId("doctor-summary").textContent).toBe("7 正常 · 0 注意 · 0 需處理");
  const again = screen.getAllByRole("button", { name: "重新檢查" });
  expect(again).toHaveLength(1);
  expect(card.contains(again[0])).toBe(true);
  const details = card.querySelector("details")!;
  // Changed in UX round 156-7, as in EMPTY-010 above: open by default when every check passed. It was `false`.
  expect(details.open).toBe(true);
  expect(again[0].compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  again[0].click();
  await vi.waitFor(() => expect(s.doctor).toHaveBeenCalledTimes(2));
});

it("[DOC-027] 通過的檢查清單：一切正常時預設展開並可以收起；有問題時預設收合，問題才是主角（UX 稽核 156-7）", async () => {
  s.doctor.mockResolvedValue({ results: ok(4) });
  const good = show();
  const open = (await screen.findByTestId("doctor-all-good")).querySelector("details")!;
  expect(open.open).toBe(true);
  expect(open.querySelectorAll("li")).toHaveLength(4);
  good.unmount();
  s.doctor.mockResolvedValue({ results: [...ok(2), { check_id: "disk", status: "warn", code: "DISK_LOW", params: {}, fixes: [] }] });
  const view = show();
  await screen.findByTestId("problem");
  expect(view.container.querySelector("details")!.open).toBe(false);
});

it("[DOC-025] 有問題時「重新檢查」仍在標題旁，沒有摘要卡", async () => {
  s.doctor.mockResolvedValue({ results: [...ok(2), { check_id: "disk", status: "warn", code: "DISK_LOW", params: {}, fixes: [] }] });
  const view = show();
  await screen.findByTestId("problem");
  const again = screen.getAllByRole("button", { name: "重新檢查" });
  expect(again).toHaveLength(1);
  expect(view.container.querySelector("h1")!.parentElement!.contains(again[0])).toBe(true);
});

it("[DOC-026] 通過的檢查展開後排成兩欄，每一項是名稱加一句結果「正常」，不是只有一串名稱（UX 稽核 156）", async () => {
  s.doctor.mockResolvedValue({ results: ok(18) });
  show();
  const card = await screen.findByTestId("doctor-all-good");
  const list = card.querySelector("details ul")!;
  expect(list.className).toContain("doctor-passed");
  const rows = [...list.querySelectorAll("li")];
  expect(rows).toHaveLength(18);
  for (const row of rows) {
    expect(row.querySelector(".doctor-check-name")!.textContent).toMatch(/^check\.\d+$/);
    expect(row.querySelector(".doctor-check-result")!.textContent).toBe("正常");
  }
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(`${process.cwd()}/src/features/system/doctor.css`, "utf-8");
  expect(css).toMatch(/\.doctor-passed\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  expect(css).toMatch(/@media \(max-width: 560px\)\s*\{\s*\.doctor-passed\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
});
