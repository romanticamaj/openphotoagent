import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import i18n from "../lib/i18n";
import { CopyToFolderButton } from "./CopyToFolder";

const s = vi.hoisted(() => ({ nav: vi.fn(), create: vi.fn(), select: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => s.nav }));
vi.mock("../lib/api", () => ({ api: {
  roots: async () => [{ alias: "photos", mode: "ro" }, { alias: "sorted", mode: "rw" }, { alias: "archive", mode: "rw" }],
  selectionOrganize: s.create,
} }));
it("[ORG-038] 既有選取的複製對話框不默選多根，阻擋非法名稱，送出失敗仍保留可重試", async () => {
  await i18n.changeLanguage("zh-TW");
  s.select.mockResolvedValue({ id: "chosen" });
  s.create.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ plan_id: "draft" });
  render(<QueryClientProvider client={new QueryClient()}><CopyToFolderButton select={s.select} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "複製到資料夾…" }));
  await screen.findByRole("option", { name: "archive" });
  const root = screen.getByRole("combobox");
  const go = screen.getByRole("button", { name: "建立計畫" });
  expect((root as HTMLSelectElement).value).toBe("");
  expect(go.getAttribute("aria-disabled")).toBe("true");
  fireEvent.change(root, { target: { value: "archive" } });
  const sub = screen.getByRole("textbox");
  fireEvent.change(sub, { target: { value: "../wrong" } });
  fireEvent.click(go);
  expect(s.select).not.toHaveBeenCalled();
  fireEvent.change(sub, { target: { value: "甜點" } });
  fireEvent.click(go);
  expect((await screen.findByRole("alert")).textContent).toContain("重試");
  expect(s.create).toHaveBeenCalledWith("chosen", { root_alias: "archive", sub_path: "甜點" });
  fireEvent.click(go);
  await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "draft" } }));
});

it("[ORG-053] 複製草稿建立中不能改送出目的地、重複送出或假取消", async () => {
  await i18n.changeLanguage("zh-TW");
  vi.clearAllMocks();
  let finish!: () => void;
  s.select.mockResolvedValue({ id: "chosen" });
  s.create.mockImplementationOnce(() => new Promise((done) => { finish = () => done({ plan_id: "p" }); }));
  render(<QueryClientProvider client={new QueryClient()}><CopyToFolderButton select={s.select} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "複製到資料夾…" }));
  await screen.findByRole("option", { name: "archive" });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "archive" } });
  const sub = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.change(sub, { target: { value: "寵物" } });
  const go = screen.getByRole("button", { name: "建立計畫" });
  fireEvent.click(go);
  await waitFor(() => expect(s.create).toHaveBeenCalledTimes(1));
  fireEvent.change(sub, { target: { value: "另一個目標" } });
  expect(sub.value).toBe("寵物");
  fireEvent.click(go);
  fireEvent.keyDown(sub, { key: "Escape" });
  expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByRole("dialog").textContent).toContain("archive/寵物");
  finish();
  await waitFor(() => expect(s.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p" } }));
  expect(s.create).toHaveBeenCalledTimes(1);
});

it("[COL-UI-001] 選取的照片可以依年月分資料夾；預設仍是放同一個資料夾，先看得到路徑長怎樣", async () => {
  s.create.mockReset();
  s.create.mockResolvedValue({ plan_id: "p9" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CopyToFolderButton select={async () => ({ id: "chosen" })} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "複製到資料夾…" }));
  await screen.findByRole("dialog");
  expect((screen.getByRole("radio", { name: "全部放在這個資料夾" }) as HTMLInputElement).checked).toBe(true);
  const root = screen.getByRole("combobox") as HTMLSelectElement;
  await waitFor(() => expect(root.options.length).toBeGreaterThan(1));
  fireEvent.change(root, { target: { value: root.options[1]!.value } });
  fireEvent.click(screen.getByRole("radio", { name: "依年月分資料夾" }));
  expect(screen.getByRole("dialog").textContent).toContain(`${root.options[1]!.value}/2024/2024-05`);
  fireEvent.click(screen.getByRole("button", { name: "建立計畫" }));
  await waitFor(() => expect(s.create).toHaveBeenCalledWith("chosen", { root_alias: root.options[1]!.value, sub_path: "" }, "date"));
});

it("[COL-UI-003] 回歸：名稱太長時說太長，不說有特殊字元", async () => {
  render(<QueryClientProvider client={new QueryClient()}><CopyToFolderButton select={async () => ({ id: "x" })} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "複製到資料夾…" }));
  await screen.findByRole("option", { name: "archive" });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "archive" } });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "長".repeat(200) } });
  expect(screen.getByRole("dialog").textContent).toContain("名稱太長");
});

it("[COL-UI-004] 也可以依內容分資料夾，先說還沒確定分類的放到「其他」", async () => {
  s.create.mockReset();
  s.create.mockResolvedValue({ plan_id: "p10" });
  render(<QueryClientProvider client={new QueryClient()}><CopyToFolderButton select={async () => ({ id: "chosen" })} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "複製到資料夾…" }));
  await screen.findByRole("option", { name: "archive" });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "archive" } });
  fireEvent.click(screen.getByRole("radio", { name: "依內容分資料夾" }));
  expect(screen.getByRole("dialog").textContent).toContain("還沒確定分類的照片放到「其他」");
  fireEvent.click(screen.getByRole("button", { name: "建立計畫" }));
  await waitFor(() => expect(s.create).toHaveBeenCalledWith("chosen", { root_alias: "archive", sub_path: "" }, "content"));
});

it("[MOTION-072] 複製對話框關閉時和其他對話框一樣淡出：期間不能操作，之後才拿掉", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  render(<QueryClientProvider client={new QueryClient()}><CopyToFolderButton select={async () => ({ id: "x" })} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "複製到資料夾…" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(dialog.hasAttribute("data-exiting")).toBe(true);
  expect(dialog.hasAttribute("inert")).toBe(true);
  await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  vi.unstubAllGlobals();
});
