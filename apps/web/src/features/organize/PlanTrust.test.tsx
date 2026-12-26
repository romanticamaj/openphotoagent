// The trust story with pictures (UX audit 155): each destination shows a few of the photos headed there, the
// completion screen has one main action and lists the folders once, and a plan that is still loading keeps its frame.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { PlanPage } from "./PlanPage";

const api = vi.hoisted(() => ({
  plan: vi.fn(), approve: vi.fn(), discardPlan: vi.fn(), undo: vi.fn(), retryUndo: vi.fn(), cancelJob: vi.fn(), operations: vi.fn(),
}));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api }));
vi.mock("@tanstack/react-router", () => ({
  Link: (p: { to: string; children: React.ReactNode; className?: string; "data-primary"?: boolean }) =>
    <a href={p.to} className={p.className} data-primary={p["data-primary"]}>{p.children}</a>,
  useNavigate: () => vi.fn(),
}));

beforeEach(async () => {
  vi.resetAllMocks();
  api.operations.mockResolvedValue([]);
  await i18n.changeLanguage("zh-TW");
});
afterEach(() => {
  delete window.__OPA_PLATFORM__;
});

type Row = { dst: string; status?: string; asset?: string | null };
function plan(status: string, rows: Row[], overrides: Record<string, unknown> = {}) {
  const actions = rows.map((r, i) => ({
    id: String(i), asset_id: r.asset === undefined ? "x" + i : r.asset, action: "copy", src_alias: "photos", src_rel: `trip/${i}.jpg`,
    dst_alias: "sorted", dst_rel: r.dst, status: r.status ?? (status === "draft" ? "planned" : "done"), conflict: "none",
  }));
  return {
    id: "p", job_id: "j", status, summary: { copy: rows.length, folders: new Set(rows.map((r) => r.dst.slice(0, r.dst.lastIndexOf("/")))).size, total: rows.length },
    outcome: status === "draft" ? null : { done: actions.filter((a) => a.status === "done").length, renamed: 0, same_skipped: 0, skipped: 0, failed: 0 },
    actions,
    ...overrides,
  };
}
/** Twelve months of 2023 and eight of 2024: more than six folders, so the tree groups them by year. */
const months: Row[] = [
  ...Array.from({ length: 12 }, (_, i) => ({ dst: `2023/2023-${String(i + 1).padStart(2, "0")}/${i}.jpg` })),
  ...Array.from({ length: 8 }, (_, i) => ({ dst: `2024/2024-${String(i + 1).padStart(2, "0")}/${12 + i}.jpg` })),
];
function show(data: unknown) {
  api.plan.mockResolvedValue(data);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><PlanPage planId="p" /></QueryClientProvider>);
}
const css = () => readFileSync("src/features/organize/organize.css", "utf8");
const srcs = (box: Element) => [...box.querySelectorAll("img")].map((img) => img.getAttribute("src"));

it("[ORG-UI-083] 計畫的每一列目的地有最多 6 張要放進去的照片縮圖：走縮圖 API、延後載入、固定大小、不被朗讀；張數仍寫在文字裡", async () => {
  show(plan("draft", months));
  const tree = await screen.findByTestId("plan-tree");
  const [y2023, y2024] = within(tree).getAllByTestId("plan-group");
  const strip = within(y2023.querySelector("summary")!).getByTestId("plan-thumbs");
  expect(srcs(strip)).toEqual([0, 1, 2, 3, 4, 5].map((i) => `/api/v1/assets/x${i}/media?variant=t256`)); // never a file path
  expect(srcs(within(y2024.querySelector("summary")!).getByTestId("plan-thumbs"))[0]).toBe("/api/v1/assets/x12/media?variant=t256");
  for (const img of strip.querySelectorAll("img")) {
    expect(img.getAttribute("alt")).toBe("");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("width")).toBe(img.getAttribute("height"));
    expect(Number(img.getAttribute("width"))).toBeGreaterThan(0);
  }
  expect(strip.getAttribute("aria-hidden")).toBe("true");
  expect(y2023.querySelector("summary")!.textContent).toBe("sorted/2023 12 個資料夾 · 12 個檔案"); // the count is words
  // the box keeps its size while a thumbnail loads or is missing
  expect(css()).toMatch(/\.org-thumbs img\s*\{[^}]*width:\s*[\d.]+rem;[^}]*height:\s*[\d.]+rem/);
});

