import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { IntegrationsPage } from "./IntegrationsPage";

const api = vi.hoisted(() => ({
  mcpTokens: vi.fn(), mcpSettings: vi.fn(), putMcpSettings: vi.fn(), mcpProposals: vi.fn(), preflightFull: vi.fn(),
}));
vi.mock("../../lib/api", () => ({ api }));
vi.mock("@tanstack/react-router", () => ({ Link: "a" }));

const initial = { enabled: true, allow_apply_requests: false, media_policy: "thumb_512" };
const saved = { ...initial, enabled: false, media_policy: "none" };
function deferred() {
  let resolve!: (value: typeof initial) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<typeof initial>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("zh-TW");
  api.mcpSettings.mockResolvedValue(initial);
  api.mcpTokens.mockResolvedValue([]);
  api.mcpProposals.mockResolvedValue([]);
});

async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><IntegrationsPage /></QueryClientProvider>);
  const toggle = await screen.findByRole<HTMLInputElement>("checkbox", { name: "啟用 MCP Server" });
  const policy = screen.getByRole<HTMLSelectElement>("combobox", { name: "縮圖上限" });
  return { client, toggle, policy };
}

it("[MCP-PREF-003] keeps confirmed data separate and admits just one workspace change at a time", async () => {
  const pending = deferred();
  api.putMcpSettings.mockReturnValue(pending.promise);
  const { client, toggle, policy } = await setup();
  fireEvent.click(toggle);
  await waitFor(() => expect(api.putMcpSettings).toHaveBeenCalledTimes(1));
  expect(toggle.checked).toBe(false);
  expect(toggle.closest("fieldset")?.getAttribute("aria-busy")).toBe("true");
  expect(toggle.closest("fieldset")?.querySelector('[role="status"]')?.textContent).toBeTruthy();
  expect(client.getQueryData(["mcp-settings"])).toEqual(initial);
  fireEvent.change(policy, { target: { value: "thumb_256" } });
  fireEvent.click(toggle);
  await act(async () => pending.resolve(saved));
  await waitFor(() => expect(policy.value).toBe("none"));
  expect(toggle.checked).toBe(false);
  expect(api.putMcpSettings).toHaveBeenCalledTimes(1);
  expect(toggle.closest("fieldset")?.getAttribute("aria-busy")).not.toBe("true");
});

it("[MCP-PREF-003] a double-click on an enable fix cannot start a second save", async () => {
  const pending = deferred();
  api.mcpSettings.mockResolvedValue({ ...initial, enabled: false });
  api.mcpTokens.mockResolvedValue([{ id:"one", name:"Test", number:1, scopes:["photos:read"], images_returned:0, calls:0 }]);
  api.preflightFull.mockResolvedValueOnce({ blockers: [{code:"MCP_DISABLED", fixes:[{id:"enable_mcp",type:"open_settings",target:"enable-mcp"}]}] })
    .mockResolvedValue({ blockers: [] });
  api.putMcpSettings.mockReturnValue(pending.promise);
  await setup();
  fireEvent.click(await screen.findByRole("button", { name: "測試連線" }));
  const fix = await screen.findByRole("button", { name: "啟用 AI 助手連線" });
  fireEvent.click(fix);
  fireEvent.click(fix);
  await act(async () => pending.resolve(initial));
  await screen.findByTestId("mcp-test-ok");
  expect(api.putMcpSettings).toHaveBeenCalledTimes(1);
  expect(api.preflightFull).toHaveBeenCalledTimes(2);
});

it("[MCP-PREF-004] a failed save and failed refresh never leave a false privacy indicator", async () => {
  const pending = deferred();
  api.putMcpSettings.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(saved);
  const { toggle, client } = await setup();
  api.mcpSettings.mockRejectedValue(new Error("offline"));
  fireEvent.click(toggle);
  await waitFor(() => expect(api.putMcpSettings).toHaveBeenCalledTimes(1));
  await act(async () => pending.reject(new Error("not saved")));
  expect(await screen.findByText("無法變更設定，請再試一次。")).toBeTruthy();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(toggle.checked).toBe(true);
  expect(client.getQueryData(["mcp-settings"])).toEqual(initial);
  fireEvent.click(toggle);
  await waitFor(() => expect(client.getQueryData(["mcp-settings"])).toEqual(saved));
});

it("[MCP-PREF-004] a stale read cannot overwrite a confirmed response", async () => {
  const read = deferred();
  const { client, toggle, policy } = await setup();
  api.mcpSettings.mockReturnValueOnce(read.promise);
  const old = client.refetchQueries({ queryKey: ["mcp-settings"] });
  api.putMcpSettings.mockResolvedValue(saved);
  fireEvent.click(toggle);
  await waitFor(() => expect(policy.value).toBe("none"));
  await act(async () => { read.resolve(initial); await old; });
  expect(client.getQueryData(["mcp-settings"])).toEqual(saved);
});

it("[MCP-PREF-004] does not misrepresent an existing 1024 px policy as no thumbnail sharing", async () => {
  api.mcpSettings.mockResolvedValue({ ...initial, media_policy: "thumb_1024" });
  const { policy } = await setup();
  expect(policy.value).toBe("thumb_1024");
  expect(policy.selectedOptions[0].textContent).toContain("1024");
  expect(api.putMcpSettings).not.toHaveBeenCalled();
});
