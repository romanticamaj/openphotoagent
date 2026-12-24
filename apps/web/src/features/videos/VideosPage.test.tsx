import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { VideosPage } from "./VideosPage";
import { ActivityCenter } from "../activity/ActivityCenter";

const m = vi.hoisted(() => ({
  nav: vi.fn(), videos: vi.fn(), sources: vi.fn(), operations: vi.fn(), videoEstimate: vi.fn(), indexVideos: vi.fn(),
  roots: vi.fn(), prepareVideoCopy: vi.fn(), videoCopyStatus: vi.fn(), cancelOp: vi.fn(), resumeOp: vi.fn(), pauseOp: vi.fn(), videosSkipped: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => m.nav,
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: m,
}));
vi.mock("../../components/FolderPicker", () => ({
  FolderPicker: ({ title }: { title: string }) => <h2>{title}</h2>,
}));
// What the API really sends (VID-COPY-017)
const real = JSON.parse(readFileSync(join(import.meta.dirname, "../../../../../fixtures/golden/video-copy/responses.json"), "utf8"));
const clip = {
  id: "v1", source_id: "s1", root_alias: "Travel", rel_path: "sea/a.mp4", name: "a.mp4",
  size_bytes: 1024, duration_ms: 3000, modified_at: "2026-12-01T10:20:00Z",
  frames_ms: [300, 1500, 2700], match: "visual", at_ms: 1500,
};
const results = { items: [clip], total: 1, indexed: 1, previewed: 1, embedded: 1, visual_status: "available" };
const empty = { items: [], total: 0, indexed: 0, previewed: 0, embedded: 0, visual_status: "unused" };
const show = (props = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
    <VideosPage {...props} />
  </QueryClientProvider>
);
const request = vi.fn();
const release = vi.fn();
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  sessionStorage.clear();
  m.sources.mockResolvedValue([{ id: "s1", root_alias: "Travel", sub_path: "sea" }]);
  m.videos.mockResolvedValue(results);
  m.operations.mockResolvedValue([]);
  m.videoEstimate.mockResolvedValue({ expected_files: 42, estimated_seconds: 8, ffmpeg: false, embedding: false });
  m.indexVideos.mockResolvedValue({ operation_id: "op1", task_id: "t1" });
  vi.stubGlobal("fetch", request.mockImplementation(async () => new Response("frame", { headers: { "Content-Type": "image/webp" } })));
  URL.createObjectURL = vi.fn(() => "blob:clip");
  URL.revokeObjectURL = release;
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete window.__OPA_PLATFORM__;
});

