// UX audit 155: in the Lightbox, Ctrl+I opened the shell's 問 AI panel behind the modal. Here it means 「問這張」 (10 §3.5).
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
    asset: async (id: string) => ({ id, favorite: false, albums: [], labels: [], exif: {}, locations: [] }),
    preset: async () => ({ categories: [] }),
    albums: async () => ({ albums: [] }),
    roots: async () => [{ alias: "photos", mode: "rw" }],
    sources: async () => [{ root_alias: "photos" }],
    assetDuplicates: async (id: string) => ({ photos: [{ asset_id: id, ch: null }] }),
    askSuggestions: async () => ({ suggestions: [] }),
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
const open = (onClose = vi.fn()) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Lightbox start={0} grid={grid} onClose={onClose} />
    </QueryClientProvider>,
  );
  return { lb: screen.getByTestId("lightbox"), onClose };
};

describe("Ctrl+I in the Lightbox", () => {
  it("[VIEW-103] 回歸：燈箱裡按 Ctrl+I 是「問這張」：打開資訊面板，焦點到它的提問欄；不換照片、不關燈箱（UX 稽核 155：問 AI 開在燈箱後面）", async () => {
    const { lb, onClose } = open();
    await screen.findByRole("button", { name: "加入收藏" });
    expect(screen.queryByRole("textbox", { name: "問這張照片" })).toBeNull();
    const e = new KeyboardEvent("keydown", { key: "i", ctrlKey: true, bubbles: true, cancelable: true });
    lb.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    const field = await screen.findByRole("textbox", { name: "問這張照片" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(screen.getByTestId("lightbox-position").textContent).toContain("1");
    expect(onClose).not.toHaveBeenCalled();
    // again, with the panel already open and focus elsewhere: back to the field, the panel stays
    lb.focus();
    fireEvent.keyDown(lb, { key: "I", metaKey: true });
    await waitFor(() => expect(document.activeElement).toBe(field));
  });
});
