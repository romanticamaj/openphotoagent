import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { QuickSuggestions } from "./QuickSuggestions";

const f = vi.hoisted(() => ({ suggest: vi.fn(), create: vi.fn(), labels: vi.fn() }));
vi.mock("../../lib/api", () => ({
  mediaUrl: (id: string) => id,
  api: {
    quickAvailable: async () => ({ available: true }),
    quickSuggestions: f.suggest, createSelection: f.create, selectionLabels: f.labels,
  },
}));

const rows = {
  categories: [{ key: "food", name: "美食" }, { key: "pets", name: "動物" }],
  items: [
    { asset_id: "a", uncertain: false, category: "food", candidates: ["food", "pets"] },
    { asset_id: "b", uncertain: true, category: null, candidates: ["pets", "food"] },
  ],
};
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  f.suggest.mockResolvedValue(rows);
  f.create.mockResolvedValue({ id: "chosen", count: 1 });
  f.labels.mockResolvedValue({ updated: 1 });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = (ids: string[] | null) =>
    <QueryClientProvider client={qc}><QuickSuggestions ids={ids} /></QueryClientProvider>;
  const view = render(page(["a", "b"]));
  return (ids: string[] | null) => view.rerender(page(ids));
}

it("[QUICK-007] no automatic application and a low-confidence photo needs a human choice", async () => {
  show();
  const open = await screen.findByRole("button", { name: "快速建議分類" });
  expect(f.suggest).not.toHaveBeenCalled();
  fireEvent.click(open);
  await screen.findByText(/不確定.*1/);
  const choices = screen.getAllByRole("combobox") as HTMLSelectElement[];
  expect(choices.map((x) => x.value)).toEqual(["food", ""]);
  fireEvent.keyDown(choices[1], { key: "Enter" });
  expect(f.create).not.toHaveBeenCalled();
  fireEvent.change(choices[1], { target: { value: "pets" } });
  fireEvent.click(screen.getByRole("button", { name: /套用.*動物.*1/ }));
  await waitFor(() => expect(f.labels).toHaveBeenCalledWith("chosen", { category: "pets" }));
  expect(f.create).toHaveBeenCalledWith({ asset_ids: ["b"] });
  expect(f.create).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: /套用.*動物/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "關閉" }));
  expect(f.labels).toHaveBeenCalledTimes(1);
});

it("[QUICK-008] changed selection cannot reuse a late reply and select-all never expands", async () => {
  let resolve!: (r: typeof rows) => void;
  f.suggest.mockReturnValue(new Promise((done) => { resolve = done; }));
  const change = show();
  fireEvent.click(await screen.findByRole("button", { name: "快速建議分類" }));
  await waitFor(() => expect(f.suggest).toHaveBeenCalledTimes(1));
  change(["c"]);
  resolve(rows);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  change(null);
  expect(screen.queryByRole("button", { name: "快速建議分類" })).toBeNull();
  expect(f.create).not.toHaveBeenCalled();
});

it("[QUICK-007] a reference chip only changes the choice and never saves it on its own", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "快速建議分類" }));
  const hint = await screen.findByRole("button", { name: /第 2 張.*動物/ });
  fireEvent.click(hint);
  expect(hint.getAttribute("aria-pressed")).toBe("true");
  expect((screen.getAllByRole("combobox")[1] as HTMLSelectElement).value).toBe("pets");
  fireEvent.click(hint);
  expect((screen.getAllByRole("combobox")[1] as HTMLSelectElement).value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "關閉" }));
  expect(f.create).not.toHaveBeenCalled();
  expect(f.labels).not.toHaveBeenCalled();
});
