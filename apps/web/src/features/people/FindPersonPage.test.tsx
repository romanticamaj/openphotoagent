import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { ApiError } from "../../lib/api";

const s = vi.hoisted(() => ({ nav: vi.fn(), query: vi.fn(), find: vi.fn(), name: vi.fn(), asset: vi.fn(), person: vi.fn(), settings: vi.fn(), review: vi.fn(), undo: vi.fn(), save: vi.fn(), unsave: vi.fn(), rename: vi.fn(), history: vi.fn(), takeBack: vi.fn(), join: vi.fn(), cands: vi.fn(), people: vi.fn(), desktop: false }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, v: string, ch?: string | null) => `/m/${id}/${v}/${ch ?? ""}`,
  api: { faceQueryImage: s.query, findFaces: s.find, nameFace: s.name, asset: s.asset, person: s.person, faceSettings: s.settings, reviewPerson: s.review, undoReview: s.undo, saveFound: s.save, undoSaveFound: s.unsave, namePerson: s.rename, personHistory: s.history, undoPersonChange: s.takeBack, mergePeople: s.join, previewFound: async (b: { face_ids: string[] }) => ({ assigned: b.face_ids.length, skipped: 0 }), personCandidates: s.cands, peopleNamed: s.people },
}));
vi.mock("../../lib/platform", async (orig) => ({
  ...(await orig<typeof import("../../lib/platform")>()),
  platform: () => ({ kind: s.desktop ? "desktop" : "web" }),
}));
type FakeGrid = { total: number; at: (i: number) => Promise<{ asset: { id: string } } | null> };
vi.mock("../viewer/Lightbox", () => ({
  Lightbox: ({ start, grid, onClose, onAt, match, judge }: { start: number; grid: FakeGrid; onClose: (id: string | null) => void; onAt?: (id: string) => void; match?: (id: string) => { label: string; bbox: number[] } | null; judge?: { state: (id: string) => string | null; answer: (id: string, yes: boolean) => unknown; undo?: () => void; left: number } }) => (
    <div role="dialog" data-start={start} data-total={grid.total}>
      <button type="button" onClick={() => void grid.at(start + 2).then((r) => onAt?.(r!.asset.id))}>look 2 further</button>
      <button type="button" onClick={() => onClose(null)}>close here</button>
      <button type="button" onClick={() => void grid.at(start).then((r) => (document.title = `judge ${judge?.state(r!.asset.id)}`))}>judge?</button>
      <button type="button" onClick={() => void grid.at(start).then((r) => (document.title = `answered ${judge!.answer(r!.asset.id, false)}`))}>judge no</button>
      <button type="button" onClick={() => judge!.undo!()}>judge undo</button>
      <output>{`${grid.total} photos, ${judge?.left} left`}</output>
      <button type="button" onClick={() => void grid.at(start).then((r) => (document.title = JSON.stringify(match?.(r!.asset.id))))}>match</button>
      <button type="button" onClick={() => void grid.at(start + 40).then((r) => onClose(r!.asset.id))}>close 40 later</button>
    </div>
  ),
}));
vi.mock("../viewer/TimelineBatch", () => ({
  default: ({ sel, onClear }: { sel: { ids: Set<string> }; onClear: () => void }) => (
    <div data-testid="timeline-batch" data-ids={[...sel.ids].join(" ")}><button type="button" onClick={onClear}>取消選取</button></div>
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
  s.people.mockResolvedValue({ people: [], others: 0 });
  s.history.mockResolvedValue({ items: [] });
  s.cands.mockResolvedValue({ items: [], references: 0 });
  window.history.replaceState(null, "", "/people/find");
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

const hit = (id: string, score: number, more: object = {}) => ({ asset_id: id, score, ch: null, face_id: `f-${id}`, bbox: [0.6, 0.2, 0.2, 0.2], ...more });
const order = () => tiles().map((x) => x.getAttribute("data-asset"));
const drop = async () => {
  s.query.mockResolvedValue({ handle: "fq_1", faces: [face(0)] });
  pick(photo("Amy.jpg"));
  await screen.findByTestId("found-summary");
};

describe("the person is the result (independent review, round 160)", () => {
  // Changed in round 160 with FACE-UI-034: it named one face and could not save an outside photo at all
  it("[FACE-UI-034] [FACE-UI-042] 從放進來的照片找到的，存成人物時存下全部「確定」的臉、說存了幾張、可以復原；存完就是這個人的頁面", async () => {
    s.find.mockImplementation(async (b: { person_id?: string }) =>
      b.person_id ? { sure: [hit("a", 1), hit("b", 1), hit("c", 0.6)], maybe: [hit("m", 0.5)] } : { sure: [hit("a", 0.8), hit("b", 0.7)], maybe: [hit("m", 0.5)] });
    s.person.mockResolvedValue({ id: "p8", name: "小明", cover: null, faces: [{ id: "f-a" }, { id: "f-b" }] });
    s.save.mockResolvedValue({ person_id: "p8", assigned: 2, skipped: 0, undo_token: "u1" });
    s.unsave.mockResolvedValue({ restored: 2 });
    ui();
    await drop();
    fireEvent.change(screen.getByLabelText("這個人是誰？"), { target: { value: " 小明 " } });
    fireEvent.click(screen.getByRole("button", { name: "存成人物（2 張）" }));
    await waitFor(() => expect(s.save).toHaveBeenCalledWith({ name: "小明", face_ids: ["f-a", "f-b"], reference_face_ids: [] }));
    expect((await screen.findByTestId("find-saved")).textContent).toContain("存了 2 張");
    await waitFor(() => expect(s.find).toHaveBeenLastCalledWith({ person_id: "p8" }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/people/find", search: { person: "p8" }, replace: true }); // a reload is still this person
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("小明的所有照片"));
    expect(screen.queryByLabelText("這個人是誰？")).toBeNull();
    // one more certain photo since: it is offered, never added by itself
    s.save.mockResolvedValue({ person_id: "p8", assigned: 1, skipped: 0, undo_token: "u2" });
    fireEvent.click(await screen.findByRole("button", { name: "把另外 1 張確定的也存給小明" }));
    await waitFor(() => expect(s.save).toHaveBeenLastCalledWith({ person_id: "p8", face_ids: ["f-c"], reference_face_ids: [] }));
    fireEvent.click(await screen.findByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.unsave).toHaveBeenCalledWith("u2"));
  });

  it("[FACE-UI-042] 名字屬於已有的人物時存給那個人；復原後回到原本的搜尋；沒存成功時留在原處說明", async () => {
    s.people.mockResolvedValue({ people: [{ id: "p3", name: "阿姨", asset_count: 9, cover: null }, { id: "p4", name: null, asset_count: 3, cover: null }], others: 0 });
    s.person.mockResolvedValue({ id: "p3", name: "阿姨", cover: null, faces: [{ id: "f-other" }] });
    s.find.mockResolvedValue({ sure: [hit("a", 0.8)], maybe: [] });
    s.save.mockRejectedValueOnce(new ApiError(500, null)).mockResolvedValue({ person_id: "p3", assigned: 1, skipped: 0, undo_token: "u1" });
    s.unsave.mockResolvedValue({});
    ui();
    await drop();
    fireEvent.change(screen.getByLabelText("這個人是誰？"), { target: { value: "阿" } });
    fireEvent.click(await screen.findByRole("button", { name: "阿姨 · 9 張照片" })); // picked, not typed
    fireEvent.click(await screen.findByRole("button", { name: "存給阿姨（新增 1 張）" }));
    expect((await screen.findByText(/沒有存成功/)).getAttribute("role")).toBe("alert");
    fireEvent.click(screen.getByRole("button", { name: "存給阿姨（新增 1 張）" }));
    await waitFor(() => expect(s.save).toHaveBeenLastCalledWith({ person_id: "p3", face_ids: ["f-a"], reference_face_ids: [] }));
    fireEvent.click(await screen.findByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.unsave).toHaveBeenCalledWith("u1"));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("找一個人"));
    expect(screen.getByLabelText("這個人是誰？")).toBeTruthy();
    expect(order()).toEqual(["a"]);
  });
});

describe("every answer is saved as it is given", () => {
  const known = () => {
    s.person.mockResolvedValue({ id: "p7", name: "測試A", cover: { asset_id: "c1", ch: "h", bbox: [0, 0, 1, 1] }, faces: [{ id: "f-a" }, { id: "f-b" }] });
    s.review.mockResolvedValue({ confirmed: 1, rejected: 0 });
    s.undo.mockResolvedValue({ restored: 1 });
    s.find
      .mockResolvedValueOnce({ sure: [hit("a", 0.8), hit("b", 0.7)], maybe: [hit("m1", 0.5), hit("m2", 0.48), hit("m3", 0.45), hit("m4", 0.44)] })
      // only confirmed faces are references now, so one photo found before may be missing from this answer: it stays
      .mockResolvedValue({ sure: [hit("a", 0.6), hit("m1", 1)], maybe: [hit("m2", 0.47), hit("m3", 0.5), hit("n1", 0.4), hit("n2", 0.39)] });
  };
  const tile = (id: string) => document.querySelector<HTMLElement>(`[data-asset="${id}"]`)!;

  // Changed in round 160: marks used to wait for 「送出」, and leaving the page lost them (54-back-after-unsent-marks)
  it("[FACE-UI-037] [FACE-UI-043] 是、不是各一下就存好，不必送出；按鍵 Y／N／S；再找一次說多找到幾張；可以復原", async () => {
    known();
    ui({ person: "p7" });
    fireEvent.click(await screen.findByRole("button", { name: "是：可能的第 1 張" }));
    await waitFor(() => expect(s.review).toHaveBeenCalledWith("p7", { yes: ["f-m1"], no: [] }));
    await waitFor(() => expect(screen.getByTestId("answer-note").textContent).toMatch(/已存「是」/));
    fireEvent.click(screen.getByRole("button", { name: "不是：可能的第 1 張" })); // m2 now, in one press
    await waitFor(() => expect(s.review).toHaveBeenLastCalledWith("p7", { yes: [], no: ["f-m2"] }));
    await waitFor(() => expect(focused()).toBe("m3"));
    fireEvent.keyDown(document.activeElement!, { key: "s" });
    await waitFor(() => expect(focused()).toBe("m4"));
    expect(s.review).toHaveBeenCalledTimes(2); // skipping says nothing about anyone
    expect(screen.queryByRole("button", { name: /送出/ })).toBeNull();
    await waitFor(() => expect(screen.getByTestId("answer-note").textContent).toContain("又找到 2 張"), { timeout: 4000 });
    expect(order()).toEqual(["m1", "a", "b", "m3", "m4", "n1", "n2"]);
    fireEvent.click(screen.getByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.undo).toHaveBeenCalledWith("p7"));
    await waitFor(() => expect(order()).toContain("m2")); // the last answer: 「不是」
    // earlier answers can be taken back too now, not only the last (FACE-UI-056)
    expect(screen.getByRole("button", { name: "復原" })).toBeTruthy();
  });

  it("[FACE-UI-043] 沒存到時照片回到原處，說明就在答案的旁邊，可以再試一次", async () => {
    known();
    s.review.mockRejectedValueOnce(new ApiError(500, null));
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    tile("m1").focus();
    fireEvent.keyDown(tile("m1"), { key: "N" });
    const said = await screen.findByText(/沒有存到/);
    expect(said.closest('[data-testid="found-bar"]')).toBeTruthy(); // the bar that stays on screen
    expect(order()).toContain("m1");
    fireEvent.click(screen.getByRole("button", { name: "再試一次" }));
    await waitFor(() => expect(order()).not.toContain("m1"));
    expect(s.review).toHaveBeenLastCalledWith("p7", { yes: [], no: ["f-m1"] });
  });

  it("[FACE-UI-056] 答案可以一個一個往前復原，不只最後一個", async () => {
    known();
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    for (const [i, id] of ["m1", "m3"].entries()) {
      tile(id).focus();
      fireEvent.keyDown(tile(id), { key: "N" });
      await waitFor(() => expect(s.review).toHaveBeenCalledTimes(i + 1));
      await screen.findByRole("button", { name: "復原" });
    }
    fireEvent.click(screen.getByRole("button", { name: "復原" }));
    await waitFor(() => expect(order()).toContain("m3"));
    expect(order()).not.toContain("m1");
    fireEvent.click(await screen.findByRole("button", { name: "復原" }));
    await waitFor(() => expect(order()).toContain("m1"));
    expect(screen.queryByRole("button", { name: "復原" })).toBeNull();
  });

  // Changed in round 160: an outside photo can be saved as a person, and then confirmed (FACE-UI-042)
  it("[FACE-UI-038] 還沒有人物時沒有是／不是，說先存成人物；按 N 也不會送出任何答案", async () => {
    s.find.mockResolvedValue({ sure: [hit("a", 0.8)], maybe: [hit("m1", 0.5)] });
    ui();
    await drop();
    expect(screen.queryByRole("button", { name: /^是：/ })).toBeNull();
    expect(screen.getByText(/先存成人物/)).toBeTruthy();
    tile("m1").focus();
    fireEvent.keyDown(tile("m1"), { key: "n" });
    expect(order()).toEqual(["a", "m1"]);
    expect(s.review).not.toHaveBeenCalled();
  });

  it("[FACE-UI-044] 一張一張確認：放大的臉旁邊是參考的臉，有進度，每張一下；「其餘都不是」可以復原；離開後焦點回來", async () => {
    known();
    ui({ person: "p7" });
    const open = await screen.findByRole("button", { name: "一張一張確認" });
    open.focus();
    fireEvent.click(open);
    const dlg = await screen.findByRole("dialog", { name: "這是測試A嗎？" });
    expect(within(dlg).getByTestId("one-progress").textContent).toBe("1／4");
    expect([...dlg.querySelectorAll(".face-crop img")].map((x) => x.getAttribute("src"))).toEqual(["/m/c1/p1024/h", "/m/m1/p1024/"]);
    fireEvent.keyDown(dlg, { key: "y" });
    await waitFor(() => expect(s.review).toHaveBeenLastCalledWith("p7", { yes: ["f-m1"], no: [] }));
    expect(within(dlg).getByTestId("one-progress").textContent).toBe("2／4");
    fireEvent.click(within(dlg).getByRole("button", { name: /^略過/ }));
    expect(within(dlg).getByTestId("one-progress").textContent).toBe("3／4");
    fireEvent.click(within(dlg).getByRole("button", { name: "其餘 2 張都不是" }));
    await waitFor(() => expect(s.review).toHaveBeenLastCalledWith("p7", { yes: [], no: ["f-m3", "f-m4"] }));
    expect(await within(dlg).findByText(/都看完了/)).toBeTruthy();
    fireEvent.click(within(dlg).getByRole("button", { name: "復原" }));
    await waitFor(() => expect(within(dlg).getByTestId("one-progress").textContent).toBe("3／4"));
    fireEvent.keyDown(dlg, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "一張一張確認" })));
  });
});