describe("video library", () => {
  const ready = { ...clip, worker_id: "local", generation: "g1", copy_ready: true, matched_at_ms: 300 };
  it("[VID-DRAFT-UI-006] activity reopens a draft and a paused preparation can be cancelled", async () => {
    const open = vi.fn();
    const recent = [{ id: "op", type: "video.copy.prepare", status: "succeeded", subject: { kind: "task", id: "op" } }];
    const drawer = render(<ActivityCenter open onClose={vi.fn()} recent={recent} ops={[]} onOpenVideoDraft={open} />);
    fireEvent.click(screen.getByRole("button", { name: /準備影片複製草稿/ }));
    expect(open).toHaveBeenCalledWith("op");
    drawer.unmount();
    // bytes, as the API says (回歸: 「125664196 / 218077335 支影片」)
    m.videoCopyStatus.mockResolvedValue({ ...real.preparing, status: "paused", done: 125_664_196, total: 218_077_335 });
    show({ prepare: "op" });
    expect((await screen.findByText(/正在核對影片/)).textContent).toBe("正在核對影片 126 MB / 218 MB");
    fireEvent.click(screen.getByRole("button", { name: "取消準備" }));
    await waitFor(() => expect(m.cancelOp).toHaveBeenCalledWith("op"));
    expect(m.prepareVideoCopy).not.toHaveBeenCalled();
    expect(m.nav).not.toHaveBeenCalled();
  });
  const writable = { worker_id: "local", alias: "sorted", mode: "rw" };
  const choose = async () => fireEvent.click(await screen.findByRole("checkbox", { name: /選取影片.*a.mp4/ }));
  const openDraft = async () => {
    m.videos.mockResolvedValue({ ...results, items: [ready] });
    show();
    await choose();
    fireEvent.click(screen.getByRole("button", { name: /複製 1 支影片/ }));
    return await screen.findByRole("dialog");
  };
  it("[VID-DRAFT-UI-001] keeps playback separate, blocks missing previews and other devices, and keeps the selection for another query", async () => {
    m.videos.mockResolvedValue({ ...results, total: 3, items: [ready,
      { ...ready, id: "v2", name: "b.mp4", worker_id: "second" },
      { ...ready, id: "v3", name: "c.mp4", frames_ms: [], copy_ready: false },
    ] });
    const qc = new QueryClient();
    const view = (q: string) => <QueryClientProvider client={qc}><VideosPage q={q} /></QueryClientProvider>;
    const page = render(view("a"));
    await choose();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("checkbox", { name: /選取影片.*b.mp4/ }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("checkbox", { name: /選取影片.*c.mp4/ }).getAttribute("aria-disabled")).toBe("true");
    page.rerender(view("b"));
    await screen.findByRole("checkbox", { name: /選取影片.*a.mp4/ });
    // looking for the next one does not lose the first (ADR-0089): also when it is not among the results
    expect(screen.getByRole("button", { name: /複製 1 支影片/ })).toBeTruthy();
    m.videos.mockResolvedValue({ ...results, items: [], total: 0 });
    page.rerender(view("c"));
    await screen.findByText("沒有符合的影片");
    expect(screen.getByRole("button", { name: /複製 1 支影片/ })).toBeTruthy();
    expect(screen.getByText(/1 支不在目前的結果/)).toBeTruthy();
    m.videos.mockResolvedValue({ ...results, items: [{ ...ready, generation: "newer" }] });
    page.rerender(view("d"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/有變動/); // the file was indexed anew
    fireEvent.click(screen.getByRole("button", { name: "清除影片選取" }));
    expect(screen.queryByRole("button", { name: /複製 1 支影片/ })).toBeNull();
  });
  it("[VID-DRAFT-UI-002] limits an explicit selection to 20 and never exposes copying in the demo", async () => {
    const items = Array.from({ length: 21 }, (_, n) => ({ ...ready, id: String(n), name: n + ".mp4" }));
    m.videos.mockResolvedValue({ ...results, total: 21, items });
    const page = show();
    const boxes = await screen.findAllByRole("checkbox", { name: /選取影片/ });
    for (const box of boxes) fireEvent.click(box);
    expect(screen.getByRole("button", { name: /複製 20 支影片/ })).toBeTruthy();
    expect((boxes[20] as HTMLInputElement).checked).toBe(false);
    page.unmount();
    document.documentElement.dataset.opaDemo = "readonly";
    try {
      show();
      await screen.findByText("0.mp4");
      expect(screen.queryByRole("checkbox", { name: /選取影片/ })).toBeNull();
    } finally { delete document.documentElement.dataset.opaDemo; }
  });
  it("[VID-DRAFT-UI-003] only writable same-device roots, explicit ambiguous choice and a single safe name", async () => {
    m.roots.mockResolvedValue([writable, { ...writable, alias: "out" }, { ...writable, alias: "else", worker_id: "other" },
      { ...writable, alias: "readonly", mode: "ro" }]);
    const d = within(await openDraft());
    await d.findByRole("option", { name: "sorted" });
    expect(d.getAllByRole("option")).toHaveLength(3);
    const create = d.getByRole("button", { name: "準備複製草稿" });
    expect(create.getAttribute("aria-disabled")).toBe("true");
    fireEvent.change(d.getByRole("combobox"), { target: { value: "out" } });
    fireEvent.change(d.getByRole("textbox"), { target: { value: "a/b" } });
    fireEvent.click(create);
    expect(m.prepareVideoCopy).not.toHaveBeenCalled();
    fireEvent.change(d.getByRole("textbox"), { target: { value: "旅行" } });
    expect(d.getByText(/out\/旅行\/2026\/12\/a.mp4/)).toBeTruthy();
    fireEvent.click(d.getByRole("radio", { name: /同一個資料夾/ }));
    expect(d.getByText(/out\/旅行\/a.mp4/)).toBeTruthy();
  });
  it("[VID-DRAFT-UI-004] uses the matching frame, not the cover, and opens the draft only once", async () => {
    m.roots.mockResolvedValue([writable]);
    m.prepareVideoCopy.mockResolvedValue({ operation_id: "op" });
    m.videoCopyStatus.mockResolvedValue({ status: "done", plan_id: "p", done: 1, total: 1 });
    const d = within(await openDraft());
    await d.findByRole("option", { name: "sorted" });
    fireEvent.change(d.getByRole("textbox"), { target: { value: "Trip" } });
    const button = d.getByRole("button", { name: "準備複製草稿" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(m.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p" } }));
    expect(m.prepareVideoCopy).toHaveBeenCalledTimes(1);
    expect(m.prepareVideoCopy).toHaveBeenCalledWith({
      items: [{ video_id: "v1", generation: "g1", at_ms: 300 }],
      target: { root_alias: "sorted", sub_path: "Trip" }, layout: "by-date",
    });
  });
  it("[VID-DRAFT-UI-005] shows a changed source, never navigates to an invalid plan", async () => {
    m.roots.mockResolvedValue([writable]);
    m.prepareVideoCopy.mockResolvedValue({ operation_id: "op" });
    m.videoCopyStatus.mockResolvedValue({ status: "failed", error: "VIDEO_SOURCE_CHANGED", plan_id: null });
    const d = within(await openDraft());
    await d.findByRole("option", { name: "sorted" });
    fireEvent.click(d.getByRole("button", { name: "準備複製草稿" }));
    expect(await d.findByText(/來源影片已變更/)).toBeTruthy();
    expect(m.nav).not.toHaveBeenCalled();
  });
  it("[STUDIO-QUERY-002] a slower earlier folder finishing invalidates an active search", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const index = (source_id: string, status: string) => ({
      id: source_id, type: "video.index", status, subject: { source_id }, progress: { done: 1, total: 2 },
    });
    m.sources.mockResolvedValue([{ id: "s1", root_alias: "A", sub_path: "" }, { id: "s2", root_alias: "B", sub_path: "" }]);
    m.operations.mockResolvedValue([index("s2", "succeeded"), index("s1", "running")]);
    render(<QueryClientProvider client={qc}><VideosPage q="沿海" /></QueryClientProvider>);
    await screen.findByRole("progressbar");
    await screen.findByText("a.mp4");
    m.videos.mockResolvedValue({ ...results, items: [{ ...clip, name: "new.mp4" }] });
    qc.setQueryData(["operations", "video.index"], [index("s2", "succeeded"), index("s1", "succeeded")]);
    expect(await screen.findByText("new.mp4")).toBeTruthy();
  });
  it("[STUDIO-QUERY-003] a different folder cannot hide a pause or resurrect a superseded failure", async () => {
    m.sources.mockResolvedValue([{ id: "s1", root_alias: "A", sub_path: "sea" }, { id: "s2", root_alias: "B", sub_path: "" }]);
    m.operations.mockResolvedValue([
      { id: "new", type: "video.index", status: "succeeded", subject: { source_id: "s2" } },
      { id: "paused", type: "video.index", status: "paused", subject: { source_id: "s1" } },
      { id: "old", type: "video.index", status: "failed", subject: { source_id: "s2" } },
    ]);
    show();
    expect(await screen.findByText(/A\/sea.*索引已暫停/)).toBeTruthy();
    expect(screen.queryByText(/B.*失敗/)).toBeNull();
  });
  it("[VID-UI-020] keeps folder, query and inclusive end day when changing the date source and suggesting frames", async () => {
    const params = { q: "窗邊的貓", source: "s1", from: "2024-01-01", to: "2024-02-29" };
    const initial = show(params);
    const basis = await screen.findByRole("combobox", { name: "日期依據" }) as HTMLSelectElement;
    expect(basis.value).toBe("modified");
    fireEvent.change(basis, { target: { value: "created" } });
    expect(m.nav).toHaveBeenLastCalledWith({ to: "/videos", search: { ...params, date_basis: "created" } });
    initial.unmount();
    m.videos.mockClear();
    show({ ...params, date_basis: "created" });
    await screen.findByText("a.mp4");
    expect(screen.getByLabelText("建立日期至")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "再找更多相似畫面" }));
    await waitFor(() => expect(m.videos).toHaveBeenCalledTimes(2));
    for (const [q] of m.videos.mock.calls) {
      expect(q).toMatchObject({ q: params.q, source_id: "s1", from: params.from, to: "2024-03-01", date_basis: "created" });
    }
    expect(m.videos.mock.calls[1][0].suggest).toBe(true);
  });
  it("[VID-UI-021] names the chosen date and the fallback and keeps the calendar day in the source timezone", async () => {
    m.videos.mockResolvedValue({ ...results, total: 2, indexed: 2, items: [
      { ...clip, match: "date", created_at: "2025-01-01T00:15:00+14:00", created_source: "stream", date_source: "created" },
      { ...clip, name: "b.mp4", id: "v2", match: "date", created_at: null, date_source: "modified" },
    ] });
    show({ q: "2025", date_basis: "best" });
    const first = await screen.findByRole("button", { name: /a\.mp4/ });
    const second = screen.getByRole("button", { name: /b\.mp4/ });
    expect(first.textContent).toContain("建立日期符合");
    expect(first.querySelector("time")?.textContent).toMatch(/建立.*2025年1月1日/);
    expect(second.textContent).toContain("修改日期符合");
    expect(second.querySelector("time")?.textContent).toMatch(/修改.*2026年12月1日/);
    expect(screen.getByText(/缺少建立日期時/)).toBeTruthy();
    fireEvent.click(first);
    const modal = within(screen.getByRole("dialog"));
    expect(modal.getByText(/2025年1月1日.*視訊軌/)).toBeTruthy();
    expect(modal.getByText("2026年12月1日")).toBeTruthy();
    expect(modal.getByText(/不一定是拍攝日期/)).toBeTruthy();
  });
  it("[VID-UI-022] refuses a malformed date basis and offers a scoped recovery for clips without creation tags", async () => {
    const invalid = show({ date_basis: "unknown" });
    expect(await screen.findByText(/請確認影片日期依據/)).toBeTruthy();
    expect(m.videos).not.toHaveBeenCalled();
    invalid.unmount();
    m.videos.mockResolvedValue({ ...results, items: [], total: 0 });
    show({ date_basis: "created", from: "2025-02-01", source: "s1", q: "列車", visual: false });
    fireEvent.click(await screen.findByRole("button", { name: "納入只有修改日期的影片" }));
    expect(m.nav).toHaveBeenLastCalledWith({ to: "/videos", search: {
      date_basis: "best", from: "2025-02-01", source: "s1", q: "列車", visual: false,
    } });
    expect(m.indexVideos).not.toHaveBeenCalled();
  });
  it("[VID-UI-018] gives the decode failure on the tile and shows compact details without an empty player", async () => {
    m.videos.mockResolvedValue({ ...results, previewed: 0, embedded: 0, items: [
      { ...clip, match: "all", frames_ms: [], at_ms: null, sample_target: 1, preview_issue: "decode_failed" },
    ] });
    show();
    const tile = await screen.findByRole("button", { name: /a\.mp4/ });
    expect(tile.textContent).toContain("無法解碼影片");
    fireEvent.click(tile);
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector(".film-stage")).toBeNull();
    expect(within(dialog).getByText(/0 \/ 1/)).toBeTruthy();
    expect(within(dialog).getByText(/格式不受支援或影片無法解碼/)).toBeTruthy();
    expect(within(dialog).queryByText(/如何啟用預覽/)).toBeNull();
    expect(within(dialog).getByText("Travel/sea/a.mp4")).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(document.activeElement).toBe(tile);
  });
  it.each([
    ["decoder_missing", "缺少 FFmpeg 或 FFprobe"],
    ["decoder_unsupported", "需要更新 FFmpeg"],
  ])("[VID-UI-019] explains %s on the tile and shows repair steps inside the preview on demand", async (issue, label) => {
    m.videos.mockResolvedValue({ ...results, previewed: 0, embedded: 0, items: [
      { ...clip, match: "all", frames_ms: [], at_ms: null, preview_issue: issue },
    ] });
    show();
    const tile = await screen.findByRole("button", { name: /a\.mp4/ });
    expect(tile.textContent).toContain(label);
    fireEvent.click(tile);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryByText(/winget install/)).toBeNull();
    fireEvent.click(dialog.getByText(/如何啟用預覽/));
    expect(await dialog.findByText(/ffprobe.*fd/)).toBeTruthy();
    expect(dialog.getByText(/完整退出/)).toBeTruthy();
    expect(m.indexVideos).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
  it("[VID-UI-008] reports incomplete frame coverage, failed local embedding and missing decoder features", async () => {
    m.videos.mockResolvedValue({ ...results, items: [{ ...clip, sample_target: 9, preview_issue: "partial", visual_issue: "model_failed" }] });
    m.videoEstimate.mockResolvedValue({ expected_files: 1, estimated_seconds: 2, ffmpeg: false, decoder_issue: "decoder_unsupported", embedding: false });
    show();
    fireEvent.click(await screen.findByRole("button", { name: /a\.mp4/ }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/3 \/ 9/)).toBeTruthy();
    expect(dialog.getByText(/部分時間點/)).toBeTruthy();
    expect(dialog.getByText(/本機模型未能/)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "管理索引" }));
    expect(await screen.findByText(/FFmpeg.*版本/)).toBeTruthy();
  });
  it("[VID-UI-010] never widens an unavailable folder or issues a broken date query", async () => {
    const first = show({ from: "2024-02-30" });
    expect(await screen.findByText(/請確認日期範圍/)).toBeTruthy();
    expect(m.videos).not.toHaveBeenCalled();
    first.unmount();
    show({ source: "removed" });
    expect(await screen.findByText(/找不到指定的資料夾/)).toBeTruthy();
    expect(m.videos.mock.calls.every(([value]) => value.source_id === "removed")).toBe(true);
    expect(m.videoEstimate).not.toHaveBeenCalled();
    expect(screen.queryByText("a.mp4")).toBeNull();
  });
  it("[STUDIO-DEMO-008] keeps indexed search results but never offers re-indexing", async () => {
    document.documentElement.dataset.opaDemo = "readonly";
    try {
      m.videos.mockResolvedValue(results);
      show();
      expect(await screen.findByText("a.mp4")).toBeTruthy();
      expect(screen.queryByRole("button", { name: i18n.t("film.manage") })).toBeNull();
      expect(m.videoEstimate).not.toHaveBeenCalled();
    } finally {
      delete document.documentElement.dataset.opaDemo;
    }
  });
  it("[VID-UI-001] estimates before indexing, even without FFmpeg", async () => {
    m.videos.mockResolvedValue(empty);
    show();
    expect(await screen.findByText(/42 部影片.*8 秒/)).toBeTruthy();
    expect(screen.getByText(/FFmpeg/).textContent).toContain("檔名");
    expect(m.indexVideos).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "建立影片索引" }));
    await waitFor(() => expect(m.indexVideos).toHaveBeenCalledWith("s1"));
  });
  it("[VID-UI-002] previous filters, no source and no index offer different actions", async () => {
    m.sources.mockResolvedValue([]);
    m.videos.mockResolvedValue(empty);
    const first = show();
    expect(await screen.findByText("選擇影片資料夾")).toBeTruthy();
    expect(screen.queryByText("沒有符合的影片")).toBeNull();
    expect(m.videoEstimate).not.toHaveBeenCalled();
    first.unmount();
    m.sources.mockResolvedValue([{ id: "s1", root_alias: "Travel", sub_path: "sea" }]);
    m.videos.mockResolvedValue({ ...results, items: [], total: 0 });
    show({ q: "xyz" });
    expect(await screen.findByText("沒有符合的影片")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除搜尋與篩選" }));
    expect(m.nav).toHaveBeenCalledWith({ to: "/videos", search: {} });
  });
  it("[EMPTY-005] hides date and frame filters until a video is indexed, unless a filter is already set", async () => {
    m.videos.mockResolvedValue(empty);
    const first = show();
    const setup = await screen.findByTestId("empty-state");
    expect(setup.querySelector("h2")?.textContent).toBe("準備你的第一個影片索引");
    expect(setup.querySelector("svg")?.getAttribute("width")).toBe("48");
    await screen.findByText(/42 部影片/);
    expect(screen.queryByLabelText("修改日期從")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "搜尋相似畫面" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull(); // one folder: nothing to choose
    first.unmount();
    m.sources.mockResolvedValue([{ id: "s1", root_alias: "Travel", sub_path: "sea" }, { id: "s2", root_alias: "Home", sub_path: "" }]);
    const two = show();
    expect(await screen.findByText("先選擇要建立索引的資料夾。")).toBeTruthy();
    expect(screen.getAllByRole("combobox")).toHaveLength(1); // the folder to index is still chosen here
    expect(screen.queryByLabelText("修改日期從")).toBeNull();
    two.unmount();
    show({ from: "2025-01-01" });
    expect(await screen.findByLabelText("修改日期從")).toBeTruthy(); // a filter in the address can be seen and removed
    expect(screen.getByRole("checkbox", { name: "搜尋相似畫面" })).toBeTruthy();
  });
  it("[EMPTY-006] no matching videos is the shared empty state; indexed videos keep every filter", async () => {
    m.videos.mockResolvedValue({ ...results, items: [], total: 0 });
    const none = show({ q: "xyz" });
    const box = await screen.findByTestId("empty-state");
    expect(box.querySelector("h2")?.textContent).toBe("沒有符合的影片");
    expect(box.textContent).toContain("試試較短的關鍵字");
    expect(within(box).getByRole("button", { name: "清除搜尋與篩選" })).toBeTruthy();
    none.unmount();
    m.videos.mockResolvedValue(results);
    show();
    expect(await screen.findByLabelText("修改日期從")).toBeTruthy();
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
  });
  it("[VID-UI-003] keeps the first page and distinguishes a matching frame from a filename", async () => {
    m.videos.mockResolvedValueOnce({ ...results, total: 2, indexed: 2 })
      .mockResolvedValue({ ...results, total: 2, indexed: 2, items: [{ ...clip, id: "v2", name: "b.mp4", match: "name", at_ms: null }] });
    show({ q: "海邊" });
    expect(await screen.findByText("相似畫面 · 00:01.5")).toBeTruthy();
    expect(screen.getByText("00:03")).toBeTruthy();
    expect(screen.getAllByText(/Travel.*sea/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "載入更多影片" }));
    expect(await screen.findByText("b.mp4")).toBeTruthy();
    expect(screen.getByText("a.mp4")).toBeTruthy();
    expect(screen.getByText("檔名符合")).toBeTruthy();
    expect(m.videos).toHaveBeenLastCalledWith(expect.objectContaining({ q: "海邊", offset: 1 }));
  });
  it("[VID-UI-004] opens at the match, supports arrow keys, and restores focus on Escape", async () => {
    show({ q: "海邊" });
    const trigger = await screen.findByRole("button", { name: /a\.mp4/ });
    trigger.focus();
    fireEvent.click(trigger);
    const modal = screen.getByRole("dialog");
    expect(within(modal).getByRole("button", { pressed: true }).textContent).toContain("00:01.5");
    fireEvent.keyDown(modal, { key: "ArrowRight" });
    expect(within(modal).getByRole("button", { pressed: true }).textContent).toContain("00:02.7");
    await waitFor(() => expect(request).toHaveBeenCalledWith("/api/v1/videos/v1/frames/2700", expect.anything()));
    fireEvent.keyDown(modal, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement === trigger).toBe(true);
  });
  it("[VID-UI-005] uses an exclusive upper bound even on leap days without widening folder scope", async () => {
    m.videos.mockResolvedValue({ ...results, visual_status: "unavailable" });
    show({ q: "海邊", source: "s1", from: "2024-02-01", to: "2024-02-29" });
    expect(await screen.findByText(/目前只搜尋檔名/)).toBeTruthy();
    expect(m.videos).toHaveBeenCalledWith(expect.objectContaining({ q: "海邊", source_id: "s1", from: "2024-02-01", to: "2024-03-01" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "搜尋相似畫面" }));
    expect(m.nav).toHaveBeenCalledWith(expect.objectContaining({ to: "/videos", search: expect.objectContaining({ q: "海邊", source: "s1", visual: false, to: "2024-02-29" }) }));
  });
  it("[VID-UI-006] recovers in-flight progress and distinguishes a failed request from zero matches", async () => {
    m.videos.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(empty);
    m.operations.mockResolvedValue([{ id: "op1", type: "video.index", status: "running", subject: { source_id: "s1" }, progress: { done: 3, total: 4 } }]);
    show();
    expect((await screen.findByRole("progressbar")).getAttribute("aria-valuenow")).toBe("75");
    expect(screen.queryByText("沒有符合的影片")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "重試搜尋" }));
    expect(await screen.findByText(/索引尚未完成/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "建立影片索引" })).toBeNull();
  });
  it("[VID-UI-007] keeps bearer and UI proof in headers only and releases a preview on unmount", async () => {
    window.__OPA_PLATFORM__ = { kind: "desktop", backend: async () => ({ baseUrl: "http://localhost:4000", token: "test-only" }) };
    const { unmount } = show();
    await waitFor(() => expect(request).toHaveBeenCalledWith("http://localhost:4000/api/v1/videos/v1/frames/1500",
      expect.objectContaining({ headers: { "X-OPA-UI": "1", Authorization: "Bearer test-only" } })));
    await waitFor(() => expect(document.querySelector('img[src="blob:clip"]')).toBeTruthy());
    unmount();
    expect(release).toHaveBeenCalledWith("blob:clip");
  });
});


