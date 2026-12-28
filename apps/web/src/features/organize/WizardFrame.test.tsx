// The wizard after the third audit (UX 155): the page keeps its title while a plan is being built, and the empty
// right column shows what the chosen method will produce.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { formatDuration } from "../../lib/format";
import i18n from "../../lib/i18n";
import { OrganizeWizard } from "./OrganizeWizard";

const s = vi.hoisted(() => ({
  roots: vi.fn(), create: vi.fn(), nav: vi.fn(), preflight: vi.fn(), preview: vi.fn(), sample: vi.fn(), job: vi.fn(), preset: vi.fn(), skip: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>, useNavigate: () => s.nav,
}));
vi.mock("../../components/LibraryFolders", () => ({
  LibraryFolders: ({ onAct }: { onAct: (x: unknown) => void }) =>
    <button onClick={() => onAct({ id: "s1", root_alias: "photos", sub_path: "trip" })}>trip</button>,
}));
vi.mock("../../components/FolderPicker", () => ({ FolderPicker: () => null }));
vi.mock("../../lib/events", () => ({ useServerEvents: () => undefined }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: { roots: s.roots, createJob: s.create, preflightFull: s.preflight, createPreview: s.preview, preview: s.sample, job: s.job, preset: s.preset, skipRest: s.skip },
}));

beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.clearAllMocks();
  s.roots.mockResolvedValue([{ alias: "photos", mode: "ro" }, { alias: "sorted", mode: "rw" }]);
  s.create.mockResolvedValue({ id: "j" });
  s.preflight.mockResolvedValue({ ready: true, blockers: [] });
  s.preset.mockResolvedValue({ categories: [{ key: "pets", name: "寵物" }, { key: "landscape", name: "風景" }, { key: "food", name: "美食" }, { key: "art", name: "藝術" }] });
  s.job.mockResolvedValue({ id: "j", status: "awaiting_approval", plan_id: "p" });
});

async function pickFolder() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><OrganizeWizard /></QueryClientProvider>);
  await waitFor(() => expect(client.getQueryData(["roots"])).toBeTruthy());
  fireEvent.click(screen.getByText("trip"));
  return view;
}
const names = (box: HTMLElement) => [...box.querySelectorAll("bdi")].map((x) => x.textContent);

