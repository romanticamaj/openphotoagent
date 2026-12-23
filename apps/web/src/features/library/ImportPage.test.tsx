import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const s = vi.hoisted(() => ({ nav: vi.fn(), analyze: vi.fn(), scan: vi.fn(), title: "" }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => s.nav,
}));
vi.mock("../../components/LibraryFolders", () => ({
  LibraryFolders: ({ onAct, action }: { onAct: (x: unknown) => void; action: (x: { analysed: number; photos: number }) => string }) => {
    const done = { id: "s9", root_alias: "t", sub_path: "第19周", photos: 73, analysed: 73 };
    return <button onClick={() => onAct(done)}>{action(done)}</button>;
  },
}));
vi.mock("../../components/FolderPicker", () => ({
  FolderPicker: ({ onPick, action, title, videosOnly }: { onPick: (r: string, p: string) => void; action: string; title?: string; videosOnly?: { action: string; onPick: (r: string, p: string) => void } }) => {
    s.title = title ?? "";
    return <><button onClick={() => onPick("photos", "trip")}>{action}</button>
      {videosOnly ? <button onClick={() => videosOnly.onPick("photos", "clips")}>{videosOnly.action}</button> : null}</>;
  },
}));
vi.mock("../../lib/api", async (orig) => {
  const real = await orig<typeof import("../../lib/api")>();
  return {
    ...real,
    api: { createSource: async () => ({ id: "src1" }), analyzeSource: s.analyze, scanSource: s.scan },
  };
});

import { ApiError, api } from "../../lib/api";
import { ImportPage } from "./ImportPage";

const ui = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ImportPage />
    </QueryClientProvider>,
  );

beforeEach(() => {
  s.nav.mockReset();
  s.analyze.mockReset();
  s.scan.mockReset();
});

