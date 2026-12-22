// Touch, the picture's own bounds and the keyboard at zoom in the Lightbox (10 §3.1, §3.2, §3.6), as an independent
// reviewer measured them (UX round 156-8): a pinch from 1× zoomed the whole page, a swipe did nothing, a 4:3 photo
// could be panned until an empty band showed, and → at 3.4× left the photo.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
  // events fired one after another here happen at the same moment: only `timed` below says when (VIEW-147). The
  // real clock between two lines of a test is not part of what they check
  vi.spyOn(Event.prototype, "timeStamp", "get").mockReturnValue(0);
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
/** a finger's event at `t` ms, `dx`, `dy` from the stage's centre */
const timed = (type: "pointerDown" | "pointerMove" | "pointerUp", on: Element, t: number, dx = 0, dy = 0) => {
  const ev = createEvent[type](on, { ...finger, clientX: 500 + dx, clientY: 350 + dy });
  Object.defineProperty(ev, "timeStamp", { value: t });
  fireEvent(on, ev);
};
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

// UX round 156-9, on a phone: the blurred placeholder stood still behind a photo that followed the finger, so a swipe
// showed a second, blurred copy of the same photo where the next one belongs, and a swipe down two overlapping ones
// on a backdrop that stayed opaque.
describe("Lightbox swipes, as one moving layer", () => {
  const lightbox = () => screen.getByTestId("lightbox");
  const neighbour = (stage: HTMLElement) => stage.querySelector<HTMLElement>('[data-testid="lightbox-neighbour"]');

  it("[VIEW-137] 滑動中不另外畫模糊佔位圖（照片已載入時）：它留在原地，照片移開後露出同一張的模糊影像；靜止在 1× 時仍在（VIEW-008），放開後恢復", async () => {
    const { stage } = open(grid(4000, 3000, "abc"));
    const img = await photo(stage);
    // nothing else to show yet: under a photo that has not loaded, the placeholder stays even under a finger
    swipe(stage, -40, 0);
    expect(stage.style.backgroundImage).toContain("data:image/");
    lift(stage);
    fireEvent.load(img);
    expect(stage.style.backgroundImage).toContain("data:image/"); // at rest, loaded, 1×
    swipe(stage, -40, 0);
    expect(stage.style.backgroundImage).toBe("");
    lift(stage);
    expect(stage.style.backgroundImage).toContain("data:image/");
    swipe(stage, 0, 120);
    expect(stage.style.backgroundImage).toBe("");
    lift(stage);
    expect(stage.style.backgroundImage).toContain("data:image/");
  });

  it("[VIEW-138] 左右滑動時旁邊那一張跟著滑進來（它的 512 px 縮圖，底下是它自己的佔位圖），在目前這張的旁邊隔 16 px；下滑、靜止與沒有下一張時不畫", async () => {
    const { stage } = open(grid(4000, 3000, "abc"), 1);
    await photo(stage);
    expect(neighbour(stage)).toBeNull();
    swipe(stage, -60, 0);
    const next = await waitFor(() => {
      expect(neighbour(stage)).toBeTruthy();
      return neighbour(stage)!;
    });
    expect(next.dataset.side).toBe("next");
    expect(next.style.getPropertyValue("--lb-shift")).toBe("-60px");
    expect(next.getAttribute("aria-hidden")).toBe("true");
    expect(next.style.backgroundImage).toContain("data:image/");
    const shot = next.querySelector("img")!;
    expect(shot.getAttribute("src")).toBe("/m/p2/t512");
    expect(shot.getAttribute("alt")).toBe("");
    expect(shot.hasAttribute("data-variant")).toBe(false); // not the photo on show
    fireEvent.pointerMove(stage, { ...finger, clientX: 540, clientY: 350 }); // back across the middle: the one before
    expect(neighbour(stage)!.dataset.side).toBe("prev");
    expect(neighbour(stage)!.style.getPropertyValue("--lb-shift")).toBe("40px");
    expect(neighbour(stage)!.querySelector("img")!.getAttribute("src")).toBe("/m/p0/t512");
    lift(stage); // under 48 px: everything back
    expect(neighbour(stage)).toBeNull();
    expect(position()).toBe("第 2 張，共 3 張");
    swipe(stage, 0, 120);
    expect(neighbour(stage)).toBeNull();
    lift(stage);

    const sheet = css();
    expect(sheet).toMatch(/\.lb-neighbour \{[^}]*position: absolute;[^}]*inset: 0;[^}]*pointer-events: none;[^}]*\}/);
    expect(sheet).toContain('.lb-neighbour[data-side="next"] { transform: translateX(calc(100% + 16px + var(--lb-shift, 0px))); }');
    expect(sheet).toContain('.lb-neighbour[data-side="prev"] { transform: translateX(calc(-100% - 16px + var(--lb-shift, 0px))); }');
  });

  it("[VIEW-139] 下滑時背景跟著變淡：不透明度由 1 降到關閉門檻（舞台高度的 25%）時的 0.4，之後不再更淡；沒過門檻放開就恢復（只在不減少動態時有過渡）", async () => {
    const { stage, onClose } = open();
    await photo(stage);
    const dim = () => lightbox().style.getPropertyValue("--lb-backdrop");
    expect(dim()).toBe("");
    expect(lightbox().hasAttribute("data-pull")).toBe(false);
    swipe(stage, 0, 75); // half way to the mark
    expect(Number(dim())).toBeCloseTo(0.7);
    expect(lightbox().hasAttribute("data-pull")).toBe(true);
    fireEvent.pointerMove(stage, { ...finger, clientX: 500, clientY: 350 + 150 });
    expect(Number(dim())).toBeCloseTo(0.4);
    fireEvent.pointerMove(stage, { ...finger, clientX: 500, clientY: 350 + 400 });
    expect(Number(dim())).toBeCloseTo(0.4);
    fireEvent.pointerMove(stage, { ...finger, clientX: 500, clientY: 350 + 100 });
    lift(stage);
    expect(dim()).toBe("");
    expect(lightbox().hasAttribute("data-pull")).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    swipe(stage, -40, 0); // sideways the backdrop stays
    expect(dim()).toBe("");
    lift(stage);
    expect(css()).toContain(".lightbox[data-pull] { background: color-mix(in srgb, var(--canvas) calc(var(--lb-backdrop, 1) * 100%), transparent); }");
    expect(moving()).toContain(".lightbox:not([data-pull]) { transition: background-color 140ms var(--ease); }");
    expect(css().replace(moving(), "")).not.toMatch(/\.lightbox:not\(\[data-pull\]\)/);
  });

  it("[VIEW-140] 第一張往右、最後一張往左滑時有阻力：照片只移動手指距離的三分之一，放開就回到原位，不換張", async () => {
    const first = open();
    const img = await photo(first.stage);
    swipe(first.stage, 90, 0);
    expect(placed(img)).toEqual({ x: 30, y: 0, s: 1 });
    expect(neighbour(first.stage)).toBeNull();
    fireEvent.pointerMove(first.stage, { ...finger, clientX: 500 - 90, clientY: 350 }); // the other way there is a photo
    expect(placed(img).x).toBe(-90);
    fireEvent.pointerMove(first.stage, { ...finger, clientX: 500 + 90, clientY: 350 });
    lift(first.stage);
    expect(placed(img)).toEqual({ x: 0, y: 0, s: 1 });
    expect(first.stage.hasAttribute("data-ease")).toBe(true);
    expect(position()).toBe("第 1 張，共 3 張");
  });

  it("[VIEW-140] 最後一張往左滑也一樣", async () => {
    const last = open(grid(), 2);
    const img = await photo(last.stage);
    swipe(last.stage, -120, 0);
    expect(placed(img)).toEqual({ x: -40, y: 0, s: 1 });
    lift(last.stage);
    expect(placed(img)).toEqual({ x: 0, y: 0, s: 1 });
    expect(position()).toBe("第 3 張，共 3 張");
  });

  it("[VIEW-141] 放大後照片在某一軸已經比舞台大時，那一軸的邊界就是超出的一半，不再多給 48 px（150% 時 1432 px 的照片在 1392 px 的舞台上露出 28 px 空白）；仍比舞台小的那一軸才有 48 px", async () => {
    // 14:15 in 800×600 is 560×600; at 1.5× it is 840×900: 40 px wider than the stage → ±20, and ±150
    const a = open(grid(2800, 3000));
    const img = await photo(a.stage);
    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    drag(a.stage, 5000, 5000);
    expect(placed(img)).toEqual({ x: 20, y: 150, s: 1.5 });
    drag(a.stage, -9000, -9000);
    expect(placed(img)).toEqual({ x: -20, y: -150, s: 1.5 });
  });

  it("[VIEW-141] 仍比舞台窄的那一軸有 48 px 的餘裕（E2E-L-001 在 1.5× 平移 40 px）", async () => {
    // 3:4 is 450×600; at 1.5× it is 675×900: narrower than the stage → ±48, and ±150
    const b = open(grid(3000, 4000));
    const img = await photo(b.stage);
    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    drag(b.stage, 5000, 5000);
    expect(placed(img)).toEqual({ x: 48, y: 150, s: 1.5 });
  });
});

