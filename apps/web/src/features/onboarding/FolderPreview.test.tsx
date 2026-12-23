import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const fake = vi.hoisted(() => ({
  roots: vi.fn(), recommendation: vi.fn(), installCombo: vi.fn(), operations: vi.fn(), createSource: vi.fn(),
  scanSource: vi.fn(), scanPreview: vi.fn(), buckets: vi.fn(), indexVideos: vi.fn(),
}));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api: fake }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, search, children }: { to: string; search?: { source?: string }; children: ReactNode }) =>
    <a href={to + (search?.source ? "?source=" + search.source : "")}>{children}</a>,
}));
vi.mock("../../components/FolderPicker", () => ({
  FolderPicker: ({ onPick }: { onPick: (root: string, path: string) => void }) =>
    <button onClick={() => onPick("photos", "Trip")}>Pick Trip</button>,
}));
import { Welcome } from "./Welcome";

const empty = { status: "done", photo_count: 0, video_count: 0, assets: [] };
const pick = () => fireEvent.click(screen.getByRole("button", { name: "Pick Trip" }));
const click = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
async function start({ multi = false, download = false } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  qc.setQueryData(["capabilities"], { single_user: !multi });
  fake.recommendation.mockResolvedValue({
    mode: "standard", hardware: { os: "windows", gpu: "", ram_gb: 32 },
    combo: { variants: ["siglip@fp16"], packs: [], download_bytes: download ? 5000 : 0, download_minutes: 1,
      installed: download ? [] : ["siglip@fp16"], blocked: [], in_progress: [] },
    licenses: ["Apache-2.0"], warnings: [],
  });
  fake.installCombo.mockResolvedValue({ operations: ["new-operation"], blocked: [] });
  render(<QueryClientProvider client={qc}><Welcome /></QueryClientProvider>);
  click(/開始/);
  await screen.findByTestId("plan-card");
  click(download ? /開始下載/ : /繼續選擇/);
  await screen.findByText("Pick Trip");
}

