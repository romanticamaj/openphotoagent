// The trust moment (UX audit 152): applying shows a count, completion says what happened in plain words,
// undo asks first and reports what it removed or put back.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { PlanPage } from "./PlanPage";

const api = vi.hoisted(() => ({ plan: vi.fn(), approve: vi.fn(), discardPlan: vi.fn(), undo: vi.fn(), retryUndo: vi.fn(), cancelJob: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
}));

beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("zh-TW");
});

type Row = { action?: string; status?: string; conflict?: string; dst?: string };
function plan(status: string, rows: Row[], overrides: Record<string, unknown> = {}) {
  const actions = rows.map((r, i) => ({
    id: String(i), asset_id: "x" + i, action: r.action ?? "copy", src_alias: "photos", src_rel: `trip/${i}.jpg`,
    dst_alias: "sorted", dst_rel: r.dst ?? `藝術/2023/${i}.jpg`, status: r.status ?? "done", conflict: r.conflict ?? "none",
  }));
  const count = (s: string, c?: string) => actions.filter((a) => a.status === s && (!c || a.conflict === c)).length;
  return {
    id: "p", job_id: "j", status, summary: { copy: rows.length, folders: 1, total: rows.length },
    outcome: status === "draft" ? null : {
      done: count("done"), renamed: count("done", "exists_diff"), same_skipped: count("skipped", "exists_same"),
      skipped: count("skipped") - count("skipped", "exists_same"), failed: count("failed"),
    },
    actions,
    ...overrides,
  };
}
function show(data: unknown) {
  api.plan.mockResolvedValue(data);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><PlanPage planId="p" /></QueryClientProvider>);
}

it("[ORG-UI-060] 套用中：進度條是「已完成／總數」個檔案，不是只有轉圈", async () => {
  show(plan("applying", [{}, {}, { status: "planned" }, { status: "planned" }, { status: "planned" }]));
  const bar = await screen.findByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("2");
  expect(bar.getAttribute("aria-valuemax")).toBe("5");
  expect(screen.getByTestId("apply-count").textContent).toBe("已完成 2／5 個檔案");
  expect(screen.getAllByRole("progressbar")).toHaveLength(1);
});

it("[ORG-UI-061] 完成（複製）：寫出複製了幾張到哪裡、原檔沒有變動，以及各目的資料夾的張數", async () => {
  show(plan("applied", [{}, {}, { dst: "藝術/2024/c.jpg" }, { dst: "風景/2024/d.jpg" }]));
  const box = await screen.findByTestId("outcome");
  expect(box.textContent).toContain("已複製 4 張到 sorted");
  expect(box.textContent).toContain("原檔沒有變動");
  const folders = within(screen.getByTestId("done-folders")).getAllByRole("listitem").map((li) => li.textContent);
  expect(folders).toEqual(["sorted/藝術3 張", "sorted/風景1 張"]);
  expect(box.textContent).not.toMatch(/重名|略過|失敗/); // zero counts stay out
  expect(screen.getByTestId("done-title").textContent).toBe("整理完成");
});

it("[ORG-UI-062] 完成（移動／有例外）：寫出移動到哪裡，不說原檔沒有變動；重名、略過、失敗只在不是 0 時出現", async () => {
  show(plan("applied", [
    { action: "move" }, { action: "move", conflict: "exists_diff" }, { action: "move", conflict: "exists_diff" },
    { action: "move", status: "skipped", conflict: "exists_same" }, { action: "move", status: "failed" },
  ]));
  const box = await screen.findByTestId("outcome");
  expect(box.textContent).toContain("已移動 3 張到 sorted/藝術");
  expect(box.textContent).toContain(".opagent-trash/");
  expect(box.textContent).not.toContain("原檔沒有變動");
  expect(box.textContent).toContain("2 個重名已加後綴、1 個相同已略過、1 個失敗");
});

it("[ORG-UI-063] 部分完成：只算真的寫入的張數，並說還有幾個沒處理", async () => {
  show(plan("partially_applied", [{}, { status: "planned" }, { status: "planned" }]));
  const box = await screen.findByTestId("outcome");
  expect(box.textContent).toContain("已複製 1 張到 sorted/藝術");
  expect(box.textContent).toContain("還有 2 個檔案沒有處理");
});

it("[ORG-UI-064] 復原先問：說清楚會移除幾個複製出的檔案、原檔不受影響；取消不送出，焦點回到「復原」", async () => {
  show(plan("applied", [{}, {}]));
  const undo = await screen.findByRole("button", { name: "復原" });
  fireEvent.click(undo);
  const dialog = screen.getByRole("dialog", { name: "復原這次整理？" });
  expect(dialog.textContent).toContain("將移除這次複製出的 2 個檔案，原檔不受影響");
  expect(api.undo).not.toHaveBeenCalled();
  const cancel = within(dialog).getByRole("button", { name: "取消" });
  await waitFor(() => expect(document.activeElement).toBe(cancel)); // the safe choice has the focus
  fireEvent.keyDown(cancel, { key: "Tab" }); // focus stays inside the dialog
  expect(dialog.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).not.toBe(cancel);
  fireEvent.click(cancel);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(undo);
  fireEvent.click(undo);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(undo);
  expect(api.undo).not.toHaveBeenCalled();
});

