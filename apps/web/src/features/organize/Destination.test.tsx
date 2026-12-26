import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { OrganizeWizard } from "./OrganizeWizard";

const s = vi.hoisted(() => ({
  roots: vi.fn(), create: vi.fn(), nav: vi.fn(), reapply: vi.fn(), preflight: vi.fn(), preview: vi.fn(), sample: vi.fn(), rerender: vi.fn(), install: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>, useNavigate: () => s.nav,
}));
vi.mock("../../components/LibraryFolders", () => ({
  LibraryFolders: ({ onAct }: { onAct: (x: unknown) => void }) =>
    <button onClick={() => onAct({ id: "s1", root_alias: "photos", sub_path: "trip" })}>trip</button>,
}));
vi.mock("../../components/FolderPicker", () => ({ FolderPicker: () => null }));
vi.mock("../../lib/events", () => ({ useServerEvents: () => undefined }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => "/" + id,
  api: {
    roots: s.roots, createJob: s.create, reapply: s.reapply, preflightFull: s.preflight, createPreview: s.preview, preview: s.sample, rerender: s.rerender, installCombo: s.install,
    job: async () => ({ id: "j", status: "awaiting_approval", plan_id: "p" }),
    preset: async () => ({ categories: [{ key: "pets", name: "寵物" }] }),
  },
}));

const sorted = { alias: "sorted", mode: "rw" };
const archive = { alias: "archive", mode: "rw" };
const readOnly = { alias: "photos", mode: "ro" };
const item = { asset_id: "a", category_key: "pets", rel: "cat.jpg", dst_rel: "寵物/2024/cat.jpg", decision: "needs_review", confidence: 0.65 };
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.clearAllMocks();
  s.roots.mockResolvedValue([readOnly, sorted]);
  s.create.mockResolvedValue({ id: "j" });
  s.preflight.mockResolvedValue({ ready: true, blockers: [] });
  s.preview.mockResolvedValue({ id: "preview" });
  s.sample.mockResolvedValue({ status: "ready", items: [item], estimate: { distribution: { pets: 3 }, time: { p50_s: 2 } } });
  s.rerender.mockResolvedValue({ items: [{ ...item, decision: "accepted" }] });
});

async function open(method: RegExp) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><OrganizeWizard /></QueryClientProvider>);
  await waitFor(() => expect(client.getQueryData(["roots"])).toBeTruthy());
  fireEvent.click(screen.getByText("trip"));
  fireEvent.click(screen.getByRole("radio", { name: method }));
  return client;
}
const preview = () => screen.getByRole("button", { name: "預覽" });
const target = () => screen.getByRole("combobox", { name: "輸出位置" }) as HTMLSelectElement;
const sub = () => screen.getByRole("textbox", { name: "子資料夾名稱" });
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

it("[ORG-025] 回歸：勾選移動後，摘要不可仍承諾原檔不動", async () => {
  await open(/依日期/);
  fireEvent.click(screen.getByText("進階"));
  const move = screen.getByRole("checkbox", { name: /移動原檔/ });
  fireEvent.click(move);
  const strip = screen.getByTestId("organize-strip");
  expect(strip.textContent).not.toContain("複製，原檔不動");
  expect(strip.textContent).toContain("移動原檔");
  fireEvent.click(move);
  expect(strip.textContent).toContain("複製，原檔不動");
});