describe("visual references", () => {
  it("[VID-UI-011] marks a matching filename and first frame explicitly, never mistakes a cover for a match", async () => {
    const name = { ...clip, match: "name", frames_ms: [0, 1500, 2700], at_ms: 0, matched_at_ms: 0 };
    m.videos.mockResolvedValue({ ...results, total: 2, indexed: 2, items: [name, { ...name, id: "v2", name: "b.mp4", matched_at_ms: null }] });
    show({ q: "a" });
    const first = await screen.findByRole("button", { name: /a\.mp4/ });
    expect(first.textContent).toMatch(/檔名.*畫面.*00:00/);
    expect(screen.getByRole("button", { name: /b\.mp4/ }).textContent).not.toMatch(/畫面.*00:00/);
    fireEvent.click(first);
    expect(within(screen.getByRole("dialog")).getByRole("button", { pressed: true }).textContent).toMatch(/00:00.*相似/);
  });
  it("[VID-UI-012] counts current embeddings and explains a stale index", async () => {
    m.videos.mockResolvedValue({ ...results, current_embedded: 0, visual_status: "unavailable" });
    show({ q: "cat" });
    expect((await screen.findByText(/部可比對畫面/)).textContent).toContain("0 部可比對畫面");
    expect(screen.getByText(/模型已變更/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "用原句找相似畫面" })).toBeNull();
  });
  it("[VID-UI-013] explicit raw query is separate from matches, kept within the source and dates even on a zero-hit page", async () => {
    const base = { ...results, items: [], total: 0, visual_status: "unavailable" };
    const candidate = { ...clip, match: "suggested", matched_at_ms: 1500 };
    m.videos.mockImplementation(async (query) => query.suggest ? { ...base, suggested: [candidate], suggestion_status: "available" } : base);
    show({ q: "海邊的浪", source: "s1", from: "2024-02-01", to: "2024-02-29" });
    await screen.findByText("沒有符合的影片");
    expect(m.videos).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "用原句找相似畫面" }));
    const ref = await screen.findByRole("region", { name: "相似參考" });
    const item = await within(ref).findByRole("button", { name: /a\.mp4/ });
    expect(m.videos).toHaveBeenLastCalledWith(expect.objectContaining({ q: "海邊的浪", suggest: true, offset: 0,
      visual: true, source_id: "s1", from: "2024-02-01", to: "2024-03-01" }));
    expect(item.textContent).toMatch(/參考.*00:01.5/);
    expect(screen.getByText("沒有符合的影片")).toBeTruthy();
    expect(screen.queryByText("1 部影片")).toBeNull();
    fireEvent.click(item);
    expect(within(screen.getByRole("dialog")).getByRole("button", { pressed: true }).textContent).toContain("參考");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(document.activeElement).toBe(item);
  });
  it.each([
    ["unused", /不適合/], ["unavailable", /暫時無法/], ["available", /沒有其他/],
  ])("[VID-UI-014] separate status %s and no duplicates", async (status, message) => {
    m.videos.mockResolvedValueOnce(results).mockResolvedValue({ ...results, suggestion_status: status, suggested: [clip] });
    show({ q: "海邊" });
    await screen.findByText("a.mp4");
    fireEvent.click(screen.getByRole("button", { name: "再找更多相似畫面" }));
    expect(await within(screen.getByRole("region", { name: "相似參考" })).findByText(message)).toBeTruthy();
    expect(screen.getAllByText("a.mp4")).toHaveLength(1);
  });
  it("[VID-UI-014] retry applies only to the explicit search, unavailable for metadata-only queries", async () => {
    m.videos.mockResolvedValueOnce(results).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ ...results, suggestion_status: "available", suggested: [] });
    const a = show({ q: "海邊" });
    await screen.findByText("a.mp4");
    fireEvent.click(screen.getByRole("button", { name: "再找更多相似畫面" }));
    fireEvent.click(await screen.findByRole("button", { name: "重試比對" }));
    await screen.findByText(/沒有其他/);
    expect(m.videos.mock.calls.map(([query]) => Boolean(query.suggest))).toEqual([false, true, true]);
    a.unmount();
    show({ q: "海邊", visual: false });
    await screen.findByText("a.mp4");
    expect(screen.queryByRole("button", { name: "用原句找相似畫面" })).toBeNull();
  });
  it("[VID-UI-015] an empty estimate leads to rechecking, without an empty time or automatic indexing", async () => {
    m.videos.mockResolvedValue(empty);
    m.videoEstimate.mockResolvedValueOnce({ expected_files: 0, estimated_seconds: 0, ffmpeg: true, embedding: false });
    show();
    await waitFor(() => expect(m.videoEstimate).toHaveBeenCalled());
    expect(await screen.findByText(/未發現支援的影片/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("約 0 部");
    fireEvent.click(screen.getByRole("button", { name: "重新檢查" }));
    await screen.findByText(/42 部影片/);
    expect(m.indexVideos).not.toHaveBeenCalled();
  });
  it("[VID-UI-016] explains decoder requirements without opening links or running an installer", async () => {
    m.videos.mockResolvedValue(empty);
    show();
    await screen.findByText(/42 部影片/);
    expect(screen.queryByText(/如何啟用預覽/)).toBeTruthy();
    expect(screen.queryByText(/winget install/)).toBeNull();
    fireEvent.click(screen.getByText(/如何啟用預覽/));
    await screen.findByText(/winget install/);
    expect(screen.getByText(/ffprobe.*fd/)).toBeTruthy();
    expect(screen.getByText(/winget install --id Gyan.FFmpeg/)).toBeTruthy();
    expect(screen.getByText(/完整退出/)).toBeTruthy();
    expect(m.indexVideos).not.toHaveBeenCalled();
  });
});