describe("the results are a working set", () => {
  const start = async () => {
    s.find.mockResolvedValue({ sure: ["a", "b", "c", "d"].map((x, i) => hit(x, 0.9 - i / 10)), maybe: [hit("m", 0.5)] });
    ui();
    await drop();
  };
  const ids = () => screen.queryByTestId("timeline-batch")?.getAttribute("data-ids") ?? "";

  it("[FACE-UI-045] 和照片頁一樣選取：Ctrl 點、Shift 選一段、空白鍵、選取模式、Ctrl+A 全選這一段；Esc 取消", async () => {
    await start();
    fireEvent.click(tiles()[0], { ctrlKey: true });
    expect(await screen.findByTestId("timeline-batch")).toBeTruthy();
    expect(ids()).toBe("a");
    expect(tiles()[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.click(tiles()[2], { shiftKey: true });
    expect(ids()).toBe("a b c");
    fireEvent.click(tiles()[1]); // choosing already: a click takes one out
    expect(ids()).toBe("a c");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("timeline-batch")).toBeNull());
    tiles()[3].focus();
    fireEvent.keyDown(tiles()[3], { key: " " });
    await waitFor(() => expect(ids()).toBe("d"));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "選取照片" }));
    fireEvent.click(screen.getByRole("button", { name: "全選確定的 4 張" }));
    await waitFor(() => expect(ids()).toBe("a b c d")); // never the possible ones
    tiles()[4].focus();
    fireEvent.keyDown(tiles()[4], { key: "a", ctrlKey: true });
    expect(ids()).toBe("a b c d m"); // from 可能: those too
  });
});

