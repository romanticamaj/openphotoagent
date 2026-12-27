import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VideoClip } from "../../lib/api";
import i18n from "../../lib/i18n";
import { VideoPreview } from "./VideoPreview";

const m = vi.hoisted(() => ({ videoPlayback: vi.fn(), playVideo: vi.fn(), cancelOp: vi.fn(), resumeOp: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api: m }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a> }));

// What the API really sends: test_video_play.py compares this file with its responses (VID-PLAY-018).
const real = JSON.parse(readFileSync(join(import.meta.dirname, "../../../../../fixtures/golden/video-play/responses.json"), "utf8"));
const clip = {
  id: "v1", source_id: "s1", root_alias: "Travel", rel_path: "sea/a.mp4", name: "a.mp4", size_bytes: 1024,
  duration_ms: 20_000, modified_at: "2026-12-01T10:20:00Z", frames_ms: [2000, 10_000, 18_000], match: "visual",
  at_ms: 10_000, matched_at_ms: 10_000,
} as VideoClip;
const play = vi.fn();
const pause = vi.fn();
const close = vi.fn();
const show = (changes = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
    <VideoPreview clip={{ ...clip, ...changes }} trigger={document.body.appendChild(document.createElement("button"))} onDismiss={close} />
  </QueryClientProvider>);
const movie = () => document.querySelector("video") as HTMLVideoElement;
const loaded = () => act(() => { fireEvent.loadedMetadata(movie()); fireEvent.loadedData(movie()); });

beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  m.videoPlayback.mockResolvedValue(real.none);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("frame", { headers: { "Content-Type": "image/webp" } })));
  URL.createObjectURL = vi.fn(() => "blob:frame");
  URL.revokeObjectURL = vi.fn();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  HTMLMediaElement.prototype.play = play.mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, "paused", { value: false, configurable: true });
    return Promise.resolve();
  });
  HTMLMediaElement.prototype.pause = pause.mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, "paused", { value: true, configurable: true });
  });
  HTMLMediaElement.prototype.load = vi.fn();
});
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

it("[VID-PLAY-UI-001] shows the still at once, prepares only when asked, then plays from the match", async () => {
  m.playVideo.mockResolvedValue(real.preparing);
  show();
  const start = await screen.findByRole("button", { name: /從 00:10 播放/ });
  await waitFor(() => expect(document.querySelector('.film-stage img[src="blob:frame"]')).toBeTruthy());
  expect(await screen.findByText(/要先準備，約.*5 秒/)).toBeTruthy(); // learned from this computer, no longer an upper bound
  expect(m.playVideo).not.toHaveBeenCalled();
  expect(movie()).toBeNull();
  m.videoPlayback.mockResolvedValue(real.preparing);
  fireEvent.click(start);
  await waitFor(() => expect(m.playVideo).toHaveBeenCalledWith("v1"));
  expect((await screen.findByRole("progressbar")).getAttribute("aria-valuenow")).toBe("30");
  expect(screen.getByTestId("elapsed").textContent).toContain("4 秒");
  expect(document.querySelector('.film-stage img[src="blob:frame"]')).toBeTruthy(); // the picture stays
  m.videoPlayback.mockResolvedValue(real.ready);
  await waitFor(() => expect(movie()).toBeTruthy(), { timeout: 3000 });
  expect(movie().getAttribute("src")).toBe(real.ready.url);
  expect(movie().controls && movie().hasAttribute("playsinline")).toBe(true);
  loaded();
  expect(movie().currentTime).toBe(10);
  expect(play).toHaveBeenCalledTimes(1);
});

it("[VID-PLAY-UI-002] a copy that is there already waits at the match; frames are chapters", async () => {
  m.videoPlayback.mockResolvedValue(real.ready);
  show();
  await waitFor(() => expect(movie()).toBeTruthy());
  loaded();
  expect(movie().currentTime).toBe(10);
  expect(play).not.toHaveBeenCalled(); // nobody pressed play
  const chapters = within(screen.getByRole("group", { name: "跳到這個時間點" })).getAllByRole("button");
  expect(chapters.map((b) => b.textContent)).toEqual(["00:02", "00:10相似畫面", "00:18"]);
  fireEvent.click(chapters[2]);
  expect(movie().currentTime).toBe(18);
  expect(chapters[2].getAttribute("aria-pressed")).toBe("true");
  movie().currentTime = 11;
  fireEvent.timeUpdate(movie());
  expect(chapters[1].getAttribute("aria-pressed")).toBe("true"); // the chapter that is playing
});