it("[STUDIO-GRID-006] a single scene stands out without changing its match or interactivity", async () => {
  show({ q: "海邊" });
  const clip = await screen.findByText("a.mp4");
  expect(clip.closest(".film-grid")?.getAttribute("data-count")).toBe("1");
  expect(clip.closest("button")?.textContent).toContain("00:01.5");
  fireEvent.click(clip);
  expect(await screen.findByRole("dialog")).toBeTruthy();
});

describe("a video that is being prepared", () => {
  it("[VID-UI-032] its tile says how far it is, and then that it can be watched", async () => {
    const op = { id: "o", type: "video.play", status: "running", subject: { video_id: "v1" }, progress: { done: 40, total: 100 } };
    m.operations.mockImplementation(async (q: string) => q.startsWith("status=active") ? [op] : []);
    show();
    const tile = await screen.findByRole("button", { name: /a\.mp4/ });
    await waitFor(() => expect(tile.textContent).toContain("準備播放中 40%"));
    m.videos.mockResolvedValue({ ...results, items: [{ ...clip, play_ready: true }] });
    m.operations.mockResolvedValue([]);
    await waitFor(() => expect(screen.getByRole("button", { name: /a\.mp4/ }).textContent).toContain("可以播放"), { timeout: 4000 });
    expect(screen.getByRole("button", { name: /a\.mp4/ }).textContent).not.toContain("準備播放中");
  });
});

