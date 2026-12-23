// UX audit 155, round 4: Ctrl+I → Tab → `i` closed the info panel with focus inside it. Focus fell to <body> and
// Esc, the arrows and Tab stopped working: the Lightbox only listened on its own element.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
  await import("../ask/AskPanel"); // loaded on demand: the first load takes over a second when every suite runs at once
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
const show = () => {
  const onClose = vi.fn();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Lightbox start={0} grid={grid} onClose={onClose} /></QueryClientProvider>);
  return { onClose, lb: screen.getByTestId("lightbox") };
};
afterEach(() => vi.unstubAllGlobals());

describe("a panel that closes with focus inside it", () => {
  it("[VIEW-109] 回歸：焦點在資訊面板裡按 i 關掉面板，焦點回到燈箱，Esc 與方向鍵繼續有效（UX 稽核 155 第 4 輪：焦點掉到 body）", async () => {
    const { onClose, lb } = show();
    await screen.findByRole("button", { name: "加入收藏" });
    fireEvent.keyDown(lb, { key: "i", ctrlKey: true });
    await screen.findByRole("textbox", { name: "問這張照片" });
    const inside = lb.querySelector<HTMLElement>(".info button")!;
    expect(inside).toBeTruthy();
    inside.focus();
    expect(document.activeElement).toBe(inside);
    fireEvent.keyDown(inside, { key: "i" });
    expect(lb.querySelector(".info")).toBeNull();
    expect(document.activeElement).toBe(lb);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect((await screen.findByTestId("lightbox-position")).textContent).toContain("第 2 張");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("[VIEW-110] 焦點不在燈箱裡（落在 body）時，Esc 與方向鍵仍由燈箱處理，焦點被帶回燈箱", async () => {
    const { onClose, lb } = show();
    await screen.findByRole("button", { name: "加入收藏" });
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect((await screen.findByTestId("lightbox-position")).textContent).toContain("第 2 張");
    expect(document.activeElement).toBe(lb);
    act(() => (document.activeElement as HTMLElement).blur());
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("[VIEW-110] 在燈箱裡按的鍵只處理一次；另一個對話框開在上面時，body 上的鍵不歸燈箱", async () => {
    const { onClose, lb } = show();
    await screen.findByRole("button", { name: "加入收藏" });
    fireEvent.keyDown(lb, { key: "ArrowRight" });
    expect((await screen.findByTestId("lightbox-position")).textContent).toContain("第 2 張");
    const other = document.createElement("div");
    other.setAttribute("role", "dialog");
    other.setAttribute("aria-modal", "true");
    other.tabIndex = -1;
    document.body.append(other);
    other.focus();
    fireEvent.keyDown(other, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    other.remove();
  });
});