describe("by date", () => {
  it("[FACE-UI-046] 預設最新的在前、有月份標題；可以改成最像的在前；確定與可能的張數一直在上面，一下就到", async () => {
    s.find.mockResolvedValue({
      sure: [hit("old", 0.9, { taken_at: "2023-05-01T10:00:00" }), hit("none", 0.8, { taken_at: null }), hit("new", 0.6, { taken_at: "2024-07-02T10:00:00" })],
      maybe: [hit("m1", 0.5, { taken_at: "2022-01-01T10:00:00" }), hit("m2", 0.45, { taken_at: "2024-01-01T10:00:00" })],
    });
    ui();
    await drop();
    expect(order()).toEqual(["new", "old", "none", "m2", "m1"]);
    expect(screen.getAllByTestId("found-month").map((x) => x.textContent)).toEqual(["2024 年 7 月", "2023 年 5 月", "未知日期", "2024 年 1 月", "2022 年 1 月"]);
    expect(screen.getByRole("slider")).toBeTruthy(); // the timeline's own scrubber
    fireEvent.change(screen.getByLabelText("排序"), { target: { value: "alike" } });
    expect(order()).toEqual(["old", "none", "new", "m1", "m2"]);
    expect(screen.queryByTestId("found-month")).toBeNull();
    const bar = screen.getByTestId("found-bar");
    fireEvent.click(within(bar).getByRole("button", { name: "可能 2 張" }));
    await waitFor(() => expect(focused()).toBe("m1"));
    fireEvent.click(within(bar).getByRole("button", { name: "確定 3 張" }));
    await waitFor(() => expect(focused()).toBe("old"));
  });
});

describe("why this photo", () => {
  it("[FACE-UI-047] 縮圖框出相符的臉；打開後同一張臉標著確定或可能", async () => {
    s.find.mockResolvedValue({ sure: [hit("a", 0.8)], maybe: [hit("m", 0.5)] });
    ui();
    await drop();
    const img = tiles()[0].querySelector("img")!;
    Object.defineProperty(img, "naturalWidth", { value: 400 });
    Object.defineProperty(img, "naturalHeight", { value: 200 });
    fireEvent.load(img);
    expect(tiles()[0].querySelector("[data-testid=found-face]")).toBeTruthy();
    fireEvent.click(tiles()[1]);
    fireEvent.click(await screen.findByRole("button", { name: "match" }));
    await waitFor(() => expect(JSON.parse(document.title)).toMatchObject({ label: "可能", bbox: [0.6, 0.2, 0.2, 0.2] }));
  });
});

describe("Back", () => {
  it("[FACE-UI-048] 在燈箱按瀏覽器的上一頁回到結果，焦點在剛才看的那張；放進來的照片還在", async () => {
    s.find.mockResolvedValue({ sure: hits(9, "s").map((h) => ({ ...h, face_id: "f" + h.asset_id })), maybe: [] });
    ui();
    await drop();
    const depth = window.history.length;
    fireEvent.click(tiles()[0]);
    await screen.findByRole("dialog");
    expect(window.history.length).toBe(depth + 1);
    fireEvent.click(screen.getByRole("button", { name: "look 2 further" }));
    await act(async () => window.history.back());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(tiles()).toHaveLength(9);
    await waitFor(() => expect(focused()).toBe("s2"));
    expect(revoked).toEqual([]);
    // closed by itself, it leaves no step behind that Back would spend on nothing
    fireEvent.click(tiles()[0]);
    await screen.findByRole("dialog");
    expect((window.history.state as { opaOver?: string } | null)?.opaOver).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "close here" }));
    await waitFor(() => expect((window.history.state as { opaOver?: string } | null)?.opaOver).toBeFalsy());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("an analysis that is not finished", () => {
  it("[FACE-UI-049] 說已分析幾張、結果還不完整；分析有進展時自己再找一次，完成後不再說", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      s.settings.mockResolvedValue({ ...settings(true), progress: { analysed: 9, total: 14 } });
      s.find.mockResolvedValue({ sure: [hit("a", 0.8)], maybe: [] });
      ui();
      await drop();
      expect((await screen.findByTestId("find-progress")).textContent).toContain("已分析 9／14 張照片，結果還不完整");
      s.settings.mockResolvedValue({ ...settings(true), progress: { analysed: 14, total: 14 } });
      s.find.mockResolvedValue({ sure: [hit("a", 0.8), hit("b", 0.7)], maybe: [] });
      await act(async () => void (await vi.advanceTimersByTimeAsync(4000)));
      await waitFor(() => expect(order()).toEqual(["a", "b"]));
      expect(screen.queryByTestId("find-progress")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a reference that may be someone else", () => {
  it("[FACE-UI-050] 新的參考和前面的不像時點名那張照片並詢問；移除，或保留後不再問", async () => {
    s.query.mockResolvedValueOnce({ handle: "fq_1", faces: [face(0)] }).mockResolvedValue({ handle: "fq_2", faces: [face(0)] });
    s.find.mockImplementation(async (b: { query?: string }) => ({
      sure: [hit(b.query === "fq_1" ? "a" : "z", 0.8)], maybe: [],
      references: [{ face_id: null, alike: b.query === "fq_1" ? null : 0.12 }],
    }));
    ui();
    pick(photo("Amy.jpg"));
    await screen.findByTestId("found-summary");
    pick(photo("Bob.jpg"));
    const ask = await screen.findByTestId("find-unlike");
    expect(ask.textContent).toContain("Bob.jpg");
    expect(ask.textContent).toContain("可能不是同一個人");
    fireEvent.click(within(ask).getByRole("button", { name: "保留" }));
    expect(screen.queryByTestId("find-unlike")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "移除參考照片 2" }));
    pick(photo("Bob.jpg"));
    fireEvent.click(within(await screen.findByTestId("find-unlike")).getByRole("button", { name: "移除這張" }));
    await waitFor(() => expect(screen.getAllByTestId("find-reference")).toHaveLength(1));
    expect(order()).toEqual(["a"]);
  });
});

describe("small things of round 160", () => {
  it("[FACE-UI-052] 打不開的檔案不會又說仍然可以用來找；移除參考後焦點到下一個，都沒了就到選照片", async () => {
    s.query.mockResolvedValue({ handle: "fq_1", faces: [], reason: "unreadable" });
    ui();
    pick(photo("broken.jpg"));
    await screen.findByRole("alert");
    const img = document.querySelector(".find-stage img");
    if (img) fireEvent.error(img);
    expect(screen.queryByText(/仍然可以用來找/)).toBeNull();
    pick(photo("b.jpg"));
    await waitFor(() => expect(screen.getAllByTestId("find-reference")).toHaveLength(2));
    const first = screen.getByRole("button", { name: "移除參考照片 1" });
    first.focus();
    fireEvent.click(first);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "移除參考照片 1" })));
    fireEvent.click(document.activeElement!);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "選一張照片" })));
  });

  it("[FACE-UI-052] 手機上：× 有 44 px；不寫拖曳與鍵盤提示；沒有浮在照片上的橫列", () => {
    const css = readFileSync(join(process.cwd(), "src/features/people/find-person.css"), "utf8").replace(/\s+/g, " ");
    const touch = css.slice(css.indexOf("@media (max-width: 720px), (pointer: coarse) { /* a finger */"));
    expect(touch).toContain(".find-ref .icon-button { width: var(--control-lg); height: var(--control-lg); }");
    expect(touch).toContain(".find-for-mouse { display: none; }");
    expect(css).not.toMatch(/position: (sticky|fixed); bottom/);
    ui();
    expect(screen.getByText(/拖到這裡/).className).toContain("find-for-mouse");
  });
});