describe("while and after an index runs (VID-IDX)", () => {
  it("[VID-DRAFT-UI-014] the selection is still there after a reload, and gone once it is cleared", async () => {
    const ready = { ...clip, worker_id: "local", generation: "g1", copy_ready: true };
    m.videos.mockResolvedValue({ ...results, items: [ready] });
    const first = show();
    fireEvent.click(await screen.findByRole("checkbox", { name: /選取影片.*a.mp4/ }));
    first.unmount();
    const second = show();
    expect(await screen.findByRole("button", { name: /複製 1 支影片/ })).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: /選取影片.*a.mp4/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "清除影片選取" }));
    second.unmount();
    sessionStorage.setItem("opa.videos.chosen", "[{\"id\":5}]"); // something else wrote there
    show();
    await screen.findByRole("checkbox", { name: /選取影片.*a.mp4/ });
    expect(screen.queryByRole("button", { name: /複製 1 支影片/ })).toBeNull();
  });
  const op = (status: string, more = {}) => ({ id: "op1", type: "video.index", status, subject: { source_id: "s1" },
    progress: { done: 12, total: 40, fraction: 0.2 }, active_ms: 65_000, paused_ms: 0, ...more });
  it("[VID-UI-023] a running index says how far it is and can be paused or cancelled here", async () => {
    m.operations.mockResolvedValue([op("running", { eta: { state: "rough", p50_s: 240 } })]);
    show();
    const box = (await screen.findByRole("progressbar")).closest("section")!;
    expect(box.textContent).toContain("已處理 12 / 40 部");
    expect(within(box).getByTestId("elapsed").textContent).toMatch(/1 分/);
    fireEvent.click(within(box).getByRole("button", { name: "暫停" }));
    await waitFor(() => expect(m.pauseOp).toHaveBeenCalledWith("op1"));
    fireEvent.click(within(box).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(m.cancelOp).toHaveBeenCalledWith("op1"));
  });
  it("[VID-UI-023] a paused index is no error: it keeps its bar and goes on from here", async () => {
    m.operations.mockResolvedValue([op("paused")]);
    show();
    const box = (await screen.findByText(/索引已暫停/)).closest("section")!;
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(box).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("20");
    fireEvent.click(within(box).getByRole("button", { name: "繼續" }));
    await waitFor(() => expect(m.resumeOp).toHaveBeenCalledWith("op1"));
    expect(within(box).getByRole("button", { name: "取消" })).toBeTruthy();
  });
  it("[VID-UI-024] cancelling has a word, and afterwards the page says what is missing and goes on from there", async () => {
    m.operations.mockResolvedValue([op("cancelling")]);
    const first = show();
    expect((await screen.findByRole("progressbar")).closest("section")!.textContent).toContain("正在取消");
    expect(document.body.textContent).not.toContain("cancelling");
    expect(screen.queryByRole("button", { name: "暫停" })).toBeNull();
    first.unmount();
    m.operations.mockResolvedValue([op("cancelled", { result: { indexed: 12, total: 40, missing: 28 } })]);
    show();
    expect(await screen.findByText(/索引已取消，還有 28 部沒有索引/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "繼續建立索引" }));
    await waitFor(() => expect(m.indexVideos).toHaveBeenCalledWith("s1"));
  });
  it("[VID-UI-025] files that were left out are counted and named", async () => {
    m.operations.mockResolvedValue([op("succeeded")]);
    m.videosSkipped.mockResolvedValue({ total: 60, items: [{ rel: "sea/tape.dv", reason: "format" }, { rel: "sea/c.mp4", reason: "cloud" }] });
    show();
    fireEvent.click(await screen.findByText("60 個影片檔沒有收進來"));
    const list = screen.getByText("sea/tape.dv").closest("ul")!;
    expect(list.textContent).toMatch(/tape\.dv.*不支援的格式.*c\.mp4.*只在雲端/);
    expect(screen.getByText("另有 58 個。")).toBeTruthy();
    expect(m.videosSkipped).toHaveBeenCalledWith("s1");
  });
  it("[VID-UI-026] a corrupt file says so, not that the index should be updated", async () => {
    const bad = { ...clip, match: "all", frames_ms: [], at_ms: null, copy_ready: false, worker_id: "local", generation: "g" };
    m.videos.mockResolvedValue({ ...results, total: 2, items: [{ ...bad, preview_issue: "decode_failed" }, { ...bad, id: "v2", name: "b.mp4", preview_issue: "decoder_missing" }] });
    show();
    const hint = async (name: RegExp) => document.getElementById((await screen.findByRole("checkbox", { name })).getAttribute("aria-describedby")!)!.textContent;
    expect(await hint(/a\.mp4/)).toMatch(/無法解碼，不能複製/);
    expect(await hint(/b\.mp4/)).toMatch(/FFmpeg/);
    expect(document.body.textContent).not.toContain("請先更新影片索引以取得可用的預覽");
  });
  it("[VID-UI-027] another query keeps the results in sight until the answer is there, with no empty state between", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (q: string) => <QueryClientProvider client={qc}><VideosPage q={q} /></QueryClientProvider>;
    const page = render(view("a"));
    await screen.findByText("a.mp4");
    let answer!: (r: unknown) => void;
    m.videos.mockReturnValue(new Promise((r) => { answer = r; }));
    page.rerender(view("b"));
    expect(screen.getByText("a.mp4")).toBeTruthy();
    expect(document.querySelector(".film-skeleton")).toBeNull();
    expect(screen.queryByText("沒有符合的影片")).toBeNull();
    expect(document.querySelector(".film-results")!.getAttribute("aria-busy")).toBe("true");
    answer({ ...results, items: [{ ...clip, id: "v2", name: "b.mp4" }] });
    await screen.findByText("b.mp4");
    expect(screen.queryByText("a.mp4")).toBeNull();
    expect(document.querySelector(".film-results")!.getAttribute("aria-busy")).toBe("false");
  });
  it("[VID-UI-028] on a phone the filters are behind one button that counts what is set", async () => {
    show({ from: "2025-01-01", visual: false });
    const fold = await screen.findByRole("button", { name: "篩選（2）" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    const panel = document.getElementById(fold.getAttribute("aria-controls")!)!;
    expect(panel.dataset.open).toBe("false");
    fireEvent.click(fold);
    expect(panel.dataset.open).toBe("true");
    expect(within(panel).getByLabelText("修改日期從")).toBeTruthy();
  });
  it("[VID-UI-029] the estimate says how many are indexed already", async () => {
    m.videoEstimate.mockResolvedValue({ expected_files: 42, known_files: 40, skipped_files: 0, estimated_seconds: 8, ffmpeg: true, embedding: true });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "管理索引" }));
    expect(await screen.findByText(/42 部影片，40 部已有索引.*8 秒/)).toBeTruthy();
  });
});

