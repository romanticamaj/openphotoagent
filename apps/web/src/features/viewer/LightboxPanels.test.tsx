// UX audit 155: Esc with 資訊 open closed the whole Lightbox (10 §3.5: the panel first); and on a phone the trash row
// of 「更多動作」 was grey with its reason only in a tooltip.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const s = vi.hoisted(() => ({ mode: "rw" }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string, v: string) => `/m/${id}/${v}`,
  preparePreview: async () => true,
  api: {
    asset: async (id: string) => ({ id, favorite: false, albums: [], labels: [], exif: {}, locations: [] }),
    preset: async () => ({ categories: [] }),
    albums: async () => ({ albums: [] }),
    roots: async () => [{ alias: "photos", mode: s.mode }],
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
import { withTransition } from "./transition";

const grid: GridApi = {
  total: 3,
  ordinal: (p) => p.index,
  at: async (i) => ({ asset: { id: `p${i}`, ch: null, w: 4, h: 3, thumbhash: null, taken_at: null, flags: [] }, pos: { bucket: 0, index: i } }),
};
const media = (narrow: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: narrow && q.includes("max-width: 639px"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
const show = () => {
  const onClose = vi.fn();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Lightbox start={0} grid={grid} onClose={onClose} /></QueryClientProvider>);
  return { onClose, lb: screen.getByTestId("lightbox") };
};
afterEach(() => {
  vi.unstubAllGlobals();
  s.mode = "rw";
});

// the panel comes in its own chunk: with every suite running, loading it took longer than findBy waits
beforeAll(() => import("../ask/AskPanel"));

describe("Esc with a panel open", () => {
  it("[VIEW-105] 回歸：資訊面板開著時，Esc 先關面板（焦點留在燈箱），再按一次才關燈箱（10 §3.5；UX 稽核 155：一次就全關）", async () => {
    const { onClose, lb } = show();
    await screen.findByRole("button", { name: "加入收藏" });
    fireEvent.keyDown(lb, { key: "i" });
    const info = screen.getByRole("button", { name: "資訊" });
    expect(info.getAttribute("aria-pressed")).toBe("true");
    expect(lb.querySelector(".info")).toBeTruthy();
    fireEvent.keyDown(lb, { key: "Escape" });
    expect(lb.querySelector(".info")).toBeNull();
    expect(info.getAttribute("aria-pressed")).toBe("false");
    expect(onClose).not.toHaveBeenCalled();
    expect(lb.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(lb, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("[VIEW-105] 在面板的輸入框裡按 Esc 也會關面板，焦點回到燈箱，方向鍵與 Esc 繼續有效", async () => {
    const { onClose, lb } = show();
    await screen.findByRole("button", { name: "加入收藏" });
    fireEvent.keyDown(lb, { key: "i" });
    const field = await screen.findByRole("textbox", { name: "問這張照片" });
    field.focus();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(lb.querySelector(".info")).toBeNull();
    expect(document.activeElement).toBe(lb);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(lb, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("a trash button that cannot be used", () => {
  it("[VIEW-104] 回歸：唯讀圖庫在手機的「更多動作」裡，垃圾桶那一列下面直接寫出原因，不只在提示裡（不變量 8；UX 稽核 155：灰色、沒有說明）", async () => {
    s.mode = "ro";
    media(true);
    show();
    await screen.findByRole("button", { name: "加入收藏" });
    fireEvent.click(screen.getByRole("button", { name: "更多動作" }));
    const trash = screen.getByRole("button", { name: "移到垃圾桶" });
    await waitFor(() => expect(trash.getAttribute("aria-disabled")).toBe("true"));
    const why = document.getElementById(trash.getAttribute("aria-describedby") ?? "")!;
    expect(why.textContent).toBe("圖庫的資料夾都是唯讀的，照片不能移到垃圾桶。");
    expect(document.getElementById("lb-more")!.contains(why)).toBe(true);
    expect(why.className).toBe("trash-why");
    expect(why.classList.contains("sr-only")).toBe(false);
    const css = readFileSync("src/styles.css", "utf8");
    // hidden beside the icon on the bar, drawn under the row in the menu
    expect(css).toMatch(/\.trash-why\s*\{\s*display:\s*none;?\s*\}/); // read through aria-describedby; a 1 px clip counts as truncated text (I18N-004)
    expect(css).toMatch(/\.lb-more \.trash-why\s*\{\s*display:\s*block;/);
  });

  it("[VIEW-104] 寬螢幕的圖示按鈕也以 aria-describedby 帶著同一句原因，鍵盤使用者聽得到", async () => {
    s.mode = "ro";
    media(false);
    show();
    await screen.findByRole("button", { name: "加入收藏" });
    const trash = screen.getByRole("button", { name: "移到垃圾桶" });
    await waitFor(() => expect(trash.getAttribute("aria-disabled")).toBe("true"));
    expect(document.getElementById(trash.getAttribute("aria-describedby") ?? "")?.textContent).toContain("唯讀");
  });
});

describe("a key pressed while the Lightbox opens", () => {
  it("[VIEW-106] 燈箱出現時接手開啟途中按的 →：直接到下一張", async () => {
    (document as unknown as { startViewTransition?: unknown }).startViewTransition = vi.fn();
    withTransition(() => {}, document.body);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
    show();
    await waitFor(() => expect(screen.getByTestId("lightbox-position").textContent).toContain("第 2 張"));
  });
});
