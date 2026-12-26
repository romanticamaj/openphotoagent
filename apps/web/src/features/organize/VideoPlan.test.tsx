import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { PlanPage } from "./PlanPage";

const f = vi.hoisted(() => ({ plan: vi.fn(), approve: vi.fn(), discardPlan: vi.fn(), undo: vi.fn(), operations: vi.fn(), frame: vi.fn(), prepareVideoCopy: vi.fn(), nav: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api: f }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()), useNavigate: () => f.nav,
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
// What the API really sends: test_video_copy.py compares this file with its responses (VID-COPY-017).
const real = JSON.parse(readFileSync(join(import.meta.dirname, "../../../../../fixtures/golden/video-copy/responses.json"), "utf8"));
const action = real.draft.actions[0];
const draft = real.draft;
const NAME = new RegExp(action.src_rel.split("/").at(-1));
const show = (changes = {}) => {
  f.plan.mockResolvedValue({ ...draft, ...changes });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
    <PlanPage planId="plan-1" />
  </QueryClientProvider>);
};
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  vi.stubGlobal("fetch", f.frame.mockImplementation(async () => new Response("frame", { headers: { "Content-Type": "image/webp" } })));
  URL.createObjectURL = vi.fn(() => "blob:video");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { vi.unstubAllGlobals(); });