describe("who this looks like", () => {
  const cover = (id: string) => ({ asset_id: id, ch: "h", bbox: [0.1, 0.1, 0.2, 0.2] });
  const like = (id: string, name: string | null, photos: number, score: number) => ({ person_id: id, name, photos, score, cover: cover(id), faces: [1, 2, 3, 4, 5].map((i) => cover(`${id}-${i}`)) });
  const alone = { sure: [hit("a", 0.7), hit("b", 0.6)], maybe: [hit("c", 0.5)] };
  const whole = { sure: ["a", "b", "c", "d", "e"].map((x) => hit(x, 0.8)), maybe: [hit("m", 0.5)] };
  const guessing = (...looks_like: ReturnType<typeof like>[]) => {
    s.find.mockImplementation(async (b: { person_id?: string }) => (b.person_id ? whole : { ...alone, looks_like }));
    s.person.mockImplementation(async (id: string) => ({ id, name: id === "p1" ? "小明" : null, cover: cover(id), faces: whole.sure.map((f) => ({ id: f.face_id })) }));
  };
  const card = () => screen.findByTestId("find-guess");

  it("[FACE-UI-058] 問「這是 小明 嗎？圖庫裡已有 530 張」，參考的臉旁邊是他的 4 張臉；結果同時就在；不是之後問第二個，再不是就不問", async () => {
    guessing(like("p1", "小明", 530, 0.7), like("p2", null, 1200, 0.6), like("p3", "大華", 9, 0.5));
    ui();
    await drop();
    const c = await card();
    expect(within(c).getByRole("heading").textContent).toBe("這是 小明 嗎？");
    expect(c.textContent).toContain("圖庫裡已有 530 張");
    expect(c.querySelectorAll(".face-crop")).toHaveLength(5); // theirs, and the one asked with
    expect(order()).toEqual(["a", "b", "c"]);
    expect(screen.getByTestId("find-said").getAttribute("role")).toBe("status");
    expect(screen.getByTestId("find-said").textContent).toContain("這是 小明 嗎？");
    expect(screen.queryByLabelText("這個人是誰？")).toBeNull(); // one question at a time
    fireEvent.click(within(c).getByRole("button", { name: "分開找" }));
    const second = await card();
    expect(second.textContent).toContain("是這個人嗎？");
    expect(second.textContent).toContain("1,200 張");
    await waitFor(() => expect(second.contains(document.activeElement)).toBe(true)); // the keyboard goes on from here
    fireEvent.click(within(second).getByRole("button", { name: "分開找" }));
    expect(screen.queryByTestId("find-guess")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("這個人是誰？")));
    expect(order()).toEqual(["a", "b", "c"]);
    expect(s.review).not.toHaveBeenCalled();
    expect(s.save).not.toHaveBeenCalled();
  });

  it("[FACE-UI-059] 按「是」：用這個人的臉加上這張照片再找，說張數怎麼變；頁面是這個人的；不替任何臉做確認；一下就回到只用照片的結果", async () => {
    guessing(like("p1", "小明", 530, 0.7));
    ui();
    await drop();
    fireEvent.click(within(await card()).getByRole("button", { name: /一起找$/ }));
    await waitFor(() => expect(s.find).toHaveBeenCalledWith({ person_id: "p1", query: "fq_1", index: 0 }));
    await waitFor(() => expect(screen.getByTestId("find-agreed").textContent).toContain("確定 2 → 5 張"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("find-agreed")));
    expect(order()).toEqual(["a", "b", "c", "d", "e", "m"]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("小明的所有照片");
    expect(s.nav).toHaveBeenCalledWith({ to: "/people/find", search: { person: "p1" }, replace: true });
    expect(screen.getByRole("button", { name: "一張一張確認" })).toBeTruthy();
    expect(s.review).not.toHaveBeenCalled();
    expect(s.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "只看這張照片找到的" }));
    await waitFor(() => expect(order()).toEqual(["a", "b", "c"]));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("找一個人");
    expect(await card()).toBeTruthy(); // the question is open again
  });

  it("[FACE-UI-059] 照片單獨找到、但早就說過不是這個人的，按「是」之後不會再出現", async () => {
    guessing(like("p1", "小明", 530, 0.7));
    s.find.mockImplementation(async (b: { person_id?: string }) => (b.person_id ? { sure: [hit("a", 0.8)], maybe: [] } : { ...alone, looks_like: [like("p1", "小明", 530, 0.7)] }));
    ui();
    await drop();
    fireEvent.click(within(await card()).getByRole("button", { name: /一起找$/ }));
    await waitFor(() => expect(order()).toEqual(["a"]));
  });

  it("[FACE-UI-060] 還沒有名字的人：按「是」之後可以取名字；名字已經有人用時說明", async () => {
    guessing(like("p2", null, 40, 0.7));
    s.rename.mockRejectedValueOnce(new ApiError(409, { code: "PERSON_NAME_TAKEN", person_id: "p9" })).mockResolvedValue({});
    ui();
    await drop();
    fireEvent.click(within(await card()).getByRole("button", { name: /一起找$/ }));
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("這個人的所有照片"));
    fireEvent.click(await screen.findByRole("button", { name: "取名字" }));
    fireEvent.change(await screen.findByLabelText("這個人是誰？"), { target: { value: " 小華 " } });
    fireEvent.click(screen.getByRole("button", { name: "儲存名字" }));
    expect((await screen.findByText(/已經有人物叫這個名字/)).getAttribute("role")).toBe("alert");
    fireEvent.change(screen.getByLabelText("這個人是誰？"), { target: { value: "小華" } });
    s.person.mockResolvedValue({ id: "p2", name: "小華", cover: cover("p2"), faces: [] });
    fireEvent.click(screen.getByRole("button", { name: "儲存名字" }));
    await waitFor(() => expect(s.rename).toHaveBeenLastCalledWith("p2", "小華"));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("小華的所有照片"));
    expect(s.save).not.toHaveBeenCalled();
  });

  it("[FACE-UI-061] 好幾張參考照片只問一次：每張都像的那個人在前；按「是」後每張都加上這個人再找", async () => {
    guessing();
    s.query.mockResolvedValueOnce({ handle: "fq_1", faces: [face(0)] }).mockResolvedValue({ handle: "fq_2", faces: [face(0)] });
    s.find.mockImplementation(async (b: { person_id?: string; query?: string }) =>
      b.person_id ? whole : { ...alone, looks_like: b.query === "fq_1" ? [like("p2", null, 3, 0.62), like("p1", "小明", 530, 0.6)] : [like("p1", "小明", 530, 0.61)] });
    ui();
    pick(photo("a.jpg"), photo("b.jpg"));
    await waitFor(() => expect(screen.getAllByTestId("find-reference")).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId("find-guess").textContent).toContain("小明"));
    expect(screen.getAllByTestId("find-guess")).toHaveLength(1);
    fireEvent.click(within(await card()).getByRole("button", { name: /一起找$/ }));
    for (const query of ["fq_1", "fq_2"]) await waitFor(() => expect(s.find).toHaveBeenCalledWith({ person_id: "p1", query, index: 0 }));
  });

  it("[FACE-UI-062] 猜不出是誰、只有一張參考時，「再加一張」旁邊說加不同年紀與角度會找到更多；有猜測或有兩張時不說", async () => {
    s.find.mockResolvedValue({ ...alone, looks_like: [] });
    ui();
    await drop();
    const line = screen.getByText(/不同年紀、不同角度/);
    expect(line.closest("li")).toBe(screen.getByRole("button", { name: "再加一張參考照片" }).closest("li"));
    pick(photo("b.jpg"));
    await waitFor(() => expect(screen.getAllByTestId("find-reference")).toHaveLength(2));
    expect(screen.queryByText(/不同年紀、不同角度/)).toBeNull();
  });
});

