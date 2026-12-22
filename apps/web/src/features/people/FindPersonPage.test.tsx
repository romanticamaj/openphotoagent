import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { ApiError } from "../../lib/api";

const s = vi.hoisted(() => ({ nav: vi.fn(), query: vi.fn(), find: vi.fn(), name: vi.fn(), asset: vi.fn(), person: vi.fn(), settings: vi.fn(), desktop: false }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, v: string, ch?: string | null) => `/m/${id}/${v}/${ch ?? ""}`,
  api: { faceQueryImage: s.query, findFaces: s.find, nameFace: s.name, asset: s.asset, person: s.person, faceSettings: s.settings },
}));
vi.mock("../../lib/platform", async (orig) => ({
  ...(await orig<typeof import("../../lib/platform")>()),
  platform: () => ({ kind: s.desktop ? "desktop" : "web" }),
}));
type FakeGrid = { total: number; at: (i: number) => Promise<{ asset: { id: string } } | null> };
vi.mock("../viewer/Lightbox", () => ({
  Lightbox: ({ start, grid, onClose }: { start: number; grid: FakeGrid; onClose: (id: string | null) => void }) => (
    <div role="dialog" data-start={start} data-total={grid.total}>
      <button type="button" onClick={() => void grid.at(start + 40).then((r) => onClose(r!.asset.id))}>close 40 later</button>
    </div>
  ),
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ to, params, children }: { to: string; params?: Record<string, string>; children: React.ReactNode }) => (
    <a href={to.replace("$personId", params?.personId ?? "")}>{children}</a>
  ),
  useNavigate: () => s.nav,
}));

import { FindPersonPage } from "./FindPersonPage";

const face = (index: number, quality_tier = 3) => ({ index, bbox: [0.1 + index * 0.2, 0.2, 0.1, 0.2], quality_tier });
const hits = (n: number, prefix: string, score = 0.7) => Array.from({ length: n }, (_, i) => ({ asset_id: `${prefix}${i}`, score }));
const photo = (name = "a.jpg", type = "image/jpeg") => new File(["x"], name, { type });
const settings = (enabled: boolean) => ({ enabled, prompt_dismissed: true, workspace_name: "w", worker_purge_pending: false, space_id: enabled ? 1 : null });
const ui = (props: { face?: string; photo?: string; person?: string } = {}) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <main className="page"><FindPersonPage {...props} /></main>
    </QueryClientProvider>,
  );
const pick = (...files: File[]) => fireEvent.change(screen.getByTestId("find-file"), { target: { files } });
const tiles = () => screen.queryAllByTestId("found");
const focused = () => (document.activeElement as HTMLElement).dataset.asset;

// jsdom lays nothing out: a page 1000 × 800, so the real virtualizer has a window to fill
const sizes = ["offsetWidth", "offsetHeight", "clientWidth", "clientHeight"] as const;
const own = sizes.map((k) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, k));
const scrollTo = Element.prototype.scrollTo;
let made: string[] = [];
let revoked: string[] = [];
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  s.desktop = false;
  s.settings.mockResolvedValue(settings(true));
  s.asset.mockResolvedValue({ unknown_faces: [] });
  made = [];
  revoked = [];
  URL.createObjectURL = vi.fn(() => {
    made.push(`blob:${made.length}`);
    return made[made.length - 1];
  });
  URL.revokeObjectURL = vi.fn((u: string) => void revoked.push(u));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollTo = function (this: Element, o?: ScrollToOptions | number) {
    this.scrollTop = typeof o === "object" ? (o.top ?? 0) : 0;
    this.dispatchEvent(new Event("scroll"));
  } as never;
  for (const k of sizes) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => (k.endsWith("Width") ? 1000 : 800) });
});
afterEach(() => {
  sizes.forEach((k, i) => {
    if (own[i]) Object.defineProperty(HTMLElement.prototype, k, own[i]!);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
  });
  Element.prototype.scrollTo = scrollTo;
  vi.unstubAllGlobals();
});

