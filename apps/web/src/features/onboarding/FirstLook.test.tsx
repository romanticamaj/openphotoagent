import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../lib/i18n";

const fake = vi.hoisted(() => ({
  roots: vi.fn(), recommendation: vi.fn(), installCombo: vi.fn(), operations: vi.fn(), createSource: vi.fn(), model: vi.fn(),
}));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api: fake }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: string }) => <a href={to}>{children}</a>,
}));
vi.mock("../../components/FolderPicker", () => ({ FolderPicker: () => <div data-testid="pick-folder" /> }));
import { Welcome } from "./Welcome";

const ready = (bytes: number) => ({
  mode: "standard", hardware: { os: "windows", gpu: "", ram_gb: 32 },
  combo: { variants: ["siglip@fp16"], packs: [], download_bytes: bytes, download_minutes: 1,
    installed: bytes ? [] : ["siglip@fp16"], blocked: [], in_progress: [] },
  licenses: ["Apache-2.0"], warnings: [],
});
function open() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={qc}><Welcome /></QueryClientProvider>);
}
const click = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("offline first look", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    fake.roots.mockResolvedValue([{ worker_id: "local", alias: "photos", mode: "ro" }]);
    fake.recommendation.mockResolvedValue(ready(5000));
    fake.operations.mockResolvedValue([]);
  });
  it("[STUDIO-006] the starter collection clearly identifies its sample data, works offline and never uses the library", async () => {
    open();
    expect(screen.queryByText(/AI 生成的範例圖|AI-generated sample/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /先匯入|import first/i }).getAttribute("href")).toBe("/import");
    expect(screen.getAllByRole("img")).toHaveLength(12);
    click(/海邊|coast/i);
    expect(screen.getAllByRole("img")).toHaveLength(3);
    expect(screen.getByRole("img", { name: /列車|train/i })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/3/);
    click(/全部|all/i);
    expect(screen.getAllByRole("img")).toHaveLength(12);
    expect(fake.recommendation).not.toHaveBeenCalled();
    expect(fake.installCombo).not.toHaveBeenCalled();
    expect(fake.createSource).not.toHaveBeenCalled();
  });
  it("[STUDIO-007] sample tree follows the current group and cannot be applied", () => {
    open();
    const preview = screen.getByRole("button", { name: /複製預覽|copy preview/i });
    preview.focus();
    fireEvent.click(preview);
    expect(document.activeElement).toBe(preview);
    const tree = within(screen.getByRole("list", { name: /範例資料夾|sample folders/i }));
    expect(tree.getAllByRole("listitem").length).toBeGreaterThan(2);
    click(/美食|food/i);
    expect(tree.getAllByRole("listitem")).toHaveLength(1);
    expect(tree.getByRole("listitem").textContent).toMatch(/3/);
    expect(screen.getByRole("status").textContent).toMatch(/不會寫入|no files/i);
    expect(screen.queryByRole("button", { name: /核准|approve/i })).toBeNull();
    expect(fake.createSource).not.toHaveBeenCalled();
  });
  it("[STUDIO-010] 回歸：推薦組合寫人看得懂的模型名稱與整數分鐘；不寫「@onnx-fp16」「約 0 分鐘」「9.8–20.83 分鐘」", async () => {
    const base = ready(5000);
    fake.recommendation.mockResolvedValue({ ...base, per_1000_minutes: [9.8, 20.83], combo: { ...base.combo, variants: ["siglip2-so400m-384@onnx-fp16"], download_minutes: 0 } });
    open();
    click(/開始|get started/i);
    const card = await screen.findByTestId("plan-card");
    expect(card.textContent).toMatch(/SigLIP 2/);
    expect(card.textContent).not.toMatch(/@|onnx|fp16/);
    expect(card.textContent).toMatch(/約 1 分鐘|about 1 min/i);
    expect(screen.getByTestId("per-1000").textContent).toMatch(/10–21/);
  });
  it("[STUDIO-008] a missing worker has a recovery path while registration continues", async () => {
    fake.roots.mockResolvedValue([]);
    open();
    click(/開始|get started/i);
    expect(screen.queryByRole("link", { name: /環境檢查|diagnostics/i })?.getAttribute("href")).toBe("/system/doctor");
    expect(screen.getByRole("link", {name: /先匯入|import first/i})).toBeTruthy();
    click(/返回|back/i);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/OpenPhotoAgent/);
  });
  it("[STUDIO-008] a failed hardware check is retryable and starts no download", async () => {
    fake.recommendation.mockRejectedValueOnce(new Error("internal details"));
    open();
    click(/開始|get started/i);
    expect((await screen.findByRole("alert")).textContent).not.toContain("internal details");
    click(/重試|retry/i);
    await screen.findByTestId("plan-card");
    expect(fake.installCombo).not.toHaveBeenCalled();
  });
  it("[STUDIO-009] no download if the models are already present", async () => {
    fake.recommendation.mockResolvedValue(ready(0));
    open();
    click(/開始|get started/i);
    await screen.findByTestId("plan-card");
    expect(screen.queryByRole("button", { name: /開始下載|start download/i })).toBeNull();
    click(/繼續選擇|continue to folder/i);
    await screen.findByTestId("pick-folder");
    expect(fake.installCombo).not.toHaveBeenCalled();
  });
  it("[STUDIO-009] model installation failure is visible and the person chooses when to retry", async () => {
    fake.installCombo.mockRejectedValueOnce(new Error("sensitive details")).mockResolvedValueOnce({ operations: ["op"], blocked: [] });
    open();
    click(/開始|get started/i);
    await screen.findByTestId("plan-card");
    click(/開始下載|start download/i);
    expect((await screen.findByRole("alert")).textContent).not.toContain("sensitive details");
    expect(fake.installCombo).toHaveBeenCalledTimes(1);
    click(/重試|retry/i);
    await screen.findByTestId("pick-folder");
    expect(fake.installCombo).toHaveBeenCalledTimes(2);
  });

  it("[STUDIO-SETUP-001] a preset query filters only the bundled sample, then the tree and grid stay consistent", () => {
    open();
    const button = screen.queryByRole("button", { name: /範例搜尋.*咖啡|sample search.*coffee/i });
    expect(button).toBeTruthy();
    button!.focus();
    fireEvent.click(button!);
    expect(document.activeElement).toBe(button);
    expect(button!.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(screen.getByRole("img", { name: /咖啡|coffee/i })).toBeTruthy();
    click(/複製預覽|copy preview/i);
    expect(screen.getByRole("listitem").textContent).toMatch(/1/);
    click(/全部|all/i);
    expect(button!.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(fake.recommendation).not.toHaveBeenCalled();
    expect(fake.installCombo).not.toHaveBeenCalled();
  });

  const disk = { variant: "siglip@fp16", code: "DISK_INSUFFICIENT_MODELS" };
  const installed = /已安裝|already installed/i;
  it.each(["standard", "unsupported"])("[STUDIO-SETUP-002] %s with no compatible variants makes no installation claim", async (mode) => {
    fake.recommendation.mockResolvedValue({ ...ready(0), mode, combo: { ...ready(0).combo, installed: [], variants: [] } });
    open();
    click(/開始|get started/i);
    const card = await screen.findByTestId("plan-card");
    expect(card.textContent).not.toMatch(installed);
    expect(card.textContent).not.toMatch(/標準模式|standard mode/i);
    expect(screen.queryByRole("button", { name: /繼續選擇|continue to folder|開始下載|start download/i })).toBeNull();
    expect(screen.getByRole("link", { name: /先匯入|import first/i })).toBeTruthy();
  });
  it("[STUDIO-SETUP-002] blocked before install with no bytes to download shows the exact cause", async () => {
    fake.recommendation.mockResolvedValue({ ...ready(0), combo: { ...ready(0).combo, installed: [], blocked: [disk] } });
    open();
    click(/開始|get started/i);
    await screen.findByTestId("plan-card");
    expect(screen.queryByRole("alert")?.textContent).toMatch(/空間不足|not enough space/i);
    expect(screen.queryByText(installed)).toBeNull();
    expect(screen.queryByRole("button", { name: /繼續選擇|continue to folder/i })).toBeNull();
    expect(screen.getByRole("link", { name: /管理模型|manage models/i }).getAttribute("href")).toBe("/models");
  });
  it("[STUDIO-SETUP-002] background download can continue without submitting twice", async () => {
    fake.recommendation.mockResolvedValue({ ...ready(0), combo: { ...ready(0).combo, installed: [], in_progress: ["siglip@fp16"] } });
    open();
    click(/開始|get started/i);
    const card = await screen.findByTestId("plan-card");
    expect(card.textContent).not.toMatch(installed);
    expect(card.textContent).toMatch(/下載中|downloading/i);
    click(/繼續選擇|continue to folder/i);
    await screen.findByTestId("pick-folder");
    expect(fake.installCombo).not.toHaveBeenCalled();
  });
  it("[STUDIO-SETUP-003] an accepted batch with blockers is not a completed setup", async () => {
    fake.recommendation.mockResolvedValue({ ...ready(9000), combo: { ...ready(9000).combo, variants: ["siglip@fp16", "siglip@fp32"] } });
    fake.installCombo.mockResolvedValue({ operations: ["op"], blocked: [disk] });
    open();
    click(/開始|get started/i);
    await screen.findByTestId("plan-card");
    click(/開始下載|start download/i);
    const issue = await screen.findByRole("alert");
    expect(issue.textContent).toMatch(/空間不足|not enough space/i);
    expect(issue.textContent).toContain("siglip@fp16");
    expect(issue.textContent).toMatch(/1/);
    expect(screen.queryByTestId("pick-folder")).toBeNull();
    expect(screen.queryByRole("button", { name: /開始下載|start download/i })).toBeNull();
    expect(screen.getByRole("link", { name: /管理模型|manage models/i }).getAttribute("href")).toBe("/models");
    click(/重新檢查|check again/i);
    await screen.findByRole("button", { name: /開始下載|start download/i });
    expect(fake.recommendation).toHaveBeenCalledTimes(2);
    expect(fake.installCombo).toHaveBeenCalledTimes(1);
  });
  it("[STUDIO-SETUP-004] a failed model detail lookup can be retried", async () => {
    fake.recommendation.mockResolvedValue({ ...ready(9000), combo: { ...ready(9000).combo, variants: ["vlm@q4"] } });
    fake.model.mockRejectedValueOnce(new Error("private")).mockResolvedValueOnce({ display_name: "My model", variants: [] });
    open();
    click(/開始|get started/i);
    await screen.findByTestId("plan-card");
    const retry = await screen.findByRole("button", { name: /重查相容性|retry compatibility/i });
    expect(screen.queryByTestId("compat-loading")).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText(/My model/)).toBeTruthy();
    expect(fake.installCombo).not.toHaveBeenCalled();
  });
});
