import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { ApiError } from "../../lib/api";

const s = vi.hoisted(() => ({ nav: vi.fn(), query: vi.fn(), find: vi.fn(), name: vi.fn(), asset: vi.fn(), person: vi.fn(), settings: vi.fn(), review: vi.fn(), undo: vi.fn(), desktop: false }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, v: string, ch?: string | null) => `/m/${id}/${v}/${ch ?? ""}`,
  api: { faceQueryImage: s.query, findFaces: s.find, nameFace: s.name, asset: s.asset, person: s.person, faceSettings: s.settings, reviewPerson: s.review, undoReview: s.undo },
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
    s.query.mockResolvedValue({ handle: "fq_1", faces: [], reason: "too_small", found: 1 });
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

  it("[FACE-UI-035] 桌面版：結果帶的內容雜湊直接用來畫縮圖，不為每一格另外查照片", async () => {
    s.desktop = true;
    s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0)] });
    s.find.mockResolvedValue({ sure: [{ asset_id: "s0", score: 0.7, ch: "h0", face_id: "f0" }], maybe: [{ asset_id: "s1", score: 0.5, ch: "h1", face_id: "f1" }] });
    ui();
    expect(await screen.findByText(/拖到這裡/)).toBeTruthy(); // the shell hands dropped files to the page
    pick(photo());
    await screen.findByTestId("found-summary");
    expect(tiles().map((x) => x.querySelector("img")?.getAttribute("src"))).toEqual(["/m/s0/t256/h0", "/m/s1/t256/h1"]);
    expect(s.asset).not.toHaveBeenCalled();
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

describe("why a photo cannot be used", () => {
  it.each([
    ["no_face", {}, "沒有找到臉", "換一張照片"],
    ["too_small", { found: 2 }, "有 2 張臉", "換一張照片"],
    ["unreadable", {}, "打不開", "換一張照片"],
    ["no_model", {}, "還沒有人臉模型", "去下載模型"],
    ["failed", {}, "沒有找成", "再試一次"],
  ])("[FACE-UI-036] %s：各有自己的說明與下一步", async (reason, more, words, action) => {
    s.query.mockResolvedValue({ handle: "fq_1", faces: [], reason, ...more });
    ui();
    pick(photo());
    const said = await screen.findByRole("alert");
    expect(said.textContent).toContain(words);
    fireEvent.click(within(said).getByRole("button", { name: action }));
    if (reason === "no_model") expect(s.nav).toHaveBeenCalledWith({ to: "/models" });
    if (reason === "failed") await waitFor(() => expect(s.query).toHaveBeenCalledTimes(2)); // read again, not searched with no face
    expect(s.find).not.toHaveBeenCalled();
  });
});

