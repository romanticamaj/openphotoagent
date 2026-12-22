import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, v: string) => `/m/${id}/${v}`,
  preparePreview: async () => true,
  api: {
    asset: async (id: string) => ({ id, favorite: false, albums: [], labels: [], exif: {}, locations: [], edit: null }),
    albums: async () => ({ albums: [] }),
    roots: async () => [],
    assetDuplicates: async (id: string) => ({ photos: [{ asset_id: id, ch: null }] }),
  },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
}));
import type { GridApi } from "./PhotoGrid";
import { Lightbox } from "./Lightbox";

const grid: GridApi = {
  total: 3,
  ordinal: (p) => p.index,
  at: async (i) => ({ asset: { id: `p${i}`, ch: null, w: 4, h: 3, thumbhash: null, taken_at: null, flags: [] }, pos: { bucket: 0, index: i } }),
};

describe("answering in the viewer", () => {
  it("[FACE-UI-071] 可能的照片有「不是」「是」，按了或按 N／Y 就存並到下一張；確定的只有「不是小明」；回來看得到已經答了什麼", async () => {
    const said = new Map<string, "yes" | "no">();
    const answer = vi.fn((id: string, yes: boolean) => void said.set(id, yes ? "yes" : "no"));
    const judge = { name: "小明", answer, state: (id: string) => said.get(id) ?? (id === "p2" ? ("certain" as const) : ("possible" as const)) };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Lightbox start={0} grid={grid} onClose={vi.fn()} judge={judge} />
      </QueryClientProvider>,
    );
    const at = () => screen.getByTestId("lightbox-position").textContent;
    fireEvent.click(await screen.findByRole("button", { name: "是" }));
    expect(answer).toHaveBeenLastCalledWith("p0", true);
    await waitFor(() => expect(at()).toContain("第 2 張"));
    await screen.findByRole("button", { name: "不是" });
    fireEvent.keyDown(screen.getByTestId("lightbox"), { key: "n" });
    expect(answer).toHaveBeenLastCalledWith("p1", false);
    await waitFor(() => expect(at()).toContain("第 3 張"));
    fireEvent.click(await screen.findByRole("button", { name: "不是小明" }));
    expect(answer).toHaveBeenLastCalledWith("p2", false);
    fireEvent.keyDown(screen.getByTestId("lightbox"), { key: "PageUp" });
    await waitFor(() => expect(screen.getByTestId("lb-judge").textContent).toContain("已存「不是」"));
    expect(screen.queryByRole("button", { name: "是" })).toBeNull();
  });
});
