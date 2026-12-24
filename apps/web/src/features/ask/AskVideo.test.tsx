import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const fake = vi.hoisted(() => ({ videos: vi.fn(), stream: vi.fn(), download: vi.fn() }));
vi.mock("./stream", async (original) => ({ ...(await original<typeof import("./stream")>()), streamAsk: fake.stream }));
vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  api: {
    videos: fake.videos, indexVideos: fake.download,
    assistantSettings: async () => ({ provider: "openai_compat" }), askSuggestions: async () => ({ suggestions: [] }),
  },
  videoFrame: async () => { throw new Error("No thumbnail"); },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, search, children, onClick }: { to: string; children: ReactNode; search?: Record<string, string>; onClick?: () => void }) =>
    <a href={to} data-search={JSON.stringify(search)} onClick={onClick}>{children}</a>,
}));
import { AskPanel } from "./AskPanel";

const empty = { items: [], total: 0, indexed: 0, previewed: 0, embedded: 0, visual_status: "unused" };
const clip = {
  id: "v1", name: "Beach.mov", root_alias: "library", rel_path: "Beach.mov", modified_at: "2025-02-16T14:01:00Z",
  match: "name", at_ms: 2000, frames_ms: [500, 2000, 4567], duration_ms: 5100,
};

function mount(question: string, local = true) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const close = vi.fn();
  const props = { open: true, onClose: close, local };
  render(<QueryClientProvider client={qc}><AskPanel {...props} /></QueryClientProvider>);
  const input = screen.getByRole("textbox", { name: "問點什麼" });
  fireEvent.change(input, { target: { value: question } });
  fireEvent.submit(input.closest("form")!);
  return close;
}

describe("local video questions", () => {
  it.each(["找海邊的錄像", "搜尋海邊的錄影檔"])("[ASK-VID-005] %s is not forwarded to the configured chat provider", async (q) => {
    mount(q);
    await waitFor(() => expect(fake.videos).toHaveBeenCalledWith(expect.objectContaining({ q: "海邊" })));
    expect(fake.stream).not.toHaveBeenCalled();
  });
  beforeEach(async () => {
    vi.resetAllMocks();
    fake.videos.mockResolvedValue(empty);
    fake.stream.mockResolvedValue(undefined);
    await i18n.changeLanguage("zh-TW");
  });
  it.each([
    ["請幫我找去年海邊的影片", "海邊", new Date().getFullYear() - 1],
    ["Find videos of the beach from 2025", "the beach", 2025],
    ["找 2024 年的貓咪影片", "貓咪", 2024],
  ] as const)("[ASK-VID-001] %s", async (question, q, year) => {
    mount(question);
    await waitFor(() => expect(fake.videos).toHaveBeenCalledTimes(1));
    expect(fake.videos).toHaveBeenCalledWith(expect.objectContaining({ q, from: year + "-01-01", to: (year + 1) + "-01-01", visual: true }));
    expect((await screen.findByText(/修改日期/)).textContent).toContain(year + "-12-31");
    expect(fake.stream).not.toHaveBeenCalled();
    expect(fake.download).not.toHaveBeenCalled();
  });
  it("[ASK-VID-002] shows a matched frame alongside the filename match, never a cover as a hit", async () => {
    fake.videos.mockResolvedValue({ ...empty, indexed: 3, total: 2, items: [
      { ...clip, matched_at_ms: 4567 }, { ...clip, id: "v2", name: "Beach2.mov" },
    ] });
    mount("找海邊影片");
    const first = await screen.findByRole("button", { name: /Beach\.mov/ });
    const second = screen.getByRole("button", { name: /Beach2\.mov/ });
    expect(first.textContent).toMatch(/00:04\.5(?!\d)/); // one decimal at most (VID-PLAY-UI-008)
    expect(second.textContent).not.toContain("00:02");
    const link = screen.getByRole("link", { name: /影片/ });
    expect(link.getAttribute("href")).toBe("/videos");
    expect(JSON.parse(link.getAttribute("data-search")!)).toMatchObject({ q: "海邊" });
    expect(fake.stream).not.toHaveBeenCalled();
  });
  it.each(["幫我刪除全部影片", "不要移動影片", "copy these videos into a folder", "整理相片與影片到資料夾"])(
    "[ASK-VID-003] %s cannot trigger a tool or silently fall back to the cloud", async (question) => {
      mount(question);
      await screen.findByText(/影片.*搜尋.*預覽/);
      expect(fake.videos).not.toHaveBeenCalled();
      expect(fake.stream).not.toHaveBeenCalled();
      expect(fake.download).not.toHaveBeenCalled();
    });
  it("[STUDIO-DEMO-008] the local video intent still returns a matching moment", async () => {
    document.documentElement.dataset.opaDemo = "readonly";
    try {
      fake.videos.mockResolvedValue({ ...empty, indexed: 1, total: 1, items: [clip] });
      mount("找海邊的影片");
      expect(await screen.findByText(/Beach\.mov/)).toBeTruthy();
      expect(fake.stream).not.toHaveBeenCalled();
      expect(fake.download).not.toHaveBeenCalled();
    } finally {
      delete document.documentElement.dataset.opaDemo;
    }
  });
  it("[ASK-VID-003] multiuser sessions expose no local video links", async () => {
    mount("找影片", false);
    expect(await screen.findByText(i18n.t("frameIssue.local"))).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(fake.videos).not.toHaveBeenCalled();
    expect(fake.stream).not.toHaveBeenCalled();
  });
  it("[ASK-VID-004] failed query and empty index have independent recovery", async () => {
    fake.videos.mockRejectedValueOnce(new Error("private_path"));
    mount("找貓咪影片");
    const issue = await screen.findByRole("alert");
    expect(issue.textContent).not.toContain("private_path");
    fireEvent.click(screen.getByRole("button", { name: /重試/ }));
    expect(await screen.findByText(/還沒.*影片索引/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /影片/ }).getAttribute("href")).toBe("/videos");
    expect(fake.stream).not.toHaveBeenCalled();
  });
  it("[ASK-VID-004] an ordinary photo question uses the established assistant", async () => {
    mount("找海邊的照片");
    await waitFor(() => expect(fake.stream).toHaveBeenCalledTimes(1));
    expect(fake.videos).not.toHaveBeenCalled();
  });
});