describe("how many more a 「是」 found (CI, slower machine)", () => {
  const known = () => {
    s.person.mockResolvedValue({ id: "p7", name: "測試A", cover: null, faces: [{ id: "f-a" }] });
    s.review.mockResolvedValue({ confirmed: 1, rejected: 0 });
  };
  it("[FACE-UI-064] 回歸：頁面自己的查詢比「再找一次」先回來時，仍說多找到幾張（以按下「是」的當時為準）", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      known();
      const wide = { sure: [hit("a", 0.8), hit("m1", 1)], maybe: [hit("n1", 0.5), hit("n2", 0.45)] };
      s.settings.mockResolvedValue({ ...settings(true), progress: { analysed: 9, total: 14 } });
      s.find.mockResolvedValueOnce({ sure: [hit("a", 0.8)], maybe: [hit("m1", 0.5)] }).mockResolvedValue(wide);
      ui({ person: "p7" });
      const yes = await screen.findByRole("button", { name: "是：可能的第 1 張" });
      await act(async () => void (await vi.advanceTimersByTimeAsync(2300))); // the page asks how far the analysis is every 3 s
      fireEvent.click(yes);
      await waitFor(() => expect(s.review).toHaveBeenCalled());
      // photos analysed meanwhile: the page asks again by itself, before the 1.2 s are over
      s.settings.mockResolvedValue({ ...settings(true), progress: { analysed: 10, total: 14 } });
      // drawn as it comes: in one step the page would not have shown the new photos before the count
      for (let i = 0; i < 15; i++) await act(async () => void (await vi.advanceTimersByTimeAsync(200)));
      await waitFor(() => expect(order()).toEqual(["m1", "a", "n1", "n2"]));
      await waitFor(() => expect(screen.getByTestId("answer-note").textContent).toContain("又找到 2 張"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("[FACE-UI-064] 答案存了、但再找一次失敗時說出來，可以再找", async () => {
    known();
    s.find
      .mockResolvedValueOnce({ sure: [hit("a", 0.8)], maybe: [hit("m1", 0.5)] })
      .mockRejectedValueOnce(new ApiError(500, null))
      .mockResolvedValue({ sure: [hit("a", 0.8), hit("m1", 1)], maybe: [hit("n1", 0.5)] });
    ui({ person: "p7" });
    fireEvent.click(await screen.findByRole("button", { name: "是：可能的第 1 張" }));
    const said = await screen.findByText(/再找一次沒有成功/, {}, { timeout: 4000 });
    expect(said.closest('[role="alert"]')).toBeTruthy();
    expect(screen.getByTestId("answer-note").textContent).toContain("已存「是」"); // the answer itself stands
    fireEvent.click(screen.getByRole("button", { name: "再找一次" }));
    await waitFor(() => expect(screen.getByTestId("answer-note").textContent).toContain("又找到 1 張"), { timeout: 4000 });
  });
});

describe("two people in one search (second review, L61)", () => {
  const cover = (id: string) => ({ asset_id: id, ch: "h", bbox: [0.1, 0.1, 0.2, 0.2] });
  const like = (id: string, name: string | null) => ({ person_id: id, name, photos: 7, score: 0.7, cover: cover(id), faces: [cover(id)] });
  const two = () => {
    s.query.mockResolvedValueOnce({ handle: "fq_1", faces: [face(0)] }).mockResolvedValue({ handle: "fq_2", faces: [face(0)] });
    s.find.mockImplementation(async (b: { query?: string; person_id?: string; face_ids?: string[] }) => ({
      sure: [hit(b.query === "fq_1" ? "a" : "z", 0.8)], maybe: [], looks_like: b.query === "fq_1" ? [like("p1", "小明")] : [],
      references: [...(b.face_ids ?? []).map((f) => ({ face_id: f, alike: 0.1 })), { face_id: null, alike: b.face_ids ? 0.1 : null }],
    }));
  };

  it("[FACE-UI-065] 「可能不是同一個人」還沒決定前，不提供一起找也不提供存成人物，並說明先決定上面那張；決定後才有", async () => {
    two();
    ui();
    pick(photo("Amy.jpg"), photo("Bob.jpg"));
    const ask = await screen.findByTestId("find-unlike");
    expect(ask.textContent).toContain("Bob.jpg");
    expect(screen.queryByTestId("find-guess")).toBeNull();
    expect(screen.queryByLabelText("這個人是誰？")).toBeNull();
    expect(screen.getByText(/先決定上面那張/)).toBeTruthy();
    expect(order()).toEqual(["a", "z"]); // the results themselves are not held back
    fireEvent.click(within(ask).getByRole("button", { name: "移除這張" }));
    expect((await screen.findByTestId("find-guess")).textContent).toContain("小明");
    expect(screen.queryByText(/先決定上面那張/)).toBeNull();
  });

  it("[FACE-UI-065] 已經是某個人的頁面時，另一個人的照片也不能「也存給」他", async () => {
    s.person.mockResolvedValue({ id: "p1", name: "小明", cover: null, faces: [{ id: "f-a" }] });
    s.find.mockImplementation(async (b: { query?: string; face_ids?: string[] }) => ({
      sure: b.query ? [hit("a", 0.8), hit("z", 0.8)] : [hit("a", 0.8)], maybe: [], references: [{ face_id: null, alike: b.face_ids ? 0.1 : null }],
    }));
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    s.query.mockResolvedValue({ handle: "fq_2", faces: [face(0)] });
    pick(photo("Bob.jpg"));
    const ask = await screen.findByTestId("find-unlike");
    expect(screen.queryByRole("button", { name: /也存給小明/ })).toBeNull();
    fireEvent.click(within(ask).getByRole("button", { name: "保留" }));
    expect(await screen.findByRole("button", { name: "把另外 1 張確定的也存給小明" })).toBeTruthy();
  });

  it("[FACE-UI-065] 要存的臉像兩個人時，並排給人看並詢問；不是就不存，是同一個人才一起存", async () => {
    s.find.mockResolvedValue({ sure: [hit("a", 0.8), hit("b", 0.7)], maybe: [] });
    s.person.mockResolvedValue({ id: "p8", name: "小明", cover: null, faces: [] });
    s.save.mockRejectedValue(new ApiError(409, { code: "FACES_DIFFER", groups: [{ faces: 6, cover: cover("g1") }, { faces: 4, cover: cover("g2") }] }));
    ui();
    await drop();
    const save = () => {
      fireEvent.change(screen.getByLabelText("這個人是誰？"), { target: { value: "小明" } });
      fireEvent.click(screen.getByRole("button", { name: "存成人物（2 張）" }));
    };
    save();
    const ask = await screen.findByTestId("find-mixed");
    expect([...ask.querySelectorAll("img")].map((x) => x.getAttribute("src"))).toEqual(["/m/g1/p1024/h", "/m/g2/p1024/h"]);
    expect(ask.textContent).toMatch(/6 張.*4 張/);
    fireEvent.click(within(ask).getByRole("button", { name: "不是，先不要存" }));
    expect(screen.queryByTestId("find-mixed")).toBeNull();
    expect(s.save).toHaveBeenCalledTimes(1);
    save();
    s.save.mockResolvedValue({ person_id: "p8", assigned: 2, skipped: 0, undo_token: "u1" });
    fireEvent.click(within(await screen.findByTestId("find-mixed")).getByRole("button", { name: "是同一個人，一起存" }));
    await waitFor(() => expect(s.save).toHaveBeenLastCalledWith({ name: "小明", face_ids: ["f-a", "f-b"], reference_face_ids: [], confirm_mixed: true }));
    await screen.findByTestId("find-saved");
  });
});

describe("any photo can leave a person", () => {
  const known = () => {
    s.person.mockResolvedValue({ id: "p7", name: "測試A", cover: null, faces: ["a", "b", "c"].map((x) => ({ id: `f-${x}` })) });
    s.review.mockResolvedValue({ confirmed: 0, rejected: 1 });
    s.undo.mockResolvedValue({ restored: 1 });
    s.find.mockResolvedValue({ sure: [hit("a", 0.8), hit("b", 0.7), hit("c", 0.6)], maybe: [hit("m1", 0.5), hit("m2", 0.4)] });
  };
  const tile = (id: string) => document.querySelector<HTMLElement>(`[data-asset="${id}"]`)!;

  it("[FACE-UI-066] 確定的照片也能說「不是」：按 N、選取後一次、一張一張看；可以復原", async () => {
    known();
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    tile("a").focus();
    fireEvent.keyDown(tile("a"), { key: "n" });
    await waitFor(() => expect(s.review).toHaveBeenLastCalledWith("p7", { yes: [], no: ["f-a"] }));
    await waitFor(() => expect(focused()).toBe("b"));
    expect(order()).toEqual(["b", "c", "m1", "m2"]);
    fireEvent.click(await screen.findByRole("button", { name: "復原" }));
    await waitFor(() => expect(order()).toEqual(["a", "b", "c", "m1", "m2"]));
    await waitFor(() => expect(focused()).toBe("a")); // on what came back, not at the top of the page
    fireEvent.click(tile("a"), { ctrlKey: true });
    fireEvent.click(tile("m1"), { ctrlKey: true });
    fireEvent.click(await screen.findByRole("button", { name: "這 2 張不是測試A" }));
    await waitFor(() => expect(s.review).toHaveBeenLastCalledWith("p7", { yes: [], no: ["f-a", "f-m1"] }));
    expect(order()).toEqual(["b", "c", "m2"]);
    fireEvent.click(screen.getByRole("button", { name: "一張一張檢查" }));
    const dlg = await screen.findByRole("dialog", { name: "這是測試A嗎？" });
    expect(within(dlg).getByTestId("one-progress").textContent).toBe("1／2");
    fireEvent.keyDown(dlg, { key: "s" });
    fireEvent.keyDown(dlg, { key: "n" });
    await waitFor(() => expect(s.review).toHaveBeenLastCalledWith("p7", { yes: [], no: ["f-c"] }));
    expect(within(dlg).getByText(/都看完了/)).toBeTruthy();
    expect(within(dlg).queryByRole("button", { name: /都不是/ })).toBeNull();
  });

  it("[FACE-UI-071] 燈箱裡能直接回答：可能的有是與不是、確定的有不是；沒有人物時沒有", async () => {
    known();
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    fireEvent.click(tile("m1"));
    fireEvent.click(await screen.findByRole("button", { name: "judge?" }));
    await waitFor(() => expect(document.title).toBe("judge possible"));
    fireEvent.click(screen.getByRole("button", { name: "judge no" }));
    await waitFor(() => expect(s.review).toHaveBeenCalledWith("p7", { yes: [], no: ["f-m1"] }));
    fireEvent.click(screen.getByRole("button", { name: "judge?" }));
    await waitFor(() => expect(document.title).toBe("judge possible")); // m2 is on screen now
    fireEvent.click(screen.getByRole("button", { name: "close here" }));
    fireEvent.click(tile("a"));
    fireEvent.click(await screen.findByRole("button", { name: "judge?" }));
    await waitFor(() => expect(document.title).toBe("judge certain"));
  });

  it("[FACE-UI-072] 「其餘都不是」超過 20 張先問一次；20 張以內直接存", async () => {
    known();
    s.find.mockResolvedValue({ sure: [hit("a", 0.8)], maybe: Array.from({ length: 25 }, (_, i) => hit(`m${i}`, 0.5)) });
    ui({ person: "p7" });
    fireEvent.click(await screen.findByRole("button", { name: "一張一張確認" }));
    const dlg = await screen.findByRole("dialog");
    fireEvent.click(within(dlg).getByRole("button", { name: "其餘 25 張都不是" }));
    expect(s.review).not.toHaveBeenCalled();
    fireEvent.click(within(dlg).getByRole("button", { name: "先不要" }));
    fireEvent.click(within(dlg).getByRole("button", { name: "其餘 25 張都不是" }));
    fireEvent.click(within(dlg).getByRole("button", { name: "25 張都不是，存起來" }));
    await waitFor(() => expect(s.review).toHaveBeenCalled());
    expect(s.review.mock.calls[0][1].no).toHaveLength(25);
  });
});

describe("what was done can be taken back later", () => {
  const items = [
    { id: "h2", at: "2026-12-22T10:00:00Z", kind: "review", yes: 0, no: 3, assigned: 0, undoable: true },
    { id: "h1", at: "2026-12-21T10:00:00Z", kind: "saved", yes: 0, no: 0, assigned: 6, undoable: false },
  ];
  it("[FACE-UI-067] 重新整理後仍列出最近的更動，每筆可以復原；最後一次的「復原」也還在；Ctrl+Z 一樣", async () => {
    s.person.mockResolvedValue({ id: "p7", name: "測試A", cover: null, faces: [] });
    s.find.mockResolvedValue({ sure: [hit("a", 0.8)], maybe: [hit("m1", 0.5)] });
    s.history.mockResolvedValue({ items });
    s.takeBack.mockResolvedValue({ restored: 3 });
    s.review.mockResolvedValue({ confirmed: 0, rejected: 1 });
    s.undo.mockResolvedValue({ restored: 1 });
    ui({ person: "p7" });
    const note = await screen.findByTestId("answer-note");
    await waitFor(() => expect(note.textContent).toContain("3 張不是"));
    fireEvent.click(screen.getByRole("button", { name: "最近的更動" }));
    const list = await screen.findByTestId("person-history");
    expect(list.querySelectorAll("li")).toHaveLength(2);
    expect(list.textContent).toMatch(/3 張不是/);
    expect(list.textContent).toMatch(/存了 6 張/);
    expect(within(list).getAllByRole("button", { name: "復原" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "最近的更動" }));
    const searches = s.find.mock.calls.length;
    fireEvent.click(within(note).getByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.takeBack).toHaveBeenCalledWith("p7", "h2"));
    await waitFor(() => expect(s.find.mock.calls.length).toBeGreaterThan(searches)); // what is on screen is asked again
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => expect(s.takeBack).toHaveBeenCalledTimes(2));
    // an answer given here comes first
    await waitFor(() => expect(order()).toEqual(["a", "m1"]));
    fireEvent.click(screen.getByRole("button", { name: "不是：可能的第 1 張" }));
    await waitFor(() => expect(note.textContent).toContain("已存「不是」"));
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => expect(s.undo).toHaveBeenCalledWith("p7"));
    expect(s.takeBack).toHaveBeenCalledTimes(2);
  });
});

