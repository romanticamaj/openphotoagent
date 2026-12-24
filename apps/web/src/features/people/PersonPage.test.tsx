// A person's page, whichever way it is opened (FACE-UI-070). These are the behaviours the old page on the wall had,
// asserted on the one page there is now; what 「送出」 and 「全部都是」 did is done by answers saved as they are given.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { ApiError } from "../../lib/api";

const s = vi.hoisted(() => ({ nav: vi.fn(), query: vi.fn(), find: vi.fn(), name: vi.fn(), asset: vi.fn(), person: vi.fn(), settings: vi.fn(), review: vi.fn(), undo: vi.fn(), save: vi.fn(), unsave: vi.fn(), rename: vi.fn(), history: vi.fn(), takeBack: vi.fn(), join: vi.fn(), cands: vi.fn(), people: vi.fn(), hint: vi.fn(), would: vi.fn(), part: vi.fn(), one: vi.fn(), desktop: false }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, v: string, ch?: string | null) => `/m/${id}/${v}/${ch ?? ""}`,
  api: { faceQueryImage: s.query, findFaces: s.find, nameFace: s.name, asset: s.asset, person: s.person, faceSettings: s.settings, reviewPerson: s.review, undoReview: s.undo, saveFound: s.save, undoSaveFound: s.unsave, namePerson: s.rename, personHistory: s.history, undoPersonChange: s.takeBack, mergePeople: s.join, personCandidates: s.cands, peopleNamed: s.people, splitSuggestion: s.hint, splitPerson: s.part, dismissSplit: s.one, previewFound: s.would },
}));
vi.mock("../../lib/platform", async (orig) => ({
  ...(await orig<typeof import("../../lib/platform")>()),
  platform: () => ({ kind: s.desktop ? "desktop" : "web" }),
}));
type FakeGrid = { total: number; at: (i: number) => Promise<{ asset: { id: string } } | null> };
vi.mock("../viewer/Lightbox", () => ({
  Lightbox: ({ start, grid, onClose, onAt, match, judge }: { start: number; grid: FakeGrid; onClose: (id: string | null) => void; onAt?: (id: string) => void; match?: (id: string) => { label: string; bbox: number[] } | null; judge?: { state: (id: string) => string | null; answer: (id: string, yes: boolean) => void } }) => (
    <div role="dialog" data-start={start} data-total={grid.total}>
      <button type="button" onClick={() => void grid.at(start + 2).then((r) => onAt?.(r!.asset.id))}>look 2 further</button>
      <button type="button" onClick={() => onClose(null)}>close here</button>
      <button type="button" onClick={() => void grid.at(start).then((r) => (document.title = `judge ${judge?.state(r!.asset.id)}`))}>judge?</button>
      <button type="button" onClick={() => void grid.at(start).then((r) => judge!.answer(r!.asset.id, false))}>judge no</button>
      <button type="button" onClick={() => void grid.at(start).then((r) => (document.title = JSON.stringify(match?.(r!.asset.id))))}>match</button>
      <button type="button" onClick={() => void grid.at(start + 40).then((r) => onClose(r!.asset.id))}>close 40 later</button>
    </div>
  ),
}));
vi.mock("../viewer/TimelineBatch", () => ({
  default: ({ sel, person, onClear }: { sel: { ids: Set<string> }; person?: { id: string; name: string | null }; onClear: () => void }) => (
    <div data-testid="timeline-batch" data-person={person && `${person.id} ${person.name}`} data-ids={[...sel.ids].join(" ")}><button type="button" onClick={onClear}>取消選取</button></div>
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

const settings = (enabled: boolean) => ({ enabled, prompt_dismissed: true, workspace_name: "w", worker_purge_pending: false, space_id: enabled ? 1 : null });
const ui = (props: { face?: string; photo?: string; person?: string } = {}) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <main className="page"><FindPersonPage {...props} /></main>
    </QueryClientProvider>,
  );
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
  s.hint.mockResolvedValue(null);
  s.would.mockImplementation(async (b: { face_ids: string[] }) => ({ assigned: b.face_ids.length, skipped: 0, skipped_why: [] }));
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

const hit = (id: string, score: number, more: object = {}) => ({ asset_id: id, score, ch: null, face_id: `f-${id}`, bbox: [0.6, 0.2, 0.2, 0.2], ...more });
const them = (more: object = {}) => ({ id: "p1", name: null, asset_count: 2, cover: { asset_id: "a1", ch: null, bbox: [0.1, 0.1, 0.3, 0.3] }, faces: [{ id: "f-b1" }, { id: "f-b2" }], ...more });
const order = () => tiles().map((x) => x.getAttribute("data-asset"));

describe("one page for a person", () => {
  it("[FACE-UI-010] [FACE-UI-014] [FACE-UI-020] 這個人的照片先列，可能的在後並標明；張數分開說；點了打開", async () => {
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9), hit("b2", 0.8)], maybe: [hit("c1", 0.5)] });
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    expect(s.find).toHaveBeenCalledWith({ person_id: "p1" });
    expect(order()).toEqual(["b1", "b2", "c1"]);
    expect(screen.getByTestId("found-summary").textContent).toMatch(/確定 2 張.*可能 1 張/);
    expect(tiles()[2].getAttribute("aria-label")).toContain("可能");
    fireEvent.click(tiles()[0]);
    expect((await screen.findByRole("dialog")).dataset.total).toBe("3");
  });

  it("[FACE-UI-010] 還沒有名字的可以命名", async () => {
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [] });
    s.rename.mockResolvedValue({});
    ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "取名字" }));
    fireEvent.change(await screen.findByLabelText("這個人是誰？"), { target: { value: "小明" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存名字" }));
    await waitFor(() => expect(s.rename).toHaveBeenCalledWith("p1", "小明"));
  });

  it("[FACE-UI-022] 已命名的人，標題是名字，沒有「這個人是誰？」；按「改名」才能改，也可以取消", async () => {
    s.person.mockResolvedValue(them({ name: "測試A" }));
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [] });
    s.rename.mockResolvedValue({});
    ui({ person: "p1" });
    expect((await screen.findByRole("heading", { name: /測試A/ })).tagName).toBe("H1");
    expect(screen.queryByLabelText("這個人是誰？")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "改名" }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "改名" }));
    expect((screen.getByLabelText("名字") as HTMLInputElement).value).toBe("測試A");
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "測試C" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存名字" }));
    await waitFor(() => expect(s.rename).toHaveBeenCalledWith("p1", "測試C"));
    await waitFor(() => expect(screen.queryByLabelText("名字")).toBeNull());
  });

  it("[FACE-UI-025] 開頭有這個人的臉、名字、張數與日期範圍，和「← 人物」", async () => {
    s.person.mockResolvedValue(them({ name: "測試A" }));
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9, { taken_at: "2024-06-22T10:00:00" }), hit("b2", 0.8, { taken_at: "2024-04-07T09:00:00" })], maybe: [hit("m", 0.5, { taken_at: "2020-01-01T09:00:00" })] });
    ui({ person: "p1" });
    const head = await screen.findByTestId("person-header");
    await waitFor(() => expect(head.querySelector("img")).not.toBeNull());
    await waitFor(() => expect(head.textContent).toContain("2024-04-07 – 2024-06-22")); // a possible one says nothing about them
    expect(head.textContent).toContain("測試A");
    expect(head.textContent).toContain("2 張照片");
    expect(screen.getByRole("link", { name: "← 人物" }).getAttribute("href")).toBe("/people");
  });

  it("[FACE-UI-023] 列出全部照片，不只前 120 張", async () => {
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: Array.from({ length: 130 }, (_, i) => hit(`b${i}`, 0.9)), maybe: [] });
    ui({ person: "p1" });
    expect((await screen.findByTestId("found-summary")).textContent).toContain("確定 130 張");
    tiles()[0].focus();
    fireEvent.keyDown(tiles()[0], { key: "End" });
    await waitFor(() => expect(focused()).toBe("b129"));
  });

  it("[FACE-FIND-018] [FACE-FIND-028] 看不清的標「看不清」、分數低的標「不太像」（ADR-0035）", async () => {
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [hit("c1", 0.52), hit("c2", 0.5), hit("c3", 0.45)] });
    const c = (id: string, more: object) => ({ face_id: `f-${id}`, asset_id: id, ch: null, bbox: [0, 0, 0.2, 0.2], score: 0.5, group: null, ...more });
    s.cands.mockResolvedValue({ items: [c("c1", { clear: true }), c("c2", { clear: false }), c("c3", { clear: true, faint: true })], references: 2 });
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    const label = (i: number) => tiles()[i].querySelector(".candidate-hard")?.textContent;
    await waitFor(() => expect(label(2)).toBe("看不清"));
    expect(label(1)).toBeUndefined(); // a profile is not blurry
    expect(label(3)).toBe("不太像");
    expect(tiles()[2].getAttribute("aria-label")).toContain("看不清");
  });

  it("[FACE-UI-011] [FACE-UI-019] [FACE-FIND-016] 可能的一張一張決定：Y 是、N 不是、S 略過，跳到下一張，存了就再找；可以復原", async () => {
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: ["c1", "c2", "c3", "c4"].map((x) => hit(x, 0.5)) });
    s.review.mockResolvedValue({ confirmed: 1, rejected: 0 });
    s.undo.mockResolvedValue({ restored: 1 });
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    tiles()[1].focus();
    for (const [key, next] of [["y", "c2"], ["n", "c3"], ["s", "c4"]]) {
      fireEvent.keyDown(document.activeElement!, { key });
      await waitFor(() => expect(focused()).toBe(next));
    }
    await waitFor(() => expect(s.review.mock.calls.map((x) => x[1])).toEqual([{ yes: ["f-c1"], no: [] }, { yes: [], no: ["f-c2"] }]));
    await waitFor(() => expect(s.find.mock.calls.length).toBeGreaterThan(1), { timeout: 4000 });
    fireEvent.click(screen.getByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.undo).toHaveBeenCalledWith("p1"));
  });

  it("[FACE-UI-021] [FACE-FIND-020] [FACE-FIND-029] 一次存好幾張只限確定的，沒有就不提供；可能的永遠一張一張決定", async () => {
    s.person.mockResolvedValue(them({ name: "測試A" }));
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9), hit("b2", 0.8), hit("d1", 0.7)], maybe: [hit("c1", 0.58)] });
    s.save.mockResolvedValue({ person_id: "p1", assigned: 1, skipped: 0, undo_token: "u" });
    const view = ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "把另外 1 張確定的也存給測試A" }));
    await waitFor(() => expect(s.save).toHaveBeenCalledWith({ person_id: "p1", face_ids: ["f-d1"], reference_face_ids: [] }));
    view.unmount();
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [hit("c1", 0.58)] });
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    expect(screen.queryByRole("button", { name: /也存給/ })).toBeNull();
  });

  it("[FACE-UI-070] 沒有這個人（合併了、刪了、網址不對）時說清楚，可以回到人物", async () => {
    s.person.mockRejectedValue(new ApiError(404, { code: "NOT_FOUND" }));
    s.find.mockResolvedValue({ sure: [], maybe: [] });
    ui({ person: "gone" });
    expect((await screen.findByTestId("empty-state")).textContent).toContain("找不到這個人物");
    fireEvent.click(screen.getByRole("button", { name: "回到人物" }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/people", search: { person: undefined } });
  });

  const KIDS = { id: "auraface-v1", name: "a", license: "x", switching: null, previous: null, choices: [{ id: "insightface-buffalo-l", name: "b", installed: false, accepted: false, size_bytes: 1 }] };
  it("[FACE-UI-092] 連續三次「不是」才建議加強孩子辨識；中間有「是」就重新算", async () => {
    localStorage.clear();
    s.settings.mockResolvedValue({ ...settings(true), model: KIDS });
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: ["c1", "c2", "c3", "c4", "c5"].map((x) => hit(x, 0.5)) });
    s.review.mockResolvedValue({});
    ui({ person: "p1" });
    const say = async (id: string, yes: boolean) => {
      const n = s.review.mock.calls.length;
      await waitFor(() => expect(order()).toContain(id));
      fireEvent.keyDown(tiles().find((x) => x.dataset.asset === id)!, { key: yes ? "y" : "n" });
      await waitFor(() => expect(s.review).toHaveBeenCalledTimes(n + 1));
      await waitFor(() => expect(screen.getByTestId("answer-note").textContent).toMatch(yes ? /是/ : /不是/));
    };
    await screen.findByTestId("found-summary");
    await say("c1", false);
    await say("c2", false);
    await say("c3", true);
    await say("c4", false);
    expect(screen.queryByTestId("face-model-hint")).toBeNull();
    cleanup();
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    for (const c of ["c1", "c2", "c3"]) await say(c, false);
    expect(await screen.findByTestId("face-model-hint")).toBeTruthy();
  });

  it("[FACE-UI-090] 換的期間說目前是原本的結果；換好就重新找", async () => {
    s.settings.mockResolvedValue({ ...settings(true), model: { ...KIDS, switching: { operation_id: "o", phase: "reembedding", done: 1, total: 2, paused: false } } });
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [] });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      ui({ person: "p1" });
      expect((await screen.findByTestId("face-model-note")).textContent).toMatch(/原本的辨識方式/);
      await screen.findByTestId("found-summary");
      const n = s.find.mock.calls.length;
      s.settings.mockResolvedValue({ ...settings(true), model: { ...KIDS, id: "insightface-buffalo-l" } });
      await vi.advanceTimersByTimeAsync(3500);
      await waitFor(() => expect(s.find.mock.calls.length).toBeGreaterThan(n));
    } finally {
      vi.useRealTimers();
    }
  });

  it("[FACE-UI-095] 「可能」的最後說有多少張比較像別人，打開後可以到那個人那裡；沒有名字的說另一個人", async () => {
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [hit("c1", 0.5)], left_out: [{ person_id: "p2", name: "小華", photos: 1616, asset_ids: ["x1"] }, { person_id: "p3", name: null, photos: 20, asset_ids: ["x2"] }] });
    ui({ person: "p1" });
    const line = await screen.findByTestId("find-left-out");
    expect(line.textContent).toBe("另外 1,616 張比較像小華和20 張比較像另一個人，沒有列出");
    expect(line.getAttribute("role")).toBeNull(); // not a warning
    fireEvent.click(within(line).getByRole("button", { name: "20 張比較像另一個人" }));
    expect((await screen.findByTestId("left-out-photos")).querySelector("a")?.getAttribute("href")).toBe("/people/p3");
    expect(screen.getByTestId("found-summary").compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("[FACE-UI-095] 沒有漏掉的就不說", async () => {
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [], left_out: [] });
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    expect(screen.queryByTestId("find-left-out")).toBeNull();
  });

  const at = (id: string) => ({ asset_id: id, ch: null, bbox: [0.1, 0.1, 0.3, 0.3] });
  const two = { groups: [
    // the first is who the name belongs to, whatever its size (FACE-MGT-023)
    { face_ids: ["f-b1"], cover: at("b1"), faces: [at("b1"), at("b2")] },
    { face_ids: ["f-c1", "f-c2", "f-c3"], cover: at("c1"), faces: [at("c1"), at("c2"), at("c3")] },
  ] };

  it("[FACE-UI-096] 「這裡看起來有兩個人」：兩張臉並排、可以多看幾張；拆開第二群，第二個名字可以不填", async () => {
    s.person.mockResolvedValue(them({ name: "小明" }));
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [] });
    s.hint.mockResolvedValue(two);
    s.part.mockResolvedValue({ person_id: "p9" });
    s.rename.mockResolvedValue({});
    ui({ person: "p1" });
    const card = await screen.findByTestId("split-suggestion");
    expect(card.textContent).toContain("這裡看起來有兩個人");
    expect(card.querySelectorAll(".face-crop").length).toBe(2);
    fireEvent.click(within(card).getByRole("button", { name: "多看幾張" }));
    expect(card.querySelectorAll(".face-crop").length).toBe(5);
    fireEvent.click(within(card).getByRole("button", { name: "拆成兩個人" }));
    expect(s.part).not.toHaveBeenCalled(); // who it is comes first
    fireEvent.change(within(card).getByLabelText(/另一個人的名字/), { target: { value: " 小華 " } });
    s.hint.mockResolvedValue(null);
    const n = s.find.mock.calls.length;
    fireEvent.click(within(card).getByRole("button", { name: "拆開" }));
    await waitFor(() => expect(s.rename).toHaveBeenCalledWith("p9", "小華"));
    expect(s.part).toHaveBeenCalledWith("p1", ["f-c1", "f-c2", "f-c3"], true); // the first group stays, and keeps the name
    const done = await screen.findByTestId("split-done");
    expect(done.textContent).toMatch(/已拆成兩個人.*小華/);
    expect(done.querySelector("a")?.getAttribute("href")).toBe("/people/p9");
    expect(screen.queryByTestId("split-suggestion")).toBeNull();
    await waitFor(() => expect(s.find.mock.calls.length).toBeGreaterThan(n)); // the page is without them
    s.history.mockImplementation(async (id: string) => ({ items: id === "p9" ? [{ id: "77", at: "2026-12-23T00:00:00Z", kind: "saved", yes: 1, no: 0, assigned: 1, undoable: true, undone: false }] : [] }));
    s.takeBack.mockResolvedValue({ restored: 1 });
    fireEvent.click(within(done).getByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.takeBack).toHaveBeenCalledWith("p9", "77"));
    await waitFor(() => expect(screen.queryByTestId("split-done")).toBeNull());
  });

  it("[FACE-UI-096] 名字空著也能拆；名字沒存成時，拆開仍算數並說明", async () => {
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [] });
    s.hint.mockResolvedValue(two);
    s.part.mockResolvedValue({ person_id: "p9" });
    ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "拆成兩個人" }));
    fireEvent.click(screen.getByRole("button", { name: "拆開" }));
    expect((await screen.findByTestId("split-done")).textContent).toContain("另一個人");
    expect(s.rename).not.toHaveBeenCalled();
    cleanup();
    s.rename.mockRejectedValue(new ApiError(409, { detail: { code: "PERSON_NAME_TAKEN", person_id: "p4" } }));
    ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "拆成兩個人" }));
    fireEvent.change(screen.getByLabelText(/另一個人的名字/), { target: { value: "小華" } });
    fireEvent.click(screen.getByRole("button", { name: "拆開" }));
    expect((await screen.findByTestId("split-done")).textContent).toContain("已經有一個「小華」");
  });

  it("[FACE-UI-096] 「是同一個人」不再問；沒拆成時留在原地並說明", async () => {
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [] });
    s.hint.mockResolvedValue(two);
    s.part.mockRejectedValue(new ApiError(500, null));
    s.one.mockResolvedValue({});
    ui({ person: "p1" });
    const card = await screen.findByTestId("split-suggestion");
    fireEvent.click(within(card).getByRole("button", { name: "拆成兩個人" }));
    fireEvent.click(within(card).getByRole("button", { name: "拆開" }));
    expect(await within(card).findByRole("alert")).toBeTruthy();
    s.hint.mockResolvedValue(null);
    fireEvent.click(within(card).getByRole("button", { name: "是同一個人" }));
    await waitFor(() => expect(s.one).toHaveBeenCalledWith("p1"));
    await waitFor(() => expect(screen.queryByTestId("split-suggestion")).toBeNull());
  });

  const change = (more: object = {}) => ({ id: "77", at: "2026-12-23T00:00:00Z", kind: "split", yes: 0, no: 0, assigned: 17, undoable: true, undone: false, removes_person: true, from: { id: "p1", name: "小明" }, into: { id: "p9", name: "小華" }, ...more });
  const known = () => { s.person.mockImplementation(async (id: string) => them({ id, name: id === "p9" ? "小華" : "小明" })); s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [] }); };
  const press = (name: string | RegExp, box: HTMLElement | null = null) => fireEvent.click((box ? within(box) : screen).getByRole("button", { name }));

  it("[FACE-UI-098] 拆開在兩個人的更動裡都說「從 小明 拆出 17 張」；復原先問，拆出來的人不見了就回到原本的人", async () => {
    known();
    s.history.mockResolvedValue({ items: [change(), { ...change(), id: "78", kind: "same", undoable: false }] });
    s.takeBack.mockResolvedValue({ restored: 17 });
    ui({ person: "p9" });
    fireEvent.click(await screen.findByRole("button", { name: "最近的更動" }));
    const list = await screen.findByTestId("person-history");
    expect(list.textContent).toContain("從 小明 拆出 17 張");
    expect(list.textContent).toContain("說過是同一個人");
    press("復原", list);
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toMatch(/小華/);
    expect(s.takeBack).not.toHaveBeenCalled();
    press("先不要", ask);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    press("復原", list);
    press("復原", await screen.findByRole("alertdialog"));
    await waitFor(() => expect(s.takeBack).toHaveBeenCalledWith("p9", "77"));
    await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/people/$personId", params: { personId: "p1" }, replace: true }));
  });

  it("[FACE-UI-098] 從原本那個人復原：問過之後留在這一頁；Ctrl+Z 也可以，拆完的說明還在時也可以", async () => {
    known();
    s.history.mockResolvedValue({ items: [change()] });
    s.takeBack.mockResolvedValue({ restored: 17 });
    ui({ person: "p1" });
    await screen.findByText(/上次：從 小明 拆出 17 張/);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    press("復原", await screen.findByRole("alertdialog"));
    await waitFor(() => expect(s.takeBack).toHaveBeenCalledWith("p1", "77"));
    expect(s.nav).not.toHaveBeenCalled();
    cleanup();
    s.takeBack.mockClear();
    s.hint.mockResolvedValue(two);
    s.part.mockResolvedValue({ person_id: "p9" });
    ui({ person: "p1" });
    press("拆成兩個人", await screen.findByTestId("split-suggestion"));
    press("拆開");
    await screen.findByTestId("split-done");
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    press("復原", await screen.findByRole("alertdialog"));
    await waitFor(() => expect(s.takeBack).toHaveBeenCalledWith("p9", "77"));
  });

  it("[FACE-UI-098] 沒有東西可以復原時說出來，並重新讀更動；人已經不在時不再一直問伺服器", async () => {
    known();
    s.history.mockResolvedValue({ items: [change({ removes_person: false })] });
    s.takeBack.mockRejectedValue(new ApiError(409, { detail: { code: "NOTHING_TO_UNDO" } }));
    ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "最近的更動" }));
    const n = s.history.mock.calls.length;
    press("復原", await screen.findByTestId("person-history"));
    expect((await screen.findByRole("alert")).textContent).toContain("已經復原過了");
    await waitFor(() => expect(s.history.mock.calls.length).toBeGreaterThan(n));
    cleanup();
    s.person.mockReset();
    s.person.mockRejectedValue(new ApiError(404, { code: "NOT_FOUND" }));
    s.find.mockRejectedValue(new ApiError(404, { code: "NOT_FOUND" }));
    ui({ person: "p9" });
    await screen.findByText(i18n.t("faces.find.gone"));
    const asked = () => [s.person, s.find, s.history, s.cands, s.hint].reduce((x, f) => x + f.mock.calls.length, 0);
    const before = asked();
    window.dispatchEvent(new Event("focus"));
    await new Promise((r) => setTimeout(r, 60));
    expect(asked()).toBe(before);
    expect(s.person).toHaveBeenCalledTimes(1);
  });

  it("[FACE-UI-099] 別的分頁改過：不拆，重新讀並說為什麼", async () => {
    known();
    s.hint.mockResolvedValue(two);
    s.part.mockRejectedValue(new ApiError(409, { detail: { code: "FACES_MOVED", moved: 3 } }));
    ui({ person: "p1" });
    press("拆成兩個人", await screen.findByTestId("split-suggestion"));
    const n = s.hint.mock.calls.length;
    s.hint.mockResolvedValue(null);
    press("拆開");
    expect((await screen.findByTestId("split-moved")).textContent).toMatch(/3 張/);
    await waitFor(() => expect(s.hint.mock.calls.length).toBeGreaterThan(n));
    await waitFor(() => expect(screen.queryByTestId("split-suggestion")).toBeNull());
    expect(screen.getByTestId("split-moved")).toBeTruthy(); // still said once there is nothing left to split
    expect(screen.queryByTestId("split-done")).toBeNull();
  });

  const faced = { groups: [
    { photos: 12, face_ids: ["f-b1", "f-b2"], cover: { ...at("b1"), face_id: "f-b1" }, faces: ["b1", "b2"].map((x) => ({ ...at(x), face_id: `f-${x}` })) },
    { photos: 7, face_ids: ["f-c1", "f-c2"], cover: { ...at("c1"), face_id: "f-c1" }, faces: ["c1", "c2"].map((x) => ({ ...at(x), face_id: `f-${x}` })) },
  ] };

  it("[FACE-UI-100] 數的是照片；點臉換到另一邊再拆；可以放大看整張照片；「交換」決定名字跟誰", async () => {
    known();
    s.hint.mockResolvedValue(faced);
    s.part.mockResolvedValue({ person_id: "p9" });
    ui({ person: "p1" });
    const card = await screen.findByTestId("split-suggestion");
    const sides = () => within(card).getAllByRole("figure").map((f) => f.querySelector("figcaption")!.textContent);
    expect(sides()).toEqual(["小明 · 12 張照片", "另一個人 · 7 張照片"]);
    press("多看幾張", card);
    fireEvent.click(within(card).getAllByRole("button", { name: /看整張照片/ })[1]);
    const large = await screen.findByRole("dialog");
    expect([...large.querySelectorAll("img")].some((x) => x.getAttribute("src")!.includes("/b2/"))).toBe(true);
    fireEvent.keyDown(large, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(within(card).getAllByRole("button", { name: "移到另一個人" })[1]); // b2
    expect(sides()).toEqual(["小明 · 11 張照片", "另一個人 · 8 張照片"]);
    press("交換", card);
    expect(sides()).toEqual(["小明 · 8 張照片", "另一個人 · 11 張照片"]);
    press("拆成兩個人", card);
    press("拆開", card);
    // changed by hand: these are the person's own word now
    await waitFor(() => expect(s.part).toHaveBeenCalledWith("p1", ["f-b1"], false));
    expect((await screen.findByTestId("split-done")).textContent).toContain("11 張");
  });

  it("[FACE-UI-101] 三個人：各有名字欄，一次拆完；名字已經有人用時說明並可合併", async () => {
    known();
    s.hint.mockResolvedValue({ groups: [...faced.groups, { photos: 5, face_ids: ["f-d1"], cover: { ...at("d1"), face_id: "f-d1" }, faces: [{ ...at("d1"), face_id: "f-d1" }] }] });
    s.part.mockResolvedValueOnce({ person_id: "p9" }).mockResolvedValueOnce({ person_id: "p10" });
    s.rename.mockResolvedValueOnce({}).mockRejectedValueOnce(new ApiError(409, { code: "PERSON_NAME_TAKEN", person_id: "p4" }));
    s.join.mockResolvedValue({ undo_token: "m", moved: 1 });
    ui({ person: "p1" });
    const card = await screen.findByTestId("split-suggestion");
    expect(card.textContent).toContain("這裡看起來有 3 個人");
    press("拆成 3 個人", card);
    fireEvent.change(within(card).getByLabelText(/第 2 個人的名字/), { target: { value: "小華" } });
    fireEvent.change(within(card).getByLabelText(/第 3 個人的名字/), { target: { value: "小美" } });
    press("拆開", card);
    const done = await screen.findByTestId("split-done");
    expect(s.part.mock.calls.map((x) => x[1])).toEqual([["f-c1", "f-c2"], ["f-d1"]]);
    expect(done.textContent).toMatch(/已拆成 3 個人.*7 張.*小華.*5 張/);
    expect(done.textContent).toContain("已經有一個「小美」");
    press("合併", done);
    await waitFor(() => expect(s.join).toHaveBeenCalledWith("p10", "p4"));
    await waitFor(() => expect(done.textContent).not.toContain("已經有一個"));
    expect([...done.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/people/p9", "/people/p4"]);
  });

  it("[FACE-UI-102] 「拆開這個人」隨時可以試；看不出兩個人時說明；「是同一個人」有回應，也能復原", async () => {
    known();
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    expect(screen.queryByTestId("split-suggestion")).toBeNull();
    press("拆開這個人");
    expect(await screen.findByText(/看不出.*兩個人/)).toBeTruthy();
    expect(s.hint).toHaveBeenLastCalledWith("p1", true);
    press("拆開這個人");
    expect(screen.queryByText(/看不出.*兩個人/)).toBeNull();
    cleanup();
    s.hint.mockResolvedValue(faced);
    s.one.mockResolvedValue({});
    ui({ person: "p1" });
    const card = await screen.findByTestId("split-suggestion");
    s.hint.mockResolvedValue(null);
    s.history.mockResolvedValue({ items: [change({ id: "90", kind: "same", removes_person: false })] });
    press("是同一個人", card);
    const note = await screen.findByTestId("split-same");
    expect(note.textContent).toContain("不會再問");
    s.takeBack.mockResolvedValue({ restored: 0 });
    press("復原", note);
    await waitFor(() => expect(s.takeBack).toHaveBeenCalledWith("p1", "90"));
    await waitFor(() => expect(screen.queryByTestId("split-same")).toBeNull());
  });

  it("[FACE-UI-103] 手機上只有一行，按了才打開；剛載入時焦點不會被帶到下面", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("max-width"), media: q, addEventListener() {}, removeEventListener() {} }));
    known();
    s.hint.mockResolvedValue(faced);
    ui({ person: "p1" });
    const line = await screen.findByRole("button", { name: /這裡看起來有兩個人/ });
    await screen.findByTestId("found-summary");
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "拆成兩個人" })).toBeNull();
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(line);
    expect(screen.getByRole("button", { name: "拆成兩個人" })).toBeTruthy();
  });

  it("[FACE-UI-104] 「另外 N 張比較像小華」打開的就是那些照片，每張可以說「其實是小明」並復原；自己歸過的另外說", async () => {
    s.person.mockImplementation(async (id: string) => them({ id, name: id === "p2" ? "小華" : "小明" }));
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [], left_out: [
      { person_id: "p2", name: "小華", photos: 2, asset_ids: ["x1", "x2"], face_ids: ["fx1", "fx2"] },
      { person_id: "p2", name: "小華", photos: 1, asset_ids: ["x3"], face_ids: ["fx3"], filed: true },
    ] });
    s.review.mockResolvedValue({ id: "r1" });
    s.undo.mockResolvedValue({});
    ui({ person: "p1" });
    const line = await screen.findByTestId("find-left-out");
    expect(line.textContent).toContain("你歸給了小華，但比較像小明");
    fireEvent.click(within(line).getByRole("button", { name: "2 張比較像小華" }));
    const panel = await screen.findByTestId("left-out-photos");
    expect([...panel.querySelectorAll("[data-asset]")].map((x) => x.getAttribute("data-asset"))).toEqual(["x1", "x2"]);
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9), hit("x1", 0.6)], maybe: [], left_out: [] });
    fireEvent.click(within(panel).getAllByRole("button", { name: /其實是小明/ })[0]);
    await waitFor(() => expect(s.review).toHaveBeenCalledWith("p1", { yes: ["fx1"], no: [] }));
    await waitFor(() => expect(within(panel).getAllByRole("button", { name: /其實是小明/ })).toHaveLength(1));
    expect(screen.getByTestId("left-out-photos")).toBe(panel); // what was opened stays, whatever is found since
    press("復原", panel);
    await waitFor(() => expect(s.undo).toHaveBeenCalledWith("p1", "r1"));
    await waitFor(() => expect(within(panel).getAllByRole("button", { name: /其實是小明/ })).toHaveLength(2));
  });

  it("[FACE-UI-105] 按鈕說的張數就是會加入的；存完說為什麼有些沒加；沒有預覽時說「最多」", async () => {
    s.person.mockResolvedValue(them({ name: "小明" }));
    s.find.mockResolvedValue({ sure: ["b1", "b2", "d1", "d2", "d3", "d4"].map((x) => hit(x, 0.9)), maybe: [] });
    const why = [{ reason: "confirmed_elsewhere", person_id: "p4", name: "小華", count: 2 }, { reason: "rejected", person_id: null, name: null, count: 1 }, { reason: "strange", person_id: null, name: null, count: 1 }];
    s.would.mockResolvedValue({ assigned: 1, skipped: 3, skipped_why: why.slice(0, 2) });
    s.save.mockResolvedValue({ person_id: "p1", assigned: 1, skipped: 4, skipped_why: why, undo_token: "u" });
    ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "把另外 1 張確定的也存給小明" }));
    const note = await screen.findByTestId("find-saved");
    expect(note.textContent).toContain("存了 1 張給小明");
    expect(note.textContent).toContain("2 張你確認過是小華");
    expect(note.textContent).toContain("1 張你說過不是小明");
    expect(note.textContent).toContain("1 張不能加入");
    cleanup();
    // nothing new: said so, and there is nothing to take back
    s.save.mockResolvedValue({ person_id: "p1", assigned: 0, skipped: 4, skipped_why: why.slice(0, 1), undo_token: "u" });
    ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "把另外 1 張確定的也存給小明" }));
    const none = await screen.findByTestId("find-saved");
    expect(none.textContent).toContain("沒有加入新的照片");
    expect(within(none).queryByRole("button", { name: "復原" })).toBeNull();
    cleanup();
    s.would.mockRejectedValue(new ApiError(404, null));
    ui({ person: "p1" });
    expect(await screen.findByRole("button", { name: "把最多 4 張確定的也存給小明" })).toBeTruthy();
  });

  it("[FACE-UI-107] 選了這個人的照片複製到資料夾：帶著這個人", async () => {
    known();
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    press("選取照片");
    press(/全選確定的/);
    expect((await screen.findByTestId("timeline-batch")).dataset.person).toBe("p1 小明");
  });
});

