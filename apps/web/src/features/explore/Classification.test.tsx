import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { OrganizeWizard } from "../organize/OrganizeWizard";
import { ExplorePage } from "../library/ExplorePage";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({
  pick: vi.fn(), search: vi.fn(), selection: vi.fn(), labels: vi.fn(), plan: vi.fn(), nav: vi.fn(), preview: vi.fn(), create: vi.fn(),
}));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => "/" + id,
  api: {
    preflightFull: async () => ({ ready: true, blockers: [] }),
    createPreview: s.preview, createJob: s.create,
    preview: async () => ({ status: "ready", items: [], estimate: { distribution: {}, time: { p50_s: 2 } } }),
    job: async () => ({ id: "j", status: "awaiting_approval", plan_id: "p" }),
    buckets: async () => ({ buckets: [{ count: 9 }] }),
    preset: async () => ({ categories: [{ key: "food", name: "美食" }, { key: "pets", name: "寵物" }] }),
    roots: async () => [{ alias: "sorted", mode: "rw" }],
    search: s.search, createSelection: s.selection, selectionLabels: s.labels, selectionOrganize: s.plan,
  },
}));
vi.mock("@tanstack/react-router", () => ({ Link: () => null, useNavigate: () => s.nav }));
vi.mock("../../components/LibraryFolders", () => ({
  LibraryFolders: ({ onAct }: { onAct: (x: unknown) => void }) =>
    <button onClick={() => onAct({ id: "s1", root_alias: "photos", sub_path: "trip", tree_photos: 42, photos: 11 })}>trip</button>,
}));
vi.mock("../../components/FolderPicker", () => ({ FolderPicker: () => null }));
vi.mock("../../lib/events", () => ({ useServerEvents: () => undefined }));
vi.mock("../memories/Events", () => ({ Events: () => null }));
vi.mock("../memories/Themes", () => ({ Themes: () => null }));
vi.mock("../memories/HiddenMemories", () => ({ HiddenMemories: () => null }));
const tags = Object.fromEntries([...Array.from({ length: 16 }, (_, i) => ["t-" + i, 4]), ["甜點", 2]]);
const response = {
  facets: { category: { food: 7, pets: 2 }, tags },
  items: [
    { asset_id: "a", category: "food", caption: "蛋糕", tags: ["甜點"] },
    { asset_id: "b", category: "food", caption: "冰淇淋", tags: ["甜點"] },
  ],
  total: 2, next_cursor: null,
};
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.clearAllMocks();
  s.search.mockResolvedValue(response);
  s.labels.mockResolvedValue({ updated: 1 });
  s.selection.mockResolvedValue({ id: "chosen", count: 1 });
  s.preview.mockResolvedValue({ id: "p" });
  s.create.mockResolvedValue({ id: "j" });
  s.plan.mockResolvedValue({ plan_id: "p" });
});
async function open() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ExplorePage initial={{ kind: "category", value: "food" }} onPick={s.pick} />
  </QueryClientProvider>);
  await screen.findByText("蛋糕");
}
const pick = async () => fireEvent.click(await screen.findByRole("checkbox", { name: /蛋糕/ }));
it("[EXPLORE-001] 回歸：縮圖與統計均不折疊重複，搜尋第 17 個標籤並交集目前類別", async () => {
  await open();
  expect(s.search.mock.calls.find(([b]) => b.filters?.category)?.[0].collapse_duplicates).toBe(false);
  fireEvent.change(screen.getByRole("searchbox", { name: "搜尋標籤" }), { target: { value: "甜點" } });
  fireEvent.click(screen.getByRole("button", { name: /甜點/, pressed: false }));
  expect(s.pick).toHaveBeenCalledWith({ kind: "category", value: "food", tag: "甜點" });
  await waitFor(() => expect(s.search).toHaveBeenCalledWith(expect.objectContaining({ filters: { category: "food", tags_all: ["甜點"] } })));
  expect((await screen.findByRole("heading", { name: /美食.*甜點/ })).textContent).toContain("2 張");
});
it("[EXPLORE-002] 只修正勾選照片，成功更新後重新取得分類與張數", async () => {
  await open();
  await pick();
  const before = s.search.mock.calls.length;
  fireEvent.change(screen.getByRole("combobox", { name: "類別" }), { target: { value: "pets" } });
  fireEvent.click(screen.getByRole("button", { name: "套用類別" }));
  await waitFor(() => expect(s.labels).toHaveBeenCalledWith("chosen", { category: "pets" }));
  expect(s.selection).toHaveBeenCalledWith({ asset_ids: ["a"] });
  expect(await screen.findByText("已更新 1 張")).toBeTruthy();
  expect(s.search.mock.calls.length).toBeGreaterThan(before);
  expect(screen.queryByRole("button", { name: "套用類別" })).toBeNull();
});
it("[EXPLORE-003] 批次加標籤失敗保留選取與輸入，改條件清空不可見選取", async () => {
  await open();
  await pick();
  s.labels.mockRejectedValueOnce(new Error("offline"));
  fireEvent.change(screen.getByRole("textbox", { name: "標籤" }), { target: { value: " 作品 " } });
  fireEvent.click(screen.getByRole("button", { name: "加上標籤" }));
  expect((await screen.findByRole("alert")).textContent).toContain("重試");
  expect(s.labels).toHaveBeenCalledWith("chosen", { tags: ["作品"] });
  expect((screen.getByRole("checkbox", { name: /蛋糕/ }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /寵物/, pressed: false }));
  expect(screen.queryByRole("button", { name: "複製到資料夾…" })).toBeNull();
});
it("[EXPLORE-004] 分類中只把勾選的照片送入複製草稿，再交人核准", async () => {
  await open();
  await pick();
  fireEvent.click(screen.getByRole("button", { name: "複製到資料夾…" }));
  await screen.findByRole("option", { name: "sorted" });
  fireEvent.change(screen.getByRole("textbox", { name: "子資料夾" }), { target: { value: "甜點" } });
  fireEvent.click(screen.getByRole("button", { name: "建立計畫" }));
  await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p" } }));
  expect(s.plan).toHaveBeenCalledWith("chosen", { root_alias: "sorted", sub_path: "甜點" });
  expect(s.selection).toHaveBeenCalledWith({ asset_ids: ["a"] });
  expect(s.labels).not.toHaveBeenCalled();
});

