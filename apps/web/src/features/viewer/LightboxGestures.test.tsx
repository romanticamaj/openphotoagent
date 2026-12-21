// Touch, the picture's own bounds and the keyboard at zoom in the Lightbox (10 §3.1, §3.2, §3.6), as an independent
// reviewer measured them (UX round 156-8): a pinch from 1× zoomed the whole page, a swipe did nothing, a 4:3 photo
// could be panned until an empty band showed, and → at 3.4× left the photo.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const PNG = "data:image/png;base64,iVBORw0KGgo=";
vi.mock("../../lib/thumbhash", () => ({ placeholder: (h: string | null) => (h ? PNG : undefined) }));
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

const grid = (w = 4000, h = 3000, thumbhash: string | null = null): GridApi => ({
  total: 3,
  ordinal: (p) => p.index,
  at: async (i) => ({ asset: { id: `p${i}`, ch: null, w, h, thumbhash, taken_at: null, flags: [] } as never, pos: { bucket: 0, index: i } }),
});
/** the stage is 800×600 at (100, 50): its centre is (500, 350) */
const open = (g: GridApi = grid(), start = 0) => {
  const onClose = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><Lightbox start={start} grid={g} onClose={onClose} /></QueryClientProvider>);
  const stage = screen.getByTestId("lightbox-stage");
  stage.getBoundingClientRect = () => ({ left: 100, top: 50, right: 900, bottom: 650, width: 800, height: 600, x: 100, y: 50, toJSON() {} });
  return { stage, onClose };
};
const photo = (stage: HTMLElement) =>
  waitFor(() => {
    const el = stage.querySelector<HTMLImageElement>("img[data-variant]");
    expect(el).toBeTruthy();
    return el!;
  });
const placed = (img: HTMLElement) => {
  const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(img.style.transform);
  expect(m, img.style.transform).toBeTruthy();
  return { x: Number(m![1]), y: Number(m![2]), s: Number(m![3]) };
};
const drag = (on: Element, dx: number, dy: number) => {
  fireEvent.pointerDown(on, { clientX: 500, clientY: 350 });
  fireEvent.pointerMove(on, { clientX: 500 + dx, clientY: 350 + dy });
  fireEvent.pointerUp(on, { clientX: 500 + dx, clientY: 350 + dy });
};
const finger = { pointerId: 1, pointerType: "touch" };
const swipe = (on: Element, dx: number, dy: number) => {
  fireEvent.pointerDown(on, { ...finger, clientX: 500, clientY: 350 });
  fireEvent.pointerMove(on, { ...finger, clientX: 500 + dx / 2, clientY: 350 + dy / 2 });
  fireEvent.pointerMove(on, { ...finger, clientX: 500 + dx, clientY: 350 + dy });
};
const lift = (on: Element) => fireEvent.pointerUp(on, finger);
const position = () => screen.getByTestId("lightbox-position").textContent;
const css = () => readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");
/** the lightbox's rules that only apply when motion is welcome */
const moving = () => {
  const sheet = css();
  const from = sheet.indexOf("@media (prefers-reduced-motion: no-preference) { /* lightbox zoom */");
  expect(from).toBeGreaterThan(-1);
  return sheet.slice(from, sheet.indexOf("/* end lightbox zoom */", from));
};