describe("an undo that says what it is, and where it went (review round 166)", () => {
  const change = (more: Record<string, unknown> = {}) => ({ id: "51", at: "2026-12-23T00:00:00Z", kind: "merged", yes: 0, no: 0, assigned: 17, undoable: true, undone: false, ...more });
  const page = () => {
    s.person.mockResolvedValue({ id: "p1", name: "小明", asset_count: 1, cover: null, faces: [{ id: "f-b1", asset_id: "b1", ch: null, bbox: [0, 0, 1, 1] }] });
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [] });
    s.takeBack.mockResolvedValue({ restored: 17 });
  };

  it("[FACE-UI-111] 回歸：復原上次的更動後，說復原了什麼（P1：手機上一點就撤銷整次合併，沒有任何訊息）", async () => {
    page();
    s.history.mockResolvedValue({ items: [change()] });
    ui({ person: "p1" });
    const note = await screen.findByTestId("answer-note");
    await waitFor(() => expect(note.textContent).toContain("上次：合併了 17 張"));
    s.history.mockResolvedValue({ items: [change({ undoable: false, undone: true })] });
    fireEvent.click(within(note).getByRole("button", { name: "復原" }));
    await waitFor(() => expect(s.takeBack).toHaveBeenCalledWith("p1", "51"));
    await waitFor(() => expect(screen.getByTestId("answer-note").textContent).toBe("已復原：合併了 17 張"));
  });

  it("[FACE-UI-112] 拆出來的人已合併到別人：紀錄說要先到哪裡復原合併，可以過去", async () => {
    page();
    s.history.mockResolvedValue({ items: [change({ kind: "split", assigned: 15, undoable: false, from: { id: "p1", name: "小明" }, into: { id: "p9", name: null }, joined: { id: "p4", name: "小華" } })] });
    ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "最近的更動" }));
    const row = (await screen.findByTestId("person-history")).querySelector("li")!;
    expect(row.textContent).toContain("要復原，先到小華復原合併");
    expect(within(row).getByRole("link", { name: "小華" }).getAttribute("href")).toBe("/people/p4");
  });
});