describe("plain words, and names already used", () => {
  const cover = (id: string) => ({ asset_id: id, ch: "h", bbox: [0.1, 0.1, 0.2, 0.2] });
  const guess = (name: string | null) => [{ person_id: "p1", name, photos: 6, score: 0.7, cover: cover("p1"), faces: [cover("p1")] }];

  it("[FACE-UI-068] 卡片寫明做什麼：用小明的臉一起找／分開找，只是找、不會存；張數沒變就說沒有多找到", async () => {
    s.find.mockImplementation(async () => ({ sure: [hit("a", 0.7), hit("b", 0.6)], maybe: [], looks_like: guess("小明") }));
    s.person.mockResolvedValue({ id: "p1", name: "小明", cover: cover("p1"), faces: [{ id: "f-a" }, { id: "f-b" }] });
    ui();
    await drop();
    const c = await screen.findByTestId("find-guess");
    expect(within(c).getAllByRole("button").map((b) => b.textContent)).toEqual(["用小明的臉一起找", "分開找"]);
    expect(c.textContent).toContain("不會存下任何東西");
    await waitFor(() => expect(c.contains(document.activeElement)).toBe(true)); // the face was chosen; this is what comes next
    fireEvent.click(within(c).getByRole("button", { name: "用小明的臉一起找" }));
    await waitFor(() => expect(screen.getByTestId("find-agreed").textContent).toContain("沒有多找到照片，還是 2 張"));
    expect(screen.getByTestId("find-agreed").textContent).not.toContain("→");
  });

  it("[FACE-UI-069] 取的名字已經有人用：並排兩張臉，問是不是同一個人並可以合併，合併後到那個人的頁面", async () => {
    s.person.mockImplementation(async (id: string) => ({ id, name: id === "p9" ? "小明" : null, cover: cover(id), faces: [] }));
    s.find.mockResolvedValue({ sure: [hit("a", 0.7)], maybe: [] });
    s.rename.mockRejectedValue(new ApiError(409, { detail: { code: "PERSON_NAME_TAKEN", person_id: "p9" } }));
    s.join.mockResolvedValue({ undo_token: "t", moved: 3 });
    ui({ person: "p2" });
    fireEvent.click(await screen.findByRole("button", { name: "取名字" }));
    fireEvent.change(await screen.findByLabelText("這個人是誰？"), { target: { value: "小明" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存名字" }));
    const ask = await screen.findByTestId("find-same");
    expect(ask.textContent).toContain("和小明是同一個人嗎？");
    await waitFor(() => expect([...ask.querySelectorAll("img")].map((x) => x.getAttribute("src"))).toEqual(["/m/p2/p1024/h", "/m/p9/p1024/h"]));
    expect(s.join).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "是，合併" }));
    await waitFor(() => expect(s.join).toHaveBeenCalledWith("p2", "p9"));
    await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/people/$personId", params: { personId: "p9" }, replace: true }));
  });
});

