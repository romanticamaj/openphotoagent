import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { ApiError } from "../../lib/api";
import { IntegrationsPage } from "./IntegrationsPage";

const ops = vi.hoisted(() => ({
  connect: vi.fn(), config: vi.fn(), install: vi.fn(), copy: vi.fn(), folders: vi.fn(), drafts: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children }: { to: string; params: Record<string, string>; children: React.ReactNode }) => (
    <a href={to.replace(/\$(\w+)/g, (_, key) => params[key])}>{children}</a>
  ),
}));
vi.mock("../../lib/api", async (base) => ({
  ...(await base<typeof import("../../lib/api")>()),
  api: {
    mcpTokens: async () => [], mcpProposals: ops.drafts,
    mcpSettings: async () => ({ enabled: true, media_policy: "thumb_256" }),
    connectMcpClient: ops.connect, mcpClientProposal: ops.config, installMcpClient: ops.install,
    sources: ops.folders, roots: async () => [{ alias: "sorted", mode: "rw" }],
  },
}));
const snippet = '[mcp_servers.openphotoagent]\ncommand = "C:/Program Files/opagent.exe"\nargs = ["mcp", "--profile", "opa-client-demo"]';
beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("zh-TW");
  ops.drafts.mockResolvedValue([]);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: ops.copy.mockResolvedValue(undefined) } });
  ops.folders.mockResolvedValue([{ id: "s1", root_alias: "photos", sub_path: "去年旅行" }]);
  ops.connect.mockResolvedValue({ id: "demo", credential: { store: "keyring", warning: null } });
  ops.config.mockResolvedValue({
    client: "codex", manual: true, path: "C:/User/.codex/config.toml", exists: true, before: null,
    after: { command: "C:/Program Files/opagent.exe", args: ["mcp"] }, snippet,
  });
});
const open = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><IntegrationsPage /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "連接 AI 助手" }));
  return within(screen.getByTestId("mcp-wizard"));
};