it("[ORG-026] 多個輸出只列可寫位置，選擇失效不自行改寫，預檢和計畫採用同一目標", async () => {
  s.roots.mockResolvedValue([readOnly, sorted, archive]);
  const client = await open(/依內容/);
  const plan = screen.getByRole("button", { name: "建立整理計畫" });
  expect(plan.getAttribute("aria-disabled")).toBe("true");
  expect([...target().options].map((o) => o.value)).toEqual(["", "sorted", "archive"]);
  change(target(), "archive");
  change(sub(), "春遊");
  const dest = { root_alias: "archive", sub_path: "春遊" };
  await waitFor(() => expect(s.preflight).toHaveBeenCalledWith("job.start", expect.objectContaining({ target: dest })));
  expect(screen.getByTestId("organize-strip").textContent).toContain("archive/春遊");
  client.setQueryData(["roots"], [readOnly, sorted]);
  await waitFor(() => expect(target().value).toBe(""));
  fireEvent.click(plan);
  expect(s.create).not.toHaveBeenCalled();
  change(target(), "sorted");
  await waitFor(() => expect(plan.hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(plan);
  await waitFor(() => expect(s.create).toHaveBeenCalledWith("s1", "by-content-12", { ...dest, root_alias: "sorted" }, {}));
});

it("[ORG-027] 單層名稱拒絕逃逸、裝置名、別名與來源重疊，保留輸入供更正", async () => {
  s.roots.mockResolvedValue([{ ...readOnly, mode: "rw" }]);
  await open(/依日期/);
  for (const name of ["../x", "..", ".", "test/abc", "\\share", "C:abc", "NUL.txt", "com¹", "PRN .jpg", "abc.", "a ", " ", "TrIp", ".opagent-trash", "a\u202Eb"]) {
    change(sub(), name);
    expect((sub() as HTMLInputElement).value).toBe(name);
    expect(sub().getAttribute("aria-invalid")).toBe("true");
    fireEvent.click(preview());
  }
  expect(s.create).not.toHaveBeenCalled();
  change(sub(), "春遊 2026");
  fireEvent.click(preview());
  await waitFor(() => expect(s.create).toHaveBeenCalledWith("s1", "by-date", { root_alias: "photos", sub_path: "春遊 2026" }, {}));
});

it("[ORG-028] 實際樣本對照來源與目的地，門檻重算後待確認數更新，不重跑模型", async () => {
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  await screen.findByTestId("sample-card");
  expect(screen.getByTestId("sample-summary").textContent).toContain("待確認 1");
  expect(screen.getByTestId("sample-tree").textContent).toContain("sorted/寵物/2024");
  expect(screen.getByTestId("sample-tree").textContent).toContain("photos/trip/cat.jpg");
  change(sub(), "新照片");
  expect(screen.getByTestId("sample-tree").textContent).toContain("sorted/新照片/寵物/2024");
  change(screen.getByRole("slider", { name: "自動採用門檻" }), "0.6");
  await waitFor(() => expect(screen.getByTestId("sample-summary").textContent).toContain("待確認 0"));
  expect(s.preview).toHaveBeenCalledTimes(1);
});

it("[ORG-029] 忙碌與實際預覽進度，等待時不重複建立計畫", async () => {
  s.sample.mockResolvedValue({ status: "running", progress: { done: 2, total: 5, elapsed_s: 3 }, items: [] });
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  await screen.findByText(/正在分析樣本/);
  const bar = screen.getByRole("progressbar", { name: "樣本進度" });
  expect(bar.getAttribute("aria-valuenow")).toBe("2");
  expect(bar.getAttribute("aria-valuemax")).toBe("5");
  fireEvent.click(preview());
  expect(s.preview).toHaveBeenCalledTimes(1);
});

it("[ORG-030] 自訂類別必須有效且不重名，可移除任一筆再新增，不重用仍在使用的 key", async () => {
  await open(/自訂類別/);
  expect(preview().getAttribute("aria-disabled")).toBe("true");
  const add = () => fireEvent.click(screen.getByRole("button", { name: "新增類別" }));
  const names = () => screen.getAllByLabelText("類別名稱");
  add();
  change(names()[0], "公園");
  add();
  change(names()[1], "公園");
  expect(preview().getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("重複");
  fireEvent.click(screen.getAllByRole("button", { name: /移除類別/ })[0]);
  add();
  change(names()[1], "海邊");
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  await screen.findByTestId("sample-card");
  const cats = s.preview.mock.calls[0][2] as { key: string; name: string }[];
  expect(cats.map(({ name }) => name)).toEqual(["公園", "海邊"]);
  expect(new Set(cats.map(({ key }) => key)).size).toBe(2);
  change(names()[0], "草地");
  expect(screen.queryByTestId("sample-tree")).toBeNull();
});

it("[ORG-031] 自訂範例可用鍵盤指定、移除，拒絕拖入非當次樣本識別碼", async () => {
  await open(/自訂類別/);
  fireEvent.click(screen.getByRole("button", { name: "新增類別" }));
  change(screen.getByLabelText("類別名稱"), "寵物");
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  await screen.findByTestId("sample-card");
  fireEvent.drop(screen.getByTestId("category-card"), { dataTransfer: { getData: () => "untrusted" } });
  expect(screen.queryAllByTestId("example")).toHaveLength(0);
  change(screen.getByRole("combobox", { name: /指定範例.*cat.jpg/ }), "c1");
  expect(screen.getAllByTestId("example")).toHaveLength(1);
  await waitFor(() => expect(s.preview).toHaveBeenCalledWith("s1", "custom", [expect.objectContaining({ examples: ["a"] })]));
  fireEvent.click(screen.getByRole("button", { name: /移除範例/ }));
  expect(screen.queryAllByTestId("example")).toHaveLength(0);
});

it("[ORG-033] 回歸：來源相對路徑已含子目錄，避免重疊並顯示後端預設門檻", async () => {
  s.sample.mockResolvedValue({ status: "ready", items: [{ ...item, rel: "trip/cat.jpg" }], estimate: { distribution: { pets: 3 }, time: { p50_s: 2 } } });
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  const tree = await screen.findByTestId("sample-tree");
  expect(tree.textContent).toContain("photos/trip/cat.jpg");
  expect(tree.textContent).not.toContain("trip/trip");
  expect((screen.getByRole("slider", { name: "自動採用門檻" }) as HTMLInputElement).value).toBe("0.8");
});

it("[ORG-034] 回歸：新目的地預檢未完成或失敗時，無法提前送出分類，能重新檢查", async () => {
  let fail!: (e: Error) => void;
  s.preflight.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await open(/依內容/);
  await waitFor(() => expect(s.preflight).toHaveBeenCalled());
  fireEvent.click(preview());
  expect(preview().getAttribute("aria-disabled")).toBe("true");
  expect(s.preview).not.toHaveBeenCalled();
  fail(new Error("offline"));
  fireEvent.click(await screen.findByRole("button", { name: "重新檢查" }));
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
});

it("[ORG-035] 回歸：調整門檻後伺服器重新整理估算時，不覆蓋同批重算的決策", async () => {
  const client = await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  await screen.findByTestId("sample-card");
  change(screen.getByRole("slider", { name: "自動採用門檻" }), "0.6");
  await waitFor(() => expect(screen.getByTestId("sample-card").dataset.decision).toBe("accepted"));
  client.setQueryData(["preview", "preview"], { status: "ready", items: [{ ...item, confidence: 0.66 }], estimate: { distribution: { pets: 4 }, time: { p50_s: 12 } } });
  await waitFor(() => expect(screen.getByTestId("library-distribution").textContent).toContain("4"));
  expect(screen.getByTestId("sample-card").dataset.decision).toBe("accepted");
  expect(s.preview).toHaveBeenCalledTimes(1);
});

it("[ORG-036] 回歸：唯讀來源要求移動時，明示實際會改為複製", async () => {
  await open(/依日期/);
  fireEvent.click(screen.getByText("進階"));
  fireEvent.click(screen.getByRole("checkbox", { name: /移動原檔/ }));
  expect(screen.getByTestId("organize-strip").textContent).toContain("唯讀");
  expect(screen.getByTestId("organize-strip").textContent).toContain("改為複製");
});

it("[ORG-039] 調整的門檻用在這次的計畫，旁邊的說明也這樣說（ADR-0092，取代原本只供試算的規則）", async () => {
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  const slider = await screen.findByRole("slider", { name: "自動採用門檻" });
  change(slider, "0.6");
  await waitFor(() => expect(screen.getByTestId("sample-summary").textContent).toContain("待確認 0"));
  fireEvent.click(screen.getByRole("button", { name: "建立整理計畫" }));
  await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p" } }));
  expect(s.create.mock.calls[0][3]).toEqual({ thresholds: { accept: 0.6, review: 0.55 } });
  expect(s.reapply).not.toHaveBeenCalled();
  expect(slider.getAttribute("aria-describedby")).toBe(screen.getByText(/套用到這次整理.*不會改變圖庫的分類/).id);
});

const review = () => screen.getByRole("slider", { name: "待確認門檻" }) as HTMLInputElement;
const accept = () => screen.getByRole("slider", { name: "自動採用門檻" }) as HTMLInputElement;

it("[ORG-UI-102] 滑桿從圖庫目前的門檻開始；沒有動過就不送，由伺服器決定", async () => {
  s.sample.mockResolvedValue({ status: "ready", items: [item], thresholds: { accept: 0.92, review: 0.5 }, estimate: null });
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  await waitFor(() => expect(accept().value).toBe("0.92"));
  expect(review().value).toBe("0.55"); // under 0.55 nothing changes: the slider starts there
  expect(s.rerender).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "建立整理計畫" }));
  await waitFor(() => expect(s.create).toHaveBeenCalled());
  expect(s.create.mock.calls[0][3]).toEqual({});
});

