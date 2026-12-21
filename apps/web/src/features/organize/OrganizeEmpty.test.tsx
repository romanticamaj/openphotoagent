// Round 156: 整理 with an empty library showed the heading 「選一個已在圖庫的資料夾」 over nothing.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ sources: vi.fn(), nav: vi.fn() }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => s.nav,
}));
vi.mock("../../components/FolderPicker", () => ({ FolderPicker: ({ title }: { title?: string }) => <div data-testid="picker">{title}</div> }));
vi.mock("../../lib/events", () => ({ useServerEvents: () => undefined }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    sources: s.sources,
    folderPreview: async () => ({ photos: 3 }),
    roots: async () => [{ alias: "sorted", mode: "rw" }],
    preset: async () => ({ categories: [] }),
    jobs: async () => [],
    readiness: async () => ({ ready: true, steps: [] }),
  },
}));

import { OrganizeWizard } from "./OrganizeWizard";

const ui = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OrganizeWizard /></QueryClientProvider>);
beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage("zh-TW");
});

describe("整理 with nothing in the library", () => {
  it("[EMPTY-013] 回歸：圖庫是空的時候，整理的第一步是共用的空狀態並帶到匯入；沒有底下空無一物的「選一個已在圖庫的資料夾」（UX 稽核 156）", async () => {
    s.sources.mockResolvedValue([]);
    ui();
    const box = await screen.findByTestId("empty-state");
    expect(box.querySelector("h2")?.textContent).toBe("圖庫裡還沒有照片");
    expect(box.textContent).toContain("先匯入一個資料夾，之後就能從這裡整理。");
    expect(screen.queryByRole("heading", { name: "選一個已在圖庫的資料夾" })).toBeNull();
    fireEvent.click(within(box).getByRole("button", { name: "匯入照片" }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/import" });
    // a folder outside the library can still be organized
    expect(screen.getByText("圖庫以外的資料夾…").closest("details")).toBeTruthy();
  });

  it("[EMPTY-013] 圖庫有資料夾時照舊：標題與資料夾，沒有空狀態；還在載入時也不先閃空狀態", async () => {
    s.sources.mockResolvedValue([{ id: "s1", root_alias: "photos", sub_path: "trip", photos: 3, analysed: 3 }]);
    ui();
    expect(screen.queryByTestId("empty-state")).toBeNull();
    expect(await screen.findByRole("button", { name: "整理這個資料夾" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "選一個已在圖庫的資料夾" })).toBeTruthy();
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });

  it("[ORG-UI-091] 「圖庫以外的資料夾…」展開後不再接一個意思相同的標題「或選其他資料夾」：資料夾樹以那一行為名", async () => {
    s.sources.mockResolvedValue([]);
    ui();
    await waitFor(() => expect(screen.getByTestId("picker")).toBeTruthy());
    expect(screen.getByTestId("picker").textContent).toBe("");
    expect(screen.queryByText("或選其他資料夾")).toBeNull();
  });
});