describe("confirming the possible ones", () => {
  const hit = (id: string, score: number) => ({ asset_id: id, score, ch: null, face_id: `f-${id}` });
  const mark = (id: string) => document.querySelector(`[data-asset="${id}"]`)?.getAttribute("data-mark");
  const order = () => tiles().map((x) => x.getAttribute("data-asset"));
  const known = () => {
    s.person.mockResolvedValue({ id: "p7", name: "測試A", cover: null, faces: [] });
    s.review.mockResolvedValue({ confirmed: 1, rejected: 1 });
    s.undo.mockResolvedValue({ restored: 2 });
  };

  it("[FACE-UI-037] 已知的人：Y 是、N 不是、S 略過、點一下切換；沒標的不送；送出後用確認過的臉再找，說多找到幾張", async () => {
    known();
    s.find
      .mockResolvedValueOnce({ sure: [hit("a", 0.8), hit("b", 0.7)], maybe: [hit("m1", 0.5), hit("m2", 0.48), hit("m3", 0.45), hit("m4", 0.44)] })
      // only confirmed faces are references now, so one photo found before is missing from this answer: it stays
      .mockResolvedValue({ sure: [hit("a", 0.6), hit("m1", 1)], maybe: [hit("m2", 0.47), hit("m3", 0.5), hit("n1", 0.5), hit("n2", 0.43)] });
    ui({ person: "p7" });
    fireEvent.click(await screen.findByRole("button", { name: "確認可能的照片" }));
    await waitFor(() => expect(focused()).toBe("m1"));
    expect(screen.getByRole("button", { name: /送出/ }).getAttribute("aria-disabled")).toBe("true"); // nothing is marked for them
    fireEvent.keyDown(document.activeElement!, { key: "y" });
    await waitFor(() => expect(focused()).toBe("m2"));
    fireEvent.keyDown(document.activeElement!, { key: "n" });
    await waitFor(() => expect(focused()).toBe("m3"));
    fireEvent.keyDown(document.activeElement!, { key: "s" });
    await waitFor(() => expect(focused()).toBe("m4"));
    fireEvent.click(document.activeElement!);
    expect(mark("m4")).toBe("yes");
    fireEvent.click(document.activeElement!);
    expect(mark("m4")).toBe("no");
    fireEvent.click(document.activeElement!);
    expect(mark("m4")).toBe("none");
    expect(document.activeElement?.getAttribute("aria-label")).toContain("未標記");
    expect(s.review).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /送出/ }));
    await waitFor(() => expect(s.review).toHaveBeenCalledWith("p7", { yes: ["f-m1"], no: ["f-m2"] }));
    expect(s.find).toHaveBeenLastCalledWith({ person_id: "p7" });
    await waitFor(() => expect(screen.getByTestId("review-done").textContent).toMatch(/1 張是、1 張不是.*又找到 2 張/));
    expect(order()).toEqual(["m1", "a", "b", "m3", "n1", "m4", "n2"]); // m1 is certain, m2 is gone, b is kept
    fireEvent.click(screen.getByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.undo).toHaveBeenCalledWith("p7"));
    await waitFor(() => expect(order()).toEqual(["a", "b", "m1", "m2", "m3", "m4"]));
    expect(screen.queryByTestId("review-done")).toBeNull();
  });

  it("[FACE-UI-037] 小臉確認後就算再找仍被列為可能，也算確定；標「不是」的不再出現；只標不是就不必再找", async () => {
    known();
    s.find.mockResolvedValue({ sure: [hit("a", 0.8)], maybe: [hit("m1", 1), hit("m2", 0.48)] });
    ui({ person: "p7" });
    fireEvent.click(await screen.findByRole("button", { name: "確認可能的照片" }));
    await waitFor(() => expect(focused()).toBe("m1"));
    fireEvent.keyDown(document.activeElement!, { key: "y" });
    fireEvent.click(screen.getByRole("button", { name: /送出/ }));
    await waitFor(() => expect(screen.getByTestId("review-done").textContent).toContain("沒有再找到新的照片"));
    expect(screen.getByTestId("found-summary").textContent).toMatch(/確定 2 張.*可能 1 張/);
    const searches = s.find.mock.calls.length;
    const m2 = document.querySelector<HTMLElement>('[data-asset="m2"]')!;
    m2.focus();
    fireEvent.keyDown(m2, { key: "n" });
    fireEvent.click(screen.getByRole("button", { name: /送出/ }));
    await waitFor(() => expect(order()).toEqual(["m1", "a"]));
    expect(s.find.mock.calls.length).toBe(searches);
  });

  it("[FACE-UI-037] 確認時 Enter 打開照片、不改標記；沒送成功時標記還在", async () => {
    known();
    s.review.mockRejectedValue(new ApiError(500, null));
    s.find.mockResolvedValue({ sure: [], maybe: [hit("m1", 0.5), hit("m2", 0.48)] });
    ui({ person: "p7" });
    fireEvent.click(await screen.findByRole("button", { name: "確認可能的照片" }));
    await waitFor(() => expect(focused()).toBe("m1"));
    fireEvent.keyDown(document.activeElement!, { key: "y" });
    fireEvent.click(screen.getByRole("button", { name: /送出/ }));
    await screen.findByText(/沒有送出/);
    expect(mark("m1")).toBe("yes");
    const m2 = document.querySelector<HTMLElement>('[data-asset="m2"]')!;
    m2.focus();
    fireEvent.keyDown(m2, { key: "Enter" });
    expect((await screen.findByRole("dialog")).dataset.start).toBe("1");
    expect(mark("m2")).toBe("none");
  });

  it("[FACE-UI-038] 外來的照片沒有人物可以記，所以不能確認；從圖庫的臉存成人物之後就可以", async () => {
    known();
    s.find.mockResolvedValue({ sure: [hit("a", 0.8)], maybe: [hit("m1", 0.5)] });
    s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0)] });
    const view = ui();
    pick(photo());
    await screen.findByTestId("found-summary");
    expect(screen.queryByRole("button", { name: "確認可能的照片" })).toBeNull();
    view.unmount();
    s.name.mockResolvedValue({ person_id: "p8", name: "小明" });
    ui({ face: "f9", photo: "p1" });
    const name = await screen.findByLabelText("這個人是誰？");
    expect(screen.queryByRole("button", { name: "確認可能的照片" })).toBeNull();
    fireEvent.change(name, { target: { value: "小明" } });
    fireEvent.click(screen.getByRole("button", { name: "存成人物" }));
    fireEvent.click(await screen.findByRole("button", { name: "確認可能的照片" }));
    await waitFor(() => expect(focused()).toBe("m1"));
    fireEvent.keyDown(document.activeElement!, { key: "y" });
    fireEvent.click(screen.getByRole("button", { name: /送出/ }));
    await waitFor(() => expect(s.review).toHaveBeenCalledWith("p8", { yes: ["f-m1"], no: [] }));
  });
});
