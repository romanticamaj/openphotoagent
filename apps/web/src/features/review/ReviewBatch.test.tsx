// 「一類一類看」 (REV-097..): the suggestions of one category together; what is wrong is tapped away, the rest confirmed.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ groups: vi.fn(), batch: vi.fn(), confirm: vi.fn(), reopen: vi.fn(), waiting: vi.fn(), reviews: vi.fn(), act: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    reviews: s.reviews, reviewGroups: s.groups, reviewBatch: s.batch, confirmReviews: s.confirm, reopenReviews: s.reopen, waitingReviews: s.waiting, actReview: s.act,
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
const tiles = () => [...document.querySelectorAll<HTMLElement>("[data-tile]")];
/** every picture has arrived: jsdom loads none, and lays nothing out, so all of them are in view */
const shown = async (n: number) => {
  await waitFor(() => expect(tiles()).toHaveLength(n));
  tiles().forEach((x) => fireEvent.load(x.querySelector("img")!));
};
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const range = (a: number, b: number, c = "food") => Array.from({ length: b - a + 1 }, (_, i) => item(a + i, c));

beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  s.batch.mockResolvedValue({ count: 3, items: range(1, 3) });
  s.confirm.mockImplementation(async (_c: string, ids: string[]) => ({ confirmed: ids }));
  s.reopen.mockImplementation(async (ids: string[]) => ({ reopened: ids }));
  s.waiting.mockImplementation(async (ids: string[]) => ({ waiting: ids }));
});
afterEach(() => vi.unstubAllGlobals());