it("[ORG-UI-065] 復原確認（移動）：說會把幾個檔案放回原位；按「確定復原」才送出一次", async () => {
  api.undo.mockResolvedValue({});
  show(plan("applied", [{ action: "move" }, { action: "move" }, { action: "move", status: "skipped", conflict: "exists_same" }]));
  fireEvent.click(await screen.findByRole("button", { name: "復原" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("將把 2 個檔案放回原位");
  expect(dialog.textContent).not.toContain("原檔不受影響"); // a move did touch the originals
  fireEvent.click(within(dialog).getByRole("button", { name: "確定復原" }));
  await waitFor(() => expect(api.undo).toHaveBeenCalledExactlyOnceWith("p"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("[ORG-UI-066] 復原後：寫出移除了幾個複製出的檔案、原檔沒有變動，並可再整理一次；狀態不重複寫兩次", async () => {
  show(plan("undone", [{ status: "undone" }, { status: "undone" }], {
    undo_progress: { state: "complete", restored: 2, total: 2, conflicts: 0, can_retry: false, blocker: null },
  }));
  const box = await screen.findByTestId("undo-summary");
  expect(box.textContent).toContain("已移除 2 個複製出的檔案，原檔沒有變動");
  expect(screen.getByRole("link", { name: "再整理一次" }).getAttribute("href")).toBe("/organize");
  expect(screen.getByTestId("undone-title").textContent).toBe("已復原");
  expect(screen.queryByTestId("plan-status")).toBeNull(); // 「已復原 / 已復原」
});

it("[ORG-UI-067] 復原中：有「已復原／總數」的進度；移動的計畫復原後說放回了幾個", async () => {
  const view = show(plan("undoing", [{ action: "move", status: "undone" }, { action: "move" }], {
    undo_progress: { state: "running", restored: 1, total: 2, conflicts: 0, can_retry: false, blocker: null },
  }));
  const bar = await screen.findByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("1");
  expect(bar.getAttribute("aria-valuemax")).toBe("2");
  expect(screen.getByTestId("undo-count").textContent).toBe("已復原 1／2 個檔案");
  view.unmount();
  show(plan("undone", [{ action: "move", status: "undone" }, { action: "move", status: "undone" }]));
  expect((await screen.findByTestId("undo-summary")).textContent).toContain("已把 2 個檔案放回原位");
});

it("[ORG-UI-068] 完成動畫只在這一頁親眼看到完成時播放一次，並且只在沒有要求減少動態時", async () => {
  show(plan("applied", [{}]));
  expect((await screen.findByTestId("outcome")).dataset.celebrate).toBe("false"); // opened later: no replay
  const css = readFileSync("src/features/organize/organize.css", "utf8");
  const motion = css.slice(css.indexOf("@media (prefers-reduced-motion:no-preference)"), css.indexOf("@media (prefers-reduced-motion:reduce)"));
  expect(motion).toMatch(/\[data-celebrate=true\][^{]*\{[^}]*animation:/);
  expect(css.replace(motion, "")).not.toMatch(/\[data-celebrate=true\][^{]*\{[^}]*animation:/);
});

it("[ORG-UI-068] 從套用中變成完成：標記為剛完成", async () => {
  api.plan.mockResolvedValueOnce(plan("applying", [{ status: "planned" }]));
  show(plan("applied", [{}]));
  expect((await screen.findByTestId("outcome", {}, { timeout: 3000 })).dataset.celebrate).toBe("true");
});

const cleanup = (status: string, rows: Array<{ status?: string; error?: string; keep: string }>) => {
  const p = plan(status, rows.map((r) => ({ action: "trash", status: r.status })), { summary: { copy: 0, folders: 0, total: rows.length, trash: rows.length, kind: "cleanup" } });
  return { ...p, actions: p.actions.map((a, i) => ({ ...a, error: rows[i].error ?? null, payload: { keep: { alias: "photos", rel: rows[i].keep, hash: "h" } } })) };
};

it("[TRASH-027] 清理計畫核准前列出會保留的檔案，每個一次", async () => {
  show(cleanup("draft", [{ status: "planned", keep: "a/1.jpg" }, { status: "planned", keep: "a/1.jpg" }, { status: "planned", keep: "a/2.jpg" }]));
  const box = await screen.findByTestId("plan-kept");
  expect(box.querySelector("summary")?.textContent).toBe("會保留 2 個檔案");
  expect(within(box).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["photos/a/1.jpg", "photos/a/2.jpg"]);
});

it("[TRASH-027] 因為要保留的那張不在而沒有移走時，說出原因，不只是「1 個失敗」", async () => {
  show(cleanup("partially_applied", [{ status: "done", keep: "a/1.jpg" }, { status: "failed", error: "KEPT_COPY_MISSING", keep: "a/2.jpg" }]));
  const box = await screen.findByTestId("outcome");
  expect(box.textContent).toContain("1 個沒有移走，因為要保留的那一張已經不在原位");
  expect(box.textContent).not.toContain("1 個失敗");
});

it("[TRASH-029] 沒有移走的原因分開說：同一個檔案、磁碟沒接上，都不說成「不在原位」", async () => {
  show(cleanup("partially_applied", [{ status: "done", keep: "a/1.jpg" }, { status: "failed", error: "KEPT_COPY_SAME_FILE", keep: "a/2.jpg" }, { status: "failed", error: "FS_ROOT_UNAVAILABLE", keep: "a/3.jpg" }]));
  const box = await screen.findByTestId("outcome");
  expect(box.textContent).toContain("1 個沒有移走，因為它和要保留的是同一個檔案");
  expect(box.textContent).toContain("1 個失敗");
  expect(box.textContent).not.toContain("不在原位");
});

it("[TRASH-032] 因為先前清理時特地留下而沒有移走時，說的是這個原因", async () => {
  show(cleanup("failed", [{ status: "failed", error: "KEPT_FOR_ANOTHER", keep: "z.jpg" }]));
  const box = await screen.findByTestId("outcome");
  expect(box.textContent).toContain("1 個沒有移走，因為它是先前清理時為另一張留下的");
  expect(box.textContent).not.toContain("1 個失敗");
});
