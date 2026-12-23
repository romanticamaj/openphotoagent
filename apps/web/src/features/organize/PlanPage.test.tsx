import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const s = vi.hoisted(() => ({ discarded: false, failed: false, discard: vi.fn(), approve: vi.fn() }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  // forwards its ref, as the router's Link does
  Link: (await import("react")).forwardRef<HTMLAnchorElement, { to: string; children: React.ReactNode }>(({ to, children }, ref) => (
    <a ref={ref} href={to}>
      {children}
    </a>
  )),
  useNavigate: () => vi.fn(),
}));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    plan: async () => ({
      id: "p1",
      job_id: "j1",
      status: s.failed ? "failed" : "draft",
      discarded: s.discarded,
      summary: { copy: 2, folders: 1 },
      outcome: s.failed ? { done: 0, renamed: 0, same_skipped: 0, skipped: 0, failed: 2 } : null,
      actions: [
        { id: "a1", seq: 0, asset_id: "x", action: "copy", src_alias: "photos", src_rel: "a.jpg", dst_alias: "sorted", dst_rel: "2024/a.jpg" },
        { id: "a2", seq: 1, asset_id: "y", action: "copy", src_alias: "photos", src_rel: "b.jpg", dst_alias: "sorted", dst_rel: "2024/b.jpg" },
      ],
    }),
    discardPlan: async (id: string) => {
      s.discard(id);
      s.discarded = true;
      return { id, discarded: true };
    },
    approve: s.approve,
  },
}));

import { rememberPerson } from "./fromPerson";
import { PlanPage } from "./PlanPage";

it("[FACE-UI-107] 從某個人的照片來的計畫：可以回到那個人；別的計畫沒有", async () => {
  const page = (id: string) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PlanPage planId={id} />
    </QueryClientProvider>,
  );
  rememberPerson("p1", { id: "x1", name: "小明" });
  const view = page("p1");
  expect((await screen.findByRole("link", { name: "← 回到小明" })).getAttribute("href")).toBe("/people/$personId");
  view.unmount();
  sessionStorage.clear();
  page("p1");
  await screen.findByRole("button", { name: "捨棄計畫" });
  expect(screen.queryByRole("link", { name: /回到小明/ })).toBeNull();
});

it("[ORG-UI-098] 全部失敗的計畫也說明結果，沒有可復原的東西（回歸：停在「執行中」）", async () => {
  s.failed = true;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PlanPage planId="p1" />
    </QueryClientProvider>,
  );
  const box = await screen.findByTestId("outcome");
  expect(box.textContent).toContain("2");
  expect(screen.queryByRole("button", { name: "復原" })).toBeNull();
  s.failed = false;
});

describe("a plan you do not want (ADR-0045)", () => {
  it("[ORG-020] 回歸：計畫頁可以「捨棄計畫」，之後說原檔沒有變更、不能再核准（驗證第 57 輪：只有核准）", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PlanPage planId="p1" />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "捨棄計畫" }));
    await waitFor(() => expect(s.discard).toHaveBeenCalledWith("p1"));
    expect((await screen.findByTestId("plan-discarded")).textContent).toContain("已捨棄計畫，原檔沒有任何變更");
    expect(screen.queryByRole("button", { name: "核准並開始" })).toBeNull();
    expect(screen.getByRole("link", { name: "回到整理" }).getAttribute("href")).toBe("/organize");
    expect(screen.getByTestId("plan-status").textContent).toBe("已捨棄"); // not 「待核准」 (audit round 58)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: "回到整理" })));
    expect(s.approve).not.toHaveBeenCalled();
  });

  it("[ORG-023] 回歸：捨棄的計畫仍寫出原本要做什麼與資料夾（驗證第 132 輪：從活動打開只看到「已捨棄計畫…」）", async () => {
    s.discarded = true;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PlanPage planId="p1" />
      </QueryClientProvider>,
    );
    const box = await screen.findByTestId("plan-discarded");
    expect(box.textContent).toContain("原本要複製 2 張到 1 個資料夾");
    expect(screen.getByText(/2024/)).toBeTruthy(); // the folders it would have made
    expect(screen.queryByRole("button", { name: "核准並開始" })).toBeNull();
  });

  it("[ORG-024] 回歸：捨棄的計畫頁「回到整理」在資料夾樹之後（驗證第 134 輪：連結夾在說明與資料夾樹中間）", async () => {
    s.discarded = true;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PlanPage planId="p1" />
      </QueryClientProvider>,
    );
    const box = await screen.findByTestId("plan-discarded");
    const link = screen.getByRole("link", { name: "回到整理" });
    const tree = screen.getByText(/2024/);
    expect(box.contains(tree)).toBe(true);
    expect(tree.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("[ORG-021] 回歸：計畫的目的地寫出資料夾名稱，不是「.」（驗證第 64 輪：「. (2)」）", async () => {
    s.discarded = false;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PlanPage planId="p1" />
      </QueryClientProvider>,
    );
    const tree = await screen.findByTestId("plan-tree");
    const dirs = [...tree.querySelectorAll("summary")].map((x) => x.textContent?.replace(/\s*\(\d+\)$/, ""));
    expect(dirs).toEqual(["sorted/2024"]);
    expect(tree.textContent).not.toMatch(/^\.|\s\.\s/);
  });
});