it("[ORG-UI-087] 依日期按「預覽」後、計畫還在建立時，頁面仍有 h1「整理照片」，步驟列在標題下方，不往上跳", async () => {
  s.job.mockResolvedValue({ id: "j", status: "running", params: { preset: "by-date" } });
  const view = await pickFolder();
  fireEvent.click(screen.getByRole("radio", { name: /依日期/ }));
  fireEvent.click(screen.getByRole("button", { name: "預覽" }));
  await screen.findByTestId("source-status"); // the running view
  const frame = view.container.querySelector(".page-shell") as HTMLElement;
  const title = within(frame).getByRole("heading", { level: 1 });
  expect(title.textContent).toBe("整理照片");
  const steps = within(frame).getByRole("list", { name: "整理步驟" });
  expect(title.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(frame.querySelectorAll("h1")).toHaveLength(1);
  // let the polling end
  s.job.mockResolvedValue({ id: "j", status: "awaiting_approval", plan_id: "p" });
  await waitFor(() => expect(s.nav).toHaveBeenCalled(), { timeout: 3000 });
});

it("[ORG-UI-088] 第 2 步右欄示範整理後的資料夾：標明是範例，依方式與輸出位置更新；不發任何請求", async () => {
  await pickFolder();
  // no method yet: one line says what will appear here
  expect(screen.queryByTestId("outcome-sketch")).toBeNull();
  expect(screen.getByTestId("outcome-sketch-hint").textContent).toContain("選一種整理方式");

  fireEvent.click(screen.getByRole("radio", { name: /依日期/ }));
  let sketch = screen.getByTestId("outcome-sketch");
  expect(screen.queryByTestId("outcome-sketch-hint")).toBeNull();
  expect(within(sketch).getByText("範例")).toBeTruthy();
  expect(names(sketch).slice(0, 3)).toEqual(["sorted", "2024", "2024-06"]);
  expect(sketch.textContent).not.toContain("寵物");

  fireEvent.change(screen.getByRole("textbox", { name: /子資料夾/ }), { target: { value: "trips" } });
  expect(names(screen.getByTestId("outcome-sketch"))[0]).toBe("sorted/trips");

  fireEvent.click(screen.getByRole("radio", { name: /依內容/ }));
  await waitFor(() => expect(screen.getByTestId("outcome-sketch").textContent).toContain("寵物"));
  sketch = screen.getByTestId("outcome-sketch");
  expect(names(sketch).slice(0, 3)).toEqual(["sorted/trips", "寵物", "2024"]);
  expect(names(sketch)).toContain("風景");
  expect(names(sketch)).not.toContain("2024-06");
  // an illustration only: nothing was created or previewed for it
  expect(s.create).not.toHaveBeenCalled();
  expect(s.preview).not.toHaveBeenCalled();
});

it("[ORG-UI-088] 自訂類別用自己取的類別名稱示範；還沒有可用的輸出位置時，以「輸出資料夾」代表", async () => {
  s.roots.mockResolvedValue([{ alias: "photos", mode: "ro" }]);
  await pickFolder();
  fireEvent.click(screen.getByRole("radio", { name: /自訂類別/ }));
  fireEvent.click(screen.getByRole("button", { name: /新增類別/ }));
  fireEvent.change(within(screen.getByTestId("category-card")).getAllByRole("textbox")[0], { target: { value: "畢業典禮" } });
  const sketch = screen.getByTestId("outcome-sketch");
  expect(names(sketch)[0]).toBe("輸出資料夾");
  expect(names(sketch)).toContain("畢業典禮");
});

const stepTexts = () => [...screen.getByRole("list", { name: "整理步驟" }).querySelectorAll("li")].map((li) => `${li.textContent}${li.getAttribute("aria-current") ? "*" : ""}`);
const INTRO = "整理會把照片「複製」到輸出資料夾，依類別或日期分好。原來的檔案不會動，整理完也能一鍵復原。";

it("[ORG-UI-089] 回歸：第 1 步、第 2 步與建立計畫中，標題下方都是同一句說明，步驟列的位置不變（UX 稽核 155 第 4 輪：第 2 步少了說明，步驟列上移 26 px）", async () => {
  s.job.mockResolvedValue({ id: "j", status: "running", params: { preset: "by-date" } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><OrganizeWizard /></QueryClientProvider>);
  await waitFor(() => expect(client.getQueryData(["roots"])).toBeTruthy());
  const head = () => {
    const header = view.container.querySelector("header.page-header") as HTMLElement;
    expect(header).toBeTruthy();
    expect(header.querySelector("h1")!.textContent).toBe("整理照片");
    expect(header.querySelector(".page-lede")!.textContent).toBe(INTRO);
    // the header comes first in the frame, the steps right after it
    expect(header.parentElement!.firstElementChild).toBe(header);
    expect(header.compareDocumentPosition(screen.getByRole("list", { name: "整理步驟" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    return [...header.children].map((el) => el.tagName === "H1" || el.classList.contains("org-toolbar") ? "title-row" : el.className);
  };
  const first = head();
  fireEvent.click(screen.getByText("trip"));
  expect(head()).toEqual(first);
  fireEvent.click(screen.getByRole("radio", { name: /依日期/ }));
  fireEvent.click(screen.getByRole("button", { name: "預覽" }));
  await screen.findByTestId("source-status");
  expect(head()).toEqual(first);
  // the title row is one height with or without 「更換來源」 beside the title
  const css = (await import("node:fs")).readFileSync(`${process.cwd()}/src/features/organize/organize.css`, "utf-8").replace(/\s+/g, " ");
  expect(css).toMatch(/\.org-workspace \.page-header > :is\(\.page-title, \.org-toolbar\) \{[^}]*min-height: 2\.5rem;/);
  expect(css).toMatch(/\.org-workspace \.page-lede \{[^}]*max-width: 45rem;/);
  s.job.mockResolvedValue({ id: "j", status: "awaiting_approval", plan_id: "p" });
  await waitFor(() => expect(s.nav).toHaveBeenCalled(), { timeout: 3000 });
});

it("[ORG-UI-090] 步驟列是所選方式真正會走的步驟：依日期沒有「輸出與預覽」這一步（預覽就是建立計畫）；依內容與還沒選時是三步", async () => {
  s.job.mockResolvedValue({ id: "j", status: "running", params: { preset: "by-date" } });
  await pickFolder();
  expect(stepTexts()).toEqual(["1選照片", "2整理方式*", "3輸出與預覽"]);
  fireEvent.click(screen.getByRole("radio", { name: /依內容/ }));
  expect(stepTexts()).toEqual(["1選照片", "2整理方式*", "3輸出與預覽"]);
  fireEvent.click(screen.getByRole("radio", { name: /依日期/ }));
  // Changed in UX round 156-7 (the reviewer rejected it): these two lines asserted that 依日期 drops to two steps,
  // so a step shown on the first screen vanished on the second. The list is the same three on every path
  // (ORG-UI-095); for 依日期 the third is the plan its 預覽 builds, and is current while it is built.
  expect(stepTexts()).toEqual(["1選照片", "2整理方式*", "3輸出與預覽"]);
  fireEvent.click(screen.getByRole("button", { name: "預覽" }));
  await screen.findByTestId("source-status");
  expect(stepTexts()).toEqual(["1選照片", "2整理方式", "3輸出與預覽*"]);
  s.job.mockResolvedValue({ id: "j", status: "awaiting_approval", plan_id: "p" });
  await waitFor(() => expect(s.nav).toHaveBeenCalled(), { timeout: 3000 });
});

it("[ORG-UI-095] 步驟列從第一個畫面到建立計畫都是同樣三步、同樣的編號，不因選了哪種方式而少一步（UX 稽核 156-7：依日期在第 2 步時第 3 步消失）", async () => {
  s.job.mockResolvedValue({ id: "j", status: "running", params: { preset: "by-date" } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><OrganizeWizard /></QueryClientProvider>);
  const names = () => stepTexts().map((x) => x.replace("*", ""));
  const all = ["1選照片", "2整理方式", "3輸出與預覽"];
  expect(stepTexts()).toEqual(["1選照片*", "2整理方式", "3輸出與預覽"]);
  await waitFor(() => expect(client.getQueryData(["roots"])).toBeTruthy());
  fireEvent.click(screen.getByText("trip"));
  expect(names()).toEqual(all);
  for (const method of [/依日期/, /依內容/, /依日期/]) {
    fireEvent.click(screen.getByRole("radio", { name: method }));
    expect(names()).toEqual(all);
    expect(stepTexts()[1]).toBe("2整理方式*");
  }
  fireEvent.click(screen.getByRole("button", { name: "預覽" }));
  await screen.findByTestId("source-status");
  expect(stepTexts()).toEqual(["1選照片", "2整理方式", "3輸出與預覽*"]);
  s.job.mockResolvedValue({ id: "j", status: "awaiting_approval", plan_id: "p" });
  await waitFor(() => expect(s.nav).toHaveBeenCalled(), { timeout: 3000 });
});

it("[ORG-UI-100] 回歸：計畫建立中寫得出進度：讀取時的數量與時間、分析時的張數與剩餘時間；還不知道總數時不寫 0%", async () => {
  const op = (extra: object) => ({ id: "o", type: "scan", status: "running", progress: null, eta: null, active_ms: 65_000, server_now_ms: Date.now(), updated_at_ms: Date.now(), waiting_reason: null, ...extra });
  s.job.mockResolvedValue({ id: "j", status: "running", params: { preset: "by-content-12" }, operation: op({}) });
  await pickFolder();
  fireEvent.click(screen.getByRole("radio", { name: /依內容/ }));
  const make = screen.getByRole("button", { name: "建立整理計畫" });
  await waitFor(() => expect(make.hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(make);
  const work = await screen.findByTestId("job-progress");
  const bar = within(work).getByRole("progressbar");
  expect(bar.hasAttribute("aria-valuenow")).toBe(false); // nothing is known yet: a moving bar, not 0 %
  expect(work.textContent).toContain(`已經過 ${formatDuration(65_000, "zh-TW")}`); // 「1 分」 or 「1 分鐘」: the engine's words
  expect(within(work).queryByTestId("job-count")).toBeNull();

  // a large folder is being read: how many so far, though not of how many
  s.job.mockResolvedValue({ id: "j", status: "running", params: { preset: "by-content-12" }, operation: op({ progress: { done: 4200, total: null } }) });
  await waitFor(() => expect(screen.getByTestId("job-count").textContent).toBe("已讀取 4,200 個檔案"), { timeout: 3000 });
  expect(within(work).getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(false);

  s.job.mockResolvedValue({ id: "j", status: "running", params: { preset: "by-content-12" }, operation: op({ type: "job.label", progress: { done: 30, total: 120, fraction: 0.25 }, eta: { state: "rough", p50_s: 180 } }) });
  await waitFor(() => expect(screen.getByTestId("job-count").textContent).toBe("30／120 張"), { timeout: 3000 });
  expect(within(work).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("25");
  expect(work.querySelector('[data-eta="rough"]')!.textContent).toMatch(/3 分/);
  s.job.mockResolvedValue({ id: "j", status: "awaiting_approval", plan_id: "p" });
  await waitFor(() => expect(s.nav).toHaveBeenCalled(), { timeout: 3000 });
});

it("[ORG-UI-101] 回歸：建立計畫時不顯示原始代碼「unknown」、也沒有空白的「已經過」；全部分析完就說正在建立計畫", async () => {
  const now = Date.now();
  s.job.mockResolvedValue({ id: "j", status: "running", params: { preset: "by-content-12" }, operation: {
    id: "o", type: "job.label", status: "running", progress: { done: 20, total: 20, fraction: 1 }, eta: { state: "unknown" }, active_ms: 0, server_now_ms: now, updated_at_ms: now, waiting_reason: null } });
  await pickFolder();
  fireEvent.click(screen.getByRole("radio", { name: /依內容/ }));
  const make = screen.getByRole("button", { name: "建立整理計畫" });
  await waitFor(() => expect(make.hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(make);
  const work = await screen.findByTestId("job-progress");
  expect(work.textContent).not.toMatch(/unknown|已經過\s*$/);
  expect(screen.getByText("正在建立計畫…")).toBeTruthy();
  expect(screen.queryByText("分析中…")).toBeNull();
  s.job.mockResolvedValue({ id: "j", status: "awaiting_approval", plan_id: "p" });
  await waitFor(() => expect(s.nav).toHaveBeenCalled(), { timeout: 3000 });
});

it("[ORG-UI-122] 回歸：整理頁的「略過，全部放到其他」先問過才做，和待確認頁一樣（原本按了就執行）", async () => {
  s.job.mockResolvedValue({ id: "j", status: "awaiting_approval", plan_id: "p", reviews_pending: 7, params: { preset: "by-content-12" } });
  await pickFolder();
  fireEvent.click(screen.getByRole("radio", { name: /依日期/ }));
  fireEvent.click(screen.getByRole("button", { name: "預覽" }));
  const ask = within(await screen.findByTestId("review-banner")).getByRole("button", { name: "略過，全部放到「其他」" });
  fireEvent.click(ask);
  const box = screen.getByRole("dialog", { name: "略過剩下的照片？" });
  expect(box.textContent).toContain("剩下 7 張會放到「其他」");
  expect(s.skip).not.toHaveBeenCalled();
  fireEvent.click(within(box).getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(s.skip).not.toHaveBeenCalled();
  fireEvent.click(ask);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "略過，全部放到「其他」" }));
  await waitFor(() => expect(s.skip).toHaveBeenCalledWith("j"));
  await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p" } }));
});

it("[ORG-UI-123] 回歸：勾了移動原檔，頁首不再說「原來的檔案不會動」；唯讀來源只會複製，照舊", async () => {
  await pickFolder(); // photos is read-only
  fireEvent.click(screen.getByRole("radio", { name: /依日期/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /移動/ }));
  expect(document.querySelector(".page-shell")!.textContent).toContain("原來的檔案不會動");
  cleanup();
  s.roots.mockResolvedValue([{ alias: "photos", mode: "rw" }, { alias: "sorted", mode: "rw" }]);
  await pickFolder();
  expect(document.querySelector(".page-shell")!.textContent).toContain("原來的檔案不會動");
  fireEvent.click(screen.getByRole("radio", { name: /依日期/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /移動/ }));
  expect(document.querySelector(".page-shell")!.textContent).not.toContain("原來的檔案不會動");
  expect(document.querySelector(".page-shell")!.textContent).toContain("原來的檔案會移走");
});