it("[ORG-UI-102] 兩個門檻不會交叉：動一個，另一個跟著讓開", async () => {
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  await screen.findByTestId("sample-card");
  change(review(), "0.9");
  expect([accept().value, review().value]).toEqual(["0.9", "0.9"]);
  change(accept(), "0.7");
  expect([accept().value, review().value]).toEqual(["0.7", "0.7"]);
  expect([accept().min, review().min]).toEqual(["0.55", "0.55"]);
});

it("[ORG-UI-102] 調過門檻再改成依日期，不送門檻", async () => {
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  await screen.findByTestId("sample-card");
  change(accept(), "0.6");
  fireEvent.click(screen.getByRole("radio", { name: /依日期/ }));
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  await waitFor(() => expect(s.create).toHaveBeenCalled());
  expect(s.create.mock.calls[0][3]).toEqual({});
});

it("[ORG-UI-106] 調整門檻後有樣本不會問就進「其他」時，直接說有幾張", async () => {
  s.rerender.mockResolvedValue({ items: [{ ...item, decision: "other", category_key: "other" }] });
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  await screen.findByTestId("sample-card");
  expect(screen.queryByTestId("threshold-warning")).toBeNull();
  change(review(), "0.9");
  expect((await screen.findByTestId("threshold-warning")).textContent).toContain("1 張樣本不會問你，直接放進「其他」");
});

