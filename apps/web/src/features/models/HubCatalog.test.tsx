import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import i18n from "../../lib/i18n";
import { ModelCard, ModelsPage } from "./ModelsPage";

const queries = vi.hoisted(() => ({
  discover: vi.fn(),
  combo: vi.fn(),
  install: vi.fn(),
  installCombo: vi.fn(),
  preflight: vi.fn(),
  operations: vi.fn(),
}));
function variant(id: string) {
  return {
    id, key: "vision@" + id, pin_state: "pinned", trust_remote_code: false, runtime: "llama.cpp",
    size_bytes: 2400000000, size_estimated: false, vram_gb: { weights: 4 }, ram_gb: 8,
    compat: { level: "ok", reasons: [] }, installation: null, perf: { basis: "prior", prior: null },
  };
}
const ready = variant("q4");
const unpinned = { ...variant("q5"), pin_state: "unpinned" };
const blocked = { ...variant("q8"), compat: { level: "blocked", reasons: [{ code: "RUNTIME_UNSUPPORTED_PLATFORM" }] } };
const unsafe = [
  { ...variant("unknown"), compat: { level: "unknown", reasons: [] } },
  { ...variant("code"), trust_remote_code: true },
  { ...variant("legacy"), trust_remote_code: undefined },
];
const local = {
  id: "vision", display_name: "Local Vision", kind: "vlm", capabilities: ["classify"], license: { spdx: "Apache-2.0" },
  best_variant: "q4", variants: [ready, unpinned, blocked],
};
const installed = {
  ...local, id: "embed", display_name: "Local Embed", kind: "embedding", best_variant: "fp16",
  variants: [{ ...variant("fp16"), key: "embed@fp16", installation: { id: "one", status: "installed" } }],
};
const nc = {
  ...local, id: "other", display_name: "Other Model", license: { spdx: "other", requires_acceptance: true },
  variants: [{ ...variant("q4"), compat: { level: "ok", reasons: [], prep: [{ code: "LICENSE_CONSENT_REQUIRED" }] } }],
};
const pending = { ...local, id: "pending", display_name: "Preview 2B", best_variant: "q5", variants: [unpinned] };
const remote = {
  repo: "mistralai/Mistral-Multimodal-Embed-1B", created: "2026-11-18", pipeline: "feature-extraction", formats: ["safetensors"],
  license: "apache-2.0", gated: true, custom_code: true, downloads: 16384, likes: 78, priority: "review", local_model: null,
};
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children }: { to: string; params?: { modelId: string }; children: React.ReactNode }) =>
    <a href={params ? to.replace("$modelId", params.modelId) : to}>{children}</a>,
}));
vi.mock("./CaptionIndex", () => ({ CaptionIndex: () => null }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    roots: async () => [{ worker_id: "w", mode: "ro", alias: "photos" }],
    faceSettings: async () => ({ enabled: false }),
    models: async () => ({ items: [installed, local, nc, pending, { ...local, display_name: "Private model", id: "faces", kind: "face_embedder" }] }),
    model: async (id: string) => id === "other" ? nc : id === "unsafe" ? { ...local, variants: unsafe } :
      id === "face" ? { ...local, id, kind: "face_embedder", display_name: "Private face model" } : local,
    recommendation: async () => ({
      mode: "standard", hardware: { os: "windows", gpu: "Example GPU", vram_gb: 8, ram_gb: 61.651 },
      combo: queries.combo() ?? { variants: ["vision@q4", "vision@q5", "vision@q8"], packs: [], download_bytes: 2400000000, download_minutes: 2 },
    }),
    discoverModels: queries.discover,
    preflightFull: queries.preflight,
    installVariant: queries.install,
    installCombo: queries.installCombo,
    operations: queries.operations,
  },
}));
function page(modelId?: string) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {modelId ? <ModelCard modelId={modelId} /> : <ModelsPage />}
  </QueryClientProvider>);
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  queries.operations.mockResolvedValue([]);
  queries.preflight.mockResolvedValue({ ready: true, blockers: [], warnings: [] });
  queries.install.mockResolvedValue({ status: "queued", operation_id: "op" });
});