describe("find one person from a photo (07 §4.5)", () => {
  it("[FACE-UI-027] 選一張只有一張臉的照片：在本機顯示並框出臉，直接開始找，先說確定與可能各幾張；離開時釋放照片", async () => {
    s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0)] });
    let answer: (found: unknown) => void = () => {};
    s.find.mockReturnValue(new Promise((r) => (answer = r)));
    const view = ui();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("找一個人");
    expect(screen.getByText(/只在這個圖庫裡找/).textContent).toContain("不會保存");
    const file = photo();
    pick(file);
    await waitFor(() => expect(s.find).toHaveBeenCalledWith({ query: "fq_1", index: 0 }));
    expect(s.query).toHaveBeenCalledWith(file);
    expect(screen.getByTestId("find-photo").querySelector("img")?.getAttribute("src")).toBe("blob:0");
    expect(screen.getAllByTestId("find-box")).toHaveLength(1);
    expect(screen.getByTestId("find-working").textContent).toContain("比對");
    await act(async () => answer({ sure: hits(3, "s"), maybe: hits(2, "m", 0.45) }));
    expect((await screen.findByTestId("found-summary")).textContent).toMatch(/確定 3 張.*可能 2 張/);
    expect(tiles().map((x) => x.getAttribute("data-asset"))).toEqual(["s0", "s1", "s2", "m0", "m1"]);
    expect(revoked).toEqual([]);
    view.unmount();
    expect(revoked).toEqual(["blob:0"]);
  });

  it("[FACE-UI-027] 拖進來或貼上也可以；不是照片的檔案說明原因，不送出去", async () => {
    s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0)] });
    s.find.mockResolvedValue({ sure: hits(1, "s"), maybe: [] });
    ui();
    fireEvent.drop(screen.getByTestId("find-page"), { dataTransfer: { files: [photo("notes.pdf", "application/pdf")], types: ["Files"] } });
    expect((await screen.findByRole("alert")).textContent).toContain("不是照片");
    expect(s.query).not.toHaveBeenCalled();
    fireEvent.drop(screen.getByTestId("find-page"), { dataTransfer: { files: [photo()], types: ["Files"] } });
    await waitFor(() => expect(s.query).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    const paste = Object.assign(new Event("paste", { cancelable: true }), { clipboardData: { files: [photo("b.heic", "")] } });
    act(() => void window.dispatchEvent(paste));
    await waitFor(() => expect(s.query).toHaveBeenCalledTimes(2));
  });

  it("[FACE-UI-028] 照片裡有好幾張臉：先選一張才找；每張臉是有名字的按鈕（第 2 張臉），選錯可以再選", async () => {
    s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0), face(1), face(2)] });
    s.find.mockResolvedValue({ sure: hits(1, "s"), maybe: [] });
    ui();
    pick(photo());
    const second = await screen.findByRole("button", { name: "第 2 張臉" });
    expect(screen.getAllByTestId("find-box")).toHaveLength(3);
    expect(s.find).not.toHaveBeenCalled();
    // the keyboard is where the choice is
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "第 1 張臉" })));
    fireEvent.click(second);
    await waitFor(() => expect(s.find).toHaveBeenCalledWith({ query: "fq_1", index: 1 }));
    await screen.findByTestId("found-summary");
    fireEvent.click(screen.getByRole("button", { name: "參考照片 1：換一張臉" }));
    expect(screen.getByRole("button", { name: "第 2 張臉" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "第 3 張臉" }));
    await waitFor(() => expect(s.find).toHaveBeenLastCalledWith({ query: "fq_1", index: 2 }));
  });

  it("[FACE-UI-029] 沒有夠清楚的臉：說明可能沒有臉或臉太小，可以換一張照片", async () => {
    s.query.mockResolvedValue({ handle: "fq_1", faces: [] });
    ui();
    pick(photo());
    const said = await screen.findByRole("alert");
    expect(said.textContent).toContain("沒有夠清楚的臉");
    expect(said.textContent).toContain("太小");
    expect(s.find).not.toHaveBeenCalled();
    // the new photo takes the place of the one that did not work
    s.query.mockResolvedValue({ handle: "fq_2", faces: [face(0)] });
    s.find.mockResolvedValue({ sure: hits(1, "s"), maybe: [] });
    fireEvent.click(within(said).getByRole("button", { name: "換一張照片" }));
    pick(photo("b.jpg"));
    await screen.findByTestId("found-summary");
    expect(screen.getAllByTestId("find-reference")).toHaveLength(1);
    expect(revoked).toEqual(["blob:0"]);
  });

  it("[FACE-UI-029] 分析程式沒有回應：可以再試一次，也可以去看環境檢查", async () => {
    s.query.mockRejectedValueOnce(new ApiError(503, { code: "WORKER_OFFLINE" })).mockResolvedValue({ handle: "fq_1", faces: [face(0)] });
    s.find.mockResolvedValue({ sure: hits(1, "s"), maybe: [] });
    ui();
    pick(photo());
    const said = await screen.findByRole("alert");
    expect(said.textContent).toContain("沒有回應");
    expect(within(said).getByRole("link").getAttribute("href")).toBe("/system/doctor");
    fireEvent.click(within(said).getByRole("button", { name: "再試一次" }));
    await screen.findByTestId("found-summary");
    expect(s.query).toHaveBeenCalledTimes(2);
  });

  it("[FACE-UI-029] 過了 10 分鐘才選臉：說明原因，再讀一次照片就能繼續", async () => {
    s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0), face(1)] });
    s.find.mockRejectedValueOnce(new ApiError(410, { detail: { code: "QUERY_EXPIRED" } })).mockResolvedValue({ sure: hits(1, "s"), maybe: [] });
    ui();
    pick(photo());
    fireEvent.click(await screen.findByRole("button", { name: "第 1 張臉" }));
    const said = await screen.findByRole("alert");
    expect(said.textContent).toContain("10 分鐘");
    s.query.mockResolvedValue({ handle: "fq_2", faces: [face(0), face(1)] });
    fireEvent.click(within(said).getByRole("button", { name: "再讀一次" }));
    await waitFor(() => expect(s.find).toHaveBeenLastCalledWith({ query: "fq_2", index: 0 })); // the face already chosen
    await screen.findByTestId("found-summary");
  });

  it("[FACE-UI-029] 人臉辨識沒開：不收照片，直接帶去開啟；找不到人時說怎麼找得更多", async () => {
    s.settings.mockResolvedValue(settings(false));
    const view = ui();
    fireEvent.click(await screen.findByRole("button", { name: "去開啟人臉辨識" }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/settings/faces" });
    expect(screen.queryByTestId("find-file")).toBeNull();
    view.unmount();
    s.settings.mockResolvedValue(settings(true));
    s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0)] });
    s.find.mockResolvedValue({ sure: [], maybe: [] });
    ui();
    pick(photo());
    expect((await screen.findByTestId("empty-state")).textContent).toContain("沒有找到");
  });
});