it("[VID-PLAY-UI-003] space, arrows and Esc work without the mouse, and buttons keep their own keys", async () => {
  m.videoPlayback.mockResolvedValue(real.ready);
  show();
  await waitFor(() => expect(movie()).toBeTruthy());
  loaded();
  Object.defineProperty(movie(), "duration", { value: 20, configurable: true });
  const dialog = screen.getByRole("dialog");
  fireEvent.keyDown(dialog, { key: " " });
  expect(play).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(dialog, { key: " " });
  expect(pause).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  expect(movie().currentTime).toBe(15);
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  fireEvent.keyDown(dialog, { key: "ArrowRight" });
  expect(movie().currentTime).toBeLessThanOrEqual(20);
  fireEvent.keyDown(dialog, { key: "ArrowLeft" });
  expect(movie().currentTime).toBeLessThanOrEqual(15);
  const chapters = within(screen.getByRole("group", { name: "跳到這個時間點" })).getAllByRole("button");
  act(() => chapters[1].focus());
  fireEvent.keyDown(chapters[1], { key: "ArrowLeft" });
  expect(movie().currentTime).toBe(2);
  expect(document.activeElement).toBe(chapters[0]);
  fireEvent.keyDown(chapters[0], { key: " " }); // the button's own key: it jumps, it does not also play
  expect(play).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(close).toHaveBeenCalled();
});

it.each([
  ["VIDEO_ENCODER_MISSING", /沒有 H.264 編碼器/, null],
  ["VIDEO_DECODER_MISSING", /找不到 FFmpeg/, "如何啟用預覽"],
  ["VIDEO_NO_SPACE", /磁碟空間不足/, "查看儲存空間"],
  ["VIDEO_UNREADABLE", /損壞或不完整/, null],
  ["VIDEO_SOURCE_CHANGED", /原檔有變動/, "更新影片索引"],
  ["SOMETHING_NEW", /準備播放時發生問題/, null],
])("[VID-PLAY-UI-004] %s says why, keeps the picture and offers a way on", async (error, message, way) => {
  m.videoPlayback.mockResolvedValue({ ...real.failed, error });
  m.playVideo.mockResolvedValue(real.preparing);
  show();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toMatch(message);
  if (way) expect(within(alert).getByText(way)).toBeTruthy();
  await waitFor(() => expect(document.querySelector('.film-stage img[src="blob:frame"]')).toBeTruthy());
  m.videoPlayback.mockResolvedValue(real.preparing);
  fireEvent.click(within(alert).getByRole("button", { name: "再試一次" }));
  await waitFor(() => expect(m.playVideo).toHaveBeenCalledWith("v1"));
  expect(await screen.findByRole("progressbar")).toBeTruthy();
});

it("[VID-PLAY-UI-005] preparing can be cancelled, and what cannot start says why", async () => {
  m.videoPlayback.mockResolvedValue(real.preparing);
  const first = show();
  m.cancelOp.mockResolvedValue({});
  const button = await screen.findByRole("button", { name: "取消準備" });
  m.videoPlayback.mockResolvedValue(real.none);
  fireEvent.click(button);
  await waitFor(() => expect(m.cancelOp).toHaveBeenCalledWith(real.preparing.operation.id));
  expect(await screen.findByRole("button", { name: /播放/ })).toBeTruthy();
  first.unmount();
  const { ApiError } = await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  m.playVideo.mockRejectedValue(new ApiError(409, { code: "WORKER_OFFLINE" }));
  show();
  fireEvent.click(await screen.findByRole("button", { name: /播放/ }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/本機引擎沒有回應/);
});

it("[VID-PLAY-UI-006] an address that ran out is asked for again once, at the same moment", async () => {
  m.videoPlayback.mockResolvedValue(real.ready);
  show();
  await waitFor(() => expect(movie()).toBeTruthy());
  loaded();
  const first = movie();
  first.currentTime = 14;
  fireEvent.timeUpdate(first);
  m.videoPlayback.mockResolvedValue({ ...real.ready, url: "/api/v1/videos/playback/new" });
  fireEvent.error(first);
  await waitFor(() => expect(movie()?.getAttribute("src")).toBe("/api/v1/videos/playback/new"));
  loaded();
  expect(movie().currentTime).toBe(14);
  fireEvent.error(movie());
  expect((await screen.findByRole("alert")).textContent).toMatch(/無法播放準備好的影片/);
});

it("[VID-PLAY-UI-007] very short clips: one chapter, times with a fraction, small steps", async () => {
  m.videoPlayback.mockResolvedValue({ ...real.ready, duration_ms: 800 });
  show({ duration_ms: 800, frames_ms: [0], at_ms: 0, matched_at_ms: null, match: "name" });
  await waitFor(() => expect(movie()).toBeTruthy());
  loaded();
  Object.defineProperty(movie(), "duration", { value: 0.8, configurable: true });
  expect(screen.queryByRole("group", { name: "跳到這個時間點" })).toBeNull(); // nothing to choose from
  expect(document.querySelector(".film-playhead")?.textContent ?? "").not.toContain("00:00 / 00:00");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
  expect(movie().currentTime).toBeGreaterThan(0);
  expect(movie().currentTime).toBeLessThan(0.3);
});

it("[VID-PLAY-UI-008] time codes have a fraction only where whole seconds are not enough", async () => {
  const many = show({ frames_ms: [2100, 10_250, 18_900], at_ms: 10_250, matched_at_ms: 10_250 });
  const strip = () => within(screen.getByRole("group", { name: "跳到這個時間點" })).getAllByRole("button").map((b) => b.textContent);
  expect(strip()).toEqual(["00:02", "00:10相似畫面", "00:18"]);
  many.unmount();
  show({ duration_ms: 3000, frames_ms: [300, 1500, 2700], at_ms: 1500, matched_at_ms: 1500 });
  expect(strip()).toEqual(["00:00.3", "00:01.5相似畫面", "00:02.7"]);
});

it("[VID-PLAY-UI-010] a moment needs no warning; only a wait worth knowing has a number", async () => {
  for (const [state, text] of [[{ mode: "copy", estimate_s: 1 }, null], [{ mode: "convert", estimate_s: 3 }, null],
    [{ mode: "copy", estimate_s: 12 }, /約.*12 秒/], [{ mode: null, estimate_s: 75 }, /要先準備一下/]] as const) {
    m.videoPlayback.mockResolvedValue({ ...real.none, ...state });
    const view = show();
    await waitFor(() => expect(m.videoPlayback).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector(".film-start")!.getAttribute("data-asked")).toBe("true"));
    const note = document.querySelector(".film-start small");
    if (text) expect(note!.textContent).toMatch(text);
    else expect(note).toBeNull();
    expect(note?.textContent ?? "").not.toMatch(/75|1 分/);
    view.unmount();
    m.videoPlayback.mockClear();
  }
});

