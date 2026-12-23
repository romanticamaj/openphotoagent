// 「一類一類看」 (REV-097..): the suggestions of one category together; what is wrong is tapped away, the rest confirmed.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ groups: vi.fn(), batch: vi.fn(), confirm: vi.fn(), reopen: vi.fn(), reviews: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    reviews: s.reviews, reviewGroups: s.groups, reviewBatch: s.batch, confirmReviews: s.confirm, reopenReviews: s.reopen,
    preset: async () => ({ categories: [{ key: "food", name: "美食" }, { key: "pets", name: "動物" }] }),
    job: async () => ({ id: "j1", params: {} }),
  },
}));
import { ReviewPage } from "./ReviewPage";

const item = (i: number, category = "food") => ({ id: `r${i}`, asset_id: `a${i}`, ch: null, job_id: "j1", status: "pending", reason: "low_confidence", suggested: { category, confidence: 0.9 } });
const ui = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ReviewPage jobId="j1" /></QueryClientProvider>);
const queue = (food: number, pets: number) => {
  s.reviews.mockResolvedValue({ count: food + pets, items: [item(1)] });
  s.groups.mockResolvedValue({ count: food + pets, items: [], groups: [{ category: "food", count: food }, { category: "pets", count: pets }] });
};
const tiles = () => within(screen.getByRole("group", { name: /美食/ })).getAllByRole("button");

beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  localStorage.clear();
  s.batch.mockResolvedValue({ count: 3, items: [item(1), item(2), item(3)] });
});

describe("one category at a time", () => {
  it("[REV-097] 張數多時先一類一類看；少時一張一張；選過就記得", async () => {
    queue(60, 4);
    const first = ui();
    expect(await screen.findByRole("button", { name: "美食 60" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "一類一類看" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "一張一張看" }));
    expect(await screen.findByTestId("review-photo")).toBeTruthy();
    first.unmount();
    ui();
    expect(await screen.findByTestId("review-photo")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "美食 60" })).toBeNull();
  });

  it("[REV-097] 只有幾張時從一張一張開始，仍可以換", async () => {
    queue(3, 1);
    ui();
    expect(await screen.findByTestId("review-photo")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "一類一類看" }));
    expect(await screen.findByRole("button", { name: "美食 3" })).toBeTruthy();
  });

  it("[REV-098] 點掉不對的，只確認畫面上留著的；點掉的不會再出現在下一批；可以復原", async () => {
    queue(60, 4);
    ui();
    await waitFor(() => expect(tiles()).toHaveLength(3));
    fireEvent.click(tiles()[1]);
    expect(tiles()[1].getAttribute("aria-pressed")).toBe("false");
    s.confirm.mockResolvedValue({ confirmed: ["r1", "r3"] });
    s.batch.mockResolvedValue({ count: 58, items: [item(2), item(4)] });
    fireEvent.click(screen.getByRole("button", { name: "這 2 張都是美食" }));
    await waitFor(() => expect(s.confirm).toHaveBeenCalledWith("food", ["r1", "r3"]));
    const note = await screen.findByTestId("batch-done");
    expect(note.textContent).toContain("已確認 2 張是美食");
    await waitFor(() => expect(tiles()).toHaveLength(1)); // r2 waits for one-at-a-time
    expect(screen.getByText(/點掉的 1 張/)).toBeTruthy();
    s.reopen.mockResolvedValue({ reopened: ["r1", "r3"] });
    fireEvent.click(within(note).getByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.reopen).toHaveBeenCalledWith(["r1", "r3"]));
    await waitFor(() => expect(screen.queryByTestId("batch-done")).toBeNull());
  });

  it("[REV-098] 最後一批確認完，仍說得出確認了幾張、可以復原", async () => {
    queue(60, 0);
    ui();
    await waitFor(() => expect(tiles()).toHaveLength(3));
    s.confirm.mockResolvedValue({ confirmed: ["r1", "r2", "r3"] });
    s.reviews.mockResolvedValue({ count: 0, items: [] });
    s.groups.mockResolvedValue({ count: 0, items: [], groups: [] });
    s.batch.mockResolvedValue({ count: 0, items: [] });
    fireEvent.click(screen.getByRole("button", { name: "這 3 張都是美食" }));
    expect(await screen.findByText("沒有待確認的照片")).toBeTruthy();
    expect(within(screen.getByTestId("batch-done")).getByRole("button", { name: "復原" })).toBeTruthy();
  });

  it("[REV-098] 沒存成就說明，照片還在；全部點掉時不能確認並說原因", async () => {
    queue(60, 4);
    ui();
    await waitFor(() => expect(tiles()).toHaveLength(3));
    s.confirm.mockRejectedValue(new Error("x"));
    fireEvent.click(screen.getByRole("button", { name: "這 3 張都是美食" }));
    expect((await screen.findByRole("alert")).textContent).toContain("無法儲存");
    expect(tiles()).toHaveLength(3);
    tiles().forEach((x) => fireEvent.click(x));
    const go = screen.getByRole("button", { name: "這 0 張都是美食" });
    expect(go.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("至少留一張")).toBeTruthy();
  });
});