describe("which photo does not fit", () => {
  it("[FACE-UI-072] 第一張是別人、後兩張是同一個人時，警告點名第一張，不是最新的", async () => {
    for (const h of ["fq_1", "fq_2", "fq_3"]) s.query.mockResolvedValueOnce({ handle: h, faces: [face(0)] });
    const own: Record<string, string> = { fq_1: "x", fq_2: "a", fq_3: "b" };
    s.find.mockImplementation(async (b: { query: string; face_ids?: string[] }) => ({
      sure: [hit(own[b.query], 0.8)], maybe: [],
      references: [
        ...(b.face_ids ?? []).map((f) => ({ face_id: f, alike: 0.5, with_most: b.query !== "fq_3" || f !== "f-x" })),
        { face_id: null, alike: b.query === "fq_2" ? 0.1 : 0.7, with_most: true },
      ],
    }));
    ui();
    pick(photo("Bob.jpg"), photo("Amy1.jpg"), photo("Amy2.jpg"));
    await waitFor(() => expect(screen.getAllByTestId("find-reference")).toHaveLength(3));
    await waitFor(() => expect(screen.getAllByTestId("find-unlike").map((x) => x.textContent)).toEqual([expect.stringContaining("Bob.jpg")]));
  });
});

describe("undo stands for one change (third review)", () => {
  const known = (faces = ["a", "b"]) => {
    s.person.mockResolvedValue({ id: "p7", name: "測試A", asset_count: faces.length, cover: null, faces: faces.map((x) => ({ id: `f-${x}` })) });
    s.find.mockResolvedValue({ sure: faces.map((x, i) => hit(x, 0.9 - i / 100)), maybe: [hit("m1", 0.5)] });
    s.review.mockResolvedValue({ id: "41", confirmed: 0, rejected: 1 });
    s.undo.mockResolvedValue({ restored: 1 });
  };
  const tile = (id: string) => document.querySelector<HTMLElement>(`[data-asset="${id}"]`)!;

  it("[FACE-UI-075] 復原送出它所指的那次更動的 id；別的分頁已經復原過時說明並更新畫面；回到這個分頁時重新查", async () => {
    known();
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    fireEvent.keyDown(tile("m1"), { key: "n" });
    fireEvent.click(await screen.findByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.undo).toHaveBeenCalledWith("p7", "41"));
    await waitFor(() => expect(order()).toContain("m1"));
    fireEvent.keyDown(tile("m1"), { key: "n" });
    await waitFor(() => expect(order()).not.toContain("m1"));
    s.undo.mockRejectedValue(new ApiError(404, { code: "NOT_FOUND" }));
    fireEvent.click(await screen.findByRole("button", { name: "復原" }));
    expect((await screen.findByText(/已經復原過了/)).getAttribute("role")).toBe("alert");
    await waitFor(() => expect(order()).toContain("m1")); // as it is now, not as this tab remembered it
    const searches = s.find.mock.calls.length;
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(s.find.mock.calls.length).toBeGreaterThan(searches));
  });

  it("[FACE-UI-075] 這裡說「不是」的，在別的分頁復原後，回到這個分頁就會出現", async () => {
    known();
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    fireEvent.keyDown(tile("m1"), { key: "n" });
    await waitFor(() => expect(order()).not.toContain("m1"));
    s.history.mockResolvedValue({ items: [{ id: "41", at: "2026-12-22T10:00:00Z", kind: "removed", yes: 0, no: 1, assigned: 0, undoable: false, undone: true, faces: [] }] });
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(order()).toContain("m1"));
    expect(screen.queryByRole("button", { name: "復原" })).toBeNull();
  });

  it("[FACE-UI-075] 復原之後以伺服器為準再查一次：別的分頁同時說「不是」的照片也跟著離開", async () => {
    known();
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    fireEvent.keyDown(tile("a"), { key: "n" });
    await waitFor(() => expect(order()).toEqual(["b", "m1"]));
    s.find.mockResolvedValue({ sure: [hit("a", 0.9)], maybe: [hit("m1", 0.5)] }); // b was taken out in another tab
    fireEvent.click(await screen.findByRole("button", { name: "復原" }));
    await waitFor(() => expect(order()).toEqual(["a", "m1"]));
  });

  it("[FACE-UI-076] 選了超過 20 張說「不是」先問一次；取消時選取還在", async () => {
    known(Array.from({ length: 30 }, (_, i) => `a${i}`));
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    fireEvent.click(screen.getByRole("button", { name: "選取照片" }));
    fireEvent.click(tiles()[0]);
    for (let i = 1; i < 21; i++) fireEvent.click(tile(`a${i}`) ?? tiles()[i]);
    fireEvent.click(screen.getByRole("button", { name: "這 21 張不是測試A" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("21 張");
    expect(s.review).not.toHaveBeenCalled();
    fireEvent.keyDown(ask, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("button", { name: "這 21 張不是測試A" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "這 21 張不是測試A" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "21 張都不是，存起來" }));
    await waitFor(() => expect(s.review.mock.calls[0][1].no).toHaveLength(21));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^這 \d+ 張不是/ })).toBeNull());
  });

  it("[FACE-UI-077] 拿掉最後一張前先說；拿掉後這個人還在（0 張），復原與更動都看得到", async () => {
    known(["a"]);
    s.find.mockResolvedValue({ sure: [hit("a", 0.9)], maybe: [] });
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    fireEvent.keyDown(tile("a"), { key: "n" });
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("最後一張");
    expect(s.review).not.toHaveBeenCalled();
    s.history.mockResolvedValue({ items: [{ id: "41", at: "2026-12-22T10:00:00Z", kind: "removed", yes: 0, no: 1, assigned: 0, undoable: true, undone: false, faces: [] }] });
    fireEvent.click(within(ask).getByRole("button", { name: "拿掉" }));
    expect((await screen.findByTestId("empty-state")).textContent).toContain("測試A現在沒有照片");
    expect(screen.queryByText(/找不到這個人物/)).toBeNull();
    expect(await screen.findByTestId("person-history")).toBeTruthy(); // open by itself: it is all there is
    s.find.mockResolvedValue({ sure: [hit("a", 0.9)], maybe: [] });
    fireEvent.click(screen.getAllByRole("button", { name: "復原" })[0]);
    await waitFor(() => expect(order()).toEqual(["a"]));
    expect(screen.queryByTestId("empty-state")).toBeNull();
  });

  it("[FACE-UI-077] 一次拿掉全部的幾張時，說的是全部，不是「最後一張」", async () => {
    known(["a", "b"]);
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    fireEvent.click(tile("a"), { ctrlKey: true });
    fireEvent.click(tile("b"), { ctrlKey: true });
    fireEvent.click(await screen.findByRole("button", { name: "這 2 張不是測試A" }));
    expect((await screen.findByRole("alertdialog")).textContent).toContain("這 2 張是測試A的全部照片");
  });

  it("[FACE-UI-079] 在燈箱說「不是」：張數跟著變、不再列出、可以就地復原", async () => {
    known();
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    fireEvent.click(tile("a"));
    const box = await screen.findByRole("dialog");
    expect(box.textContent).toContain("3 photos, 1 left");
    fireEvent.click(screen.getByRole("button", { name: "judge no" }));
    await waitFor(() => expect(box.textContent).toContain("2 photos"));
    expect(document.title).toBe("answered gone"); // the next photo has taken its place: the viewer does not step as well
    await waitFor(() => expect(s.review).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("answer-note").textContent).toContain("已存"));
    fireEvent.click(screen.getByRole("button", { name: "judge undo" }));
    await waitFor(() => expect(box.textContent).toContain("3 photos"));
  });
});

