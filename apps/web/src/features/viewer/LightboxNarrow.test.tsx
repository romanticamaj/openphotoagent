// The Lightbox on a phone (audit round 152): at 390 px the bar's buttons ran off the screen.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
    albums: async () => ({ albums: [] }),
    roots: async () => [{ alias: "photos", mode: "rw" }],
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
const media = (narrow: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: narrow && q.includes("max-width: 639px"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
const show = (onClose = vi.fn()) => {
  render(<QueryClientProvider client={new QueryClient()}><Lightbox start={0} grid={grid} onClose={onClose} /></QueryClientProvider>);
  return onClose;
};
afterEach(() => vi.unstubAllGlobals());

describe("the Lightbox bar on a narrow screen", () => {
  it("[VIEW-086] 窄螢幕：關閉、收藏、資訊留在列上，其餘收進「更多動作」；Esc 先關選單", async () => {
    media(true);
    const onClose = show();
    await screen.findByRole("button", { name: "加入收藏" });
    const more = screen.getByRole("button", { name: "更多動作" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    // on the bar
    expect(screen.getByRole("button", { name: "資訊" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "上一張" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "下一張" })).toBeTruthy();
    // in the menu, closed
    for (const name of ["旋轉", "編輯", "播放幻燈片", "快捷鍵", "放大"]) expect(screen.queryByRole("button", { name })).toBeNull();
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const menu = document.getElementById(more.getAttribute("aria-controls")!)!;
    for (const name of ["旋轉", "編輯", "播放幻燈片", "快捷鍵", "放大"]) expect(menu.contains(screen.getByRole("button", { name }))).toBe(true);
    expect(menu.contains(screen.getByRole("button", { name: "加入收藏" }))).toBe(false);
    // Esc closes the menu first, and focus goes back to its button; then the view
    fireEvent.keyDown(screen.getByRole("button", { name: "旋轉" }), { key: "Escape" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(more);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId("lightbox"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("[VIEW-087] 關閉是 ✕ 圖示按鈕，名稱仍是「關閉」；寬螢幕沒有「更多動作」，按鈕都在列上", async () => {
    media(false);
    show();
    await screen.findByRole("button", { name: "加入收藏" });
    const close = screen.getByTestId("lightbox-close");
    expect(close.getAttribute("aria-label")).toBe("關閉");
    expect(close.textContent).toBe(""); // an icon: the two characters wrapped one above the other at 390 px
    expect(close.querySelector("svg")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "更多動作" })).toBeNull();
    expect(screen.getByRole("button", { name: "旋轉" })).toBeTruthy();
  });
});

describe("the 更多動作 list", () => {
  it("[VIEW-102] 更多動作是一列一個、圖示加文字的清單；開啟後焦點在第一項，↑↓ Home End 在項目間移動，不換照片", async () => {
    media(true);
    show();
    await screen.findByRole("button", { name: "加入收藏" });
    const more = screen.getByRole("button", { name: "更多動作" });
    fireEvent.click(more);
    const menu = document.getElementById(more.getAttribute("aria-controls")!)!;
    const item = (name: string) => screen.getByRole("button", { name });
    await waitFor(() => expect(document.activeElement).toBe(item("縮小")));
    fireEvent.keyDown(item("縮小"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("放大"));
    fireEvent.keyDown(item("放大"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(item("縮小"));
    fireEvent.keyDown(item("縮小"), { key: "ArrowUp" }); // round to the last
    expect(document.activeElement).toBe(item("快捷鍵"));
    fireEvent.keyDown(item("快捷鍵"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("縮小"));
    fireEvent.keyDown(item("縮小"), { key: "End" });
    expect(document.activeElement).toBe(item("快捷鍵"));
    fireEvent.keyDown(item("快捷鍵"), { key: "Home" });
    expect(document.activeElement).toBe(item("縮小"));
    expect(menu.contains(document.activeElement)).toBe(true);
    expect(screen.getByTestId("lightbox-position").textContent).toBe("第 1 張，共 3 張"); // the photo did not change
    // every row shows its name beside the icon: the name each button already has, drawn by the style sheet
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");
    expect(css).toContain(".lb-more > button[aria-label]::after, .lb-more > * > button[aria-label]::after { content: attr(aria-label); }");
    expect(css).toMatch(/\.lb-more \{[^}]*flex-direction: column;/);
  });
});

describe("moving between photos", () => {
  it("[VIEW-091] 換照片時舞台記下方向（下一張從右、上一張從左滑入）；縮圖列把目前這張捲到中間", async () => {
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    media(false);
    show();
    const lb = screen.getByTestId("lightbox");
    const stage = screen.getByTestId("lightbox-stage");
    await screen.findByRole("button", { name: "加入收藏" });
    expect(stage.hasAttribute("data-dir")).toBe(false); // opening is the zoom, not a slide
    fireEvent.keyDown(lb, { key: "ArrowRight" });
    expect(stage.getAttribute("data-dir")).toBe("next");
    await waitFor(() => expect(document.querySelector('.filmstrip [aria-current="true"]')?.getAttribute("aria-label")).toBe("第 2 張，共 3 張"));
    await waitFor(() => expect(into.mock.contexts.at(-1)).toBe(document.querySelector('.filmstrip [aria-current="true"]')));
    expect(into.mock.calls.at(-1)?.[0]).toMatchObject({ inline: "center", block: "nearest" });
    fireEvent.keyDown(lb, { key: "ArrowLeft" });
    expect(stage.getAttribute("data-dir")).toBe("prev");
  });
});
