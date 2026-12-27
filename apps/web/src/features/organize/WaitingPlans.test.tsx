import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { ReviewPage } from "../review/ReviewPage";
import { OrganizeWizard } from "./OrganizeWizard";

const s = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("@tanstack/react-router", () => ({
  Link: (p: { to: string; search?: { job?: string }; params?: { planId?: string }; children: React.ReactNode }) => <a href={p.to.replace("$planId", p.params?.planId ?? "") + (p.search?.job ? `?job=${p.search.job}` : "")}>{p.children}</a>,
  useNavigate: () => vi.fn(),
}));
vi.mock("../../components/LibraryFolders", () => ({ LibraryFolders: () => null }));
vi.mock("../../components/FolderPicker", () => ({ FolderPicker: () => null }));
vi.mock("../../lib/events", () => ({ useServerEvents: () => undefined }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    roots: async () => [{ alias: "sorted", mode: "rw" }], preset: async () => ({ categories: [] }), sources: async () => [],
    operations: async () => s.rows, reviews: async () => ({ count: 0, items: [] }),
  },
}));
const plan = (id: string, extra: Record<string, unknown> = {}) => ({
  id, type: "job.label", status: "succeeded",
  subject: { kind: "job", id, job_status: "awaiting_approval", plan_id: `p-${id}`, photos: 20, target: "sorted", plan_status: "draft", ...extra },
});
const ui = (page: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{page}</QueryClientProvider>);
beforeEach(async () => { await i18n.changeLanguage("zh-TW"); });

it("[ORG-UI-107] 回歸：回答到一半離開，整理頁說有一份還沒完成的計畫，可以接著回答或看計畫", async () => {
  s.rows = [plan("j1", { reviews_pending: 15 })];
  ui(<OrganizeWizard />);
  const box = await screen.findByTestId("waiting-plans");
  expect(box.textContent).toContain("20 張 → sorted");
  expect(box.textContent).toContain("還有 15 張待確認");
  expect(within(box).getByRole("link", { name: "接著確認" }).getAttribute("href")).toBe("/review?job=j1");
  expect(within(box).getByRole("link", { name: "看計畫" }).getAttribute("href")).toBe("/plans/p-j1");
});

it("[ORG-UI-107] 從待確認頁全部答完後，看得到等你核准的計畫；沒有計畫就不出現", async () => {
  s.rows = [plan("j1")];
  const first = ui(<ReviewPage jobId="" />);
  const box = await screen.findByTestId("waiting-plans");
  expect(within(box).queryByRole("link", { name: "接著確認" })).toBeNull();
  expect(within(box).getByRole("link", { name: "看計畫" }).getAttribute("href")).toBe("/plans/p-j1");
  first.unmount();
  s.rows = [];
  ui(<ReviewPage jobId="" />);
  await screen.findByTestId("empty-state");
  expect(screen.queryByTestId("waiting-plans")).toBeNull();
});

it("[ORG-UI-112] 回歸：暫停中的整理也列在整理頁，說做到哪裡，能回到那份計畫；執行中的不列", async () => {
  const run = (id: string, status: string) => ({ id, type: "output.apply", status, progress: { done: 1163, total: 4000 }, subject: { kind: "task", id, run_of: `p-${id}` } });
  s.rows = [run("t1", "paused"), run("t2", "running")];
  ui(<OrganizeWizard />);
  const box = await screen.findByTestId("waiting-plans");
  expect(box.textContent).toContain("已暫停：做到 1,163／4,000");
  expect(within(box).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/plans/p-t1"]);
});