it("[VID-PLAY-UI-011] the bar says when it does not know yet, then moves with the work, over the picture", async () => {
  const at = (progress: object | null, status = "running") => ({ ...real.preparing, operation: { ...real.preparing.operation, status, progress } });
  m.videoPlayback.mockResolvedValue(at(null, "queued"));
  show();
  const bar = await screen.findByRole("progressbar");
  expect(bar.hasAttribute("aria-valuenow")).toBe(false); // waiting: not 0 %
  expect(bar.getAttribute("data-unknown")).toBe("true");
  expect(bar.closest(".film-stage")).toBeTruthy(); // the chapters below stay where they are
  m.videoPlayback.mockResolvedValue(at({ done: 0, total: 20_000, unit: "ms" }));
  await new Promise((r) => setTimeout(r, 700));
  expect(screen.getByRole("progressbar").getAttribute("data-unknown")).toBe("true"); // begun, nothing to show for it
  m.videoPlayback.mockResolvedValue(at({ done: 5000, total: 20_000, unit: "ms" }));
  await waitFor(() => expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25"), { timeout: 2000 });
  expect(screen.getByRole("progressbar").hasAttribute("data-unknown")).toBe(false);
  expect(screen.getByText("25%")).toBeTruthy();
  expect(screen.getByRole("button", { name: "取消準備" }).closest(".film-stage")).toBeTruthy();
});

it("[VID-PLAY-UI-012] pressing play is asking for sound; after a long wait, or where it is refused, it says that it is muted", async () => {
  m.playVideo.mockResolvedValue(real.ready);
  const first = show();
  fireEvent.click(await screen.findByRole("button", { name: /播放/ }));
  await waitFor(() => expect(movie()).toBeTruthy());
  loaded();
  expect(movie().muted).toBe(false);
  expect(screen.queryByRole("button", { name: "開啟聲音" })).toBeNull();
  first.unmount();
  // the browser refuses sound: it plays all the same
  play.mockImplementationOnce(() => Promise.reject(new DOMException("no", "NotAllowedError")));
  const second = show();
  fireEvent.click(await screen.findByRole("button", { name: /播放/ }));
  await waitFor(() => expect(movie()).toBeTruthy());
  loaded();
  const sound = await screen.findByRole("button", { name: "開啟聲音" });
  expect(movie().muted).toBe(true);
  expect(play).toHaveBeenCalledTimes(3);
  fireEvent.click(sound);
  expect(movie().muted).toBe(false);
  expect(screen.queryByRole("button", { name: "開啟聲音" })).toBeNull();
  second.unmount();
  // ready after more than ten seconds: nobody expects a sudden sound any more
  const now = vi.spyOn(performance, "now").mockReturnValue(1000);
  m.playVideo.mockResolvedValue(real.preparing);
  show();
  fireEvent.click(await screen.findByRole("button", { name: /播放/ }));
  m.videoPlayback.mockResolvedValue(real.ready);
  now.mockReturnValue(12_000);
  await waitFor(() => expect(movie()).toBeTruthy(), { timeout: 2000 });
  loaded();
  expect(movie().muted).toBe(true);
  expect(await screen.findByRole("button", { name: "開啟聲音" })).toBeTruthy();
  now.mockRestore();
});

it("[VID-PLAY-UI-008] a time code has one decimal at most", () => {
  show({ duration_ms: 6041, frames_ms: [604, 3020, 5436], at_ms: 3020, matched_at_ms: 3020 });
  const strip = within(screen.getByRole("group", { name: "跳到這個時間點" })).getAllByRole("button").map((b) => b.textContent);
  expect(strip).toEqual(["00:00.6", "00:03相似畫面", "00:05.4"]); // 回歸：00:03.02
});

it("[VID-UI-032] 回歸：準備不到一秒就好，活動清單來不及看到它；關閉後清單仍要說可以播放", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryDefaults(["videos"], { gcTime: Infinity });
  client.setQueryData(["videos", "q"], { items: [clip] });
  render(<QueryClientProvider client={client}><VideoPreview clip={clip} trigger={document.body.appendChild(document.createElement("button"))} onDismiss={close} /></QueryClientProvider>);
  m.playVideo.mockResolvedValue(real.ready); // there with the very first answer
  fireEvent.click(await screen.findByRole("button", { name: /從 00:10 播放/ }));
  await waitFor(() => expect(movie()).toBeTruthy());
  expect(client.getQueryState(["videos", "q"])!.isInvalidated).toBe(true);
});

