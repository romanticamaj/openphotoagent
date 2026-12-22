// A person's page, whichever way it is opened (FACE-UI-070). These are the behaviours the old page on the wall had,
// asserted on the one page there is now; what 「送出」 and 「全部都是」 did is done by answers saved as they are given.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { ApiError } from "../../lib/api";

const s = vi.hoisted(() => ({ nav: vi.fn(), query: vi.fn(), find: vi.fn(), name: vi.fn(), asset: vi.fn(), person: vi.fn(), settings: vi.fn(), review: vi.fn(), undo: vi.fn(), save: vi.fn(), unsave: vi.fn(), rename: vi.fn(), history: vi.fn(), takeBack: vi.fn(), join: vi.fn(), cands: vi.fn(), people: vi.fn(), hint: vi.fn(), part: vi.fn(), one: vi.fn(), desktop: false }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, v: string, ch?: string | null) => `/m/${id}/${v}/${ch ?? ""}`,
  api: { faceQueryImage: s.query, findFaces: s.find, nameFace: s.name, asset: s.asset, person: s.person, faceSettings: s.settings, reviewPerson: s.review, undoReview: s.undo, saveFound: s.save, undoSaveFound: s.unsave, namePerson: s.rename, personHistory: s.history, undoPersonChange: s.takeBack, mergePeople: s.join, personCandidates: s.cands, peopleNamed: s.people, splitSuggestion: s.hint, splitPerson: s.part, dismissSplit: s.one },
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

  it("[FACE-UI-095] 「可能」的最後說有多少張比較像別人，並連到那個人；沒有名字的說另一個人", async () => {
    s.person.mockResolvedValue(them());
    s.find.mockResolvedValue({ sure: [hit("b1", 0.9)], maybe: [hit("c1", 0.5)], left_out: [{ person_id: "p2", name: "小華", photos: 1616 }, { person_id: "p3", name: null, photos: 20 }] });
    ui({ person: "p1" });
    const line = await screen.findByTestId("find-left-out");
    expect(line.textContent).toBe("另外 1,616 張比較像 小華、20 張比較像 另一個人，沒有列出");
    expect(line.getAttribute("role")).toBeNull(); // not a warning
    expect([...line.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/people/p2", "/people/p3"]);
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
    expect(s.part).toHaveBeenCalledWith("p1", ["f-c1", "f-c2", "f-c3"]); // the first group stays, and keeps the name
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
    expect((await screen.findByTestId("split-done")).textContent).toContain("名字沒有存成");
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
});
