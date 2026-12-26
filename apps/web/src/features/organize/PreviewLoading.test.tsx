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
const preview = () => screen.getByRole("button", { name: "預覽" });


async function previewWith(sample: unknown) {
  s.sample.mockResolvedValue(sample);
  await open(/依內容/);
  await waitFor(() => expect(preview().hasAttribute("aria-disabled")).toBe(false));
  fireEvent.click(preview());
}

it("[ORG-UI-069] 預覽載入中：第一批數字到之前是佔位骨架，不是「0 張樣本／自動採用 0」，也不重複說正在估算", async () => {
  await previewWith({ status: "running", progress: { done: 0, total: 0, elapsed_s: 1 }, items: [], estimate: null });
  await screen.findByText(/正在讀取資料夾/);
  expect(screen.getByTestId("sample-skeleton").getAttribute("aria-hidden")).toBe("true");
  expect(screen.queryByText(/0 張樣本/)).toBeNull();
  expect(screen.queryByTestId("sample-summary")).toBeNull();
  expect(screen.queryByText(/正在估算全庫分布/)).toBeNull(); // one progress message: the line above the samples
  expect(screen.queryByText("全庫預估分布")).toBeNull();
});

it("[ORG-UI-070] 兩個按鈕被同一個原因擋住時，原因只寫一次，兩個按鈕都指向它", async () => {
  await previewWith({ status: "running", progress: { done: 1, total: 5, elapsed_s: 1 }, items: [], estimate: null });
  await screen.findByText(/正在分析樣本/);
  const plan = screen.getByRole("button", { name: "建立整理計畫" });
  expect(preview().getAttribute("aria-disabled")).toBe("true");
  expect(plan.getAttribute("aria-disabled")).toBe("true");
  const actions = preview().closest(".org-actions") as HTMLElement;
  const notes = within(actions).getAllByRole("note");
  expect(notes.map((n) => n.textContent)).toEqual(["處理中…"]);
  expect(preview().getAttribute("aria-describedby")).toBe(notes[0].id);
  expect(plan.getAttribute("aria-describedby")).toBe(notes[0].id);
  fireEvent.click(plan); // still blocked
  expect(s.create).not.toHaveBeenCalled();
});

it("[ORG-UI-071] 還沒有時間估計值時，不顯示沒有數字的「預估總時間 約」", async () => {
  await previewWith({ status: "ready", items: [item], estimate: { distribution: { pets: 3 }, time: { p50_s: 0 } } });
  await screen.findByTestId("library-distribution");
  expect(screen.queryByTestId("library-time")).toBeNull();
  expect(screen.queryByText(/預估總時間/)).toBeNull();
});

it("[ORG-UI-072] 門檻滑桿收在預設收合的「進階」裡，仍可操作", async () => {
  await previewWith({ status: "ready", items: [item], estimate: { distribution: { pets: 3 }, time: { p50_s: 2 } } });
  await screen.findByTestId("sample-card");
  const box = screen.getByTestId("thresholds") as HTMLDetailsElement;
  expect(box.tagName).toBe("DETAILS");
  expect(box.open).toBe(false);
  expect(box.querySelector("summary")?.textContent).toContain("進階");
  expect(box.querySelectorAll("input[type=range]")).toHaveLength(2);
  expect(box.textContent).toContain("套用到這次整理");
  box.open = true;
  fireEvent.change(within(box).getByRole("slider", { name: "自動採用門檻" }), { target: { value: "0.6" } });
  await waitFor(() => expect(screen.getByTestId("sample-summary").textContent).toContain("待確認 0"));
  expect(screen.getByTestId("library-time").textContent).toMatch(/^預估總時間 約 .+$/);
});

it("[ORG-UI-073] 樣本的判定是一個不換行的標籤（稽核：「自動採／用」）", async () => {
  await previewWith({ status: "ready", items: [{ ...item, decision: "accepted" }], estimate: { distribution: { pets: 3 }, time: { p50_s: 2 } } });
  const chip = within(await screen.findByTestId("sample-card")).getByTestId("sample-decision");
  expect(chip.textContent).toBe("自動採用");
  expect(chip.className).toContain("org-chip");
  expect(readFileSync("src/features/organize/organize.css", "utf8")).toMatch(/\.org-chip\s*\{[^}]*white-space:\s*nowrap/);
});

it("[ORG-UI-099] 回歸：拿不準的樣本寫出建議的類別，和待確認頁說的一樣，不寫成「其他 64%」", async () => {
  const unsure = { ...item, category_key: "other", suggested: "pets", confidence: 0.64 };
  await previewWith({ status: "ready", items: [unsure], estimate: { distribution: { pets: 3 }, time: { p50_s: 2 } } });
  const card = await screen.findByTestId("sample-card");
  await waitFor(() => expect(card.textContent).toMatch(/建議：寵物\s*64%/));
  expect(card.textContent).toContain("待確認");
});
