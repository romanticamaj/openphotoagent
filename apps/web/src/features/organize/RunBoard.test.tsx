// 整理時的動畫 on the page (ADR-0081 補充): folder cards fill as the run's own count advances, a few thumbnails travel
// to them, and the board says the truth when the run is paused. Undo is the same board emptying.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanAction } from "../../lib/api";
import i18n from "../../lib/i18n";
import type { After } from "../../lib/motion";
import { boardOf } from "./flight";
import { PlanPage } from "./PlanPage";
import { FLIGHT_MS, RunBoard } from "./RunBoard";

const api = vi.hoisted(() => ({ plan: vi.fn(), approve: vi.fn(), discardPlan: vi.fn(), undo: vi.fn(), retryUndo: vi.fn(), cancelJob: vi.fn(), operations: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
}));

beforeEach(async () => {
  vi.resetAllMocks();
  api.operations.mockResolvedValue([]);
  await i18n.changeLanguage("zh-TW");
});
afterEach(() => vi.unstubAllGlobals());

const moving = () => vi.stubGlobal("matchMedia", (q: string) => ({ matches: !q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));

function actions(dirs: string[], status = "planned"): PlanAction[] {
  return dirs.map((dir, i) => ({
    id: String(i), asset_id: `a${i}`, action: "copy", src_alias: "photos", src_rel: `in/${i}.jpg`,
    dst_alias: "sorted", dst_rel: `${dir}/${i}.jpg`, status, conflict: "none",
  }));
}
function manual() {
  const waiting: Array<{ ms: number; fn: () => void; cancelled: boolean }> = [];
  const after: After = (ms, fn) => {
    const entry = { ms, fn, cancelled: false };
    waiting.push(entry);
    return () => { entry.cancelled = true; };
  };
  return { after, waiting, fire: () => act(() => waiting.splice(0).forEach((w) => !w.cancelled && w.fn())) };
}
const FIVE = ["風景", "藝術", "藝術", "藝術", "風景"];
const cardTexts = () => within(screen.getByRole("list", { name: "目的資料夾" })).getAllByRole("listitem").map((li) => li.textContent);
const flying = (root: ParentNode = document) => [...root.querySelectorAll<HTMLElement>(".org-fly")];

describe("the run board", () => {
  it("[MOTION-020] 每個目的資料夾一張卡片，數字照真正的進度；完成的資料夾打勾，沒完成的不打", () => {
    const board = boardOf(actions(FIVE));
    const view = render(<RunBoard board={board} at={0} held={false} />);
    expect(cardTexts()).toEqual(["sorted/藝術0 張", "sorted/風景0 張"]);
    view.rerender(<RunBoard board={board} at={4} held={false} />);
    expect(cardTexts()).toEqual(["sorted/藝術3 張", "sorted/風景1 張"]);
    const cards = screen.getAllByRole("listitem");
    expect(cards.map((c) => c.dataset.done)).toEqual(["true", undefined]);
    // the thumbnails in a card are photos that have arrived, never ones still waiting
    expect([...cards[1].querySelectorAll("img")].map((i) => i.getAttribute("src"))).toHaveLength(1);
    expect(cards[1].querySelector("img")!.getAttribute("src")).toContain("a0");
    // the board is no second progress bar, and it does not announce every file
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(view.container.querySelector("[aria-live], [role=status], [role=alert]")).toBeNull();
  });

  it("[MOTION-021] 進度前進時最多 6 張縮圖在飛，裝飾用、不接滑鼠；飛完後移除，不等 animationend", async () => {
    moving();
    const clock = manual();
    const board = boardOf(actions(Array.from({ length: 40 }, (_, i) => `d${i % 3}`)));
    const view = render(<RunBoard board={board} at={0} held={false} after={clock.after} />);
    expect(flying()).toHaveLength(0); // a board opened as it stands replays nothing
    view.rerender(<RunBoard board={board} at={30} held={false} after={clock.after} />);
    expect(flying()).toHaveLength(6);
    for (const el of flying()) {
      expect(el.closest("[aria-hidden=true]")).not.toBeNull();
      expect(el.dataset.way).toBe("in");
      expect(el.closest("li")).not.toBeNull(); // it lands in its own card
    }
    expect(clock.waiting.map((w) => w.ms)).toEqual([FLIGHT_MS]);
    clock.fire();
    expect(flying()).toHaveLength(0);
    await waitFor(() => expect(cardTexts().join("")).toContain("10 張"));
  });

  it("[MOTION-022] 暫停或等待時：數字不動也不亂跑，沒有東西在飛，原因一直看得到", async () => {
    moving();
    const clock = manual();
    const board = boardOf(actions(FIVE));
    const view = render(<RunBoard board={board} at={1} held={false} after={clock.after} />);
    view.rerender(<RunBoard board={board} at={3} held reason="已暫停、來源離線，重新接上後會自動繼續" after={clock.after} />);
    expect(flying()).toHaveLength(0);
    // the numbers roll to the truth (200 ms) and stop there
    await waitFor(() => expect(cardTexts()).toEqual(["sorted/藝術2 張", "sorted/風景1 張"]));
    const box = screen.getByTestId("run-board");
    expect(box.dataset.held).toBe("true");
    expect(within(box).getByText("已暫停、來源離線，重新接上後會自動繼續")).toBeTruthy();
    // it goes on: the next real step flies again
    view.rerender(<RunBoard board={board} at={4} held={false} after={clock.after} />);
    expect(flying()).toHaveLength(1);
    expect(screen.getByTestId("run-board").dataset.held).toBeUndefined();
  });

  it("[MOTION-023] 減少動態（或無法判斷）時沒有任何縮圖在飛，數字與打勾照樣正確", () => {
    const clock = manual();
    const board = boardOf(actions(FIVE));
    const view = render(<RunBoard board={board} at={0} held={false} after={clock.after} />);
    view.rerender(<RunBoard board={board} at={5} held={false} after={clock.after} />);
    expect(flying()).toHaveLength(0);
    expect(clock.waiting).toEqual([]);
    expect(cardTexts()).toEqual(["sorted/藝術3 張", "sorted/風景2 張"]);
    expect(screen.getAllByRole("listitem").map((c) => c.dataset.done)).toEqual(["true", "true"]);
  });

  it("[MOTION-024] 10,000 個檔案、30 個資料夾：整個看板不到 120 個元素，飛行中也是", () => {
    moving();
    const board = boardOf(actions(Array.from({ length: 10_000 }, (_, i) => `d${String(i % 30).padStart(2, "0")}`)));
    const view = render(<RunBoard board={board} at={0} held={false} />);
    view.rerender(<RunBoard board={board} at={9000} held={false} />);
    expect(flying().length).toBeLessThanOrEqual(6);
    expect(screen.getAllByRole("listitem")).toHaveLength(9);
    expect(screen.getAllByRole("listitem")[8].textContent).toContain("還有 22 個資料夾");
    expect(view.container.querySelectorAll("*").length).toBeLessThan(120);
  });

  it("[MOTION-025] 復原：卡片的數字往下，縮圖離開資料夾（方向相反）", async () => {
    moving();
    const clock = manual();
    const board = boardOf(actions(FIVE, "done"));
    const view = render(<RunBoard board={board} at={5} held={false} after={clock.after} />);
    view.rerender(<RunBoard board={board} at={3} held={false} after={clock.after} />);
    expect(flying().map((el) => el.dataset.way)).toEqual(["out", "out"]);
    clock.fire();
    await waitFor(() => expect(cardTexts()).toEqual(["sorted/藝術2 張", "sorted/風景1 張"]));
    expect(screen.getAllByRole("listitem").map((c) => c.dataset.done)).toEqual([undefined, undefined]);
  });
});

describe("the run board on the plan page", () => {
  function show(data: unknown) {
    api.plan.mockResolvedValue(data);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(<QueryClientProvider client={client}><PlanPage planId="p" /></QueryClientProvider>);
  }
  const plan = (status: string, list: PlanAction[], extra: Record<string, unknown> = {}) => ({
    id: "p", job_id: "j", status, summary: { copy: list.length, folders: 2, total: list.length }, outcome: null, actions: list, ...extra,
  });
  const op = (extra: Record<string, unknown>) => ({ id: "o", type: "output.apply", status: "running", subject: { plan_id: "p" }, progress: { done: 3, total: 5 }, ...extra });

  it("[MOTION-026] 套用中：看板的數字來自這次執行自己的進度（側邊卡片同一個），仍只有一條進度條", async () => {
    api.operations.mockResolvedValue([op({})]);
    show(plan("applying", actions(FIVE)));
    await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已完成 3／5 個檔案"));
    expect(cardTexts()).toEqual(["sorted/藝術2 張", "sorted/風景1 張"]);
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    expect(screen.getByTestId("run-board").dataset.held).toBeUndefined();
  });

  it("[MOTION-027] 執行暫停並在等待時：看板停住，寫出「已暫停」與等待的原因", async () => {
    api.operations.mockResolvedValue([op({ status: "paused", waiting_reason: "SOURCE_OFFLINE" })]);
    show(plan("applying", actions(FIVE)));
    await waitFor(() => expect(screen.getByTestId("run-board").dataset.held).toBe("true"));
    expect(screen.getByTestId("run-board").textContent).toContain("已暫停、來源離線，重新接上後會自動繼續");
    expect(cardTexts()).toEqual(["sorted/藝術2 張", "sorted/風景1 張"]);
  });

  it("[MOTION-028] 復原中：看板從寫出的檔案往回數，用伺服器自己的已復原數", async () => {
    show(plan("undoing", actions(FIVE, "done"), { undo_progress: { state: "running", restored: 2, total: 5, conflicts: 0, can_retry: false, blocker: null } }));
    await waitFor(() => expect(screen.getByTestId("undo-count").textContent).toBe("已復原 2／5 個檔案"));
    expect(cardTexts()).toEqual(["sorted/藝術2 張", "sorted/風景1 張"]);
  });
});

describe("the run board's styles", () => {
  const css = readFileSync(`${process.cwd()}/src/features/organize/organize.css`, "utf-8").replace(/\s+/g, " ");
  const at = css.indexOf("@media (prefers-reduced-motion:no-preference) { /* run board */");
  it("[MOTION-029] 飛行與卡片的動態只在沒有要求減少動態時；只動 transform 與 opacity；飛行中的縮圖不接滑鼠，平常看不見", () => {
    expect(at).toBeGreaterThan(0);
    const before = css.slice(0, at);
    const motion = css.slice(at, css.indexOf("} /* run board end */", at));
    expect(before).toMatch(/\.org-fly \{[^}]*position:absolute;[^}]*opacity:0;[^}]*pointer-events:none;/);
    expect(before).not.toMatch(/org-fly-in|org-land/);
    expect(motion).toMatch(/\.org-fly \{ animation:org-fly-in var\(--motion-fly\) var\(--ease-move\) both;/);
    expect(motion).toContain('.org-fly[data-way="out"] { animation-direction:reverse; }');
    const frames = motion.match(/@keyframes [^{]+\{(?:[^{}]*\{[^{}]*\})+ ?\}/g) ?? [];
    expect(frames.length).toBeGreaterThanOrEqual(2);
    for (const frame of frames) {
      const props = [...frame.matchAll(/([a-z-]+):/g)].map((m) => m[1]);
      expect(props.filter((p) => !["opacity", "transform"].includes(p))).toEqual([]);
    }
    for (const rule of motion.match(/transition:[^;]+;/g) ?? []) expect(rule).toMatch(/^transition:(transform|opacity)[^,;]*(,(transform|opacity)[^,;]*)*;$/);
  });
});

describe("the waiting pile, empty", () => {
  it("[ORG-UI-097] 回歸：重播已完成的執行時，來源那一疊不寫還剩幾張；「已完成 20／20」旁邊不會有一個「14」（README 截圖時發現）", () => {
    const board = boardOf(actions(FIVE));
    const view = render(<RunBoard board={board} at={2} truth={5} held={false} />);
    const pile = view.container.querySelector<HTMLElement>(".org-run-pile")!;
    expect(pile.querySelectorAll("img").length).toBeGreaterThan(0); // the thumbnails still leave from it
    expect(pile.textContent).toBe(""); // no number that contradicts the finished count
  });

  it("[ORG-UI-092] 回歸：等待的那一疊空了就不畫，不留一個孤零零的「0」；位置仍保留，卡片不跳動（UX 稽核 156）", () => {
    const board = boardOf(actions(FIVE));
    const view = render(<RunBoard board={board} at={3} held={false} />);
    const pile = () => view.container.querySelector<HTMLElement>(".org-run-pile")!;
    expect(pile().dataset.empty).toBeUndefined();
    expect(pile().textContent).toBe("2");
    view.rerender(<RunBoard board={board} at={5} held={false} />);
    expect(pile().dataset.empty).toBe("true");
    expect(pile().textContent).toBe(""); // no lone 0
    const css = readFileSync(`${process.cwd()}/src/features/organize/organize.css`, "utf-8").replace(/\s+/g, " ");
    expect(css).toContain(".org-run-pile[data-empty] { visibility:hidden; }");
  });
});

describe("the undo question leaves", () => {
  it("[MOTION-039] 「先不要」後對話框淡出的 120 ms 內還在但不接操作（inert、標記離場），焦點立刻回到「復原」；之後卸載，沒有送出復原", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: !q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));
    api.plan.mockResolvedValue({ id: "p", job_id: "j", status: "applied", summary: { copy: 2, folders: 1, total: 2 }, outcome: { done: 2, renamed: 0, same_skipped: 0, skipped: 0, failed: 0 }, actions: actions(["a", "a"], "done") });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><PlanPage planId="p" /></QueryClientProvider>);
    const undo = await screen.findByRole("button", { name: "復原" });
    undo.click();
    const dialog = await screen.findByRole("dialog", { name: "復原這次整理？" });
    within(dialog).getAllByRole("button")[0].click();
    await waitFor(() => expect(dialog.dataset.exiting).toBe("true"));
    expect(dialog.isConnected).toBe(true);
    expect(dialog.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(undo);
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(api.undo).not.toHaveBeenCalled();
  });
});

it("[ORG-UI-121] 回歸：執行中略過的檔案不算進資料夾，也不說「已完成」；太多時不畫資料夾，不猜是哪一個", async () => {
  const { ApplyBoard } = await import("./RunBoard");
  const { ApplyProgress } = await import("./PlanOutcome");
  const plan = { id: "p1", actions: actions(FIVE) } as never;
  const run = (progress: Record<string, unknown>) => api.operations.mockResolvedValue([{ id: "o1", type: "output.apply", status: "running", subject: { plan_id: "p1" }, progress: { total: 5, unit: "files", ...progress } }]);
  run({ done: 4, left: [1, 2], left_n: 2 });
  const draw = () => render(<QueryClientProvider client={new QueryClient()}><ApplyProgress plan={plan} /><ApplyBoard plan={plan} /></QueryClientProvider>);
  const view = draw();
  await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已處理 4／5 個檔案，其中 2 個沒有寫入"));
  expect(cardTexts().sort()).toEqual(["sorted/藝術1 張", "sorted/風景1 張"]);
  view.unmount();
  run({ done: 4, left_n: 2 }); // more than the report can name
  draw();
  await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toContain("2 個沒有寫入"));
  expect(screen.queryByTestId("run-board")).toBeNull();
});
