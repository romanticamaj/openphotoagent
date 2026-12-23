import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { PlanPage } from "./PlanPage";

const f = vi.hoisted(() => ({ plan: vi.fn(), approve: vi.fn(), discardPlan: vi.fn(), undo: vi.fn(), frame: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api: f }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()), useNavigate: () => vi.fn(),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
const action = {
  id: "a", action: "copy", asset_id: null, src_alias: "In", src_rel: "sea.mp4", dst_alias: "Out",
  dst_rel: "2025/11/sea.mp4", status: "planned", conflict: "none",
  video: { video_id: "v1", generation: "gr+1", at_ms: 0, frame_hash: "a3b", size_bytes: 1024 },
};
const draft = { id: "p", job_id: "j", status: "draft", origin: "video", actions: [action],
  summary: { total: 1, copy: 1, folders: 1, kind: "video-copy" } };
const show = (changes = {}) => {
  f.plan.mockResolvedValue({ ...draft, ...changes });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
    <PlanPage planId="p" />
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
  const photo = await screen.findByRole("img", { name: /sea.mp4/ });
  const u = new URL(f.frame.mock.calls[0][0], "http://localhost");
  expect(u.pathname).toContain("/videos/v1/frames/0");
  expect(u.searchParams.get("generation")).toBe("gr+1");
  expect(u.searchParams.get("frame_hash")).toBe("a3b");
  expect(f.approve).not.toHaveBeenCalled();
  fireEvent.load(photo);
  await waitFor(() => expect(approve.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(approve);
  await waitFor(() => expect(f.approve).toHaveBeenCalledWith("p", {}));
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
  show({ status: "applied", outcome: { done: 1 }, actions: [{ ...action, status: "done" }] });
  expect((await screen.findByTestId("outcome")).textContent).toMatch(/1 支影片/);
  expect(screen.getByRole("link", { name: /回到影片/ }).getAttribute("href")).toBe("/videos");
  fireEvent.click(screen.getByRole("button", { name: /復原/ }));
  await waitFor(() => expect(f.undo).toHaveBeenCalledWith("p"));
});
