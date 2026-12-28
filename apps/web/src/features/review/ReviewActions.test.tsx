import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import i18n from "../../lib/i18n";
import { ReviewPage } from "./ReviewPage";

const s = vi.hoisted(() => ({ act: vi.fn(), job: vi.fn(), nav: vi.fn(), preset: vi.fn(), items: [] as unknown[] }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => s.nav }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => "/" + id,
  api: {
    reviews: async () => ({ count: s.items.length, items: s.items }),
    preset: s.preset,
    job: s.job, actReview: s.act,
  },
}));
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.clearAllMocks();
  s.act.mockReset();
  s.preset.mockResolvedValue({ categories: [{ key: "pets", name: "寵物" }, { key: "art", name: "藝術" }] });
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

it("[REV-114] 回歸：建議裡沒有正確的類別時，可以改放到這次整理的其他類別（原本只能選前幾名或「其他」）", async () => {
  s.preset.mockResolvedValue({ categories: [
    { key: "pets", name: "寵物" }, { key: "art", name: "藝術" }, { key: "food", name: "美食" }, { key: "other", name: "其他" },
  ] });
  s.items.push({ id: "r2", asset_id: "b", job_id: "j", suggested: { category: "pets", candidates: ["art"] } });
  s.act.mockImplementation(async () => { s.items = s.items.slice(1); });
  await open("j");
  expect(screen.queryByRole("button", { name: "美食" })).toBeNull();
  const more = screen.getByRole("button", { name: "放到別的類別" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(more);
  const group = screen.getByRole("group", { name: "別的類別" });
  expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["美食"]); // no suggestion twice, no 「其他」 twice
  fireEvent.click(within(group).getByRole("button", { name: "美食" }));
  await waitFor(() => expect(s.act).toHaveBeenCalledWith("r", "correct", "food"));
  await waitFor(() => expect(screen.getByTestId("review-photo").getAttribute("data-asset")).toBe("b"));
  expect(screen.queryByRole("group", { name: "別的類別" })).toBeNull(); // closed again for the next photo
});

it("[REV-114] 自訂類別的整理只列自己的類別；匯入的整理方式用它自己的名稱", async () => {
  s.job.mockResolvedValue({ id: "j", params: { preset: "custom", categories: [{ key: "pets", name: "毛小孩" }, { key: "art", name: "藝術" }, { key: "c9", name: "校慶" }] } });
  await open("j");
  fireEvent.click(screen.getByRole("button", { name: "放到別的類別" }));
  expect(within(screen.getByRole("group", { name: "別的類別" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["校慶"]);
  cleanup();
  s.job.mockResolvedValue({ id: "j", params: { preset: "my-preset" } });
  await open("j");
  expect(s.preset).toHaveBeenLastCalledWith("my-preset", "zh-TW");
});

it("[REV-115] 回歸：按錯了可以復原上一張，一張一張往回；略過時說會放到「其他」", async () => {
  const entry = (id: string) => ({ id, asset_id: id, job_id: "j", suggested: { category: "pets", candidates: ["art"] } });
  const all = [entry("A"), entry("B")];
  const waiting = new Set(["A", "B"]);
  s.items = [...all];
  s.act.mockImplementation(async (id: string, action: string) => {
    if (action === "undo") waiting.add(id); else waiting.delete(id);
    s.items = all.filter((r) => waiting.has(r.id));
  });
  await open("j");
  const asset = () => screen.queryByTestId("review-photo")?.getAttribute("data-asset");
  expect(screen.queryByRole("button", { name: "復原上一張" })).toBeNull();
  fireEvent.keyDown(window, { key: "2" });
  await waitFor(() => expect(asset()).toBe("B"));
  expect(screen.getByTestId("review-last").textContent).toContain("上一張已分到「藝術」");
  await waitFor(() => expect(screen.getByRole("button", { name: "略過" }).hasAttribute("aria-disabled")).toBe(false));
  fireEvent.keyDown(window, { key: "s" });
  expect(await screen.findByText("沒有待確認的照片")).toBeTruthy(); // also after the last one
  expect(screen.getByTestId("review-last").textContent).toContain("上一張已略過，會放到「其他」");
  fireEvent.click(screen.getByRole("button", { name: "復原上一張" }));
  await waitFor(() => expect(asset()).toBe("B"));
  expect(s.act).toHaveBeenLastCalledWith("B", "undo");
  await waitFor(() => expect(screen.getByRole("button", { name: "略過" }).hasAttribute("aria-disabled")).toBe(false));
  fireEvent.keyDown(window, { key: "u" });
  await waitFor(() => expect(asset()).toBe("A"));
  await waitFor(() => expect(screen.queryByTestId("review-last")).toBeNull());
});

it("[REV-115] 檔案已經複製後不能在這裡復原，說明要從哪裡復原", async () => {
  s.items.push({ id: "r2", asset_id: "b", job_id: "j", suggested: { category: "pets", candidates: ["art"] } });
  s.act.mockImplementationOnce(async () => { s.items = s.items.slice(1); })
    .mockRejectedValueOnce(new ApiError(409, { detail: { code: "REVIEW_ALREADY_APPLIED" } }));
  await open("j");
  fireEvent.keyDown(window, { key: "2" });
  await waitFor(() => expect(screen.getByTestId("review-photo").getAttribute("data-asset")).toBe("b"));
  fireEvent.click(await screen.findByRole("button", { name: "復原上一張" }));
  expect((await screen.findByRole("alert")).textContent).toContain("檔案已經複製好了");
  fireEvent.click(screen.getByRole("button", { name: "帶我去看" })); // that plan, where its own undo is
  await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p1" } }));
  expect(screen.queryByRole("button", { name: "復原上一張" })).toBeNull();
  expect(screen.getByTestId("review-photo").getAttribute("data-asset")).toBe("b");
});

it("[REV-118] 回歸：展開別的類別不會推走「接受建議」；Esc 收起；按下的按鈕消失後，焦點留在選項旁", async () => {
  s.preset.mockResolvedValue({ categories: [{ key: "pets", name: "寵物" }, { key: "art", name: "藝術" }, { key: "food", name: "美食" }] });
  s.items.push({ id: "r2", asset_id: "b", job_id: "j", suggested: { category: "pets", candidates: ["art"] } });
  s.act.mockImplementation(async () => { s.items = s.items.slice(1); });
  await open("j");
  const more = screen.getByRole("button", { name: "放到別的類別" });
  const accept = screen.getByRole("button", { name: "接受建議" });
  expect(accept.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // the list opens under it
  fireEvent.click(more);
  const food = screen.getByRole("button", { name: "美食" });
  food.focus();
  fireEvent.keyDown(food, { key: "Escape" });
  expect(screen.queryByRole("button", { name: "美食" })).toBeNull();
  expect(document.activeElement).toBe(more);
  fireEvent.click(more);
  screen.getByRole("button", { name: "美食" }).focus();
  fireEvent.click(screen.getByRole("button", { name: "美食" }));
  await waitFor(() => expect(screen.getByTestId("review-photo").getAttribute("data-asset")).toBe("b"));
  expect(document.activeElement).toBe(screen.getByTestId("review-reason")); // not the page: Tab goes on to the choices
});
