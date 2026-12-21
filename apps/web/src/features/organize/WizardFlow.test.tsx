// The wizard after the second audit (UX 153): truthful buttons, one status line, focus that follows the step.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { OrganizeWizard } from "./OrganizeWizard";

const s = vi.hoisted(() => ({
  roots: vi.fn(), create: vi.fn(), nav: vi.fn(), reapply: vi.fn(), preflight: vi.fn(), preview: vi.fn(), sample: vi.fn(), rerender: vi.fn(),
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
  mediaUrl: (id: string) => "/" + id,
  api: {
    roots: s.roots, createJob: s.create, reapply: s.reapply, preflightFull: s.preflight, createPreview: s.preview, preview: s.sample, rerender: s.rerender,
    job: async () => ({ id: "j", status: "awaiting_approval", plan_id: "p" }),
    preset: async () => ({ categories: [{ key: "pets", name: "寵物" }] }),
  },
}));

const sorted = { alias: "sorted", mode: "rw" };
const readOnly = { alias: "photos", mode: "ro" };
const item = { asset_id: "a", category_key: "pets", rel: "cat.jpg", dst_rel: "寵物/2024/cat.jpg", decision: "needs_review", confidence: 0.65 };
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.clearAllMocks();
  s.roots.mockResolvedValue([readOnly, sorted]);
  s.create.mockResolvedValue({ id: "j" });
  s.preflight.mockResolvedValue({ ready: true, blockers: [] });
  s.preview.mockResolvedValue({ id: "preview" });
  s.sample.mockResolvedValue({ status: "ready", items: [item], estimate: { distribution: { pets: 3 }, time: { p50_s: 2 } } });
  s.rerender.mockResolvedValue({ items: [{ ...item, decision: "accepted" }] });
});

async function open(method: RegExp) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><OrganizeWizard /></QueryClientProvider>);
  await waitFor(() => expect(client.getQueryData(["roots"])).toBeTruthy());
  fireEvent.click(screen.getByText("trip"));
  fireEvent.click(screen.getByRole("radio", { name: method }));
  return client;
}
async function previewWith(sample: unknown) {
  s.sample.mockResolvedValue(sample);
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
}

const preview = () => screen.getByRole("button", { name: "預覽" });
const ready = { status: "ready", items: [item], estimate: { distribution: { pets: 3 }, time: { p50_s: 2 } } };
const css = () => readFileSync("src/features/organize/organize.css", "utf8");

it("[ORG-UI-078] 選好資料夾後焦點到下一步的標題，不留在 <body>；標題不畫外框", async () => {
  await open(/依日期/);
  const title = screen.getByRole("heading", { level: 1, name: "整理照片" });
  expect(title.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(title);
  expect(css()).toMatch(/\.org-workspace \[tabindex="-1"\]:focus\s*\{[^}]*outline:\s*none/);
});

it("[ORG-UI-079] 依日期的「預覽」會建立計畫草稿並開啟計畫頁：按鈕下方先說清楚，核准前不會動檔案", async () => {
  await open(/依日期/);
  const hint = screen.getByTestId("org-action-hint");
  expect(hint.textContent).toContain("建立計畫草稿並開啟計畫頁");
  expect(hint.textContent).toContain("核准之前不會複製或移動任何檔案");
  expect(preview().getAttribute("aria-describedby")).toContain(hint.id); // read with the button
  fireEvent.click(preview());
  await waitFor(() => expect(s.create).toHaveBeenCalledWith("s1", "by-date", { root_alias: "sorted", sub_path: "" }, {}));
  await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p" } }));
  expect(s.preview).not.toHaveBeenCalled();
});

it("[ORG-UI-079] 依內容的「預覽」只在這一頁看樣本：預覽前不說會建立計畫", async () => {
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  expect(screen.queryByTestId("org-action-hint")).toBeNull();
  expect(preview().dataset.primary).toBe("true");
  expect(screen.getByRole("button", { name: "建立整理計畫" }).dataset.primary).toBe("false");
});

it("[ORG-UI-080] 樣本預覽成功後，主要動作是「建立整理計畫」，「重新預覽」退為次要；計畫仍是待核准的草稿", async () => {
  await previewWith(ready);
  await screen.findByTestId("sample-card");
  const plan = screen.getByRole("button", { name: "建立整理計畫" });
  const again = screen.getByRole("button", { name: "重新預覽" });
  expect(plan.dataset.primary).toBe("true");
  expect(again.dataset.primary).toBe("false");
  expect(screen.queryByRole("button", { name: "預覽" })).toBeNull();
  expect(plan.compareDocumentPosition(again) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // the primary comes first
  expect(screen.getByTestId("org-action-hint").textContent).toContain("核准之前不會複製或移動任何檔案");
  fireEvent.click(again);
  await waitFor(() => expect(s.preview).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole("button", { name: "建立整理計畫" }).hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "建立整理計畫" }));
  await waitFor(() => expect(s.create).toHaveBeenCalledWith("s1", "by-content-12", { root_alias: "sorted", sub_path: "" }, {}));
});

it("[ORG-UI-082] 預覽載入中：「處理中…」只寫一次，進度只有一行，標題列不因多一行原因而跳動", async () => {
  await previewWith({ status: "running", progress: { done: 0, total: 0, elapsed_s: 1 }, items: [], estimate: null });
  await screen.findByText(/正在讀取資料夾/);
  expect(screen.getAllByText("處理中…")).toHaveLength(1);
  const slot = screen.getByTestId("org-status");
  expect(within(slot).getAllByRole("status")).toHaveLength(1);
  expect(screen.getAllByRole("status")).toHaveLength(1);
  // 「重選來源」 is blocked for the same reason: it points at the one note instead of growing the title row
  const change = screen.getByRole("button", { name: "重選來源" });
  expect(change.getAttribute("aria-disabled")).toBe("true");
  expect(change.getAttribute("aria-describedby")).toBe(within(preview().closest(".org-actions") as HTMLElement).getByRole("note").id);
  expect(within(change.closest(".org-toolbar") as HTMLElement).queryByRole("note")).toBeNull();
  expect(css()).toMatch(/\.org-status\s*\{[^}]*min-height:/); // the line's place is kept before and after it
});

it("[ORG-UI-082] 預覽剛送出、第一份進度還沒回來時，同一個位置寫「正在準備預覽…」，不是第二個「處理中…」", async () => {
  s.preview.mockReturnValue(new Promise(() => undefined));
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  expect(screen.getByTestId("org-status").textContent).toBe(""); // the place is there before anything runs
  fireEvent.click(preview());
  await waitFor(() => expect(within(screen.getByTestId("org-status")).getByRole("status").textContent).toBe("正在準備預覽…"));
  expect(screen.getAllByText("處理中…")).toHaveLength(1);
});