it("[EXPLORE-005] 檢查分類時每張圖保留說明，直接顯示類別與日期，缺日期不猜測", async () => {
  s.search.mockResolvedValue({ ...response, items: [{ ...response.items[0], taken_at: "2024-03-18T00:00:00Z" }, response.items[1]] });
  await open();
  const photo = screen.getByText("蛋糕").closest("button")!;
  await waitFor(() => expect(photo.textContent).toContain("美食"));
  expect(photo.querySelector("time")?.dateTime).toEqual("2024-03-18T00:00:00Z");
  expect(screen.getByText("冰淇淋").closest("button")?.querySelector("time")).toBeNull();
});

function startExamples() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}>
    <ExplorePage initial={{ kind: "tag", value: "甜點" }} />
  </QueryClientProvider>);
  return () => view.rerender(<QueryClientProvider client={client}><OrganizeWizard /></QueryClientProvider>);
}
const useExamples = () => screen.getByRole("button", { name: "用作分類範例" });

it("[EXPLORE-006] 加標籤後保留範例，在來源前後區分範例與整個資料夾，預覽及草稿共用編輯後名稱", async () => {
  const go = startExamples();
  await pick();
  fireEvent.change(screen.getByRole("textbox", { name: "標籤" }), { target: { value: "生日會" } });
  fireEvent.click(screen.getByRole("button", { name: "加上標籤" }));
  await screen.findByText("已更新 1 張");
  await waitFor(() => expect(useExamples().getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(useExamples());
  expect(s.nav).toHaveBeenCalledWith({ to: "/organize" });
  go();
  expect(screen.getByText(/1 張.*範例.*選擇/)).toBeTruthy();
  expect(s.preview).not.toHaveBeenCalled();
  expect(s.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("trip"));
  expect(screen.getByText(/1 張.*範例.*42 張/)).toBeTruthy();
  expect((screen.getByTestId("example") as HTMLImageElement).getAttribute("src")).toBe("/a");
  const name = screen.getByRole("textbox", { name: "類別名稱" }) as HTMLInputElement;
  expect(name.value).toBe("生日會");
  fireEvent.change(name, { target: { value: "兒童生日" } });
  const cats = [{ key: "c1", name: "兒童生日", description: "", examples: ["a"] }];
  const pv = screen.getByRole("button", { name: "預覽" });
  await waitFor(() => expect(pv.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(pv);
  await waitFor(() => expect(s.preview).toHaveBeenCalledWith("s1", "custom", cats));
  const plan = screen.getByRole("button", { name: "建立整理計畫" });
  await waitFor(() => expect(plan.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(plan);
  await waitFor(() => expect(s.create).toHaveBeenCalledWith("s1", "custom", { root_alias: "sorted", sub_path: "" }, { categories: cats }));
});

it("[EXPLORE-007] 已選標籤可當名稱，清除範例後不自動選擇方法", async () => {
  const go = startExamples();
  await pick();
  fireEvent.click(useExamples());
  go();
  expect(screen.getByText("甜點")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "清除範例" }));
  fireEvent.click(screen.getByText("trip"));
  expect(screen.queryByTestId("example")).toBeNull();
  expect(screen.queryByRole("radio", { checked: true })).toBeNull();
  expect(s.preview).not.toHaveBeenCalled();
});

it("[EXPLORE-008] 選超過十張時提醒先挑少量，絕不偷偷截取前十張", async () => {
  s.search.mockResolvedValue({ ...response, items: Array.from({ length: 11 }, (_, i) => ({ ...response.items[0], asset_id: String(i) })) });
  startExamples();
  fireEvent.click(await screen.findByRole("button", { name: /選取.*11/ }));
  expect(useExamples().getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(useExamples());
  expect(s.nav).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "複製到資料夾…" })).toBeTruthy();
});

it("[EXPLORE-010] 分類後可帶目前勾選給本機助手，沒有隱含全選或直接建立計畫", async () => {
  const { takePendingAsk } = await import("../../lib/askBus");
  await open();
  expect(screen.queryByRole("button", { name: "問 AI 整理" })).toBeNull();
  await pick();
  fireEvent.change(screen.getByRole("textbox", { name: /標籤/ }), { target: { value: "親友聚餐" } });
  fireEvent.click(screen.getByRole("button", { name: "加上標籤" }));
  await waitFor(() => expect(s.labels).toHaveBeenCalled());
  fireEvent.click(await screen.findByRole("button", { name: "問 AI 整理" }));
  expect(takePendingAsk()).toEqual({ photoIds: ["a"] });
  expect(s.plan).not.toHaveBeenCalled();
  expect(s.nav).not.toHaveBeenCalled();
});

it("[EXPLORE-011] 一般複製對話框確認所選張數和即時輸出，不會套用分類範例的整個來源", async () => {
  await open();
  await pick();
  fireEvent.click(screen.getByRole("button", { name: "複製到資料夾…" }));
  await screen.findByRole("option", { name: "sorted" });
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("1 張");
  fireEvent.change(screen.getByRole("textbox", { name: /子資料夾/ }), { target: { value: "朋友" } });
  expect(dialog.textContent).toContain("sorted/朋友");
  expect(dialog.textContent).toContain("原檔不動");
  expect(s.plan).not.toHaveBeenCalled();
});
it("[EXPLORE-012] 回歸：分類頁的張數寫「2 張照片」「選取這 2 張」，不寫「已載入」（UX 稽核 156：開發者用語）", async () => {
  await open();
  const line = document.querySelector(".classify-tools .classify-line")!;
  expect(line.querySelector("strong")!.textContent).toBe("2 張照片");
  expect(screen.getByRole("button", { name: "選取這 2 張" })).toBeTruthy();
  expect(line.textContent).not.toContain("已載入");
});