describe("thousands of photos", () => {
  it("[FACE-UI-030] 3,000 張結果只畫看得到的；方向鍵移動；打開燈箱往後看 40 張再關，焦點在那一張；一鍵到「可能」", async () => {
    s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0)] });
    s.find.mockResolvedValue({ sure: hits(2500, "s"), maybe: hits(500, "m", 0.45) });
    ui();
    pick(photo());
    expect((await screen.findByTestId("found-summary")).textContent).toMatch(/確定 2,500 張.*可能 500 張/);
    await waitFor(() => expect(tiles().length).toBeGreaterThan(5));
    expect(tiles().length).toBeLessThan(150);
    tiles()[0].focus();
    fireEvent.keyDown(tiles()[0], { key: "ArrowRight" });
    await waitFor(() => expect(focused()).toBe("s1"));
    expect(tiles().filter((x) => x.tabIndex === 0)).toHaveLength(1);
    fireEvent.click(document.activeElement!);
    const box = await screen.findByRole("dialog");
    expect(box.dataset.start).toBe("1");
    expect(box.dataset.total).toBe("3000");
    fireEvent.click(screen.getByRole("button", { name: "close 40 later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(focused()).toBe("s41"));
    // 「可能」 is 2,500 photos further down: one press goes there
    fireEvent.click(screen.getByRole("button", { name: "可能 500 張" }));
    await waitFor(() => expect(focused()).toBe("m0"));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    await waitFor(() => expect(focused()).toBe("m499"));
    expect(tiles().length).toBeLessThan(150);
  });

  it("[FACE-UI-035] 桌面版：結果沒有帶內容雜湊時先查到再畫縮圖（縮圖直接讀快取，沒有雜湊就畫不出來）", async () => {
    s.desktop = true;
    s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0)] });
    s.find.mockResolvedValue({ sure: [{ asset_id: "s0", score: 0.7 }, { asset_id: "s1", score: 0.6, ch: "given" }], maybe: [] });
    s.asset.mockResolvedValue({ content_hash: "looked-up" });
    ui();
    pick(photo());
    await screen.findByTestId("found-summary");
    await waitFor(() => expect(tiles()[0].querySelector("img")?.getAttribute("src")).toBe("/m/s0/t256/looked-up"));
    expect(tiles()[1].querySelector("img")?.getAttribute("src")).toBe("/m/s1/t256/given");
    expect(s.asset).toHaveBeenCalledTimes(1);
  });
});

