import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { ReviewPage } from "./ReviewPage";

const s = vi.hoisted(() => ({ act: vi.fn(), job: vi.fn(), nav: vi.fn(), items: [] as unknown[] }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => s.nav }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => "/" + id,
  api: {
    reviews: async () => ({ count: s.items.length, items: s.items }),
    preset: async () => ({ categories: [{ key: "pets", name: "寵物" }, { key: "art", name: "藝術" }] }),
    job: s.job, actReview: s.act,
  },
}));
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.clearAllMocks();
  s.items = [{ id: "r", asset_id: "a", job_id: "j", reason: "conflict", suggested: { category: "pets", candidates: ["pets", "art"], confidence: 0.61 } }];
  s.job.mockResolvedValue({ id: "j", status: "awaiting_approval", plan_id: "p1" });
});
async function open(jobId: string) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ReviewPage jobId={jobId} /></QueryClientProvider>);
  await screen.findByRole("button", { name: /藝術/ });
}
it("[REV-012] 回歸：按鈕上的 Enter 不得變成全域接受，未指定工作不可整批略過", async () => {
  await open("");
  const candidate = screen.getByRole("button", { name: /藝術/ });
  candidate.focus();
  expect(fireEvent.keyDown(candidate, { key: "Enter" })).toBe(true);
  expect(s.act).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /^略過剩下的/ })).toBeNull();
});
it("[REV-013] 回歸：儲存失敗時復原這張，重試成功後只可開啟後端重建的計畫", async () => {
  s.act.mockRejectedValueOnce(new Error("offline")).mockImplementationOnce(async () => {
    s.items = [];
    s.job.mockResolvedValue({ id: "j", status: "awaiting_approval", plan_id: "p2" });
  });
  await open("j");
  fireEvent.keyDown(window, { key: "2" });
  expect((await screen.findByRole("alert")).textContent).toContain("重試");
  expect(screen.getByTestId("review-photo").getAttribute("data-asset")).toBe("a");
  fireEvent.keyDown(window, { key: "2" });
  fireEvent.click(await screen.findByRole("button", { name: "回到整理" }));
  await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p2" } }));
  expect(s.act).toHaveBeenCalledWith("r", "correct", "art");
});

it("[REV-014] 回歸：按住 Enter 不會連續送出建議或觸發聚焦的按鈕", async () => {
  await open("j");
  fireEvent.keyDown(window, { key: "Enter", repeat: true });
  const accept = screen.getByRole("button", { name: /接受建議/ });
  expect(fireEvent.keyDown(accept, { key: "Enter", repeat: true })).toBe(false);
  expect(s.act).not.toHaveBeenCalled();
});

it("[REV-091] 回歸：鍵盤、點擊重複送出時只能有一個覆核請求在進行中，存妥後可繼續", async () => {
  let finish!: () => void;
  s.items.push({ id: "r2", asset_id: "b", job_id: "j", suggested: { category: "pets", candidates: ["art"] } });
  s.act.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  await open("j");
  fireEvent.keyDown(window, { key: "Enter" });
  fireEvent.keyDown(window, { key: "2" });
  await waitFor(() => expect(s.act).toHaveBeenCalled());
  expect(s.act).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: /藝術/ }));
  fireEvent.keyDown(window, { key: "s" });
  expect(s.act).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: /接受建議/ }).getAttribute("aria-disabled")).toBe("true");
  finish();
  await waitFor(() => expect(screen.getByRole("button", { name: /接受建議/ }).hasAttribute("aria-disabled")).toBe(false));
  fireEvent.keyDown(window, { key: "2" });
  await waitFor(() => expect(s.act).toHaveBeenLastCalledWith("r2", "correct", "art"));
});

it("[REV-092] 全域覆核顯示每張所屬的自訂名稱，同一個 c1 不可沿用上一個工作名稱", async () => {
  s.items = ["one", "two"].map((id) => ({
    id, job_id: id, asset_id: id, suggested: { category: "c1", candidates: ["c1"], confidence: 0.63 },
  }));
  s.job.mockImplementation(async (id) => ({
    id, params: { categories: [{ key: "c1", name: id === "one" ? "校慶" : "演奏會" }] },
  }));
  s.act.mockImplementation(async (id) => { s.items = s.items.filter((r) => (r as { id: string }).id !== id); });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ReviewPage jobId="" /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: /校慶/ }));
  expect(await screen.findByRole("button", { name: /演奏會/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /校慶/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^略過剩下的/ })).toBeNull();
  expect(s.job).not.toHaveBeenCalledWith("");
});

it("[REV-093] 回歸：下一張和剩餘張數只在可接收下一個快捷鍵時更新", async () => {
  let finish!: () => void;
  const entry = (id: string) => ({ id, asset_id: id, job_id: "j", suggested: { category: "pets", candidates: ["art"] } });
  s.items = [entry("A"), entry("B"), entry("C")];
  s.act.mockImplementationOnce(() => new Promise<void>((done) => {
    finish = () => { s.items = s.items.slice(1); done(); };
  })).mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
  await open("j");
  const counter = () => screen.getByTestId("review-remaining").textContent;
  const asset = () => screen.getByTestId("review-photo").getAttribute("data-asset");
  fireEvent.keyDown(window, { key: "Enter" });
  await waitFor(() => expect(screen.getByRole("button", { name: /接受建議/ }).getAttribute("aria-disabled")).toBe("true"));
  expect([asset(), counter()]).toEqual(["A", "剩 3 張"]);
  finish();
  await waitFor(() => expect(counter()).toBe("剩 2 張"));
  expect(asset()).toBe("B");
  fireEvent.keyDown(window, { key: "2" });
  await waitFor(() => expect(asset()).toBe("C"));
  fireEvent.keyDown(window, { key: "0" });
  await waitFor(() => expect(s.act.mock.calls).toEqual([
    ["A", "accept", undefined],
    ["B", "correct", "art"],
    ["C", "correct", "other"],
  ]));
});

it("[REV-111] 回歸：每答一張，側欄的張數就跟著重新讀取（原本晚最多 10 秒：頁面 16、徽章 20）", async () => {
  s.act.mockResolvedValue(undefined);
  const count = vi.fn(async () => s.items.length);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Badge = () => <b data-testid="badge">{useQuery({ queryKey: ["reviews", "count"], queryFn: count }).data}</b>;
  render(<QueryClientProvider client={qc}><Badge /><ReviewPage jobId="j" /></QueryClientProvider>);
  await screen.findByRole("button", { name: /藝術/ });
  await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("1"));
  s.items = [];
  fireEvent.keyDown(window, { key: "2" });
  await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("0"));
  expect(count).toHaveBeenCalledTimes(2);
});

it("[REV-112] 回歸：手機上的待確認按鈕不寫按鍵名稱（原本是「接受建議（Enter）」）；有鍵盤時按鍵另外標示，不念進按鈕名稱", async () => {
  await open("j");
  for (const [name, key] of [["接受建議", "Enter"], ["略過", "S"]]) {
    const button = screen.getByRole("button", { name }); // the whole name
    expect(button.querySelector("kbd.review-key[aria-hidden=true]")!.textContent).toBe(key);
  }
  expect(screen.getByRole("button", { name: /藝術/ }).querySelector("kbd.review-key")!.textContent).toBe("2");
  expect(screen.getByRole("button", { name: /其他/ }).querySelector("kbd.review-key")!.textContent).toBe("0");
  const css = readFileSync("src/features/review/review.css", "utf8");
  expect(css).toMatch(/@media \(pointer:coarse\) \{ \.review-page :is\(\.review-keys, \.review-key\) \{ display:none; \} \}/);
});
