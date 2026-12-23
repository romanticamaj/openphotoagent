import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});
vi.mock("@tanstack/react-router", async (orig) => ({ ...(await orig<typeof import("@tanstack/react-router")>()), useNavigate: () => vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    duplicates: async () => ({ groups: [] }),
    roots: async () => [{ alias: "photos", mode: "rw" }],
    sources: async () => [{ id: "s1", root_alias: "photos", sub_path: "" }],
  },
}));

import { DuplicatesPage } from "./DuplicatesPage";

describe("no duplicates", () => {
  it("[EMPTY-004] 沒有重複照片時用共用的空狀態，不列出全選與清理計畫", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DuplicatesPage />
      </QueryClientProvider>,
    );
    const box = await screen.findByTestId("empty-state");
    expect(box.querySelector("h2")?.textContent).toBe("沒有找到重複照片");
    expect(box.textContent).toContain("幾乎相同");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /產生清理計畫/ })).toBeNull();
  });
});