// UX round 156-10, on a phone: the photo beside came in as a 64×48 stamp, a swipe let go past its mark cut to the next
// photo in one frame, a swipe that began on ‹ › did nothing, and the bar and the filmstrip stayed opaque over the
// page that showed through a pull down.
describe("Lightbox swipes, carried through", () => {
  const lightbox = () => screen.getByTestId("lightbox");
  const neighbour = (stage: HTMLElement) => stage.querySelector<HTMLElement>('[data-testid="lightbox-neighbour"]');
  /** a browser that can say whether less motion was asked for */
  const motion = (reduce: boolean) =>
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: reduce && q.includes("prefers-reduced-motion: reduce"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    }));
  const shift = (stage: HTMLElement) => neighbour(stage)?.style.getPropertyValue("--lb-shift");
  afterEach(() => vi.unstubAllGlobals());

  it("[VIEW-142] 滑動時旁邊那一張和主照片一樣填滿舞台（寬高 100%、object-fit: contain），不是原始大小的 64×48 小圖；轉過 90° 的照片也照舞台的寬高對調", async () => {
    const turned: GridApi = {
      total: 3,
      ordinal: (p) => p.index,
      at: async (i) => ({ asset: { id: `p${i}`, ch: null, w: 4000, h: 3000, rot: i === 2 ? 90 : 0, thumbhash: null, taken_at: null, flags: [] } as never, pos: { bucket: 0, index: i } }),
    };
    const { stage } = open(turned, 1);
    await photo(stage);
    swipe(stage, 60, 0); // the one before: upright
    const before = await waitFor(() => {
      expect(neighbour(stage)).toBeTruthy();
      return neighbour(stage)!.querySelector("img")!;
    });
    expect(before.getAttribute("src")).toBe("/m/p0/t512"); // the thumbnail the Lightbox already preloads, nothing new
    expect(before.style.transform).toBe("");
    fireEvent.pointerMove(stage, { ...finger, clientX: 440, clientY: 350 }); // the one after: a quarter turn
    const after = neighbour(stage)!.querySelector("img")!;
    expect(after.getAttribute("src")).toBe("/m/p2/t512");
    expect(after.style.transform).toBe("translate(-50%, -50%) rotate(90deg)");
    expect(after.style.maxWidth).toBe("none");
    lift(stage);
    // the stage's own rule gives it object-fit: contain and its place; here it takes the whole pane
    expect(css()).toMatch(/\.lightbox \.stage img \{[^}]*object-fit: contain;/);
    expect(css()).toContain(".lightbox .stage .lb-neighbour img { width: 100%; height: 100%; }");
  });

  it("[VIEW-143] 放開超過門檻時兩張一起滑到底（這一張到 ∓(寬+16)、旁邊那張到 0，180 ms ease-out）之後才換張，換張後不再有另一次滑入；不到門檻兩張一起回去；減少動態時立即換", async () => {
    motion(false);
    const { stage } = open(grid(4000, 3000, "abc"), 1);
    const img = await photo(stage);
    swipe(stage, -60, 0);
    lift(stage);
    // one frame after the finger is gone: still this photo, on its way out, the next on its way to the middle
    expect(position()).toBe("第 2 張，共 3 張");
    expect(stage.hasAttribute("data-settle")).toBe(true);
    expect(placed(img)).toEqual({ x: -816, y: 0, s: 1 });
    expect(neighbour(stage)!.dataset.side).toBe("next");
    expect(shift(stage)).toBe("-816px"); // 100% + 16 px − 816 px = 0
    await waitFor(() => expect(position()).toBe("第 3 張，共 3 張"));
    await waitFor(() => expect(neighbour(stage)).toBeNull());
    expect(stage.hasAttribute("data-settle")).toBe(false);
    expect(placed(await photo(stage))).toEqual({ x: 0, y: 0, s: 1 });
    expect(stage.hasAttribute("data-dir")).toBe(false); // it slid in under the finger: not a second time

    // to the right, the same the other way
    swipe(stage, 70, 0);
    lift(stage);
    expect(placed(await photo(stage)).x).toBe(816);
    expect(shift(stage)).toBe("816px");
    await waitFor(() => expect(position()).toBe("第 2 張，共 3 張"));
    await waitFor(() => expect(neighbour(stage)).toBeNull());

    // short of the mark: both go back, the neighbour to its side of the stage, and it is there until it has
    swipe(stage, -40, 0);
    lift(stage);
    expect(placed(await photo(stage))).toEqual({ x: 0, y: 0, s: 1 });
    expect(stage.hasAttribute("data-settle")).toBe(true);
    expect(neighbour(stage)!.dataset.side).toBe("next");
    expect(shift(stage)).toBe("0px");
    await waitFor(() => expect(neighbour(stage)).toBeNull());
    expect(stage.hasAttribute("data-settle")).toBe(false);
    expect(position()).toBe("第 2 張，共 3 張");

    const rules = moving();
    expect(rules).toContain(".lightbox .stage[data-settle] img:not(.story-prev), .lightbox .stage[data-settle] .lb-crop, .lightbox .stage[data-settle] .lb-neighbour { transition: transform 180ms var(--ease-out); }");
    expect(css().replace(rules, "")).not.toContain("[data-settle]");
  });

  it("[VIEW-143] 減少動態時放開就換張，沒有滑動的過程", async () => {
    motion(true);
    const { stage } = open(grid(), 1);
    await photo(stage);
    swipe(stage, -60, 0);
    lift(stage);
    expect(position()).toBe("第 3 張，共 3 張");
    expect(stage.hasAttribute("data-settle")).toBe(false);
    swipe(stage, 40, 0);
    lift(stage);
    expect(stage.hasAttribute("data-settle")).toBe(false);
    expect(neighbour(stage)).toBeNull();
  });

  it("[VIEW-144] 滑動還沒結束時再滑一次不會被吃掉：前一次立刻完成，第二次從換好的那一張開始", async () => {
    motion(false);
    const { stage } = open();
    await photo(stage);
    swipe(stage, -60, 0);
    lift(stage);
    expect(position()).toBe("第 1 張，共 3 張");
    fireEvent.pointerDown(stage, { ...finger, clientX: 500, clientY: 350 });
    expect(position()).toBe("第 2 張，共 3 張"); // the first one is done at once
    expect(stage.hasAttribute("data-settle")).toBe(false); // and the finger is followed without easing
    fireEvent.pointerMove(stage, { ...finger, clientX: 470, clientY: 350 });
    fireEvent.pointerMove(stage, { ...finger, clientX: 440, clientY: 350 });
    lift(stage);
    await waitFor(() => expect(position()).toBe("第 3 張，共 3 張"));
    // …and exactly one photo each: the first swipe's timer does not fire a second time
    await new Promise((r) => setTimeout(r, 250));
    expect(position()).toBe("第 3 張，共 3 張");
  });

  it("[VIEW-145] 觸控螢幕上不畫照片兩側的 ‹ ›（從它們開始的滑動原本沒有反應；滑動、鍵盤與縮圖列仍可換張），滑鼠時照舊", async () => {
    const { stage } = open();
    await photo(stage);
    const prev = screen.getByRole("button", { name: "上一張" });
    const next = screen.getByRole("button", { name: "下一張" });
    expect(prev.classList.contains("lb-step")).toBe(true);
    expect(next.classList.contains("lb-step")).toBe(true);
    expect(stage.querySelectorAll(".lb-step")).toHaveLength(2);
    const sheet = css();
    expect(sheet).toContain("@media (pointer: coarse) { /* lightbox swipe */ .lightbox .stage > .lb-step { display: none; } }");
    expect(sheet.match(/\.lb-step[^{}]*\{[^}]*display: none/g)).toHaveLength(1); // hidden nowhere else
    fireEvent.click(next);
    await waitFor(() => expect(position()).toBe("第 2 張，共 3 張"));
  });

  it("[VIEW-146] 下滑時燈箱自己的工具列、縮圖列與 ‹ › 跟著背景一起淡出（同一個進度：到關閉門檻時為 0），放開沒過門檻就恢復（只在不減少動態時有過渡）", async () => {
    const { stage } = open();
    await photo(stage);
    const pull = () => lightbox().style.getPropertyValue("--lb-pull");
    expect(pull()).toBe("");
    swipe(stage, 0, 75); // half way to the mark: the backdrop is at 0.7 (VIEW-139)
    expect(Number(pull())).toBeCloseTo(0.5);
    fireEvent.pointerMove(stage, { ...finger, clientX: 500, clientY: 350 + 400 });
    expect(Number(pull())).toBe(1);
    fireEvent.pointerMove(stage, { ...finger, clientX: 500, clientY: 350 + 100 });
    lift(stage);
    expect(pull()).toBe("");
    swipe(stage, -40, 0); // sideways the bar stays
    expect(pull()).toBe("");
    lift(stage);
    expect(css()).toContain(".lightbox[data-pull] :is(.lb-bar, .filmstrip, .lb-step, .lb-zoom-level) { opacity: calc(1 - var(--lb-pull, 0)); }");
    expect(moving()).toContain(".lightbox:not([data-pull]) :is(.lb-bar, .filmstrip, .lb-step) { transition: opacity 140ms var(--ease); }");
  });

  it("[VIEW-147] 下滑的甩動也關閉：放開前 80 ms 內向下的速度超過 0.5 px/ms 且已移動 60 px 以上就關，不必到舞台高度的 25%；慢慢拖同樣距離、甩得快但不到 60 px、最後往回拉都不關", async () => {
    const { stage, onClose } = open();
    const img = await photo(stage);
    // slow: 100 of 600 px in 400 ms, the last 80 ms at 0.17 px/ms
    timed("pointerDown", stage, 1000);
    timed("pointerMove", stage, 1200, 0, 60);
    timed("pointerMove", stage, 1340, 0, 90);
    timed("pointerMove", stage, 1380, 0, 100);
    timed("pointerUp", stage, 1400, 0, 100);
    expect(onClose).not.toHaveBeenCalled();
    expect(placed(img)).toEqual({ x: 0, y: 0, s: 1 });
    // fast but short: 40 px in 40 ms
    timed("pointerDown", stage, 2000);
    timed("pointerMove", stage, 2020, 0, 20);
    timed("pointerMove", stage, 2040, 0, 40);
    timed("pointerUp", stage, 2045, 0, 40);
    expect(onClose).not.toHaveBeenCalled();
    // down 140 px, then back up fast: the finger was leaving the other way
    timed("pointerDown", stage, 3000);
    timed("pointerMove", stage, 3200, 0, 140);
    timed("pointerMove", stage, 3230, 0, 120);
    timed("pointerMove", stage, 3260, 0, 100);
    timed("pointerUp", stage, 3265, 0, 100);
    expect(onClose).not.toHaveBeenCalled();
    // held still before letting go: what it did 300 ms ago is not a flick
    timed("pointerDown", stage, 4000);
    timed("pointerMove", stage, 4030, 0, 50);
    timed("pointerMove", stage, 4060, 0, 100);
    timed("pointerUp", stage, 4400, 0, 100);
    expect(onClose).not.toHaveBeenCalled();
    // a flick: 100 px in 70 ms (1.4 px/ms), under the 150 px a slow drag needs
    timed("pointerDown", stage, 5000);
    timed("pointerMove", stage, 5030, 0, 50);
    timed("pointerMove", stage, 5060, 0, 100);
    timed("pointerUp", stage, 5070, 0, 100);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("[VIEW-148] 左右的規則不變且與甩動一致：甩得再快，不到 48 px 不換張；60 px 的甩動換張", async () => {
    const { stage, onClose } = open();
    await photo(stage);
    timed("pointerDown", stage, 1000);
    timed("pointerMove", stage, 1010, -20, 0);
    timed("pointerMove", stage, 1020, -40, 0);
    timed("pointerUp", stage, 1025, -40, 0);
    expect(position()).toBe("第 1 張，共 3 張");
    timed("pointerDown", stage, 2000);
    timed("pointerMove", stage, 2020, -30, 0);
    timed("pointerMove", stage, 2040, -60, 0);
    timed("pointerUp", stage, 2045, -60, 0);
    await waitFor(() => expect(position()).toBe("第 2 張，共 3 張"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("[VIEW-149] 橫放的手機（視窗高度不到 480 px）不畫縮圖列：照片用到工具列以下的全部高度，提示訊息回到底邊；工具列照舊", () => {
    const sheet = css();
    const from = sheet.indexOf("@media (max-height: 479px) { /* lightbox landscape */");
    expect(from).toBeGreaterThan(-1);
    const rule = sheet.slice(from, sheet.indexOf("/* end lightbox landscape */", from));
    expect(rule).toContain(".lightbox { grid-template-rows: 48px 1fr; }");
    expect(rule).toContain(".lightbox .filmstrip { display: none; }");
    expect(rule).toContain(".lightbox .toast { bottom: 16px; }");
    expect(rule).not.toContain(".lb-bar");
    // after the sheet's own rows and toast, so it wins at the same specificity
    expect(from).toBeGreaterThan(sheet.indexOf("grid-template-rows: 48px 1fr 88px;"));
    expect(from).toBeGreaterThan(sheet.indexOf(".lightbox .toast { bottom: 104px; }"));
  });
  it("[VIEW-154] 回歸：甩動的速度看最後一次移動之前的 100 ms，不是放開之前：最後一次移動到放開之間停 50 ms 仍關閉；140 px、185 ms、越來越慢的甩動也關閉（原本前者只有一半機會、後者從不關閉）", async () => {
    const { stage, onClose } = open();
    await photo(stage);
    // 130 px in 80 ms, then 50 ms before the finger is seen to leave
    timed("pointerDown", stage, 1000);
    timed("pointerMove", stage, 1020, 0, 30);
    timed("pointerMove", stage, 1040, 0, 65);
    timed("pointerMove", stage, 1060, 0, 100);
    timed("pointerMove", stage, 1080, 0, 130);
    timed("pointerUp", stage, 1130, 0, 130);
    expect(onClose).toHaveBeenCalledTimes(1);
    // slowing down: 1.05 px/ms at first, 0.48 at the end; 0.58 over the 100 ms before the last move
    timed("pointerDown", stage, 2000);
    for (const [t, y] of [[20, 21], [40, 41], [60, 59], [80, 76], [100, 91], [120, 105], [140, 117], [160, 128], [185, 140]]) timed("pointerMove", stage, 2000 + t, 0, y);
    timed("pointerUp", stage, 2190, 0, 140);
    expect(onClose).toHaveBeenCalledTimes(2);
    // two samples only, 20 ms before the lift
    timed("pointerDown", stage, 3000);
    timed("pointerMove", stage, 3040, 0, 60);
    timed("pointerMove", stage, 3080, 0, 130);
    timed("pointerUp", stage, 3100, 0, 130);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("[VIEW-164] 回歸：收尾很慢的甩動也關閉：140 px、205 ms，最後 100 ms 只剩 0.28 px/ms，但整個手勢平均 0.68 px/ms；900 ms 拖 140 px 仍不關", async () => {
    const { stage, onClose } = open();
    await photo(stage);
    timed("pointerDown", stage, 1000);
    for (const [t, y] of [[20, 30], [40, 55], [60, 76], [80, 93], [100, 106], [120, 116], [140, 124], [160, 130], [180, 135], [205, 140]]) timed("pointerMove", stage, 1000 + t, 0, y);
    timed("pointerUp", stage, 1215, 0, 140);
    expect(onClose).toHaveBeenCalledTimes(1);
    // the same distance as a drag: nine tenths of a second, steady
    timed("pointerDown", stage, 3000);
    for (let i = 1; i <= 14; i++) timed("pointerMove", stage, 3000 + i * 64, 0, i * 10);
    timed("pointerUp", stage, 3910, 0, 140);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("[VIEW-155] 甩動要大致垂直（|dy| > 1.5×|dx|）才關閉；斜向的快速滑動、900 ms 拖 100 px、停了 100 ms 才放開都不關", async () => {
    const { stage, onClose } = open();
    const img = await photo(stage);
    // down and across: 105 px down, 80 px sideways in 60 ms
    timed("pointerDown", stage, 1000);
    timed("pointerMove", stage, 1020, 30, 40);
    timed("pointerMove", stage, 1040, 60, 80);
    timed("pointerMove", stage, 1060, 80, 105);
    timed("pointerUp", stage, 1065, 80, 105);
    expect(onClose).not.toHaveBeenCalled();
    expect(placed(img)).toEqual({ x: 0, y: 0, s: 1 });
    // a slow drag: 100 px over 900 ms
    timed("pointerDown", stage, 2000);
    for (let i = 1; i <= 9; i++) timed("pointerMove", stage, 2000 + i * 100, 0, Math.round((i * 100) / 9));
    timed("pointerUp", stage, 2910, 0, 100);
    expect(onClose).not.toHaveBeenCalled();
    // fast, then still for 100 ms: the finger had stopped
    timed("pointerDown", stage, 4000);
    timed("pointerMove", stage, 4030, 0, 50);
    timed("pointerMove", stage, 4060, 0, 100);
    timed("pointerUp", stage, 4160, 0, 100);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("[VIEW-156] 手指拖著照片時瀏覽器不自己捲動或甩動：touchmove 以非 passive 監聽，拖曳中 preventDefault，放開後不再攔；舞台 touch-action: none", async () => {
    const add = vi.spyOn(document, "addEventListener");
    const { stage } = open();
    await photo(stage);
    const heard = add.mock.calls.find((c) => c[0] === "touchmove");
    add.mockRestore();
    expect(heard, "touchmove is listened to").toBeTruthy();
    expect(heard![2]).toMatchObject({ passive: false });
    const touchmove = () => {
      const ev = new Event("touchmove", { bubbles: true, cancelable: true });
      stage.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(touchmove()).toBe(false); // no finger on the photo: the page's own
    fireEvent.pointerDown(stage, { ...finger, clientX: 500, clientY: 350 });
    expect(touchmove()).toBe(true);
    fireEvent.pointerMove(stage, { ...finger, clientX: 500, clientY: 420 });
    expect(touchmove()).toBe(true);
    lift(stage);
    expect(touchmove()).toBe(false);
    expect(css()).toMatch(/\.lightbox \.stage \{[^}]*touch-action: none;/);
  });

  it("[VIEW-157] 橫放的手機（高度不到 480 px）工具列不換行、不擠掉張數：改用窄版工具列，「資訊」只畫圖示但名稱仍在，觸控時按鈕 44 px", async () => {
    const sheet = css();
    const from = sheet.indexOf("@media (max-height: 479px) { /* lightbox landscape bar */");
    expect(from).toBeGreaterThan(-1);
    const rule = sheet.slice(from, sheet.indexOf("/* end lightbox landscape bar */", from));
    expect(rule).toMatch(/\.lb-bar > button[^{]*\{[^}]*white-space: nowrap;/);
    expect(rule).toMatch(/\.lb-bar \.lb-info-word \{[^}]*clip-path: inset\(50%\);/);
    expect(rule).toContain(".lb-bar .lb-info-icon { display: block; }");
    expect(rule).toMatch(/@media \(pointer: coarse\) \{[^}]*min-width: 44px; min-height: var\(--control-lg\);/); // 44 px (SHELL-012)
    expect(sheet).toContain(".lb-info-icon { display: none; }");
    // the menu bar of a phone, by height too
    const asked: string[] = [];
    vi.stubGlobal("matchMedia", (q: string) => {
      asked.push(q);
      return { matches: q.includes("max-height: 479px"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
    });
    try {
      const { stage } = open();
      await photo(stage);
      expect(asked.some((q) => q.includes("max-height: 479px") && q.includes("max-width: 639px"))).toBe(true);
      expect(document.querySelector(".lb-bar")?.getAttribute("data-narrow")).toBe("true");
      const info = screen.getByRole("button", { name: "資訊" });
      expect(info.querySelector("svg.lb-info-icon[aria-hidden='true']")).toBeTruthy();
      expect(info.querySelector(".lb-info-word")?.textContent).toBe("資訊");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
