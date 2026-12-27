// Adversarial review 2026-12-27 (models: clear 4, motion 3, trust 4): the list said only 「下載中」, a download that
// could not reach the network said nothing, nothing could be paused, and two rows in 活動 were both 「下載模型」.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ ops: [] as Record<string, unknown>[], calls: [] as string[], progress: [] as string[], installed: ["siglip@f16"] as string[], ram: 64, bytes: 4_000_000 }));
beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});
beforeEach(() => {
  s.calls = [];
  s.progress = [];
  s.installed = [];
});
vi.mock("@tanstack/react-router", () => ({ Link: ({ children, to }: { children: React.ReactNode; to?: string }) => <a href={to}>{children}</a> }));
vi.mock("./CaptionIndex", () => ({ CaptionIndex: () => null }));
const v = (key: string) => ({
  id: key.split("@")[1], key, pin_state: "pinned", trust_remote_code: false, runtime: "onnx", size_bytes: 4_000_000, size_estimated: false,
  vram_gb: {}, ram_gb: null, compat: { level: "ok", reasons: [], vram: key.startsWith("qwen") ? { need_gb: 9.1, total_gb: 16 } : null }, verification: "verified",
  installation: s.installed.includes(key) ? { id: `i-${key}`, status: "installed" } : null, perf: { basis: "prior", prior: null },
});
const model = (id: string, name: string, key: string) => ({ id, display_name: name, kind: "vlm", capabilities: [], license: { spdx: "Apache-2.0" }, best_variant: key.split("@")[1], variants: [v(key)] });
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    roots: async () => [{ worker_id: "w", alias: "photos", mode: "ro" }],
    faceSettings: async () => ({ enabled: false }),
    models: async () => ({ items: [model("qwen", "Qwen3-VL 8B", "qwen@q4"), model("siglip", "SigLIP2", "siglip@f16")] }),
    model: async () => model("qwen", "Qwen3-VL 8B", "qwen@q4"),
    modelSelection: async () => null,
    recommendation: async () => ({
      mode: "standard", hardware: { os: "windows", gpu: "Example GPU", vram_gb: 16, ram_gb: s.ram },
      combo: { variants: ["qwen@q4", "siglip@f16"], packs: [], download_bytes: s.bytes, download_minutes: 1, installed: s.installed, in_progress: s.progress, blocked: [] },
    }),
    operations: async () => s.ops,
    pauseOp: async (id: string) => { s.calls.push(`pause ${id}`); s.ops = s.ops.map((o) => (o.id === id ? { ...o, status: "paused" } : o)); },
    resumeOp: async (id: string) => { s.calls.push(`resume ${id}`); },
    cancelOp: async (id: string) => { s.calls.push(`cancel ${id}`); },
    installCombo: async (_w: string, variants: string[]) => { s.calls.push(`install ${variants.join(",")}`); return { operations: [], blocked: [] }; },
    preflightFull: async (action: string) => { s.calls.push(action); return { ready: true, blockers: [] }; },
    removeInstallation: async (w: string, id: string) => { s.calls.push(`remove ${w} ${id}`); return { operation_id: "r1", freed_bytes: 4_000_000 }; },
  },
}));

import { DownloadControl } from "./DownloadControl";
import { ModelCard, ModelsPage } from "./ModelsPage";

const op = (over: Record<string, unknown> = {}) => ({
  id: "d1", type: "model.download", status: "running", subject: { kind: "variant", id: "qwen@q4" }, worker_id: "w",
  progress: { done: 1_000_000, total: 4_000_000, unit: "bytes" }, waiting_reason: null, error: null, ...over,
});
const draw = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const OFFLINE = { status: "waiting", waiting_reason: "NET_UNREACHABLE", error: { code: "NET_UNREACHABLE", params: { host: "huggingface.co" }, fixes: [] } };