describe("one category at a time", () => {
  it("[REV-097] 張數多時先一類一類看；少時一張一張；選過就記得；說檔案還沒有動", async () => {
    queue(60, 4);
    const first = ui();
    expect(await screen.findByRole("button", { name: "美食 60" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "一類一類看" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/檔案還沒有動/)).toBeTruthy();
    press("一張一張看");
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

  it("[REV-098] 點掉不對的，只確認留著的；下一批沒有點掉的；可以復原，回到那一批", async () => {
    queue(60, 4);
    ui();
    await shown(3);
    fireEvent.click(tiles()[1]);
    expect(tiles()[1].getAttribute("aria-pressed")).toBe("false");
    press("這 2 張都是美食");
    await waitFor(() => expect(s.confirm).toHaveBeenCalledWith("food", ["r1", "r3"]));
    const note = await screen.findByTestId("batch-done");
    expect(note.textContent).toContain("已確認 2 張是美食");
    expect(screen.getByText(/點掉的 1 張還在等你決定/)).toBeTruthy();
    s.batch.mockResolvedValue({ count: 58, items: [item(2), ...range(4, 5)] }); // r2 still waits, at the front
    press(/^看下一批美食/);
    await shown(2);
    s.batch.mockResolvedValue({ count: 60, items: range(1, 3) });
    fireEvent.click(within(screen.getByTestId("batch-done")).getByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.reopen).toHaveBeenCalledWith(["r1", "r3"]));
    await waitFor(() => expect(screen.queryByTestId("batch-done")).toBeNull());
    await waitFor(() => expect(tiles()).toHaveLength(3)); // the one tapped away with them too
    expect(screen.queryByText(/還在等你決定/)).toBeNull();
  });

  it("[REV-119] 回歸：一張一張答過、再確認一整批之後，不再說「上一張已分到…」（那已經不是最後做的事）", async () => {
    queue(60, 4);
    ui();
    await screen.findByRole("button", { name: "美食 60" });
    press("一張一張看");
    await screen.findByTestId("review-photo");
    s.act.mockResolvedValue({});
    s.reviews.mockResolvedValue({ count: 63, items: [item(2)] });
    fireEvent.keyDown(window, { key: "0" });
    expect((await screen.findByTestId("review-last")).textContent).toContain("上一張已分到「其他」");
    press("一類一類看");
    await shown(3);
    press("這 3 張都是美食");
    await screen.findByTestId("batch-done");
    press("一張一張看");
    await screen.findByTestId("review-photo");
    expect(screen.queryByTestId("review-last")).toBeNull();
    fireEvent.keyDown(window, { key: "u" });
    expect(s.act).toHaveBeenCalledTimes(1); // the batch has its own 「復原」
  });

  it("[REV-098] 最後一批確認完，仍說得出確認了幾張、可以復原", async () => {
    queue(60, 0);
    ui();
    await shown(3);
    s.reviews.mockResolvedValue({ count: 0, items: [] });
    s.groups.mockResolvedValue({ count: 0, items: [], groups: [] });
    s.batch.mockResolvedValue({ count: 0, items: [] });
    press("這 3 張都是美食");
    expect(await screen.findByText("沒有待確認的照片")).toBeTruthy();
    expect(within(screen.getByTestId("batch-done")).getByRole("button", { name: "復原" })).toBeTruthy();
  });

  it("[REV-098] 沒存成就說明，照片還在，再按一次成功後說明就不見", async () => {
    queue(60, 4);
    ui();
    await shown(3);
    s.confirm.mockRejectedValueOnce(new Error("x"));
    press("這 3 張都是美食");
    expect((await screen.findByRole("alert")).textContent).toContain("無法儲存");
    expect(tiles()).toHaveLength(3);
    press("這 3 張都是美食");
    expect((await screen.findByTestId("batch-done")).textContent).toContain("已確認 3 張");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("nothing is confirmed that was not seen (review round 167)", () => {
  it("[REV-103] 回歸（P1）：連按確認，只確認這一批；下一批要自己按才出現，類別不會自己跳", async () => {
    queue(60, 55);
    ui();
    await shown(3);
    const go = screen.getByRole("button", { name: "這 3 張都是美食" });
    s.groups.mockResolvedValue({ count: 112, items: [], groups: [{ category: "pets", count: 55 }, { category: "food", count: 12 }] });
    fireEvent.click(go);
    fireEvent.click(go);
    await screen.findByTestId("batch-done");
    fireEvent.click(go);
    expect(s.confirm).toHaveBeenCalledTimes(1);
    expect(tiles()).toHaveLength(0); // no other photos have taken their place
    await waitFor(() => expect(screen.getByRole("button", { name: "美食 12" }).getAttribute("aria-pressed")).toBe("true"));
    expect(screen.getByRole("button", { name: "看下一批美食（還有 12 張）" })).toBeTruthy();
    await waitFor(() => expect((document.activeElement as HTMLElement).className).toBe("review-said"));
  });

  it("[REV-103] 還沒捲到、還沒載入的照片：不能確認，並說還有幾張沒看到、帶過去；打不開的不算在內", async () => {
    const watched: Array<{ el: Element; tell: () => void }> = [];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private f: (e: unknown[]) => void) {}
      observe(el: Element) { watched.push({ el, tell: () => this.f([{ isIntersecting: true, intersectionRatio: 1 }]) }); }
      disconnect() {}
    });
    queue(60, 4);
    ui();
    await shown(3); // loaded, none of them in view
    const go = () => screen.getByRole("button", { name: /^(這 \d 張都|這張)是美食/ });
    expect(go().getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("還有 3 張沒看到")).toBeTruthy();
    fireEvent.click(go());
    expect(s.confirm).not.toHaveBeenCalled();
    const to = vi.fn();
    tiles()[0].parentElement!.scrollIntoView = to;
    press("帶我去看");
    expect(to).toHaveBeenCalled();
    act(() => watched.slice(0, 2).forEach((w) => w.tell()));
    expect(screen.getByText("還有 1 張沒看到")).toBeTruthy();
    fireEvent.error(tiles()[2].querySelector("img")!);
    expect(screen.getByText(/1 張的縮圖打不開，不會一起確認/)).toBeTruthy();
    fireEvent.click(go());
    await waitFor(() => expect(s.confirm).toHaveBeenCalledWith("food", ["r1", "r2"]));
    expect(await screen.findByText(/點掉的 1 張還在等你決定/)).toBeTruthy(); // it waits to be looked at
  });

  it("[REV-103] 送出途中不能換類別；說的是確認的那一類", async () => {
    queue(60, 55);
    ui();
    await shown(3);
    let come: (r: unknown) => void = () => {};
    s.confirm.mockReturnValue(new Promise((ok) => (come = ok)));
    press("這 3 張都是美食");
    press("動物 55");
    expect(screen.getByRole("button", { name: "美食 60" }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => come({ confirmed: ["r1", "r2", "r3"] }));
    expect((await screen.findByTestId("batch-done")).textContent).toContain("已確認 3 張是美食");
  });

  it("[REV-104] 每一批都能復原，重新載入後也在；已經整理好的說明為什麼不能", async () => {
    queue(60, 55);
    const first = ui();
    await shown(3);
    press("這 3 張都是美食");
    await screen.findByTestId("batch-done");
    s.batch.mockResolvedValue({ count: 55, items: range(11, 12, "pets") });
    press("動物 55");
    await shown(2);
    press("這 2 張都是動物");
    await waitFor(() => expect(screen.getByTestId("batch-done").textContent).toContain("已確認 2 張是動物"));
    first.unmount();
    ui();
    const undo = () => within(screen.getByTestId("batch-done")).getByRole("button");
    await screen.findByTestId("batch-done");
    fireEvent.click(undo());
    await waitFor(() => expect(s.reopen).toHaveBeenLastCalledWith(["r11", "r12"]));
    await waitFor(() => expect(screen.getByTestId("batch-done").textContent).toContain("已確認 3 張是美食"));
    s.reopen.mockRejectedValue(new ApiError(409, { code: "REVIEW_ALREADY_APPLIED" }));
    fireEvent.click(undo());
    await waitFor(() => expect(s.reopen).toHaveBeenLastCalledWith(["r1", "r2", "r3"]));
    expect((await screen.findByRole("alert")).textContent).toContain("檔案已經複製好了");
    expect(screen.queryByTestId("batch-done")).toBeNull(); // nothing left to press, and it no longer says 「還沒有動」
    expect(screen.queryByText(/檔案還沒有動/)).toBeNull();
  });

  it("[REV-105] 整批都不對也能往下看；點掉的可以只看那幾張，不會改掉偏好", async () => {
    queue(60, 0);
    ui();
    await shown(3);
    tiles().forEach((x) => fireEvent.click(x));
    press("這些都不是美食");
    s.batch.mockResolvedValue({ count: 60, items: range(1, 9) });
    fireEvent.click(await screen.findByRole("button", { name: "看下一批美食（還有 57 張）" }));
    expect(s.confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(tiles()).toHaveLength(6)); // 4 to 9
    press("一張一張看這幾張");
    await waitFor(() => expect(screen.getByTestId("review-remaining").textContent).toContain("3"));
    expect((await screen.findByTestId("review-photo")).dataset.asset).toBe("a1");
    expect(localStorage.getItem("opa.review.how")).toBeNull();
  });

  it("[REV-106] 方向鍵在照片間移動、Tab 一次就離開；每張有自己的名稱；可以放大並在那裡拿掉", async () => {
    queue(60, 0);
    ui();
    await shown(3);
    expect(tiles().map((x) => x.tabIndex)).toEqual([0, -1, -1]);
    expect(tiles().map((x) => x.getAttribute("aria-label"))).toEqual([1, 2, 3].map((i) => `第 ${i} 張，建議為美食`));
    tiles()[0].focus();
    fireEvent.keyDown(tiles()[0], { key: "ArrowRight" });
    expect(document.activeElement).toBe(tiles()[1]);
    expect(tiles().map((x) => x.tabIndex)).toEqual([-1, 0, -1]);
    press("放大第 2 張");
    const box = screen.getByRole("dialog", { name: "放大看" });
    fireEvent.click(within(box).getByRole("button", { name: "不是美食" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(tiles()[1].getAttribute("aria-pressed")).toBe("false");
  });
});

describe("what still waits is asked, not remembered (review round 168)", () => {
  it("[REV-107] 回歸（P1）：點掉的逐張答完後不再說「還在等」；還有沒看過的就不說「都看過了」", async () => {
    queue(60, 0);
    ui();
    await shown(3);
    fireEvent.click(tiles()[0]);
    s.groups.mockResolvedValue({ count: 1, items: [], groups: [{ category: "food", count: 1 }] });
    s.waiting.mockResolvedValue({ waiting: [] }); // answered on its own meanwhile
    s.batch.mockResolvedValue({ count: 1, items: [item(9)] });
    press("這 2 張都是美食");
    fireEvent.click(await screen.findByRole("button", { name: "看下一批美食（還有 1 張）" }));
    await shown(1);
    expect(screen.queryByText(/還在等你決定/)).toBeNull();
    expect(screen.queryByText(/都看過了/)).toBeNull();
    expect(screen.getByRole("button", { name: "這張是美食" })).toBeTruthy();
  });

  it("[REV-107] 點掉的比一頁還多時，往後找到沒看過的", async () => {
    sessionStorage.setItem("opa.review.batch.j1", JSON.stringify({ category: "food", later: { food: range(1, 200).map((r) => r.id) }, done: [] }));
    queue(230, 0);
    s.batch.mockImplementation(async (_j: string, _c: string, _n: number, after: string | null) => ({ count: 230, items: after === "r200" ? range(201, 230) : range(1, 200) }));
    ui();
    await waitFor(() => expect(tiles()).toHaveLength(30));
    expect(screen.getByText(/點掉的 200 張還在等你決定/)).toBeTruthy();
  });
});