describe("local connections", () => {
  it("[MCP-UI-006] an ambiguous root explains which permission needs attention and leaves the grant editable", async () => {
    ops.connect.mockRejectedValueOnce(new ApiError(409, { code: "MCP_ROOT_AMBIGUOUS" }));
    const w = open();
    fireEvent.click(w.getByRole("radio", { name: "指定資料夾" }));
    fireEvent.click(await w.findByRole("checkbox", { name: "photos/去年旅行" }));
    fireEvent.click(w.getByRole("button", { name: "建立並繼續" }));
    const hint = await w.findByRole("alert");
    expect(hint.textContent).toMatch(/多台電腦.*同名.*別名/);
    expect((w.getByRole("checkbox", { name: "photos/去年旅行" }) as HTMLInputElement).checked).toBe(true);
    expect(ops.config).not.toHaveBeenCalled();
  });
  it("[MCP-UI-004] a writable parent never expands the selected reading folders", async () => {
    ops.folders.mockResolvedValue([
      { id: "s1", root_alias: "sorted", sub_path: "旅行" },
      { id: "s2", root_alias: "sorted", sub_path: "家人" },
    ]);
    const w = open();
    fireEvent.click(w.getByRole("checkbox", { name: /產生整理計畫/ }));
    fireEvent.click(w.getByRole("checkbox", { name: /搜尋影片與預覽時間點/ }));
    fireEvent.click(w.getByRole("radio", { name: "指定資料夾" }));
    fireEvent.click(await w.findByRole("checkbox", { name: "sorted/旅行" }));
    fireEvent.click(await w.findByRole("radio", { name: /sorted/ }));
    fireEvent.click(w.getByRole("button", { name: "建立並繼續" }));
    await waitFor(() => expect(ops.connect).toHaveBeenCalledWith("codex",
      ["photos:read", "videos:read", "organize:propose"],
      [{ source: "sorted", path: "旅行" }], [{ source: "sorted", path: "" }]));
  });
  it("[MCP-UI-005] confirms the exact input and output separately before connecting", async () => {
    const w = open();
    fireEvent.click(w.getByRole("checkbox", { name: /產生整理計畫/ }));
    fireEvent.click(w.getByRole("radio", { name: "指定資料夾" }));
    fireEvent.click(await w.findByRole("checkbox", { name: "photos/去年旅行" }));
    fireEvent.click(await w.findByRole("radio", { name: /sorted/ }));
    const summary = w.getByRole("region", { name: "確認助手的權限" });
    expect(summary.textContent).toContain("photos/去年旅行");
    expect(summary.textContent).toMatch(/規劃輸出.*sorted/);
    expect(summary.textContent).toContain("不會增加讀取權限");
    expect(summary.textContent).not.toContain("縮圖");
    expect(ops.connect).not.toHaveBeenCalled();
  });
  it("[MCP-PROP-006] shows the actual recovery folder instead of a different destination", async () => {
    ops.drafts.mockResolvedValue([{ id: "trash", name: "Codex", grant: 3, action: "trash", total: 2,
      target: "photos/.opagent-trash", state: "draft", approval_id: null }]);
    render(<QueryClientProvider client={new QueryClient()}><IntegrationsPage /></QueryClientProvider>);
    const group = within(await screen.findByRole("region", { name: "AI 整理提案" }));
    expect(group.queryByText("photos/.opagent-trash")).toBeTruthy();
    expect(group.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/plans/trash"]);
  });
  it("[MCP-PROP-003] only links to inspectable drafts or the existing human decision", async () => {
    const base = { name: "Codex", grant: 2, action: "copy", total: 4, target: "sorted/Trip", created_at: null };
    ops.drafts.mockResolvedValue([
      { ...base, id: "p1", state: "draft", approval_id: null },
      { ...base, id: "p2", state: "pending", approval_id: "a1" },
      { ...base, id: "p3", state: "revoked", approval_id: null },
      { ...base, id: "p4", state: "stale", approval_id: null },
    ]);
    render(<QueryClientProvider client={new QueryClient()}><IntegrationsPage /></QueryClientProvider>);
    const group = within(await screen.findByRole("region", { name: "AI 整理提案" }));
    expect(group.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/plans/p1", "/approvals/a1"]);
    expect(group.getAllByText(/#2/)).toHaveLength(4);
    expect(group.getByText(/授權已撤銷/)).toBeTruthy();
    expect(group.getByText(/計畫已變更/)).toBeTruthy();
    expect(ops.connect).not.toHaveBeenCalled();
    expect(ops.install).not.toHaveBeenCalled();
  });
  it("[MCP-UI-001] offers a scoped Codex snippet, never writes TOML and only copies on request", async () => {
    const w = open();
    expect((w.getByRole("checkbox", { name: "搜尋與讀取照片資訊" }) as HTMLInputElement).checked).toBe(true);
    const video = w.getByRole("checkbox", { name: "搜尋影片與預覽時間點" }) as HTMLInputElement;
    expect(video.checked).toBe(false);
    fireEvent.click(w.getByRole("radio", { name: "Codex" }));
    fireEvent.click(video);
    fireEvent.click(w.getByRole("radio", { name: "指定資料夾" }));
    fireEvent.click(await w.findByRole("checkbox", { name: "photos/去年旅行" }));
    expect(w.getByText(/檔名與描述/)).toBeTruthy();
    fireEvent.click(w.getByRole("button", { name: "建立並繼續" }));
    expect(await w.findByText(/mcp_servers\.openphotoagent/)).toBeTruthy();
    expect(ops.connect).toHaveBeenCalledWith("codex", ["photos:read", "videos:read"], [{ source: "photos", path: "去年旅行" }]);
    expect(ops.config).toHaveBeenCalledWith("codex", "demo");
    expect(ops.copy).not.toHaveBeenCalled();
    expect(w.queryByRole("button", { name: "寫入設定" })).toBeNull();
    fireEvent.click(w.getByRole("button", { name: "複製設定" }));
    await waitFor(() => expect(ops.copy).toHaveBeenCalledWith(snippet));
    fireEvent.click(w.getByRole("button", { name: "完成" }));
    expect(screen.queryByTestId("mcp-wizard")).toBeNull();
    expect(ops.install).not.toHaveBeenCalled();
  });
  it("[MCP-UI-002] folder constraints and disabled dependencies cannot turn into a broader grant", async () => {
    const w = open();
    fireEvent.click(w.getByRole("radio", { name: "Codex" }));
    fireEvent.click(w.getByRole("checkbox", { name: /產生整理計畫/ }));
    fireEvent.click(w.getByRole("radio", { name: "指定資料夾" }));
    fireEvent.click(w.getByRole("button", { name: "建立並繼續" }));
    expect(ops.connect).not.toHaveBeenCalled();
    expect(w.getByText(/請至少選一個資料夾/)).toBeTruthy();
    fireEvent.click(await w.findByRole("checkbox", { name: "photos/去年旅行" }));
    expect(w.getByText(/可寫入的目的地/)).toBeTruthy();
    fireEvent.click(w.getByRole("checkbox", { name: "搜尋與讀取照片資訊" }));
    expect(w.queryByRole("checkbox", { name: /產生整理計畫/ })).toBeNull();
    fireEvent.click(w.getByRole("checkbox", { name: "搜尋影片與預覽時間點" }));
    fireEvent.click(w.getByRole("button", { name: "建立並繼續" }));
    await waitFor(() => expect(ops.connect).toHaveBeenCalledWith("codex", ["videos:read"], [{ source: "photos", path: "去年旅行" }]));
  });
  it("[MCP-UI-003] retries a failed proposal without creating another token", async () => {
    ops.config.mockRejectedValueOnce(new Error("unavailable"));
    const w = open();
    fireEvent.click(w.getByRole("radio", { name: "Codex" }));
    fireEvent.click(w.getByRole("button", { name: "建立並繼續" }));
    fireEvent.click(await w.findByRole("button", { name: "重新取得設定" }));
    expect(await w.findByText(/mcp_servers\.openphotoagent/)).toBeTruthy();
    expect(ops.connect).toHaveBeenCalledTimes(1);
    expect(ops.config).toHaveBeenCalledTimes(2);
    expect(ops.install).not.toHaveBeenCalled();
  });

  it("[MCP-UI-007] 回歸：清單的直接子元素一律是 listitem：「載入中」是 li 裡的 status，不是把 li 自己改成 status（axe list，A11Y-010 在 /settings/integrations）", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><IntegrationsPage /></QueryClientProvider>);
    const lists = () => [...document.querySelectorAll("ul, ol")];
    const bad = () => lists().flatMap((l) => [...l.children]).filter((c) => c.tagName !== "LI" || (c.hasAttribute("role") && c.getAttribute("role") !== "listitem"));
    // while the connections are still loading
    const loading = screen.getByRole("status");
    expect(lists().length).toBeGreaterThan(0);
    expect(bad()).toEqual([]);
    expect(loading.closest("li")).toBeTruthy();
    // and once they are in
    await waitFor(() => expect(document.querySelector(".connect-empty")).toBeTruthy());
    expect(bad()).toEqual([]);
  });
});