describe("the folder to index is not a filter (UX audit 153)", () => {
  const two = [{ id: "s1", root_alias: "Travel", sub_path: "sea" }, { id: "s2", root_alias: "Home", sub_path: "" }];
  it("[EMPTY-007] 還沒有索引時沒有篩選列；有多個資料夾時，在建立索引的卡片裡選「要建立索引的資料夾」", async () => {
    m.sources.mockResolvedValue(two);
    m.videos.mockResolvedValue(empty);
    const first = show();
    const pick = await screen.findByRole("combobox", { name: "要建立索引的資料夾" });
    expect(document.querySelector(".film-filters")).toBeNull();
    expect(pick.closest(".film-setup")).toBeTruthy();
    expect(screen.getByText("要建立索引的資料夾").tagName).not.toBe("OPTION"); // a label in sight, not only a name
    expect(within(pick).queryByRole("option", { name: "所有資料夾" })).toBeNull(); // one folder is indexed at a time
    expect((pick as HTMLSelectElement).value).toBe("");
    expect(m.videoEstimate).not.toHaveBeenCalled();
    fireEvent.change(pick, { target: { value: "s2" } });
    expect(m.nav).toHaveBeenCalledWith({ to: "/videos", search: { source: "s2" } });
    first.unmount();
    // chosen: still in the card, next to what indexing it would take
    show({ source: "s2" });
    const chosen = await screen.findByRole("combobox", { name: "要建立索引的資料夾" });
    expect((chosen as HTMLSelectElement).value).toBe("s2");
    expect(document.querySelector(".film-filters")).toBeNull();
    await screen.findByText(/42 部影片/);
    expect(chosen.closest(".film-setup")!.textContent).toMatch(/42 部影片/);
  });

  it("[EMPTY-007] 已有索引時，資料夾仍是篩選列裡的篩選條件", async () => {
    m.sources.mockResolvedValue(two);
    show();
    await screen.findByText(/找到 1 部|1 部影片/);
    expect(screen.queryByRole("combobox", { name: "要建立索引的資料夾" })).toBeNull();
    expect(document.querySelector(".film-filters select")).toBeTruthy();
  });
});

