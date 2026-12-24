import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});
const s = vi.hoisted(() => ({ nav: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => s.nav }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    reviews: async () => ({ count: 0, items: [] }),
    preset: async () => ({ categories: [] }),
    job: async () => ({ id: "j1", status: "awaiting_approval", plan_id: "p1", params: {} }),
  },
}));

import { ReviewPage } from "./ReviewPage";

describe("nothing to review", () => {
  it("[EMPTY-003] 沒有待確認的照片時用共用的空狀態：說明這裡會出現什麼，並可回到整理", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ReviewPage jobId="j1" />
      </QueryClientProvider>,
    );
    const box = await screen.findByTestId("empty-state");
    expect(screen.getByRole("heading", { level: 1, name: "待確認" })).toBeTruthy();
    expect(box.querySelector("h2")?.textContent).toBe("沒有待確認的照片");
    expect(box.textContent).toContain("等你確認分類");
    fireEvent.click(await screen.findByRole("button", { name: "回到整理" }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/plans/$planId", params: { planId: "p1" } });
  });
});