describe("saving to someone already here: why some are left out, before it is pressed", () => {
  const two = async (why: unknown[], assigned: number, theirs: string[]) => {
    s.query.mockResolvedValue({ handle: "fq_1", faces: [{ index: 0, bbox: [0.1, 0.1, 0.2, 0.2], score: 0.9, crop: "data:," }] });
    s.people.mockResolvedValue({ people: [{ id: "p1", name: "小明", asset_count: 2, cover: null }] });
    s.person.mockResolvedValue({ id: "p1", name: "小明", asset_count: 2, cover: null, faces: theirs.map((id) => ({ id })) });
    s.find.mockResolvedValue({ sure: [hit("a", 0.9), hit("b", 0.8), hit("c", 0.7)], maybe: [] });
    s.would.mockImplementation(async (b: { person_id?: string }) => (b.person_id ? { assigned, skipped: 1, skipped_why: why } : { assigned: 3, skipped: 0, skipped_why: [] }));
    ui();
    fireEvent.change(screen.getByTestId("find-file"), { target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] } });
    fireEvent.change(await screen.findByLabelText("這個人是誰？"), { target: { value: "小明" } });
  };
  const elsewhere = [{ reason: "confirmed_elsewhere", person_id: "p2", name: "小華", count: 1 }];

  it("[FACE-UI-113] 按之前就說哪些不會加入、為什麼", async () => {
    await two(elsewhere, 2, []);
    await screen.findByRole("button", { name: "存給小明（新增 2 張）" });
    expect((await screen.findByTestId("save-why")).textContent).toBe("1 張你確認過是小華。");
    expect(s.save).not.toHaveBeenCalled();
  });

  it("[FACE-UI-113] 回歸：一部分已經是他的、其餘是別人的，全部不能存時兩種都說（原本說全是別人的）", async () => {
    await two(elsewhere, 2, ["f-a", "f-b"]);
    const button = await screen.findByRole("button", { name: "存給小明（新增 0 張）" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText(/都已經是別人的/)).toBeNull();
    expect((await screen.findByTestId("save-why")).textContent).toBe("2 張已經存在小明裡。1 張你確認過是小華。");
  });
});