it("[ORG-UI-083] 資料夾少時每個資料夾各有自己的縮圖；沒有照片代號的動作（影片）不畫縮圖", async () => {
  const view = show(plan("draft", [{ dst: "藝術/a.jpg" }, { dst: "藝術/b.jpg" }, { dst: "風景/c.jpg" }]));
  const tree = await screen.findByTestId("plan-tree");
  const strips = within(tree).getAllByTestId("plan-thumbs");
  expect(strips.map((s) => srcs(s))).toEqual([
    ["/api/v1/assets/x0/media?variant=t256", "/api/v1/assets/x1/media?variant=t256"],
    ["/api/v1/assets/x2/media?variant=t256"],
  ]);
  view.unmount();
  show(plan("draft", [{ dst: "clips/a.jpg", asset: null }]));
  await screen.findByTestId("plan-tree");
  expect(screen.queryByTestId("plan-thumbs")).toBeNull();
});

it("[ORG-UI-084] 完成摘要的每個上層資料夾旁有已寫入照片的縮圖；只有一個資料夾時縮圖在摘要句下方；沒寫入的不算", async () => {
  const view = show(plan("applied", [{ dst: "藝術/2023/a.jpg" }, { dst: "藝術/2024/b.jpg" }, { dst: "風景/c.jpg" }, { dst: "風景/d.jpg", status: "skipped" }]));
  const rows = within(await screen.findByTestId("done-folders")).getAllByRole("listitem");
  expect(rows.map((li) => li.textContent)).toEqual(["sorted/藝術2 張", "sorted/風景1 張"]);
  expect(rows.map((li) => srcs(within(li).getByTestId("plan-thumbs")))).toEqual([
    ["/api/v1/assets/x0/media?variant=t256", "/api/v1/assets/x1/media?variant=t256"],
    ["/api/v1/assets/x2/media?variant=t256"],
  ]);
  view.unmount();
  show(plan("applied", [{ dst: "藝術/a.jpg" }, { dst: "藝術/b.jpg" }]));
  const box = await screen.findByTestId("outcome");
  expect(screen.queryByTestId("done-folders")).toBeNull();
  expect(srcs(within(box).getByTestId("plan-thumbs"))).toHaveLength(2);
});

it("[ORG-UI-085] 完成畫面（web）：主要動作只有「試試搜尋」，「復原」是次要；資料夾只在摘要列一次，逐檔清單收在「檔案明細」", async () => {
  show(plan("applied", months));
  const bar = await screen.findByTestId("plan-actions");
  const search = within(bar).getByRole("link", { name: "試試搜尋" });
  expect(search.dataset.primary).toBe("true");
  expect(within(bar).getByRole("button", { name: "復原" }).dataset.primary).toBe("false");
  expect(bar.querySelectorAll("[data-primary=true]")).toHaveLength(1);
  // the tree is still there, folded under one disclosure
  const files = screen.getByTestId("plan-files") as HTMLDetailsElement;
  expect(files.tagName).toBe("DETAILS");
  expect(files.open).toBe(false);
  expect(files.querySelector(":scope > summary")!.textContent).toContain("檔案明細");
  expect(within(files).getByTestId("plan-tree")).toBeTruthy();
  expect(screen.getAllByTestId("done-folders")).toHaveLength(1);
  // primary and secondary look different
  expect(css()).toMatch(/\.org-primary-link\s*\{[^}]*background:\s*var\(--accent\)/);
});