it("[VID-UI-033] 回歸：索引剛開始、還沒有任何結果時，不說「先顯示已整理好的結果」", async () => {
  m.videos.mockResolvedValue(empty);
  m.operations.mockResolvedValue([{ id: "op1", type: "video.index", status: "running", subject: { source_id: "s1" }, progress: { done: 0, total: 4 } }]);
  show();
  expect(await screen.findByText(/索引尚未完成，做好的影片會陸續出現/)).toBeTruthy();
});

it("[VID-UI-034] 已用畫面找到時，按鈕說的是再找更多；只有檔名符合時照舊", async () => {
  const first = show({ q: "海邊" });
  expect(await screen.findByRole("button", { name: "再找更多相似畫面" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "用原句找相似畫面" })).toBeNull();
  first.unmount();
  m.videos.mockResolvedValue({ ...results, items: [{ ...clip, match: "name" }] });
  show({ q: "a" });
  expect(await screen.findByRole("button", { name: "用原句找相似畫面" })).toBeTruthy();
});

it("[VID-DRAFT-UI-017] 複製對話框寫出計畫會用的年月資料夾：影片自己的日期，不換算成這台電腦的時區", async () => {
  m.roots.mockResolvedValue([{ alias: "out", mode: "rw", worker_id: "local", online: true }]);
  m.videos.mockResolvedValue({ ...results, items: [
    { ...clip, worker_id: "local", generation: "g1", copy_ready: true, created_at: "2023-11-30T23:30:00-08:00" }] });
  show();
  fireEvent.click(await screen.findByRole("checkbox", { name: /選取影片.*a.mp4/ }));
  fireEvent.click(screen.getByRole("button", { name: /複製 1 支影片/ }));
  const list = await screen.findByRole("list", { name: "預計目的地" });
  await screen.findByRole("option", { name: "out" });
  fireEvent.change(screen.getAllByRole("combobox").find((el) => within(el).queryByRole("option", { name: "out" }))!, { target: { value: "out" } });
  await waitFor(() => expect(list.textContent).toContain("out/2023/11/a.mp4"));
});
