// Motion review 2026-12-28, fourth round: with the drawer open, a plan that had been carried out was still 「整理中」
// thirty seconds later, under 「目前沒有進行中的工作」.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";
import i18n, { loadLanguage } from "../../lib/i18n";

const s = vi.hoisted(() => ({ active: [] as unknown[], rows: [] as unknown[] }));
vi.mock("@tanstack/react-router", async (orig) => ({ ...(await orig<typeof import("@tanstack/react-router")>()), useNavigate: () => () => undefined }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: { operations: async (q: string) => (q.includes("status=active") ? s.active : s.rows) },
}));
import { ActivityDrawer } from "./ActivityHost";

beforeAll(async () => {
  await loadLanguage("zh-TW");
  await i18n.changeLanguage("zh-TW");
});

const plan = (plan_status: string) => ({
  id: "j1", type: "job.label", status: "succeeded", finished_at: new Date().toISOString(),
  subject: { kind: "job", id: "j1", job_status: plan_status === "applied" ? "completed" : "applying", plan_id: "p1", photos: 20, target: "sorted", plan_kind: "by-date", plan_status },
});

it("[ACT-UI-037] 回歸：活動開著時工作結束，「最近完成」跟著更新，不會一直寫「整理中」", async () => {
  s.active = [{ id: "a1", type: "output.apply", status: "running", progress: { done: 3, total: 20 }, subject: { kind: "task", run_of: "p1" } }];
  s.rows = [plan("applying")];
  // as in the app: nothing is asked again only because time has passed
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(<QueryClientProvider client={client}><ActivityDrawer open setOpen={() => undefined} /></QueryClientProvider>);
  const drawer = await screen.findByRole("dialog", { name: "活動" });
  await waitFor(() => expect(drawer.textContent).toContain("整理中"));
  s.active = [];
  s.rows = [plan("applied"), { id: "a1", type: "output.apply", status: "succeeded", finished_at: new Date().toISOString(), subject: { kind: "task", run_of: "p1" } }];
  await act(async () => void (await client.refetchQueries({ queryKey: ["operations", "active"] })));
  await waitFor(() => expect(drawer.textContent).not.toContain("整理中"));
  expect(drawer.textContent).toContain("20 張 → sorted");
});
