import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  await waitFor(() => expect(f.undo).toHaveBeenCalledWith("plan-1"));
});