describe("one download", () => {
  it("[MDL-UI-020] 進度、已下載的量、暫停", async () => {
    s.ops = [op()];
    draw(<DownloadControl op={op() as never} name="Qwen3-VL 8B" />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
    expect(screen.getByTestId("download-amount").textContent).toBe("1 MB / 4 MB");
    fireEvent.click(screen.getByRole("button", { name: "暫停下載 Qwen3-VL 8B" }));
    await waitFor(() => expect(s.calls).toEqual(["pause d1"]));
  });

  it("[MDL-UI-020] 暫停中可以繼續", async () => {
    draw(<DownloadControl op={op({ status: "paused" }) as never} name="Qwen3-VL 8B" />);
    expect(screen.queryByRole("button", { name: /暫停下載/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "繼續下載 Qwen3-VL 8B" }));
    await waitFor(() => expect(s.calls).toEqual(["resume d1"]));
  });

  it("[MDL-UI-028] 回歸：暫停後馬上按「繼續」要送出：等清單重新讀取的時候按了沒反應", async () => {
    const client = new QueryClient();
    client.invalidateQueries = (() => new Promise(() => {})) as never; // the lists are still being read again
    const show = (o: Record<string, unknown>) => <QueryClientProvider client={client}><DownloadControl op={op(o) as never} name="Qwen3-VL 8B" /></QueryClientProvider>;
    const view = render(show({}));
    fireEvent.click(screen.getByRole("button", { name: /^暫停下載/ }));
    await waitFor(() => expect(s.calls).toEqual(["pause d1"]));
    view.rerender(show({ status: "paused" }));
    fireEvent.click(screen.getByRole("button", { name: /^繼續下載/ }));
    await waitFor(() => expect(s.calls).toEqual(["pause d1", "resume d1"]));
  });

  it("[MDL-UI-021] 取消前先問，並說已下載的部分會刪除", async () => {
    draw(<DownloadControl op={op() as never} name="Qwen3-VL 8B" />);
    fireEvent.click(screen.getByRole("button", { name: "取消下載 Qwen3-VL 8B" }));
    expect(s.calls).toEqual([]);
    expect(screen.getByRole("group", { name: "取消下載 Qwen3-VL 8B？" }).textContent).toContain("已下載的 1 MB 會刪除");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "不要取消" }));
    fireEvent.click(screen.getByRole("button", { name: "確定取消" }));
    await waitFor(() => expect(s.calls).toEqual(["cancel d1"]));
  });

  it("[MDL-UI-022] 連不上網路時說明原因、可以立即重試、帶到環境檢查", async () => {
    s.ops = [op(OFFLINE)];
    draw(<DownloadControl op={op(OFFLINE) as never} name="Qwen3-VL 8B" />);
    const why = screen.getByRole("status");
    expect(why.textContent).toContain("huggingface.co");
    expect(why.textContent).toContain("會自動再試");
    expect(screen.getByText("環境檢查").closest("a")?.getAttribute("href")).toBe("/system/doctor");
    fireEvent.click(screen.getByRole("button", { name: "立即重試下載 Qwen3-VL 8B" }));
    await waitFor(() => expect(s.calls).toEqual(["pause d1", "resume d1"])); // a new attempt at once
  });
});

describe("the models page", () => {
  it("[MDL-UI-023] 清單的每一列有自己的進度；取消掉一個之後可以補下載", async () => {
    s.ops = [op()];
    s.progress = ["qwen@q4"];
    draw(<ModelsPage />);
    const row = (await screen.findByText("Qwen3-VL 8B")).closest("tr")!;
    await waitFor(() => expect(within(row).getByRole("progressbar")).toBeTruthy());
    const other = screen.getByText("SigLIP2").closest("tr")!;
    expect(within(other).queryByRole("progressbar")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "下載其餘 1 個模型" }));
    await waitFor(() => expect(s.calls).toContain("install siglip@f16"));
  });

  it("[MDL-UI-027] 推薦說得出理由：需要多少顯示記憶體、這台有多少；不知道記憶體大小時不寫 0 GB", async () => {
    s.ops = [];
    s.ram = 0;
    draw(<ModelsPage />);
    const row = (await screen.findByText("Qwen3-VL 8B")).closest("tr")!;
    await waitFor(() => expect(row.textContent).toContain("約需 9.1 GB 顯示記憶體，這台有 16 GB"));
    expect(document.body.textContent).toContain("VRAM 16 GB");
    expect(document.body.textContent).not.toContain("RAM 0 GB");
    s.ram = 64;
  });

  it("[MDL-UI-029] 回歸：唯一的下載已暫停時，推薦卡不說「下載中」", async () => {
    s.ops = [op({ status: "paused" })];
    s.progress = ["qwen@q4"];
    s.installed = ["siglip@f16"];
    s.bytes = 0; // the server counts only what is not on its way
    draw(<ModelsPage />);
    const card = (await screen.findByText(/Example GPU/)).closest(".model-hardware")!;
    await waitFor(() => expect(card.textContent).toContain("已暫停"));
    expect(card.textContent).not.toContain("下載中");
    s.bytes = 4_000_000;
  });

  it("[MDL-UI-024] 已安裝的版本可以移除：先問、說會空出多少，再移除", async () => {
    s.ops = [];
    s.installed = ["qwen@q4"];
    draw(<ModelCard modelId="qwen" />);
    fireEvent.click(await screen.findByRole("button", { name: "移除 q4" }));
    expect(s.calls.filter((c) => c.startsWith("remove"))).toEqual([]);
    expect(screen.getByRole("group", { name: "移除 q4？" }).textContent).toContain("4 MB");
    fireEvent.click(screen.getByRole("button", { name: "確定移除" }));
    await waitFor(() => expect(s.calls).toContain("remove w i-qwen@q4"));
  });
});