describe("one at a time, to the end (review round 166)", () => {
  it("[FACE-UI-115] 看完後，回答「是」多找到的可以接著看；只剩一張時不說「其餘 1 張都不是」", async () => {
    s.person.mockResolvedValue({ id: "p1", name: "小明", asset_count: 1, cover: null, faces: [{ id: "f-b1" }] });
    s.review.mockResolvedValue({ id: "9", confirmed: 1, rejected: 0 });
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [hit("m1", 0.5)] });
    ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "一張一張確認" }));
    const box = await screen.findByRole("dialog");
    expect(within(box).queryByRole("button", { name: /^其餘/ })).toBeNull(); // 「不是」 says the same
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9), hit("m1", 0.9)], maybe: [hit("m2", 0.5), hit("m3", 0.45)] });
    fireEvent.keyDown(box, { key: "y" });
    expect(await within(box).findByText("都看完了。")).toBeTruthy();
    fireEvent.click(await within(box).findByRole("button", { name: "接著看新找到的 2 張" }, { timeout: 4000 }));
    expect(within(box).getByTestId("one-progress").textContent).toMatch(/2.*3/);
    expect(document.activeElement).toBe(box); // the keys go on working
    fireEvent.keyDown(box, { key: "s" });
    fireEvent.keyDown(box, { key: "s" });
    expect(within(box).getByText("都看完了。")).toBeTruthy();
    expect(within(box).queryByRole("button", { name: /接著看/ })).toBeNull(); // passed over is seen
  });

  it("[FACE-UI-118] 回歸：用滑鼠答完最後一張後，焦點還在對話框裡，Esc 關得掉", async () => {
    s.person.mockResolvedValue({ id: "p1", name: "小明", asset_count: 1, cover: null, faces: [{ id: "f-b1" }] });
    s.review.mockResolvedValue({ id: "9", confirmed: 0, rejected: 1 });
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [hit("m1", 0.5)] });
    ui({ person: "p1" });
    fireEvent.click(await screen.findByRole("button", { name: "一張一張確認" }));
    const box = await screen.findByRole("dialog");
    const no = within(box).getByRole("button", { name: /^不是/ });
    no.focus(); // as a mouse press does
    fireEvent.click(no);
    expect(await within(box).findByText("都看完了。")).toBeTruthy();
    expect(box.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("[FACE-UI-117] 回歸：這個人的資料還沒載完就說「不是」，仍先問是不是最後一張（原本直接拿掉）；載不到就照存", async () => {
    let come: (p: unknown) => void = () => {};
    s.person.mockReturnValue(new Promise((ok) => (come = ok)));
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [] });
    s.review.mockResolvedValue({ id: "9", confirmed: 0, rejected: 1 });
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    fireEvent.keyDown(document.querySelector('[data-asset="b1"]')!, { key: "n" });
    await act(async () => {});
    expect(s.review).not.toHaveBeenCalled();
    await act(async () => come({ id: "p1", name: "小明", asset_count: 1, cover: null, faces: [{ id: "f-b1" }] }));
    expect((await screen.findByRole("alertdialog")).textContent).toContain("最後一張");
    expect(s.review).not.toHaveBeenCalled();
    cleanup();
    s.person.mockRejectedValue(new ApiError(500, null));
    ui({ person: "p1" });
    await screen.findByTestId("found-summary");
    fireEvent.keyDown(document.querySelector('[data-asset="b1"]')!, { key: "n" });
    // after the page's own tries at reading them have run out
    await waitFor(() => expect(s.review).toHaveBeenCalledWith("p1", { yes: [], no: ["f-b1"] }), { timeout: 12_000 });
  }, 15_000);

  it("[FACE-UI-116] 「多看幾張」旁邊寫還有幾張，看完就不寫", async () => {
    const at = (id: string) => ({ asset_id: id, ch: null, bbox: [0.1, 0.1, 0.3, 0.3] });
    s.person.mockResolvedValue({ id: "p1", name: "小明", asset_count: 5, cover: null, faces: ["b1", "b2", "c1", "c2", "c3"].map((x) => ({ id: `f-${x}`, ...at(x) })) });
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [] });
    s.hint.mockResolvedValue({ groups: [{ face_ids: ["f-b1", "f-b2"], cover: at("b1"), faces: [at("b1")] }, { face_ids: ["f-c1", "f-c2", "f-c3"], cover: at("c1"), faces: [at("c1")] }] });
    ui({ person: "p1" });
    const card = await screen.findByTestId("split-suggestion");
    expect(within(card).getByTestId("split-left").textContent).toBe("還有 3 張");
    fireEvent.click(within(card).getByRole("button", { name: "多看幾張" }));
    expect(within(card).queryByTestId("split-left")).toBeNull();
  });
});