it("[ORG-UI-085] 完成畫面（桌面版）：主要動作是「在檔案總管開啟」並開到輸出資料夾，「試試搜尋」退為次要", async () => {
  const reveal = vi.fn().mockResolvedValue(undefined);
  window.__OPA_PLATFORM__ = { kind: "desktop", revealInFileManager: reveal } as unknown as Window["__OPA_PLATFORM__"];
  show(plan("applied", months));
  const bar = await screen.findByTestId("plan-actions");
  const open = within(bar).getByRole("button", { name: "在檔案總管開啟" });
  expect(open.dataset.primary).toBe("true");
  expect(within(bar).getByRole("link", { name: "試試搜尋" }).dataset.primary).toBe("false");
  expect(bar.querySelectorAll("[data-primary=true]")).toHaveLength(1);
  expect(bar.firstElementChild!.contains(open)).toBe(true); // the main action comes first
  open.click();
  expect(reveal).toHaveBeenCalledWith("sorted", "");
});

it("[ORG-UI-085] 草稿階段的資料夾清單維持展開在頁面上，不收進「檔案明細」", async () => {
  show(plan("draft", months));
  await screen.findByTestId("plan-tree");
  expect(screen.queryByTestId("plan-files")).toBeNull();
});

it("[ORG-UI-086] 計畫載入中與載入失敗都留在同一個頁框裡，有同一個 h1，內容到了標題不會跳", async () => {
  let done!: (v: unknown) => void;
  api.plan.mockReturnValue(new Promise((r) => { done = r; }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><PlanPage planId="p" /></QueryClientProvider>);
  const frame = () => view.container.querySelector(".page-shell") as HTMLElement;
  expect(frame()).not.toBeNull();
  expect(frame().dataset.page).toBe("narrow");
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("整理計畫");
  expect(within(frame()).getByRole("status").textContent).toBe("處理中…");
  const before = frame();
  done(plan("draft", months));
  await screen.findByTestId("plan-tree");
  expect(frame()).toBe(before); // the same frame, not a new one
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("整理計畫");
  view.unmount();

  api.plan.mockRejectedValue(new Error("offline"));
  const failed = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PlanPage planId="p" /></QueryClientProvider>);
  const alert = await screen.findByRole("alert");
  expect(failed.container.querySelector(".page-shell")!.contains(alert)).toBe(true);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("整理計畫");
  expect(within(alert).getByRole("button", { name: "重新檢查" })).toBeTruthy();
  await waitFor(() => expect(api.plan).toHaveBeenCalled());
});

it("[ORG-UI-103] 計畫頁寫出用了哪些門檻、從哪裡來；用預設值就不寫", async () => {
  show(plan("draft", months, { thresholds: { accept: 0.6, review: 0.55, from: "chosen" }, reviews_pending: 0 }));
  expect((await screen.findByTestId("plan-thresholds")).textContent).toBe("信心門檻：自動採用 0.60，待確認 0.55（這次調整的）");
  expect(screen.queryByTestId("plan-unanswered")).toBeNull();
});

it("[ORG-UI-103] 套用基準測試的門檻也寫出來；預設值不寫", async () => {
  const first = show(plan("draft", months, { thresholds: { accept: 0.95, review: 0.5, from: "settings" } }));
  expect((await screen.findByTestId("plan-thresholds")).textContent).toContain("（圖庫設定的）");
  first.unmount();
  show(plan("draft", months, { thresholds: { accept: 0.8, review: 0.5, from: "default" } }));
  await screen.findByTestId("plan-summary");
  expect(screen.queryByTestId("plan-thresholds")).toBeNull();
});

it("[ORG-UI-104] 還有沒回答的照片時，核准前說清楚它們會去哪裡，並可以去確認", async () => {
  show(plan("draft", months, { thresholds: { accept: 1, review: 0.55, from: "chosen" }, reviews_pending: 1200 }));
  const note = await screen.findByTestId("plan-unanswered");
  expect(note.textContent).toContain("還有 1,200 張待確認");
  expect(note.textContent).toContain("「其他」");
  expect(within(note).getByRole("link", { name: "開始確認" }).getAttribute("href")).toBe("/review");
});