describe("only the folder being scanned", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    await i18n.changeLanguage("zh-TW");
    fake.roots.mockResolvedValue([{ worker_id: "local", alias: "photos", mode: "ro" }]);
    fake.operations.mockResolvedValue([]);
    fake.createSource.mockResolvedValue({ id: "new" });
    fake.scanSource.mockResolvedValue({ task_id: "job1" });
    fake.scanPreview.mockResolvedValue(empty);
    fake.buckets.mockResolvedValue({ buckets: [] });
  });
  it("[STUDIO-SETUP-007] scopes the wall to a source and task, then stops polling", async () => {
    fake.scanPreview.mockResolvedValue({ ...empty, photo_count: 70, video_count: 2, assets: [{ id: "new-a", ch: null }] });
    await start();
    pick();
    await screen.findByTestId("scan-collage");
    expect(fake.buckets).not.toHaveBeenCalled();
    await waitFor(() => expect(fake.scanPreview).toHaveBeenCalledWith("new", "job1"));
    expect(screen.getByTestId("scan-collage").querySelector("img")?.src).toContain("new-a");
    expect(screen.getByText(/70 張照片/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /影片/ }).getAttribute("href")).toBe("/videos?source=new");
    expect(screen.getByRole("link", { name: "整理這些照片" })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(fake.scanPreview).toHaveBeenCalledTimes(1);
    expect(fake.indexVideos).not.toHaveBeenCalled();
  });
  it("[STUDIO-SETUP-008] offers the relevant next step for video-only folders", async () => {
    fake.scanPreview.mockResolvedValue({ ...empty, video_count: 4 });
    await start();
    pick();
    expect((await screen.findByRole("link", { name: /影片/ })).getAttribute("href")).toBe("/videos?source=new");
    expect(screen.queryByRole("link", { name: "整理這些照片" })).toBeNull();
    expect(screen.queryByText(/掃描中/)).toBeNull();
    click(/選擇其他資料夾/);
    expect(await screen.findByText("Pick Trip")).toBeTruthy();
    expect(fake.indexVideos).not.toHaveBeenCalled();
  });
  it.each([false, true])("[STUDIO-SETUP-008] empty or restricted results are terminal, multi=%s", async (multi) => {
    fake.scanPreview.mockResolvedValue({ ...empty, video_count: multi ? 2 : 0 });
    await start({ multi });
    pick();
    await screen.findByText(/沒有找到可瀏覽的照片/);
    expect(screen.queryByRole("link", { name: /影片|整理這些照片/ })).toBeNull();
    expect(screen.queryByText(/掃描中/)).toBeNull();
  });
  it("[STUDIO-SETUP-009] retries a failed scan on the same source without registering it twice", async () => {
    fake.scanSource.mockRejectedValueOnce(new Error("secret-folder"));
    await start();
    pick();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("secret-folder");
    click(/重新掃描/);
    await screen.findByText(/沒有找到可瀏覽的照片/);
    expect(fake.createSource).toHaveBeenCalledTimes(1);
    expect(fake.scanSource).toHaveBeenCalledTimes(2);
  });
  it("[STUDIO-SETUP-009] checking progress does not start another scan", async () => {
    fake.scanPreview.mockRejectedValueOnce(new Error("private")).mockResolvedValueOnce({ ...empty, status: "error" });
    await start();
    pick();
    await screen.findByRole("alert");
    click(/重查進度/);
    await screen.findByRole("button", { name: /重新掃描/ });
    expect(fake.scanSource).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("private");
    click(/重新掃描/);
    await screen.findByText(/沒有找到可瀏覽的照片/);
    expect(fake.scanSource).toHaveBeenCalledTimes(2);
  });
  it("[STUDIO-SETUP-009] single submission while a source is being registered", async () => {
    fake.createSource.mockReturnValue(new Promise(() => {}));
    await start();
    pick();
    await screen.findByText(/正在加入資料夾/);
    expect(screen.queryByText("Pick Trip")).toBeNull();
    expect(fake.createSource).toHaveBeenCalledTimes(1);
  });
  it("[STUDIO-SETUP-010] can recheck a temporarily unavailable download list without resubmitting", async () => {
    fake.operations.mockRejectedValueOnce(new Error("sensitive")).mockResolvedValue([{ type: "model.download", status: "running", id: "new-operation", subject: { id: "siglip@fp16" } }]);
    await start({ download: true });
    fireEvent.click(await screen.findByRole("button", { name: /重查下載/ }));
    await screen.findByText("SigLIP2");
    expect(fake.installCombo).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("sensitive");
  });
  it("[STUDIO-SETUP-010] unrelated old errors do not become onboarding failures", async () => {
    const failed = { type: "model.download", status: "failed", error: { code: "MODEL_MISSING", fixes: [] } };
    fake.operations.mockResolvedValue([
      { ...failed, id: "past", subject: { id: "older-model@q4" } },
      { ...failed, id: "new-operation", subject: { id: "siglip@fp16" } },
    ]);
    await start({ download: true });
    await screen.findByText("SigLIP2");
    expect(screen.queryByText("older-model")).toBeNull();
    expect(screen.getByRole("link", { name: /管理模型/ }).getAttribute("href")).toBe("/models");
  });
  it("[STUDIO-SETUP-011] 回歸：a download that cannot reach the network keeps its fixes (retry, mirror, proxy), not the reason alone", async () => {
    // the card was given the code and its params only: a reason with nothing to do about it (invariant 8, E2E-A-004)
    const fixes = [{ type: "retry" }, { type: "open_settings", target: "mirrors" }, { type: "open_settings", target: "proxy" }];
    fake.operations.mockResolvedValue([{
      type: "model.download", status: "waiting", id: "new-operation", subject: { id: "siglip@fp16" },
      error: { code: "NET_UNREACHABLE", params: { host: "huggingface.co" }, fixes },
    }]);
    await start({ download: true });
    const card = await screen.findByRole("group", { name: /無法連線/ });
    const names = Array.from(card.querySelectorAll("button")).map((b) => b.textContent);
    expect(names).toEqual(["重試", "設定鏡像", "設定代理"]);
    const before = fake.operations.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "重試" })); // retries are automatic (06 §2.9): look again now
    await waitFor(() => expect(fake.operations.mock.calls.length).toBeGreaterThan(before));
    expect(fake.installCombo).toHaveBeenCalledTimes(1);
  });
});
