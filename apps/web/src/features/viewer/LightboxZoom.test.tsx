// Zoom and pan in the Lightbox (10 §3.2), as an independent reviewer measured them (UX round 156-7): a 200 px drag
// moved the photo 20 px (the browser's own image drag took the pointer), the wheel did nothing for ~450 ms after
// opening, and zooming back out left the photo off-centre.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

vi.mock("../../lib/thumbhash", () => ({ placeholder: () => undefined }));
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
  total: 1,
  ordinal: (p) => p.index,
  at: async (i) => ({ asset: { id: `p${i}`, ch: null, w: 4000, h: 3000, thumbhash: null, taken_at: null, flags: [] } as never, pos: { bucket: 0, index: i } }),
};
/** the stage is 800×600 at (100, 50): its centre is (500, 350) */
const open = () => {
  render(<QueryClientProvider client={new QueryClient()}><Lightbox start={0} grid={grid} onClose={vi.fn()} /></QueryClientProvider>);
  const stage = screen.getByTestId("lightbox-stage");
  stage.getBoundingClientRect = () => ({ left: 100, top: 50, right: 900, bottom: 650, width: 800, height: 600, x: 100, y: 50, toJSON() {} });
  return stage;
};
const photo = (stage: HTMLElement) =>
  waitFor(() => {
    const el = stage.querySelector<HTMLImageElement>("img[data-variant]");
    expect(el).toBeTruthy();
    return el!;
  });
/** translate(x, y) scale(s) of the photo */
const placed = (img: HTMLElement) => {
  const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(img.style.transform);
  expect(m, img.style.transform).toBeTruthy();
  return { x: Number(m![1]), y: Number(m![2]), s: Number(m![3]) };
};
const drag = (on: Element, dx: number, dy: number, init: object = {}) => {
  fireEvent.pointerDown(on, { clientX: 500, clientY: 350, ...init });
  fireEvent.pointerMove(on, { clientX: 500 + dx, clientY: 350 + dy, ...init });
  fireEvent.pointerUp(on, { clientX: 500 + dx, clientY: 350 + dy, ...init });
};
const css = () => readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");