it("[VID-DRAFT-UI-007] verifies the exact frame generation and hash before manual approval", async () => {
  show();
  expect((await screen.findByTestId("plan-summary")).textContent).toMatch(/複製 1 支影片.*原檔/);
  const approve = screen.getByRole("button", { name: /核准.*複製/ });
  expect(approve.getAttribute("aria-disabled")).toBe("true");
  const photo = await screen.findByRole("img", { name: NAME });
  const u = new URL(f.frame.mock.calls[0][0], "http://localhost");
  expect(u.pathname).toContain(`/videos/${action.video.video_id}/frames/${action.video.at_ms}`);
  expect(u.searchParams.get("generation")).toBe(action.video.generation);
  expect(u.searchParams.get("frame_hash")).toBe(action.video.frame_hash);
  expect(f.approve).not.toHaveBeenCalled();
  fireEvent.load(photo);
  await waitFor(() => expect(approve.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(approve);
  await waitFor(() => expect(f.approve).toHaveBeenCalledWith("plan-1", {}));
});

it("[VID-DRAFT-UI-008] a stale preview offers a return to videos, no approval or MCP action", async () => {
  f.frame.mockRejectedValue(new Error("gone"));
  show();
  const link = await screen.findByRole("link", { name: /回到影片/ });
  expect(link.getAttribute("href")).toBe("/videos");
  expect(screen.queryByText(/MCP/)).toBeNull();
  expect(screen.getByRole("button", { name: /核准.*複製/ }).getAttribute("aria-disabled")).toBe("true");
  expect(f.approve).not.toHaveBeenCalled();
});

it("[VID-DRAFT-UI-009] missing identity and a mixed move block approval even when previews load", async () => {
  show({ actions: [{ ...action, action: "move", video: null }] });
  expect((await screen.findByRole("link", { name: /回到影片/ })).getAttribute("href")).toBe("/videos");
  expect(screen.queryByRole("button", { name: /核准/ })?.getAttribute("aria-disabled") ?? "true").toBe("true");
  expect(f.approve).not.toHaveBeenCalled();
});

it("[VID-DRAFT-UI-010] existing video copies have a real undo route even when a frame expired", async () => {
  f.frame.mockRejectedValue(new Error("gone"));
  show(real.applied);
  expect((await screen.findByTestId("outcome")).textContent).toMatch(/1 支影片/);
  expect(screen.getByRole("link", { name: /回到影片/ }).getAttribute("href")).toBe("/videos");
  fireEvent.click(screen.getByRole("button", { name: /復原/ }));
  // it asks first, as for photos (ADR-0089): undo removes files
  const ask = await screen.findByRole("dialog");
  expect(ask.textContent).toMatch(/移除.*1 支影片.*原檔/);
  expect(f.undo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(f.undo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /復原影片複製/ }));
  fireEvent.click(await screen.findByRole("button", { name: "確定復原" }));
  await waitFor(() => expect(f.undo).toHaveBeenCalledWith("plan-1"));
});

it("[VID-DRAFT-UI-011] says beforehand which copy gets another name and which is there already", async () => {
  show(real.foreseen);
  const text = (await screen.findByTestId("plan-summary")).textContent;
  expect(text).toMatch(/複製 1 支影片/);
  expect(text).toMatch(/1 支已經在目的地.*略過/);
  const tree = screen.getByTestId("plan-tree");
  expect(tree.textContent).toContain("看海 (1).mov");
  expect(tree.textContent).toContain("同名");
  expect(tree.textContent).toContain("內容相同");
  for (const photo of await screen.findAllByRole("img")) fireEvent.load(photo);
  const approve = screen.getByRole("button", { name: /核准.*複製/ });
  await waitFor(() => expect(approve.getAttribute("aria-disabled")).not.toBe("true"));
});

it("[VID-DRAFT-UI-012] nothing to copy cannot be approved, nothing copied cannot be undone", async () => {
  const same = real.foreseen.actions.map((a: object) => ({ ...a, conflict: "exists_same" }));
  show({ ...real.foreseen, actions: same, summary: { ...real.foreseen.summary, copy: 0, same: 2, folders: 0 } });
  expect((await screen.findByTestId("plan-summary")).textContent).toMatch(/2 支影片都已經在目的地/);
  for (const photo of await screen.findAllByRole("img")) fireEvent.load(photo);
  const approve = screen.getByRole("button", { name: /核准.*複製/ });
  await waitFor(() => expect(approve.getAttribute("data-reason")).toBe("NOTHING_TO_COPY"));
  cleanup();
  show({ ...real.applied, actions: [{ ...real.applied.actions[0], status: "skipped", conflict: "exists_same" }],
    outcome: { done: 0, renamed: 0, same_skipped: 1, skipped: 0, failed: 0 } });
  const outcome = await screen.findByTestId("outcome");
  expect(outcome.textContent).toMatch(/沒有複製任何影片/);
  expect(outcome.textContent).toMatch(/1 個相同已略過/);
  expect(screen.queryByRole("button", { name: /復原/ })).toBeNull();
});

it("[VID-DRAFT-UI-013] a copy that was cancelled says so, keeps what it copied and can copy the rest", async () => {
  f.prepareVideoCopy.mockResolvedValue({ operation_id: "op2" });
  show(real.stopped);
  expect((await screen.findByTestId("plan-status")).textContent).toBe("已取消");
  expect(screen.getByTestId("outcome").textContent).toMatch(/已複製 1 支影片/);
  expect(screen.getByTestId("outcome").textContent).toMatch(/還有 1 支沒有複製/);
  expect(screen.getByRole("button", { name: /復原/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "複製其餘 1 支" }));
  const left = real.stopped.actions[1].video;
  await waitFor(() => expect(f.prepareVideoCopy).toHaveBeenCalledWith({
    items: [{ video_id: left.video_id, generation: left.generation, at_ms: left.at_ms }],
    target: real.stopped.video_copy.target, layout: real.stopped.video_copy.layout,
  }));
  await waitFor(() => expect(f.nav).toHaveBeenCalledWith({ to: "/videos", search: { prepare: "op2" } }));
});

it("[OUT-EXE-029] a video copy that broke off keeps its undo while nobody can tell what was written", async () => {
  const lost = real.applied.actions.map((a: object) => ({ ...a, status: "failed", error: "APPLY_INTERRUPTED" }));
  show({ ...real.applied, status: "partially_applied", actions: lost, outcome: { done: 0, renamed: 0, same_skipped: 0, skipped: 0, failed: lost.length } });
  expect(await screen.findByRole("button", { name: /復原影片複製/ })).toBeTruthy();
});

it("[VID-DRAFT-UI-015] 回歸：畫面位置不寫成影片長度，執行中說影片，完成說得出複製到哪裡", async () => {
  const at = action.video.at_ms;
  show({ actions: [{ ...action, video: { ...action.video, at_ms: 3000 } }] });
  const photo = await screen.findByRole("img", { name: NAME });
  expect(at).toBeTypeOf("number");
  expect(photo.closest("figure")?.textContent).toContain("選取的畫面 00:03");
  expect(photo.closest("figure")?.textContent).not.toContain("3 秒");
  cleanup();
  show({ status: "applying" });
  expect((await screen.findByTestId("plan-status")).textContent).toBe("複製影片中");
  cleanup();
  show(real.applied);
  const done = real.applied.actions[0];
  const folder = `${done.dst_alias}/${done.dst_rel.split("/").slice(0, -1).join("/")}`;
  expect((await screen.findByTestId("outcome")).textContent).toContain(`已複製 1 支影片到 ${folder}`);
});

it("[VID-DRAFT-UI-016] 回歸：核准之後，影片頁不再勾著已經複製的影片", async () => {
  sessionStorage.setItem("opa.videos.chosen", "[1]");
  f.approve.mockResolvedValue({});
  show();
  fireEvent.load(await screen.findByRole("img", { name: NAME }));
  const approve = screen.getByRole("button", { name: /核准.*複製/ });
  await waitFor(() => expect(approve.getAttribute("aria-disabled")).not.toBe("true"));
  expect(sessionStorage.getItem("opa.videos.chosen")).toBe("[1]"); // a draft that is given up keeps the selection
  fireEvent.click(approve);
  await waitFor(() => expect(sessionStorage.getItem("opa.videos.chosen")).toBeNull());
});

it("[VID-DRAFT-UI-018] 回歸：複製大影片時寫出位元組與「支影片」，進度條照位元組走", async () => {
  const two = [0, 1].map((i) => ({ ...action, id: `a${i}`, status: "planned" }));
  f.operations.mockResolvedValue([{ id: "op", type: "output.apply", status: "running", subject: { media: "video" },
    progress: { done: 0, total: 2, unit: "files", bytes_done: 1_200_000_000, bytes_total: 4_800_000_000, fraction: 0.25 } }]);
  show({ status: "applying", actions: two });
  await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已複製 1.2 GB／4.8 GB · 0／2 支影片"));
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
});

it("[VID-DRAFT-UI-019] 回歸：位元組都寫完、支數還沒到時，說正在核對，不是停著不動（4.6 GB 的複製停了兩秒多）", async () => {
  const two = [0, 1].map((i) => ({ ...action, id: `a${i}`, status: "planned" }));
  f.operations.mockResolvedValue([{ id: "op", type: "output.apply", status: "running", subject: { media: "video" },
    progress: { done: 1, total: 2, unit: "files", bytes_done: 4_800_000_000, bytes_total: 4_800_000_000, fraction: 1 } }]);
  show({ status: "applying", actions: two });
  await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已寫入 4.8 GB，正在核對檔案… · 1／2 支影片"));
});
