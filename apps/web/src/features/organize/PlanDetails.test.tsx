import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { PlanPage } from "./PlanPage";

vi.mock("@tanstack/react-router", () => ({ Link: () => null, useNavigate: () => vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    plan: async () => ({
      id: "p", job_id: "j", status: "draft", summary: { copy: 2001, folders: 2 },
      actions: Array.from({ length: 2001 }, (_, i) => ({
        id: "a" + i, seq: i, asset_id: "x" + i, action: "copy", src_alias: "photos", src_rel: "trip/" + i + ".jpg",
        dst_alias: "sorted", dst_rel: i === 2000 ? "other/0 (1).jpg" : "travel/" + i + ".jpg",
        conflict: i === 2000 ? "name_collision" : "none",
      })),
    }),
  },
}));
it("[ORG-032] 回歸：第 2001 筆仍可查對來源、檔名與重名提示，大批清單分頁呈現", async () => {
  await i18n.changeLanguage("zh-TW");
  render(<QueryClientProvider client={new QueryClient()}><PlanPage planId="p" /></QueryClientProvider>);
  const tree = await screen.findByTestId("plan-tree");
  const dirs = tree.querySelectorAll("summary");
  expect(dirs.length).toBe(2);
  expect(dirs[1].textContent).toContain("sorted/other");
  expect(screen.getByTestId("plan-conflicts").textContent).toContain("1");
  fireEvent.click(dirs[1]);
  expect(tree.textContent).toContain("photos/trip/2000.jpg");
  expect(tree.textContent).toContain("0 (1).jpg");
  fireEvent.click(dirs[0]);
  expect(tree.querySelectorAll("li").length).toBeLessThan(2001);
  const previous = tree.querySelectorAll("li").length;
  fireEvent.click(screen.getByRole("button", { name: /顯示更多檔案/ }));
  expect(tree.querySelectorAll("li").length).toBeGreaterThan(previous);
});

it("[ORG-037] 回歸：核准按鈕攔住長按 Enter，並清楚說明同名檔案處理方式", async () => {
  await i18n.changeLanguage("zh-TW");
  render(<QueryClientProvider client={new QueryClient()}><PlanPage planId="p" /></QueryClientProvider>);
  const approve = await screen.findByRole("button", { name: "核准並開始" });
  expect(fireEvent.keyDown(approve, { key: "Enter", repeat: true })).toBe(false);
  expect(screen.getByTestId("plan-conflicts").textContent).toContain("不覆寫");
});
