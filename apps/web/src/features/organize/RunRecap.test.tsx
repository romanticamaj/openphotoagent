// Round 155-4: a fast run sat at 「0／20」 for most of a second and cut to the summary: its progress arrived in one
// tick, so the board never moved. A run that finishes ahead of the board is played out, briefly, as a record.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanAction } from "../../lib/api";
import i18n from "../../lib/i18n";
import { RECAP_MS } from "./flight";
import { PlanPage } from "./PlanPage";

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

const motion = (reduce: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce") === reduce, media: q, addEventListener() {}, removeEventListener() {} }));
const FIVE = ["風景", "藝術", "藝術", "藝術", "風景"];
function actions(status: string): PlanAction[] {
  return FIVE.map((dir, i) => ({
    id: String(i), asset_id: `a${i}`, action: "copy", src_alias: "photos", src_rel: `in/${i}.jpg`,
    dst_alias: "sorted", dst_rel: `${dir}/${i}.jpg`, status, conflict: "none",
  }));
}
const plan = (status: string, rows: string, extra: Record<string, unknown> = {}) => ({
  id: "p", job_id: "j", status, summary: { copy: 5, folders: 2, total: 5 }, outcome: null, actions: actions(rows), ...extra,
});
const applied = () => plan("applied", "done", { outcome: { done: 5, renamed: 0, same_skipped: 0, skipped: 0, failed: 0 } });
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PlanPage planId="p" /></QueryClientProvider>);
const cardTexts = () => within(screen.getByRole("list", { name: "目的資料夾" })).getAllByRole("listitem").map((li) => li.textContent);