describe("two people, one of them already here", () => {
  it("[FACE-UI-078] 存給已有的人物時，像另一個人就並排：左邊是他，右邊是這次找到的，問是同一個人嗎", async () => {
    const cover = (id: string) => ({ asset_id: id, ch: "h", bbox: [0.1, 0.1, 0.2, 0.2] });
    s.person.mockResolvedValue({ id: "p1", name: "小明", cover: null, faces: [{ id: "f-a" }] });
    s.find.mockResolvedValue({ sure: [hit("a", 0.8), hit("z", 0.7)], maybe: [] });
    s.save.mockRejectedValue(new ApiError(409, { detail: { code: "FACES_DIFFER", groups: [{ faces: 7, cover: cover("g1") }, { faces: 1, cover: cover("g2") }] } }));
    ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "把另外 1 張確定的也存給小明" }));
    const ask = await screen.findByTestId("find-mixed");
    expect(within(ask).getByRole("heading").textContent).toBe("這是同一個人嗎？");
    expect([...ask.querySelectorAll("figcaption")].map((x) => x.textContent)).toEqual(["小明 · 7 張", "這次找到的 · 1 張"]);
    s.save.mockResolvedValue({ person_id: "p1", assigned: 1, skipped: 0, undo_token: "u" });
    fireEvent.click(within(ask).getByRole("button", { name: "是同一個人，一起存" }));
    await waitFor(() => expect(s.save).toHaveBeenLastCalledWith({ person_id: "p1", face_ids: ["f-z"], reference_face_ids: [], confirm_mixed: true }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("find-saved"))); // [FACE-UI-084]
  });
});

describe("recent changes, short", () => {
  it("[FACE-UI-080] 先列最新 3 筆，「全部」展開；每筆有小張的臉；復原過的寫已復原；同時只看得到一處「復原」", async () => {
    s.person.mockResolvedValue({ id: "p7", name: "測試A", cover: null, faces: [] });
    s.find.mockResolvedValue({ sure: [hit("a", 0.8)], maybe: [] });
    s.history.mockResolvedValue({
      items: Array.from({ length: 6 }, (_, i) => ({ id: `h${i}`, at: "2026-12-22T10:00:00Z", kind: "removed", yes: 0, no: i + 1, assigned: 0, undoable: i !== 1, undone: i === 1, faces: [{ asset_id: `t${i}`, ch: null, bbox: [0, 0, 0.2, 0.2] }] })),
    });
    ui({ person: "p7" });
    await waitFor(() => expect(screen.getByTestId("answer-note").textContent).toContain("上次"));
    const toggle = screen.getByRole("button", { name: "最近的更動" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    const list = await screen.findByTestId("person-history");
    expect(screen.queryByText(/^上次/)).toBeNull(); // the list says it, with its own 復原
    expect(list.querySelectorAll("li")).toHaveLength(3);
    expect(list.querySelector("img")?.getAttribute("src")).toBe("/m/t0/p1024/");
    const second = list.querySelectorAll("li")[1];
    expect(second.textContent).toContain("已復原");
    expect(second.querySelector("button")).toBeNull();
    fireEvent.click(within(list).getByRole("button", { name: "全部 6 筆" }));
    expect(list.querySelectorAll("li")).toHaveLength(6);
  });
});

describe("numbers that agree, and names of any length", () => {
  it("[FACE-UI-081] 開頭說的是已存的張數，按鈕說的是會新增的張數；都已經有時不能再存並說明", async () => {
    s.person.mockResolvedValue({ id: "p7", name: "測試A", asset_count: 2, cover: null, faces: [{ id: "f-a" }, { id: "f-b" }] });
    s.find.mockResolvedValue({ sure: [hit("a", 0.9), hit("b", 0.8), hit("c", 0.7)], maybe: [] });
    const view = ui({ person: "p7" });
    await waitFor(() => expect(screen.getByTestId("person-header").textContent).toContain("已存 2 張照片"));
    expect(screen.getByRole("button", { name: "把另外 1 張確定的也存給測試A" })).toBeTruthy();
    view.unmount();
    s.people.mockResolvedValue({ people: [{ id: "p7", name: "測試A", asset_count: 2, cover: null }] });
    s.person.mockResolvedValue({ id: "p7", name: "測試A", asset_count: 2, cover: null, faces: ["a", "b", "c"].map((x) => ({ id: `f-${x}` })) });
    ui();
    await drop();
    fireEvent.change(screen.getByLabelText("這個人是誰？"), { target: { value: "測試A" } });
    const button = await screen.findByRole("button", { name: "存給測試A（新增 0 張）" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(/都已經存在這個人物裡/)).toBeTruthy();
  });

  it("[FACE-UI-083] 很長的名字：按鈕裡縮短，標題滑過看得到全名；名字超過 80 字時說被截短了", async () => {
    const long = "小明".repeat(30);
    s.person.mockResolvedValue({ id: "p7", name: long, asset_count: 1, cover: null, faces: [{ id: "f-a" }] });
    s.find.mockResolvedValue({ sure: [hit("a", 0.9), hit("c", 0.7)], maybe: [] });
    s.rename.mockResolvedValue({});
    ui({ person: "p7" });
    const more = await screen.findByRole("button", { name: /^把另外 1 張/ });
    expect(more.textContent!.length).toBeLessThan(40);
    expect(more.textContent).toContain("…");
    const title = screen.getByRole("heading", { level: 1 });
    expect(title.getAttribute("title")).toBe(long);
    expect(title.textContent).toBe(`${long}的所有照片`);
    fireEvent.click(screen.getByRole("button", { name: "改名" }));
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "字".repeat(95) } });
    expect((screen.getByLabelText("名字") as HTMLInputElement).value).toHaveLength(80);
    expect(screen.getByText(/最多 80 個字/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "儲存名字" }));
    await waitFor(() => expect(document.activeElement).toBe(title)); // [FACE-UI-084] not lost to the page
  });

  it("[FACE-UI-082] 人物頁先看到照片：參考照片、更動、取名都收在按鈕後，打開才佔位置", async () => {
    s.person.mockResolvedValue({ id: "p7", name: null, asset_count: 1, cover: null, faces: [{ id: "f-a" }] });
    s.find.mockResolvedValue({ sure: [hit("a", 0.9)], maybe: [] });
    ui({ person: "p7" });
    await screen.findByTestId("found-summary");
    expect(screen.queryByTestId("find-reference")).toBeNull();
    expect(screen.queryByLabelText("這個人是誰？")).toBeNull();
    const refs = screen.getByRole("button", { name: "參考照片（1）" });
    expect(refs.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(refs);
    expect(screen.getByTestId("find-reference")).toBeTruthy();
    expect(screen.getByRole("button", { name: "再加一張參考照片" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取名字" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("這個人是誰？")));
  });
});