describe("Lightbox zoom and pan", () => {
  it("[VIEW-119] 放大後拖曳照片不被瀏覽器的圖片拖曳搶走：圖片不可拖、舞台抓住指標、放大時 touch-action 為 none、游標是 grab／grabbing", async () => {
    const stage = open();
    const img = await photo(stage);
    // every layer of the photo: the browser does not start its own drag (pointerdown → dragstart → pointercancel)
    for (const el of stage.querySelectorAll("img")) expect(el.getAttribute("draggable")).toBe("false");
    expect(fireEvent.dragStart(img)).toBe(false); // prevented, whatever the attribute's support
    expect(stage.hasAttribute("data-zoomed")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(stage.hasAttribute("data-zoomed")).toBe(true);
    const capture = vi.fn();
    const release = vi.fn();
    stage.setPointerCapture = capture;
    stage.releasePointerCapture = release;
    stage.hasPointerCapture = () => true;
    fireEvent.pointerDown(stage, { clientX: 500, clientY: 350, pointerId: 7 });
    expect(capture).toHaveBeenCalledWith(7);
    expect(stage.hasAttribute("data-dragging")).toBe(true);
    fireEvent.pointerMove(stage, { clientX: 700, clientY: 350, pointerId: 7 });
    expect(placed(img)).toEqual({ x: 200, y: 0, s: 1.5 }); // the whole 200 px, not 20
    fireEvent.pointerUp(stage, { clientX: 700, clientY: 350, pointerId: 7 });
    expect(release).toHaveBeenCalledWith(7);
    expect(stage.hasAttribute("data-dragging")).toBe(false);

    const sheet = css();
    expect(sheet).toMatch(/\.lightbox \.stage\[data-zoomed\] \{[^}]*touch-action: none;[^}]*\}/);
    expect(sheet).toMatch(/\.lightbox \.stage\[data-zoomed\] \{[^}]*cursor: grab;[^}]*\}/);
    expect(sheet).toMatch(/\.lightbox \.stage\[data-dragging\] \{[^}]*cursor: grabbing;[^}]*\}/);
    // not zoomed: the cursor is the page's own
    expect(sheet).not.toMatch(/\.lightbox \.stage \{[^}]*cursor:/);
  });

  it("[VIEW-120] 拖曳有邊界：照片不會被整張拖出舞台，縮小後超出的位移也收回來", async () => {
    const stage = open();
    const img = await photo(stage);
    const zoomIn = screen.getByRole("button", { name: "放大" });
    fireEvent.click(zoomIn); // 1.5×: the photo's box is 1200×900 on an 800×600 stage → ±200, ±150
    drag(stage, 5000, 5000);
    expect(placed(img)).toEqual({ x: 200, y: 150, s: 1.5 });
    drag(stage, -9000, -9000);
    expect(placed(img)).toEqual({ x: -200, y: -150, s: 1.5 });
    // further in, further out; back at 1.5× the offset is within its bounds again
    fireEvent.click(zoomIn); // 2.25× → ±500, ±375
    drag(stage, -9000, -9000);
    expect(placed(img)).toEqual({ x: -500, y: -375, s: 2.25 });
    fireEvent.click(screen.getByRole("button", { name: "縮小" }));
    expect(placed(img)).toEqual({ x: -200, y: -150, s: 1.5 });
  });

  it("[VIEW-121] 滾輪從燈箱出現那一刻就能縮放（不等開啟動畫與圖片載入），以游標位置為中心，並擋下頁面捲動", async () => {
    const stage = open();
    // nothing has loaded and the opening transition would still be running: the event lands on <html>
    expect(stage.querySelector("img[data-variant='p1024']")).toBeNull();
    const taken = !fireEvent.wheel(document.documentElement, { deltaY: -100, clientX: 700, clientY: 350 });
    expect(taken).toBe(true); // preventDefault: a listener that is not passive
    expect(Number(stage.dataset.scale)).toBeCloseTo(1.15);
    const img = await photo(stage);
    // the point under the pointer (200 px right of centre) stays under it: 200 − 200 × 1.15
    expect(placed(img).x).toBeCloseTo(-30);
    expect(placed(img).y).toBeCloseTo(0);
    // on the stage itself, once (not once for the stage and again for the document)
    fireEvent.wheel(stage, { deltaY: -100, clientX: 500, clientY: 350 });
    expect(Number(stage.dataset.scale)).toBeCloseTo(1.15 * 1.15);
    // outside the stage's box, or on a control: not a zoom, and the event is left alone
    expect(fireEvent.wheel(document.documentElement, { deltaY: -100, clientX: 20, clientY: 20 })).toBe(true);
    expect(fireEvent.wheel(screen.getByRole("button", { name: "放大" }), { deltaY: -100, clientX: 500, clientY: 350 })).toBe(true);
    expect(Number(stage.dataset.scale)).toBeCloseTo(1.15 * 1.15);
  });

  it("[VIEW-122] 縮回 1× 時照片回到正中央，不論是雙擊、0、−、滾輪或捏合", async () => {
    const stage = open();
    const img = await photo(stage);
    const zoomIn = screen.getByRole("button", { name: "放大" });
    const away = () => {
      fireEvent.click(zoomIn);
      drag(stage, -15, -6);
      expect(placed(img)).toEqual({ x: -15, y: -6, s: 1.5 });
    };
    const centred = () => expect(placed(img)).toEqual({ x: 0, y: 0, s: 1 });

    away();
    fireEvent.doubleClick(stage, { clientX: 500, clientY: 350 });
    centred();

    away();
    fireEvent.click(screen.getByRole("button", { name: "縮小" }));
    centred();

    away();
    fireEvent.keyDown(screen.getByTestId("lightbox"), { key: "-" });
    centred();

    away();
    fireEvent.keyDown(screen.getByTestId("lightbox"), { key: "0" });
    centred();

    away();
    for (let i = 0; i < 4; i++) fireEvent.wheel(stage, { deltaY: 100, clientX: 620, clientY: 300 });
    centred();

    // two fingers closing: the scale follows their distance, and at 1× the photo is centred
    away();
    fireEvent.pointerDown(stage, { pointerId: 1, pointerType: "touch", clientX: 400, clientY: 350 });
    fireEvent.pointerDown(stage, { pointerId: 2, pointerType: "touch", clientX: 600, clientY: 350 });
    fireEvent.pointerMove(stage, { pointerId: 2, pointerType: "touch", clientX: 700, clientY: 350 });
    expect(placed(img).s).toBeCloseTo(2.25); // 200 px apart → 300 px apart
    fireEvent.pointerMove(stage, { pointerId: 2, pointerType: "touch", clientX: 450, clientY: 350 });
    centred();
    fireEvent.pointerUp(stage, { pointerId: 1, pointerType: "touch" });
    fireEvent.pointerUp(stage, { pointerId: 2, pointerType: "touch" });
  });
});