describe("model library and Hugging Face", () => {
  it("[MDL-HUB-006] 本機依硬體僅推薦相容且釘選版本，可篩選已安裝，需同意授權者另說明", async () => {
    page();
    expect(await screen.findByText(/Example GPU/)).toBeTruthy();
    const row = await screen.findByRole("row", { name: /Local Vision/ });
    expect(row.textContent).toMatch(/推薦.*q4/);
    expect(row.textContent).toContain("2.4 GB");
    expect(row.textContent).not.toMatch(/q5|q8/);
    expect(screen.getByRole("row", { name: /Other Model/ }).textContent).toContain("需同意授權");
    expect(screen.queryByText("Private model")).toBeNull();
    type("篩選本機模型", "installed");
    expect(screen.queryByRole("row", { name: /Local Vision/ })).toBeNull();
    expect(screen.getByRole("row", { name: /Local Embed/ })).toBeTruthy();
    expect(queries.discover).not.toHaveBeenCalled();
  });

  it("[MDL-HUB-007] 按下連線搜尋才查詢，明說限制且不把遠端版本當成可下載版本", async () => {
    queries.discover.mockResolvedValue({ items: [
      remote, { ...remote, repo: "Qwen/Local", local_model: "vision", priority: "catalog", gated: false, custom_code: false },
    ] });
    page();
    click("探索 Hugging Face");
    expect(screen.getByText(/不傳照片/)).toBeTruthy();
    type("任務", "video");
    type("排序", "newest");
    type("模型或作者", "Mistral");
    expect(queries.discover).not.toHaveBeenCalled();
    click("連線搜尋");
    const link = await screen.findByRole("link", { name: new RegExp(remote.repo) });
    expect(queries.discover).toHaveBeenCalledTimes(1);
    expect(queries.discover.mock.calls[0][0]).toEqual({ online: true, task: "video", sort: "newest", query: "Mistral" });
    expect(link.getAttribute("href")).toBe("https://huggingface.co/" + remote.repo);
    expect(link.getAttribute("rel")).toContain("noreferrer");
    const item = within(link.closest("li")!);
    expect(item.getByText(/需申請存取/)).toBeTruthy();
    expect(item.getByText(/自訂程式碼/)).toBeTruthy();
    expect(item.getByText(/apache-2.0/)).toBeTruthy();
    expect(item.getByText(/2026-11-18/)).toBeTruthy();
    expect(item.queryByRole("button", { name: /下載/ })).toBeNull();
    expect(screen.getByRole("link", { name: /查看內建版本/ }).getAttribute("href")).toBe("/models/vision");
    expect(queries.install).not.toHaveBeenCalled();
  });

  it("[MDL-HUB-006] 未驗證及待同意不得混入可用徽章，硬體摘要顯示易讀數字", async () => {
    page();
    expect((await screen.findByText(/Example GPU/)).textContent).toContain("RAM 61.7 GB");
    for (const name of [/Preview 2B/, /Other Model/]) {
      const row = await screen.findByRole("row", { name });
      expect(row.textContent).toMatch(/未驗證|需同意授權/);
      expect(within(row).queryByTestId("compat-badge")).toBeNull();
    }
    const readyRow = screen.getByRole("row", { name: /Local Vision/ });
    expect(within(readyRow).getByTestId("compat-badge").getAttribute("data-level")).toBe("ok");
    type("篩選本機模型", "compatible");
    expect(screen.queryByText("Preview 2B")).toBeNull();
    expect(screen.queryByText("Other Model")).toBeNull();
  });

  it("[MDL-HUB-007] 清楚交代全部任務留空時的取樣，展開更多項目不重新上網", async () => {
    await i18n.changeLanguage("en");
    queries.discover.mockResolvedValue({ items: Array.from({ length: 9 }, (_, i) => ({
      ...remote, repo: "example/Version" + i, created: null, license: null, formats: [],
    })) });
    page();
    click("Explore Hugging Face");
    expect(screen.getByText(/up to 10/i)).toBeTruthy();
    expect(queries.discover).not.toHaveBeenCalled();
    click("Search online");
    await screen.findByRole("link", { name: "example/Version0" });
    expect(screen.queryByRole("link", { name: "example/Version8" })).toBeNull();
    click("Show 1 more");
    expect(screen.getByRole("link", { name: "example/Version8" })).toBeTruthy();
    expect(screen.getAllByText("Unknown license")).toHaveLength(9);
    expect(queries.discover).toHaveBeenCalledTimes(1);
  });

  it("[MDL-PLAN-005] 選配執行套件不應列入本次下載，零位元組的進行中任務不等於已安裝", async () => {
    queries.combo.mockReturnValue({
      variants: ["vision@q4"], packs: ["llamacpp-cuda13"], runtime: "vulkan", download_bytes: 0,
      download_minutes: 0, installed: [], in_progress: ["vision@q4"], blocked: [],
    });
    page();
    const hardware = (await screen.findByText(/Example GPU/)).closest(".model-hardware")!;
    await waitFor(() => expect(hardware.textContent).toContain("下載中"));
    expect(hardware.textContent).not.toMatch(/已安裝|含執行套件/);
    expect(screen.getByRole("row", { name: /Local Vision/ }).textContent).toContain("下載中");
  });

  it("[MDL-PLAN-005] 磁碟受阻時說明原因，同一版本不能同時聲稱可用或已安裝", async () => {
    queries.combo.mockReturnValue({
      variants: ["vision@q4"], packs: [], download_bytes: 0, download_minutes: 0,
      installed: [], in_progress: [], blocked: [{ variant: "vision@q4", code: "DISK_INSUFFICIENT_MODELS" }],
    });
    page();
    const row = await screen.findByRole("row", { name: /Local Vision/ });
    expect(row.textContent).toContain("磁碟空間不足");
    expect(row.textContent).not.toMatch(/可用|推薦|已安裝/);
    expect(screen.getByRole("link", { name: /環境檢查/ })).toBeTruthy();
    expect(queries.install).not.toHaveBeenCalled();
  });

  it("[MDL-PLAN-005] 摘要只顯示將下載的模型容量與估時", async () => {
    queries.combo.mockReturnValue({
      variants: ["vision@q4"], packs: ["llamacpp-cuda13"], runtime: "vulkan", download_bytes: 2400000000,
      download_minutes: 2, installed: [], in_progress: [], blocked: [],
    });
    page();
    const hardware = (await screen.findByText(/Example GPU/)).closest(".model-hardware")!;
    await waitFor(() => expect(hardware.textContent).toContain("2.4 GB"));
    expect(hardware.textContent).toContain("約 2 分鐘");
    expect(hardware.textContent).not.toMatch(/含執行套件|已安裝/);
  });

  it("[MDL-PLAN-006] 摘要旁可以一鍵下載推薦組合；排入後不再顯示按鈕", async () => {
    queries.combo.mockReturnValue({
      variants: ["vision@q4"], packs: [], runtime: "vulkan", download_bytes: 2400000000,
      download_minutes: 2, installed: [], in_progress: [], blocked: [],
    });
    queries.installCombo.mockResolvedValue({ operations: ["op1"], blocked: [], in_progress: ["vision@q4"] });
    page();
    const button = await screen.findByRole("button", { name: "下載推薦的 1 個模型" });
    queries.combo.mockReturnValue({
      variants: ["vision@q4"], packs: [], runtime: "vulkan", download_bytes: 0,
      download_minutes: 0, installed: [], in_progress: ["vision@q4"], blocked: [],
    });
    fireEvent.click(button);
    await waitFor(() => expect(queries.installCombo).toHaveBeenCalledWith("w", ["vision@q4"]));
    await waitFor(() => expect(screen.queryByRole("button", { name: /下載推薦的/ })).toBeNull());
    expect(document.querySelector(".model-hardware")!.textContent).toContain("下載中");
  });

  it("[MDL-PLAN-006] 伺服器拒絕時說出原因並指向環境檢查，不假裝已排入", async () => {
    queries.combo.mockReturnValue({
      variants: ["vision@q4"], packs: [], runtime: "vulkan", download_bytes: 2400000000,
      download_minutes: 2, installed: [], in_progress: [], blocked: [],
    });
    queries.installCombo.mockResolvedValue({ operations: [], blocked: [{ variant: "vision@q4", code: "DISK_INSUFFICIENT_MODELS" }] });
    page();
    fireEvent.click(await screen.findByRole("button", { name: "下載推薦的 1 個模型" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("磁碟空間不足");
    expect(within(alert).getByRole("link", { name: /環境檢查/ })).toBeTruthy();
  });

  it("[MDL-PLAN-005] 詳細頁沿用安裝計畫的阻擋理由，重查通過才可確認", async () => {
    queries.combo.mockReturnValue({
      variants: ["vision@q4"], installed: [], in_progress: [], download_bytes: 0, download_minutes: 0,
      blocked: [{ variant: "vision@q4", code: "DISK_INSUFFICIENT_MODELS" }],
    });
    page("vision");
    const row = within(await screen.findByTestId("variant-q4"));
    expect(await row.findByText(/空間不足/)).toBeTruthy();
    expect(row.queryByTestId("compat-badge")).toBeNull();
    expect(row.queryByRole("button", { name: /確認下載/ })).toBeNull();
    fireEvent.click(row.getByRole("button", { name: /重試|再試/ }));
    expect(await row.findByRole("button", { name: /確認下載/ })).toBeTruthy();
    expect(queries.install).not.toHaveBeenCalled();
  });

  it("[MDL-PLAN-005] 確認後伺服器重新預檢受阻，也顯示真正原因並移除可用徽章", async () => {
    queries.install.mockRejectedValue(new ApiError(409, {
      code: "PREFLIGHT_BLOCKED", blockers: [{ code: "DISK_INSUFFICIENT_MODELS" }],
    }));
    page("vision");
    const row = within(await screen.findByTestId("variant-q4"));
    fireEvent.click(row.getByRole("button", { name: /準備下載/ }));
    fireEvent.click(await row.findByRole("button", { name: /確認下載/ }));
    expect((await row.findByRole("alert")).textContent).toContain("空間不足");
    expect(row.queryByTestId("compat-badge")).toBeNull();
    expect(row.queryByRole("button", { name: /確認下載/ })).toBeNull();
  });

  it("[MDL-HUB-008] 變更條件重新送出後，前次晚到的結果不可取代新清單", async () => {
    let release!: (data: { items: typeof remote[] }) => void;
    queries.discover.mockReturnValueOnce(new Promise((resolve) => { release = resolve; })).mockResolvedValueOnce({
      items: [{ ...remote, repo: "next/Choice" }],
    });
    page();
    click("探索 Hugging Face");
    click("連線搜尋");
    expect(await screen.findByRole("status", { name: /正在搜尋/ })).toBeTruthy();
    type("模型或作者", "Choice");
    click("連線搜尋");
    await screen.findByRole("link", { name: "next/Choice" });
    await act(async () => release({ items: [remote] }));
    expect(screen.getByRole("link", { name: "next/Choice" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: remote.repo })).toBeNull();
    expect(queries.discover).toHaveBeenCalledTimes(2);
  });

  it("[MDL-HUB-008] 離線可重試或回到本機，條件改變時隱藏舊結果", async () => {
    queries.discover.mockRejectedValueOnce(new Error("private")).mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ items: [remote] });
    page();
    click("探索 Hugging Face");
    click("連線搜尋");
    expect((await screen.findByRole("alert")).textContent).toContain("連線");
    expect(screen.queryByText(/private/)).toBeNull();
    expect(queries.discover).toHaveBeenCalledTimes(1);
    click("重試");
    expect(await screen.findByText(/找不到符合條件的模型/)).toBeTruthy();
    type("模型或作者", "Mistral");
    click("連線搜尋");
    await screen.findByRole("link", { name: new RegExp(remote.repo) });
    type("模型或作者", "Qwen");
    expect(screen.queryByRole("link", { name: new RegExp(remote.repo) })).toBeNull();
    click("本機模型");
    expect(await screen.findByRole("row", { name: /Local Vision/ })).toBeTruthy();
    expect(queries.discover).toHaveBeenCalledTimes(3);
  });

  it("[MDL-HUB-009] 只有相容且釘選的本機版本有確認入口，先預檢再由使用者決定", async () => {
    page("vision");
    const row = within(await screen.findByTestId("variant-q4"));
    expect(screen.getByTestId("variant-q5").textContent).toContain("未驗證");
    expect(within(screen.getByTestId("variant-q5")).queryByTestId("compat-badge")).toBeNull();
    expect(screen.getByTestId("variant-q8").textContent).toContain("不支援");
    expect(queries.install).not.toHaveBeenCalled();
    fireEvent.click(row.getByRole("button", { name: /準備下載/ }));
    await row.findByRole("button", { name: /確認下載/ });
    expect(queries.preflight).toHaveBeenCalledWith("model.download", { worker_id: "w", variant: "vision@q4" });
    expect(row.getByText(/20 MB/)).toBeTruthy();
    expect(queries.install).not.toHaveBeenCalled();
    fireEvent.click(row.getByRole("button", { name: /確認下載/ }));
    await waitFor(() => expect(queries.install).toHaveBeenCalledWith("w", "vision@q4"));
    expect(await row.findByText(/已加入下載/)).toBeTruthy();
  });

  it("[MDL-HUB-009] 預檢失敗無下載確認，提供修復入口", async () => {
    queries.preflight.mockResolvedValue({ ready: false, blockers: [{ code: "DISK_INSUFFICIENT_MODELS", params: {} }] });
    page("vision");
    const row = within(await screen.findByTestId("variant-q4"));
    fireEvent.click(row.getByRole("button", { name: /準備下載/ }));
    expect(await row.findByRole("link", { name: /環境檢查/ })).toBeTruthy();
    expect(row.queryByRole("button", { name: /確認下載/ })).toBeNull();
    expect(queries.install).not.toHaveBeenCalled();
  });

  it("[MDL-HUB-006] 從網址進入仍不顯示未啟用的人臉模型或下載入口", async () => {
    page("face");
    expect(await screen.findByText(/尚未啟用人臉/)).toBeTruthy();
    expect(screen.queryByText("Private face model")).toBeNull();
    expect(screen.queryByRole("button", { name: /準備下載/ })).toBeNull();
  });

  it("[MDL-HUB-010] 範例只填原作者的完整名稱，誤貼檔名或路徑不外傳", async () => {
    page();
    click("探索 Hugging Face");
    fireEvent.click(screen.getByRole("button", { name: /Mistral-Multimodal-Embed-1B/ }));
    expect((screen.getByLabelText("模型或作者") as HTMLInputElement).value).toBe(remote.repo);
    expect(queries.discover).not.toHaveBeenCalled();
    for (const value of [
      "IMG_3456.JPEG", "personal/DSC03332.NEF", "trips/family.mp4", "Family Portrait.HEIC", "D:/photos",
      "IMG_1056.jpg cat", "camera.MXF", "legacy.xmp", "hf_" + "X".repeat(30), "opagent_pat_" + "X".repeat(24),
    ]) {
      type("模型或作者", value);
      expect(screen.getByLabelText("模型或作者").getAttribute("aria-invalid")).toBe("true");
      click("連線搜尋");
      expect(queries.discover).not.toHaveBeenCalled();
    }
  });

  it("[MDL-HUB-009] 已在佇列中則顯示進度並避免重複操作", async () => {
    queries.operations.mockResolvedValue([
      { id: "op", type: "model.download", status: "running", subject: { id: "vision@q4" }, progress: { done: 1, total: 4 } },
    ]);
    page("vision");
    const row = within(await screen.findByTestId("variant-q4"));
    expect((await row.findByRole("progressbar")).getAttribute("aria-valuenow")).toBe("25");
    expect(row.queryByRole("button", { name: /準備下載/ })).toBeNull();
  });

  it("[MDL-HUB-009] 回歸：相容性未知、需要執行自訂程式碼或無驗證資訊都不能安裝", async () => {
    page("unsafe");
    const row = await screen.findByTestId("variant-code");
    expect(row.textContent).toContain("自訂程式碼");
    expect(screen.getByTestId("variant-unknown").textContent).toContain("相容性未知");
    expect(screen.getByTestId("variant-legacy").textContent).toContain("未驗證");
    expect(screen.queryByRole("button", { name: /準備下載/ })).toBeNull();
    expect(queries.preflight).not.toHaveBeenCalled();
  });

  it("[MDL-HUB-009] 預檢通過後仍可退出", async () => {
    page("vision");
    const row = within(await screen.findByTestId("variant-q4"));
    fireEvent.click(row.getByRole("button", { name: /準備下載/ }));
    fireEvent.click(await row.findByRole("button", { name: /取消/ }));
    expect(row.queryByRole("button", { name: /確認下載/ })).toBeNull();
    expect(queries.install).not.toHaveBeenCalled();
  });

  it("[MDL-HUB-009] 未同意授權時不出現下載按鈕", async () => {
    page("other");
    const row = within(await screen.findByTestId("variant-q4"));
    expect(row.getByText(/需同意授權/)).toBeTruthy();
    expect(row.queryByRole("button", { name: /下載/ })).toBeNull();
    expect(queries.preflight).not.toHaveBeenCalled();
  });
});

describe("what can be downloaded comes first", () => {
  const picks = () => screen.getByRole("region", { name: "可以直接下載的模型" });

  it("[MDL-HUB-012] 回歸：探索頁先列已驗證、可下載的內建模型，不必上網；未釘選、受阻、待同意與人臉的不列", async () => {
    page();
    click("探索 Hugging Face");
    const link = await within(await screen.findByRole("region", { name: "可以直接下載的模型" })).findByRole("link", { name: /Local Vision/ });
    expect(link.getAttribute("href")).toBe("/models/vision");
    expect(picks().textContent).toContain("2.4 GB");
    expect(picks().textContent).toContain("看懂照片");
    expect(within(picks()).getByRole("link", { name: /Local Embed/ }).closest("li")!.textContent).toContain("已安裝");
    for (const no of ["Preview 2B", "Other Model", "Private model"]) expect(picks().textContent).not.toContain(no);
    expect(queries.discover).not.toHaveBeenCalled();
  });

  it("[MDL-HUB-012] 中文也找得到內建模型；線上目錄只收英文，說清楚而不是只說格式錯誤", async () => {
    page();
    click("探索 Hugging Face");
    await screen.findByRole("link", { name: /Local Vision/ });
    type("模型或作者", "看懂照片");
    expect(within(picks()).getByRole("link", { name: /Local Vision/ })).toBeTruthy();
    expect(within(picks()).queryByRole("link", { name: /Local Embed/ })).toBeNull();
    expect(screen.getByText(/線上目錄只能用英文名稱搜尋/)).toBeTruthy();
    type("模型或作者", "Embed");
    expect(within(picks()).queryByRole("link", { name: /Local Vision/ })).toBeNull();
    type("模型或作者", "nothing-like-it");
    expect(screen.queryByRole("region", { name: "可以直接下載的模型" })).toBeNull();
  });

  it("[MDL-HUB-012] 任務也套用在內建模型上", async () => {
    page();
    click("探索 Hugging Face");
    await screen.findByRole("link", { name: /Local Vision/ });
    type("任務", "retrieve");
    expect(within(picks()).getByRole("link", { name: /Local Embed/ })).toBeTruthy();
    expect(within(picks()).queryByRole("link", { name: /Local Vision/ })).toBeNull();
  });
});