describe("a run that finished before the board showed it", () => {
  it("[MOTION-051] 回歸：看板停在 0／5 時執行已完成 → 立刻寫「整理完成」與「已完成 5／5 個檔案」，看板在 900 ms 內補播到滿，然後才換成摘要（UX 稽核 155 第 4 輪）", async () => {
    motion(false);
    api.plan.mockResolvedValue(plan("applying", "planned"));
    show();
    await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已完成 0／5 個檔案"));
    api.plan.mockResolvedValue(applied());
    const title = await screen.findByTestId("done-title", undefined, { timeout: 2000 });
    const started = performance.now();
    // finished, and said so at once: never a lower number as if work were still going on
    expect(screen.getByTestId("apply-count").textContent).toBe("已完成 5／5 個檔案");
    expect(screen.queryByText("套用中…")).toBeNull();
    expect(screen.getByTestId("run-board")).toBeTruthy();
    expect(screen.queryByTestId("plan-actions")).toBeNull();
    expect(document.activeElement).toBe(title);
    // the cards catch up to the whole run, thumbnails travelling
    await waitFor(() => expect(document.querySelectorAll(".org-fly").length).toBeGreaterThan(0));
    await waitFor(() => expect(cardTexts()).toEqual(["sorted/藝術3 張", "sorted/風景2 張"]));
    // then the summary, within the bound
    await waitFor(() => expect(screen.getByTestId("plan-actions")).toBeTruthy(), { timeout: 2000 });
    expect(performance.now() - started).toBeLessThan(RECAP_MS + 400);
    expect(screen.queryByTestId("run-board")).toBeNull();
    expect(screen.queryByTestId("apply-count")).toBeNull();
    expect(screen.getByTestId("done-title")).toBe(title); // the same heading: focus was not thrown away
  });

  it("[MOTION-052] 減少動態、或打開時就已完成的計畫：直接是摘要，不補播", async () => {
    motion(true);
    api.plan.mockResolvedValue(plan("applying", "planned"));
    const view = show();
    await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已完成 0／5 個檔案"));
    api.plan.mockResolvedValue(applied());
    await screen.findByTestId("done-title", undefined, { timeout: 2000 });
    expect(screen.getByTestId("plan-actions")).toBeTruthy();
    expect(screen.queryByTestId("run-board")).toBeNull();
    view.unmount();
    motion(false);
    show();
    await screen.findByTestId("done-title");
    expect(screen.getByTestId("plan-actions")).toBeTruthy();
    expect(screen.queryByTestId("run-board")).toBeNull();
  });

  it("[MOTION-053] 復原也一樣：看板還有檔案時已復原完 → 立刻寫「已復原 5／5 個檔案」，資料夾在 900 ms 內清空，再換成復原結果", async () => {
    motion(false);
    const undo = (restored: number, state: string) => ({ undo_progress: { state, restored, total: 5, conflicts: 0, can_retry: false, blocker: null } });
    api.plan.mockResolvedValue(plan("undoing", "done", undo(0, "running")));
    show();
    await waitFor(() => expect(screen.getByTestId("undo-count").textContent).toBe("已復原 0／5 個檔案"));
    expect(cardTexts()).toEqual(["sorted/藝術3 張", "sorted/風景2 張"]);
    api.plan.mockResolvedValue(plan("undone", "undone", undo(5, "done")));
    await screen.findByTestId("undone-title", undefined, { timeout: 2000 });
    expect(screen.getByTestId("undo-count").textContent).toBe("已復原 5／5 個檔案");
    expect(screen.queryByText("復原中…")).toBeNull();
    expect(screen.getByTestId("run-board")).toBeTruthy();
    await waitFor(() => expect(cardTexts()).toEqual(["sorted/藝術0 張", "sorted/風景0 張"]));
    await waitFor(() => expect(screen.queryByTestId("run-board")).toBeNull(), { timeout: 2000 });
  });

  it("[ORG-UI-093] 回歸：補播時標題區不跳動：「整理中」那一行與「整理完成」的標題同高（org-run-head），上方狀態列的位置保留到補播結束（UX 稽核 156：標題往上跳約 64 px）", async () => {
    motion(false);
    api.plan.mockResolvedValue(plan("applying", "planned"));
    show();
    await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已完成 0／5 個檔案"));
    const busy = document.querySelector<HTMLElement>(".org-busy")!;
    expect(busy.className).toContain("org-run-head");
    const block = busy.parentElement!;
    expect(screen.getByTestId("plan-status")).toBeTruthy();
    api.plan.mockResolvedValue(applied());
    const title = await screen.findByTestId("done-title", undefined, { timeout: 2000 });
    // the recap: the same block shape as the run it follows
    expect(title.className).toContain("org-run-head");
    expect(title.parentElement!.className).toBe(block.className);
    const hold = screen.getByTestId("plan-status-hold");
    expect(hold.getAttribute("aria-hidden")).toBe("true");
    // Changed in UX round 156-8 (the reviewer measured a ~50 px hole here): this asserted an empty row. The row the
    // status had now holds the finished status, so there is neither a hole nor a jump (ORG-UI-096).
    expect(hold.textContent).toBe("已完成");
    expect(screen.queryByTestId("plan-status")).toBeNull(); // the heading says it (audit 152)
    await waitFor(() => expect(screen.getByTestId("plan-actions")).toBeTruthy(), { timeout: 2000 });
    // Changed in UX round 156-7 (the reviewer measured the heading jumping from y=217 to y=163 here): these two lines
    // asserted that the kept row and the heading's box went away when the recap ended, which only moved the jump to
    // that moment. They stay for as long as this page is open (ORG-UI-094).
    expect(screen.getByTestId("plan-status-hold")).toBeTruthy();
    expect(screen.getByTestId("done-title").className).toContain("org-run-head");
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(`${process.cwd()}/src/features/organize/organize.css`, "utf-8").replace(/\s+/g, " ");
    expect(css).toContain(".org-run-head { box-sizing:border-box; min-height:2.75rem; margin:0; }");
    expect(css).toContain(".org-status-hold { min-height:1.25rem; }");
  });

  it("[ORG-UI-094] 看板換成摘要時「整理完成」的標題不動：上方狀態列的位置與標題的高度在這一頁上一直保留；直接打開已完成的計畫時沒有那一列空白（UX 稽核 156-7：標題從 y=217 跳到 y=163）", async () => {
    motion(false);
    api.plan.mockResolvedValue(plan("applying", "planned"));
    const view = show();
    await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已完成 0／5 個檔案"));
    api.plan.mockResolvedValue(applied());
    const title = await screen.findByTestId("done-title", undefined, { timeout: 2000 });
    const before = [...title.closest(".org-plan")!.children].indexOf(title.parentElement!);
    await waitFor(() => expect(screen.getByTestId("plan-actions")).toBeTruthy(), { timeout: 2000 });
    // the same elements above the heading, the heading in the same box: nothing above it changed height
    const hold = screen.getByTestId("plan-status-hold");
    expect(hold.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect([...title.closest(".org-plan")!.children].indexOf(title.parentElement!)).toBe(before);
    expect(title.className).toContain("org-run-head");
    view.unmount();
    // opened on a finished plan: there was no status line to keep the place of
    show();
    await screen.findByTestId("done-title");
    expect(screen.queryByTestId("plan-status-hold")).toBeNull();
    expect(screen.getByTestId("done-title").className).not.toContain("org-run-head");
  });

  it("[ORG-UI-096] 整理完成後，狀態那一列不是空的一塊：同一列改寫「已完成」（復原後「已復原」），樣式與原本的狀態相同；標題已說過，所以不重複唸給螢幕閱讀器（UX 稽核 156-8：標題下方約 50 px 的空洞）", async () => {
    motion(false);
    api.plan.mockResolvedValue(plan("applying", "planned"));
    show();
    const status = await screen.findByTestId("plan-status");
    expect(status.textContent).toBe("整理中");
    const look = status.className;
    api.plan.mockResolvedValue(applied());
    await screen.findByTestId("done-title", undefined, { timeout: 2000 });
    const hold = screen.getByTestId("plan-status-hold");
    expect(hold.textContent).toBe("已完成");
    expect(hold.className).toBe(`${look} org-status-hold`);
    expect(hold.getAttribute("aria-hidden")).toBe("true");
    cleanup();
    const undo = (restored: number, state: string) => ({ undo_progress: { state, restored, total: 5, conflicts: 0, can_retry: false, blocker: null } });
    api.plan.mockResolvedValue(plan("undoing", "done", undo(0, "running")));
    show();
    await screen.findByTestId("undo-count");
    api.plan.mockResolvedValue(plan("undone", "undone", undo(5, "done")));
    await screen.findByTestId("undone-title", undefined, { timeout: 2000 });
    expect(screen.getByTestId("plan-status-hold").textContent).toBe("已復原");
  });

  it("[MOTION-061] 補播時資料夾卡片的張數從第一格起就是最後的數字（不在「整理完成 5／5」底下寫 0 張），只有縮圖還在飛；復原的補播也是（UX 稽核 156-7：690 ms 寫完成、卡片到 1.2 s 還是 0 張）", async () => {
    motion(false);
    api.plan.mockResolvedValue(plan("applying", "planned"));
    const view = show();
    await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已完成 0／5 個檔案"));
    expect(cardTexts()).toEqual(["sorted/藝術0 張", "sorted/風景0 張"]);
    api.plan.mockResolvedValue(applied());
    await screen.findByTestId("done-title", undefined, { timeout: 2000 });
    // the very frame that says it is finished
    expect(screen.getByTestId("run-board")).toBeTruthy();
    expect(cardTexts()).toEqual(["sorted/藝術3 張", "sorted/風景2 張"]);
    // …while the record of it is still playing: not every thumbnail has landed
    expect(document.querySelectorAll(".org-run-thumbs img").length).toBeLessThan(5);
    await waitFor(() => expect(document.querySelectorAll(".org-run-thumbs img").length).toBe(5), { timeout: 2000 });
    view.unmount();

    const undo = (restored: number, state: string) => ({ undo_progress: { state, restored, total: 5, conflicts: 0, can_retry: false, blocker: null } });
    api.plan.mockResolvedValue(plan("undoing", "done", undo(0, "running")));
    show();
    await waitFor(() => expect(screen.getByTestId("undo-count").textContent).toBe("已復原 0／5 個檔案"));
    api.plan.mockResolvedValue(plan("undone", "undone", undo(5, "done")));
    await screen.findByTestId("undone-title", undefined, { timeout: 2000 });
    expect(screen.getByTestId("run-board")).toBeTruthy();
    expect(cardTexts()).toEqual(["sorted/藝術0 張", "sorted/風景0 張"]);
  });

  it("[MOTION-060] 補播結束後看板淡出、摘要淡入（200 ms 內交疊），不是硬切；淡出的看板只是影像（aria-hidden、不接操作），減少動態時沒有", async () => {
    motion(false);
    api.plan.mockResolvedValue(plan("applying", "planned"));
    show();
    await waitFor(() => expect(screen.getByTestId("apply-count").textContent).toBe("已完成 0／5 個檔案"));
    api.plan.mockResolvedValue(applied());
    await screen.findByTestId("done-title", undefined, { timeout: 2000 });
    await waitFor(() => expect(screen.getByTestId("plan-actions")).toBeTruthy(), { timeout: 2000 });
    const swap = document.querySelector<HTMLElement>(".org-swap")!;
    const ghost = swap.querySelector<HTMLElement>(":scope > [data-exiting]")!;
    expect(ghost).toBeTruthy();
    expect(ghost.getAttribute("aria-hidden")).toBe("true");
    expect(ghost.hasAttribute("inert")).toBe(true);
    expect(ghost.querySelector(".org-run-cards")).toBeTruthy();
    expect(swap.contains(screen.getByTestId("plan-actions"))).toBe(true);
    await waitFor(() => expect(document.querySelector(".org-swap > [data-exiting]")).toBeNull(), { timeout: 1000 });
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(`${process.cwd()}/src/features/organize/organize.css`, "utf-8").replace(/\s+/g, " ");
    const at = css.indexOf("@media (prefers-reduced-motion:no-preference) { /* run board */");
    const motionCss = css.slice(at, css.indexOf("} /* run board end */", at));
    expect(motionCss).toContain(".org-swap > [data-exiting] { animation:org-swap-out var(--motion-base) var(--ease-in) both; }");
    expect(motionCss).toContain(".org-swap:has(> [data-exiting]) > :not([data-exiting]) { animation:org-swap-in var(--motion-base) var(--ease-out) both; }");
    expect(css.slice(0, at)).toContain(".org-swap { display:grid; } .org-swap > * { grid-area:1 / 1; min-width:0; }");
  });
});