describe("Lightbox gestures", () => {
  it("[VIEW-128] 舞台的 touch-action 一律是 none（1× 時瀏覽器也不縮放整頁），雙指從 1× 就能捏合放大，以兩指中點為中心", async () => {
    expect(css()).toMatch(/\.lightbox \.stage \{[^}]*touch-action: none;[^}]*\}/);
    const { stage } = open();
    const img = await photo(stage);
    fireEvent.pointerDown(stage, { pointerId: 1, pointerType: "touch", clientX: 500, clientY: 350 });
    fireEvent.pointerDown(stage, { pointerId: 2, pointerType: "touch", clientX: 700, clientY: 350 });
    // 200 px apart → 400 px apart; the midpoint is now 200 px right of the centre, and what was under it stays there
    fireEvent.pointerMove(stage, { pointerId: 2, pointerType: "touch", clientX: 900, clientY: 350 });
    expect(placed(img)).toEqual({ x: -200, y: 0, s: 2 });
    expect(stage.hasAttribute("data-zoomed")).toBe(true);
    // direct manipulation: no easing behind the fingers
    expect(stage.hasAttribute("data-ease")).toBe(false);
    fireEvent.pointerUp(stage, { pointerId: 2, pointerType: "touch" });
    fireEvent.pointerUp(stage, { pointerId: 1, pointerType: "touch" });
    expect(stage.hasAttribute("data-dragging")).toBe(false);
    expect(position()).toBe("第 1 張，共 3 張"); // two fingers are not a swipe
  });

  it("[VIEW-129] 1× 時單指左右滑動換張：照片跟著手指，超過 48 px 放開就換，不到就回到原位；滑鼠拖曳與已放大時不換張", async () => {
    const { stage, onClose } = open();
    const img = await photo(stage);
    swipe(stage, -60, 4);
    expect(placed(img)).toEqual({ x: -60, y: 0, s: 1 }); // with the finger, sideways only
    lift(stage);
    await waitFor(() => expect(position()).toBe("第 2 張，共 3 張"));
    await waitFor(async () => expect(placed(await photo(stage))).toEqual({ x: 0, y: 0, s: 1 }));

    // not far enough: the same photo, back in the middle (eased where motion is welcome)
    swipe(stage, -40, 0);
    expect(placed(await photo(stage)).x).toBe(-40);
    lift(stage);
    expect(placed(await photo(stage))).toEqual({ x: 0, y: 0, s: 1 });
    expect(stage.hasAttribute("data-ease")).toBe(true);
    expect(position()).toBe("第 2 張，共 3 張");

    swipe(stage, 70, 0); // to the right: the one before
    lift(stage);
    await waitFor(() => expect(position()).toBe("第 1 張，共 3 張"));
    // nothing before the first: it comes back
    swipe(stage, 90, 0);
    lift(stage);
    expect(placed(await photo(stage))).toEqual({ x: 0, y: 0, s: 1 });
    expect(position()).toBe("第 1 張，共 3 張");

    // a mouse drag at 1× is not a swipe
    drag(stage, -200, 0);
    expect(position()).toBe("第 1 張，共 3 張");
    // zoomed in, one finger pans (VIEW-119) and the photo stays
    fireEvent.doubleClick(stage, { clientX: 500, clientY: 350 });
    swipe(stage, -100, 0);
    lift(stage);
    expect(placed(await photo(stage))).toEqual({ x: -100, y: 0, s: 2 });
    expect(position()).toBe("第 1 張，共 3 張");
    expect(onClose).not.toHaveBeenCalled();
    expect(moving()).toMatch(/\.lightbox \.stage\[data-ease\] img:not\(\.story-prev\)[^{]*\{[^}]*transition: transform 140ms/);
  });

  it("[VIEW-130] 1× 時單指下滑關閉（10 §3.1）：照片跟著手指並縮小，超過舞台高度的 25% 放開就關閉，不到就回彈；上滑不動", async () => {
    const { stage, onClose } = open();
    const img = await photo(stage);
    swipe(stage, 6, 120); // 120 of 600: under a quarter
    expect(placed(img)).toEqual({ x: 0, y: 120, s: 1 - 0.3 * (120 / 600) });
    lift(stage);
    expect(placed(img)).toEqual({ x: 0, y: 0, s: 1 });
    expect(onClose).not.toHaveBeenCalled();
    swipe(stage, 0, -200);
    expect(placed(img)).toEqual({ x: 0, y: 0, s: 1 });
    lift(stage);
    expect(onClose).not.toHaveBeenCalled();
    swipe(stage, 0, 160);
    lift(stage);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("[VIEW-131] 平移的邊界是照片本身（依比例放進舞台後的矩形），不是舞台的框：直幅與橫幅都不會拖出空白；完整照片載入後舞台不再畫模糊佔位圖", async () => {
    // portrait 3:4 in 800×600 is 450×600; at 2× it is 900×1200 → ±50, ±300
    const a = open(grid(3000, 4000, "abc"));
    const img = await photo(a.stage);
    fireEvent.doubleClick(a.stage, { clientX: 500, clientY: 350 });
    drag(a.stage, 5000, 5000);
    expect(placed(img)).toEqual({ x: 50, y: 300, s: 2 });
    drag(a.stage, -9000, -9000);
    expect(placed(img)).toEqual({ x: -50, y: -300, s: 2 });
    // narrower than the stage after zooming out a step: it gives 48 px and no more, so the hand still gets an
    // answer (E2E-L-001 pans 40 px at 1.5×) and the band is small, not the 218 px the stage-box bounds allowed
    fireEvent.click(screen.getByRole("button", { name: "縮小" }));
    drag(a.stage, 9000, 0);
    expect(placed(img).x).toBe(48);
    expect(placed(img).s).toBeCloseTo(4 / 3);

    // the placeholder is under the photo while it loads, and gone once the whole photo is in: zoomed, it stood
    // unscaled behind the photo as a ghost with a hard edge
    expect(a.stage.style.backgroundImage).toContain("data:image/");
    fireEvent.load(img); // the 512 px thumbnail: still loading
    expect(a.stage.style.backgroundImage).toContain("data:image/");
    fireEvent.load(await waitFor(() => a.stage.querySelector<HTMLImageElement>("img[data-variant='p1024']")!));
    expect(a.stage.style.backgroundImage).toBe("");
  });

  it("[VIEW-132] 橫幅 2:1 的照片：放大 2 倍後上下只能移 ±100，左右 ±400", async () => {
    const { stage } = open(grid(4000, 2000));
    const img = await photo(stage);
    fireEvent.doubleClick(stage, { clientX: 500, clientY: 350 });
    drag(stage, 5000, 5000);
    expect(placed(img)).toEqual({ x: 400, y: 100, s: 2 });
    drag(stage, -9000, -9000);
    expect(placed(img)).toEqual({ x: -400, y: -100, s: 2 });
  });

  it("[VIEW-133] 放大時方向鍵平移照片（一步是舞台的 10%，加 Shift 是 40%），不換張；PageDown／PageUp 換張，1× 時方向鍵仍換張", async () => {
    const { stage } = open();
    const lb = screen.getByTestId("lightbox");
    const img = await photo(stage);
    fireEvent.doubleClick(stage, { clientX: 500, clientY: 350 }); // 2×: ±400, ±300
    fireEvent.keyDown(lb, { key: "ArrowRight" }); // look to the right: the photo moves left
    expect(placed(img)).toEqual({ x: -80, y: 0, s: 2 });
    fireEvent.keyDown(lb, { key: "ArrowDown" });
    expect(placed(img)).toEqual({ x: -80, y: -60, s: 2 });
    fireEvent.keyDown(lb, { key: "ArrowLeft", shiftKey: true });
    expect(placed(img)).toEqual({ x: 240, y: -60, s: 2 });
    fireEvent.keyDown(lb, { key: "ArrowUp", shiftKey: true });
    expect(placed(img)).toEqual({ x: 240, y: 180, s: 2 });
    for (let i = 0; i < 9; i++) fireEvent.keyDown(lb, { key: "ArrowUp" });
    expect(placed(img).y).toBe(300); // and no further than the photo's edge
    expect(stage.hasAttribute("data-ease")).toBe(true);
    expect(position()).toBe("第 1 張，共 3 張");

    fireEvent.keyDown(lb, { key: "PageDown" });
    await waitFor(() => expect(position()).toBe("第 2 張，共 3 張"));
    fireEvent.keyDown(lb, { key: "ArrowRight" }); // 1× again on a new photo
    await waitFor(() => expect(position()).toBe("第 3 張，共 3 張"));
    fireEvent.keyDown(lb, { key: "PageUp" });
    await waitFor(() => expect(position()).toBe("第 2 張，共 3 張"));
  });

  it("[VIEW-134] 縮放比例讀得到（例如 150%，等寬數字、aria-live），1× 時「縮小」與最大時「放大」不可用並說明原因（aria-disabled，不是 disabled）", async () => {
    const { stage } = open();
    await photo(stage);
    const out = screen.getByRole("button", { name: "縮小" });
    const zin = screen.getByRole("button", { name: "放大" });
    const level = screen.getByTestId("lightbox-zoom");
    expect(level.getAttribute("aria-live")).toBe("polite");
    expect(level.className).toContain("tnum");
    expect(level.textContent).toBe(""); // 1×: nothing to say

    const why = (b: HTMLElement) => document.getElementById(b.getAttribute("aria-describedby") ?? "-")?.textContent;
    expect(out.getAttribute("aria-disabled")).toBe("true");
    expect(out.hasAttribute("disabled")).toBe(false);
    expect(why(out)).toBe("已經是完整大小");
    expect(out.title).toBe("已經是完整大小");
    expect(zin.hasAttribute("aria-disabled")).toBe(false);

    fireEvent.click(zin);
    expect(level.textContent).toBe("150%");
    expect(out.hasAttribute("aria-disabled")).toBe(false);
    expect(out.hasAttribute("aria-describedby")).toBe(false);
    for (let i = 0; i < 5; i++) fireEvent.click(zin); // 1.5⁶ > 8: the most
    expect(level.textContent).toBe("800%");
    expect(zin.getAttribute("aria-disabled")).toBe("true");
    expect(why(zin)).toBe("已經放到最大");
    fireEvent.keyDown(screen.getByTestId("lightbox"), { key: "0" });
    expect(level.textContent).toBe("");

    // it fades 1.2 s after the last change, only where motion is welcome; without motion it stays while zoomed
    expect(moving()).toMatch(/\.lb-zoom-level\[data-flip="0"\] \{[^}]*animation: lb-zoom-level-a 1400ms[^}]*\}/);
    expect(moving()).toMatch(/\.lb-zoom-level\[data-flip="1"\] \{[^}]*animation: lb-zoom-level-b 1400ms[^}]*\}/);
    expect(css()).toMatch(/\.lb-zoom-level:empty \{[^}]*display: none;/);
  });

  it("[VIEW-135] 按鈕、鍵盤與雙擊的縮放有 140 ms 的過渡（只在不減少動態時），滾輪、捏合與拖曳立即跟手", async () => {
    const { stage } = open();
    const lb = screen.getByTestId("lightbox");
    await photo(stage);
    expect(stage.hasAttribute("data-ease")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(stage.hasAttribute("data-ease")).toBe(true);
    fireEvent.wheel(stage, { deltaY: -100, clientX: 500, clientY: 350 });
    expect(stage.hasAttribute("data-ease")).toBe(false);
    fireEvent.keyDown(lb, { key: "+" });
    expect(stage.hasAttribute("data-ease")).toBe(true);
    drag(stage, 10, 0);
    expect(stage.hasAttribute("data-ease")).toBe(false);
    fireEvent.doubleClick(stage, { clientX: 500, clientY: 350 });
    expect(stage.hasAttribute("data-ease")).toBe(true);

    const rules = moving();
    expect(rules).toMatch(/\.lightbox \.stage\[data-ease\] img:not\(\.story-prev\), \.lightbox \.stage\[data-ease\] \.lb-crop \{ transition: transform 140ms var\(--ease\); \}/);
    // nowhere outside that block
    expect(css().replace(rules, "")).not.toContain("[data-ease]");
  });
});