describe("more than one reference", () => {
  it("[FACE-UI-031] 再加一張同一個人的照片，結果合在一起；移除一張就只剩另一張的結果，照片也釋放", async () => {
    s.query.mockResolvedValueOnce({ handle: "fq_1", faces: [face(0)] }).mockResolvedValueOnce({ handle: "fq_2", faces: [face(0)] });
    s.find.mockImplementation(async (b: { query: string }) =>
      b.query === "fq_1"
        ? { sure: hits(2, "a"), maybe: [{ asset_id: "x", score: 0.5 }] }
        : { sure: [{ asset_id: "x", score: 0.6 }], maybe: hits(1, "b", 0.44) });
    ui();
    pick(photo());
    expect((await screen.findByTestId("found-summary")).textContent).toMatch(/確定 2 張.*可能 1 張/);
    fireEvent.click(screen.getByRole("button", { name: "再加一張參考照片" }));
    pick(photo("b.jpg"));
    await waitFor(() => expect(screen.getByTestId("found-summary").textContent).toMatch(/確定 3 張.*可能 1 張/));
    expect(screen.getAllByTestId("find-reference")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "移除參考照片 1" }));
    await waitFor(() => expect(screen.getByTestId("found-summary").textContent).toMatch(/確定 1 張.*可能 1 張/));
    expect(revoked).toEqual(["blob:0"]);
    fireEvent.click(screen.getByRole("button", { name: /^移除參考照片/ }));
    await waitFor(() => expect(screen.queryByTestId("found-summary")).toBeNull());
    expect(screen.getByRole("button", { name: "選一張照片" })).toBeTruthy();
  });
});

describe("starting from a face in the library", () => {
  it("[FACE-UI-032] 從照片上的一張臉打開：用那張臉的 id 找，不上傳任何照片，也能再加一張參考照片", async () => {
    s.asset.mockResolvedValue({ unknown_faces: [{ id: "f9", bbox: [0.1, 0.1, 0.2, 0.2], small: false, ch: "h" }] });
    s.find.mockResolvedValue({ sure: hits(2, "s"), maybe: [] });
    ui({ face: "f9", photo: "p1" });
    await waitFor(() => expect(s.find).toHaveBeenCalledWith({ face_ids: ["f9"] }));
    await screen.findByTestId("found-summary");
    await waitFor(() => expect(screen.getByTestId("find-reference").querySelector("img")?.getAttribute("src")).toBe("/m/p1/p1024/h"));
    expect(s.query).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "再加一張參考照片" })).toBeTruthy();
  });

  it("[FACE-UI-032] 從已知的人物打開：用這個人確認過的臉找", async () => {
    s.person.mockResolvedValue({ id: "p7", name: "測試A", cover: { asset_id: "c1", ch: "h", bbox: [0, 0, 1, 1] }, faces: [] });
    s.find.mockResolvedValue({ sure: hits(2, "s"), maybe: [] });
    ui({ person: "p7" });
    await waitFor(() => expect(s.find).toHaveBeenCalledWith({ person_id: "p7" }));
    expect((await screen.findByText("測試A")).getAttribute("translate")).toBe("no");
    await screen.findByTestId("found-summary");
    expect(screen.queryByLabelText("這個人是誰？")).toBeNull(); // already a person
  });

  it("[FACE-UI-034] 參考的臉在圖庫裡時可以存成人物；拖進來的照片不行，所以不顯示", async () => {
    s.find.mockResolvedValue({ sure: hits(2, "s"), maybe: [] });
    s.name.mockResolvedValue({ person_id: "p8", name: "小明" });
    const view = ui({ face: "f9", photo: "p1" });
    fireEvent.change(await screen.findByLabelText("這個人是誰？"), { target: { value: " 小明 " } });
    fireEvent.click(screen.getByRole("button", { name: "存成人物" }));
    await waitFor(() => expect(s.name).toHaveBeenCalledWith("f9", "小明"));
    expect((await screen.findByRole("link", { name: /小明/ })).getAttribute("href")).toBe("/people/p8");
    view.unmount();
    s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0)] });
    ui();
    pick(photo());
    await screen.findByTestId("found-summary");
    expect(screen.queryByRole("button", { name: "存成人物" })).toBeNull();
  });
});
