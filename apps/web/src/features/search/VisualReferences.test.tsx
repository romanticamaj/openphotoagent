import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { SearchPage } from "./SearchPage";

const mock = vi.hoisted(() => ({ search: vi.fn(), visualSuggestions: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, size: string) => `/m/${id}/${size}`,
  api: {
    ...mock, searchIndex: async () => ({ total: 10, searchable: 10 }),
    preset: async () => ({ categories: [] }), roots: async () => [],
  },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(), Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
const hit = { asset_id: "a", matched_by: ["tag"], caption: "沙灘", tags: [], taken_at: null, score: 0.9 };
const other = { ...hit, asset_id: "extra", caption: "海浪", matched_by: ["image_vector"] };
const page = { items: [], total: 0, facets: {}, degraded: [], next_cursor: null };
const suggestion = { reason: "ok", possible: [hit, other] };
const ask = "用原句找相似畫面";
const request = () => fireEvent.click(screen.getByRole("button", { name: ask }));
function open(q = "海邊的浪", single = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryData(["capabilities"], { single_user: single, deployment: single ? "desktop" : "server" });
  const view = (text: string) => <QueryClientProvider client={client}><SearchPage q={text} /></QueryClientProvider>;
  const mounted = render(view(q));
  return { change: (text: string) => mounted.rerender(view(text)), unmount: mounted.unmount };
}
beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("zh-TW");
  mock.search.mockResolvedValue(page);
  mock.visualSuggestions.mockResolvedValue(suggestion);
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
describe("local photo references", () => {
  it("[STUDIO-VIS-001] date and tag chips stay in scope, visual references never enter select all", async () => {
    const plan = { filters: { taken_at: { from: "2025-01-01", to: "2025-12-31" } }, explain: ["「去年」→ 2025"], text: "海邊的浪", unapplied: [] };
    mock.search.mockResolvedValue({ ...page, planner: plan, facets: { tags: { beach: 1 } }, items: [hit], total: 1 });
    open("去年海邊的浪");
    const tag = await screen.findByRole("button", { name: /beach/ });
    fireEvent.click(tag);
    await waitFor(() => expect(mock.search.mock.calls.length).toBeGreaterThan(1));
    await screen.findByRole("gridcell");
    expect(mock.visualSuggestions).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: ask })).toBeTruthy();
    request();
    const group = within(await screen.findByRole("region", { name: "相似參考" }));
    const target = await group.findByRole("button", { name: /海浪/ });
    expect(mock.visualSuggestions).toHaveBeenCalledWith({
      q: "海邊的浪", filters: { tags_all: ["beach"], taken_from: "2025-01-01", taken_to: "2025-12-31" }, collapse_duplicates: true,
    });
    expect(group.queryByRole("button", { name: /沙灘/ })).toBeNull();
    expect(group.getByText(/不列入全選/)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("gridcell"), { ctrlKey: true, key: "a" });
    expect(screen.getAllByRole("gridcell", { selected: true })).toHaveLength(1);
    expect(screen.getByText("已選 1 張")).toBeTruthy();
    target.focus();
    fireEvent.click(target);
    const ref = within(screen.getByRole("dialog"));
    expect(ref.getByRole("img").getAttribute("src")).toBe("/m/extra/p1024");
    expect(ref.queryByRole("button", { name: /刪除|移入|旋轉/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(document.activeElement).toBe(target);
  });
  it("[STUDIO-VIS-002] clears previous references on query change", async () => {
    const { change } = open();
    await screen.findByText("找不到符合的照片");
    expect(screen.queryByRole("button", { name: ask })).toBeTruthy();
    request();
    await screen.findByRole("button", { name: /海浪/ });
    change("陽光下的橘子");
    await screen.findByText(/陽光下的橘子/, { selector: "h1" });
    expect(screen.queryByRole("button", { name: /海浪/ })).toBeNull();
    expect(mock.visualSuggestions).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["小明的海邊照片", true, { persons_all: ["pid"] }], ["東京海邊", true, { country: "JP" }],
    ["海邊的浪", false, {}], ["山".repeat(129), true, {}], [" ", true, {}],
  ])("[STUDIO-VIS-002] fails closed for unresolved restrictions", async (q, single, filters) => {
    mock.search.mockResolvedValue({ ...page, planner: { filters, text: q, explain: [], unapplied: [] } });
    open(q, single);
    await screen.findByText("找不到符合的照片");
    expect(screen.queryByRole("button", { name: ask })).toBeNull();
    expect(mock.visualSuggestions).not.toHaveBeenCalled();
  });
  it.each([
    ["not_visual", /不適合/], ["unavailable", /暫時無法/], ["no_match", /沒有其他/],
  ])("[STUDIO-VIS-003] distinguishes %s and preserves search results", async (reason, msg) => {
    mock.visualSuggestions.mockRejectedValueOnce(new Error("internal")).mockResolvedValue({ reason, possible: [] });
    open();
    await screen.findByText("找不到符合的照片");
    expect(screen.queryByRole("button", { name: ask })).toBeTruthy();
    request();
    fireEvent.click(await screen.findByRole("button", { name: "重試比對" }));
    const group = within(screen.getByRole("region", { name: "相似參考" }));
    expect(await group.findByText(msg)).toBeTruthy();
    expect(mock.search).toHaveBeenCalledTimes(1);
    expect(mock.visualSuggestions).toHaveBeenCalledTimes(2);
  });
});