describe("匯入 (ADR-0029)", () => {
  it("[VID-UI-009] 提供獨立的影片索引入口，不會誤啟動照片分析", () => {
    const { unmount } = ui();
    expect(screen.getByText(/影片需另外建立索引/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "前往影片" }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/videos" });
    expect(s.analyze).not.toHaveBeenCalled();
    unmount();
    const client = new QueryClient();
    client.setQueryData(["capabilities"], { single_user: false });
    render(<QueryClientProvider client={client}><ImportPage /></QueryClientProvider>);
    expect(screen.queryByRole("button", { name: "前往影片" })).toBeNull();
  });
  it("[VID-UI-030] 只有影片的資料夾：加入後到影片頁建立索引，不做照片分析", async () => {
    ui();
    fireEvent.click(screen.getByRole("button", { name: "前往影片並建立索引" }));
    await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/videos", search: { source: "src1" } }));
    expect(s.analyze).not.toHaveBeenCalled();
  });
  it("[IMP-011] 加入資料夾就開始分析，並回到照片頁", async () => {
    s.analyze.mockResolvedValue({ job_id: "j1" });
    ui();
    fireEvent.click(await screen.findByRole("button", { name: "加入圖庫並開始分析" }));
    await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/" }));
    expect(s.analyze).toHaveBeenCalledWith("src1");
    expect(s.scan).not.toHaveBeenCalled();
  });

  it("[IMP-011] 模型還沒好時說明原因，可以先只加入照片", async () => {
    s.analyze.mockRejectedValue(new ApiError(409, { blockers: [{ code: "MODEL_NOT_INSTALLED", params: {}, fixes: [] }] }));
    s.scan.mockResolvedValue({ task_id: "t" });
    ui();
    fireEvent.click(await screen.findByRole("button", { name: "加入圖庫並開始分析" }));
    const only = await screen.findByRole("button", { name: "先只加入照片，不做 AI 分析" });
    expect(document.querySelector('[data-code="MODEL_NOT_INSTALLED"]')).not.toBeNull();
    expect(s.nav).not.toHaveBeenCalled();
    fireEvent.click(only);
    await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/" }));
    expect(s.scan).toHaveBeenCalledWith("src1");
  });

  it("[IMP-035] 回歸：重新分析留在這頁，說明照片已是最新（驗證第 3 輪：瞬間結束又跳走）", async () => {
    s.analyze.mockResolvedValue({ job_id: "j", operation_id: "j" });
    ui();
    fireEvent.click(screen.getByRole("button", { name: "重新分析" }));
    await waitFor(() => expect(s.analyze).toHaveBeenCalledWith("s9"));
    expect((await screen.findByRole("status")).textContent).toContain("第19周");
    expect(screen.getByRole("status").textContent).toContain("都已分析過");
    expect(s.nav).not.toHaveBeenCalled();
  });

  it("[IMP-041] 匯入頁的標題階層：h1 之下兩個同級的區塊標題，不再有小標題直接疊在大標題上；選資料夾的區塊就叫「或加入新的資料夾」", () => {
    s.title = "";
    const view = ui();
    const heads = [...view.container.querySelectorAll("h1, h2, h3")].map((h) => `${h.tagName} ${h.textContent}`);
    expect(heads).toEqual(["H1 匯入照片", "H2 已在圖庫的資料夾"]); // the picker (mocked here) draws the other h2 itself
    expect(s.title).toBe("或加入新的資料夾");
    const h2 = view.container.querySelector("h2")!;
    expect(h2.className).toBe("text-lg font-semibold"); // the size the picker's own h2 has
    expect(view.container.querySelector("h2 + h2")).toBeNull();
  });

  it("[IMP-043] 圖庫還沒有任何資料夾時，不顯示底下空無一物的「已在圖庫的資料夾」；有資料夾時照舊（UX 稽核 156-7）", async () => {
    const sources = vi.fn(async (): Promise<unknown[]> => []);
    (api as unknown as { sources: unknown }).sources = sources;
    try {
      const empty = ui();
      await waitFor(() => expect(sources).toHaveBeenCalled());
      await waitFor(() => expect(screen.queryByRole("heading", { name: "已在圖庫的資料夾" })).toBeNull());
      expect([...empty.container.querySelectorAll("h1, h2")].map((h) => h.textContent)).toEqual(["匯入照片"]);
      // Changed in UX round 156-8 (the reviewer rejected it): this asserted 「或加入新的資料夾」 here, an 「或」 with
      // nothing before it once the section above is gone. The picker is still there, under its own name (IMP-044).
      expect(s.title).toBe("加入資料夾");
      empty.unmount();
      sources.mockResolvedValue([{ id: "s9", root_alias: "t", sub_path: "第19周", photos: 73, analysed: 73 }]);
      ui();
      await waitFor(() => expect(sources).toHaveBeenCalledTimes(2));
      expect(await screen.findByRole("heading", { name: "已在圖庫的資料夾" })).toBeTruthy();
    } finally {
      delete (api as unknown as { sources?: unknown }).sources;
    }
  });

  it("[IMP-044] 圖庫還沒有資料夾時，選資料夾的區塊叫「加入資料夾」，前面沒有東西可以「或」；已有資料夾時才是「或加入新的資料夾」（UX 稽核 156-8）", async () => {
    const sources = vi.fn(async (): Promise<unknown[]> => []);
    (api as unknown as { sources: unknown }).sources = sources;
    try {
      s.title = "";
      const empty = ui();
      await waitFor(() => expect(s.title).toBe("加入資料夾"));
      empty.unmount();
      sources.mockResolvedValue([{ id: "s9", root_alias: "t", sub_path: "第19周", photos: 73, analysed: 73 }]);
      ui();
      await screen.findByRole("heading", { name: "已在圖庫的資料夾" });
      expect(s.title).toBe("或加入新的資料夾");
    } finally {
      delete (api as unknown as { sources?: unknown }).sources;
    }
  });
});