const VLM = "qwen3-vl-8b-instruct@q4_k_m";
const missing = { ready: false, models: [{ role: "vlm", key: VLM, compat: { level: "ok", reasons: [] } }],
  blockers: [{ code: "MODEL_NOT_INSTALLED", params: { model: VLM, size: 6_100_000_000 }, fixes: [] }] };

it("[ORG-UI-109] 回歸：還沒下載看圖模型時，說要下載哪個、多大，並有下載按鈕；不是「需要 classify（{size}）」", async () => {
  s.roots.mockResolvedValue([readOnly, { ...sorted, worker_id: "w1" }]);
  s.preflight.mockResolvedValue(missing);
  s.install.mockResolvedValue({ operations: ["op"], blocked: [] });
  await open(/依內容/);
  const box = await screen.findByTestId("readiness");
  await waitFor(() => expect(box.textContent).toContain("尚未下載"));
  const why = document.getElementById(preview().getAttribute("aria-describedby")!.split(" ")[0])!;
  expect(why.textContent).toBe("需要先下載看圖模型 Qwen3-VL 8B（6.1 GB）");
  expect(document.body.textContent).not.toMatch(/classify|\{size\}/);
  s.preflight.mockResolvedValue({ ...missing, blockers: [{ code: "MODEL_DOWNLOADING", params: { model: VLM, pct: 3 }, fixes: [] }] });
  fireEvent.click(screen.getByRole("button", { name: "下載（6.1 GB）" }));
  await waitFor(() => expect(s.install).toHaveBeenCalledWith("w1", [VLM]));
  await waitFor(() => expect(screen.queryByRole("button", { name: /^下載（/ })).toBeNull()); // asked again: it is downloading
});

it("[ORG-UI-109] 下載不能開始時說出來，並帶到模型頁", async () => {
  s.roots.mockResolvedValue([readOnly, { ...sorted, worker_id: "w1" }]);
  s.preflight.mockResolvedValue(missing);
  s.install.mockResolvedValue({ operations: [], blocked: [{ variant: VLM, code: "LICENSE_CONSENT_REQUIRED" }] });
  await open(/依內容/);
  fireEvent.click(await screen.findByRole("button", { name: "下載（6.1 GB）" }));
  expect((await screen.findByText(/沒有開始下載/)).closest('[role="alert"]')).not.toBeNull();
  expect(screen.getByText("到模型頁處理")).toBeTruthy();
});

it("[ORG-UI-110] 回歸：同一個資料夾還有一份整理時，說明白並能打開那一份；不露出內部代號", async () => {
  const { ApiError } = await import("../../lib/api");
  s.create.mockRejectedValue(new ApiError(409, { blockers: [{ code: "JOB_CONFLICT_RUNNING", params: { job: "01a2b367-aaaa" },
    fixes: [{ id: "view_job", type: "open_docs", target: "view-job" }, { id: "queue_after", type: "choose_alternative", target: "queue_after" }] }] }));
  await open(/依日期/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
  const card = (await screen.findByText(/這個資料夾還有一份整理沒有結束/)).closest("[data-code]")!;
  expect(card.textContent).not.toContain("01a2b367");
  expect([...card.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["打開那一份"]); // no button that does nothing
  fireEvent.click(card.querySelector("button")!);
  await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p" } }));
});