it("[VID-UI-032] a clip the list knows to be ready does not load the list again", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryDefaults(["videos"], { gcTime: Infinity });
  client.setQueryData(["videos", "q"], { items: [clip] });
  m.videoPlayback.mockResolvedValue(real.ready);
  render(<QueryClientProvider client={client}><VideoPreview clip={{ ...clip, play_ready: true }} trigger={document.body.appendChild(document.createElement("button"))} onDismiss={close} /></QueryClientProvider>);
  await waitFor(() => expect(movie()).toBeTruthy());
  expect(client.getQueryState(["videos", "q"])!.isInvalidated).toBe(false);
});

it("[VID-PLAY-UI-013] 回歸：以滑鼠點章節後，空白鍵播放；用鍵盤到章節時仍是按鈕自己的鍵", async () => {
  m.videoPlayback.mockResolvedValue(real.ready);
  show();
  await waitFor(() => expect(movie()).toBeTruthy());
  loaded();
  const chapters = within(screen.getByRole("group", { name: "跳到這個時間點" })).getAllByRole("button");
  act(() => chapters[2].focus());
  fireEvent.click(chapters[2], { detail: 1 });
  expect(movie().currentTime).toBe(18);
  expect(document.activeElement).toBe(chapters[2]); // ← → still go on from here
  fireEvent.keyDown(chapters[2], { key: " " });
  expect(play).toHaveBeenCalledTimes(1);
  act(() => chapters[0].focus());
  fireEvent.click(chapters[0], { detail: 0 }); // Enter or space
  fireEvent.keyDown(chapters[0], { key: " " });
  expect(play).toHaveBeenCalledTimes(1);
  expect(pause).not.toHaveBeenCalled();
});

it("[VID-PLAY-UI-014] 回歸：已準備好的影片也有大播放鈕，開始播放後消失", async () => {
  m.videoPlayback.mockResolvedValue(real.ready);
  show();
  await waitFor(() => expect(movie()).toBeTruthy());
  loaded();
  const big = screen.getByRole("button", { name: /從 00:10 播放/ });
  fireEvent.click(big);
  expect(play).toHaveBeenCalledTimes(1);
  expect(m.playVideo).not.toHaveBeenCalled(); // the copy is there
  fireEvent.play(movie());
  expect(screen.queryByRole("button", { name: /從 .* 播放/ })).toBeNull();
});

it("[VID-PLAY-UI-015] 回歸：還沒問到「準備好了沒」就按播放時，晚到的舊答案不蓋掉「準備中」（CI 上按了播放卻什麼都沒發生）", async () => {
  let late: (v: unknown) => void = () => undefined;
  m.videoPlayback.mockImplementationOnce(() => new Promise((r) => (late = r))); // asked on opening, answered slowly
  m.playVideo.mockResolvedValue(real.preparing);
  show();
  fireEvent.click(await screen.findByRole("button", { name: /從 00:10 播放/ }));
  expect(await screen.findByRole("progressbar")).toBeTruthy();
  m.videoPlayback.mockResolvedValue(real.preparing);
  await act(async () => late(real.none)); // what was true before the press
  expect(screen.getByRole("progressbar")).toBeTruthy();
  m.videoPlayback.mockResolvedValue(real.ready);
  await waitFor(() => expect(movie()).toBeTruthy(), { timeout: 3000 });
});
