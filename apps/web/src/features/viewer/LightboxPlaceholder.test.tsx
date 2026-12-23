// The Lightbox's blurred placeholder (audit round 153): a ThumbHash is ~32 px on its long side, so its shape is only
// near the photo's, and painted "contain" it stood ~20 px wider than the photo, as colour bands at both sides.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
import { shapedPlaceholder } from "./stagePlaceholder";

const grid = (thumbhash: string | null, w: number | null = 4000, h: number | null = 3000): GridApi => ({
  total: 1,
  ordinal: (p) => p.index,
  at: async (i) => ({ asset: { id: `p${i}`, ch: null, w, h, thumbhash, taken_at: null, flags: [] } as never, pos: { bucket: 0, index: i } }),
});
const show = (g: GridApi) => render(<QueryClientProvider client={new QueryClient()}><Lightbox start={0} grid={g} onClose={vi.fn()} /></QueryClientProvider>);
afterEach(() => vi.unstubAllGlobals());

describe("the Lightbox placeholder", () => {
  it("[VIEW-098] the blurred placeholder is drawn in the photo's own shape, so it sits exactly under the photo", async () => {
    const url = shapedPlaceholder(PNG, 4000, 3000)!;
    expect(url.startsWith("data:image/svg+xml")).toBe(true);
    expect(url).toContain("viewBox='0 0 4000 3000'");
    // the ThumbHash stretched to that shape, not fitted inside it
    expect(url).toContain(`href='${PNG}' width='4000' height='3000' preserveAspectRatio='none'`);
    expect(url).not.toMatch(/[<>"#]/); // safe inside url("…")
    // nothing to shape with: the ThumbHash as it is
    expect(shapedPlaceholder(PNG, null, 3000)).toBe(PNG);
    expect(shapedPlaceholder(PNG, 0, 0)).toBe(PNG);
    expect(shapedPlaceholder(undefined, 4, 3)).toBeUndefined();

    show(grid("abc"));
    const stage = screen.getByTestId("lightbox-stage");
    await waitFor(() => expect(stage.style.backgroundImage).toContain("data:image/svg+xml"));
    expect(stage.style.backgroundImage).toContain("viewBox='0 0 4000 3000'");
    expect(stage.style.backgroundImage).toContain("data:image/png"); // still the ThumbHash (VIEW-008)
    expect(stage.style.backgroundSize).toBe("contain");
  });

  it("[VIEW-099] the filmstrip is centred while it fits and scrolls from its start when it does not; on a phone 資訊 takes 55% and the photo stays above it", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");
    // auto margins centre the row and collapse when it overflows (justify-content: center would cut its start off)
    expect(css).toContain(".lightbox .filmstrip > :first-child { margin-left: auto; }");
    expect(css).toContain(".lightbox .filmstrip > :last-child { margin-right: auto; }");
    const phone = css.slice(css.lastIndexOf("@media (max-width: 639px) {", css.indexOf(".lightbox .info { grid-column: 1;")));
    expect(phone).toContain("max-height: 55dvh;");
    expect(phone).not.toContain("62dvh");
    expect(phone).toContain(".lightbox:has(> .info) .stage { margin-bottom: 55dvh; }");
    expect(css).toMatch(/\.lightbox \.info \{[^}]*overflow: auto;/); // its own scroll
  });

  it("[VIEW-118] 回歸：放大後的拖曳不靠舞台自己收到事件：開啟的轉場還在跑時舞台不被 hit-test，按下的事件落在對話框或 <html> 上，照片仍然跟著移動；按在工具列上不算（E2E-L-001 在第 6 輪後 3 次失敗 2 次）", async () => {
    show(grid(null));
    const stage = screen.getByTestId("lightbox-stage");
    stage.getBoundingClientRect = () => ({ left: 100, top: 50, right: 900, bottom: 650, width: 800, height: 600, x: 100, y: 50, toJSON() {} });
    const img = await waitFor(() => {
      const el = stage.querySelector<HTMLElement>("img[data-variant]");
      expect(el).toBeTruthy();
      return el!;
    });
    const zoomIn = screen.getByRole("button", { name: "放大" });
    fireEvent.click(zoomIn);
    expect(stage.dataset.scale).toBe("1.5");
    const drag = (on: Element, dx: number, dy: number) => {
      fireEvent.pointerDown(on, { clientX: 500, clientY: 350 });
      fireEvent.pointerMove(document.documentElement, { clientX: 500 + dx, clientY: 350 + dy });
      fireEvent.pointerUp(document.documentElement, { clientX: 500 + dx, clientY: 350 + dy });
    };
    // the press lands on <html>: the stage is a snapshot for the moment
    drag(document.documentElement, 40, 20);
    expect(img.style.transform).toContain("translate(40px, 20px) scale(1.5)");
    // …or on the dialog behind it
    drag(screen.getByTestId("lightbox"), 10, 5);
    expect(img.style.transform).toContain("translate(50px, 25px) scale(1.5)");
    // on the stage itself, as before
    drag(stage, -50, -25);
    expect(img.style.transform).toContain("translate(0px, 0px) scale(1.5)");
    // a press on a control is that control's, wherever it is
    drag(zoomIn, 30, 30);
    expect(img.style.transform).toContain("translate(0px, 0px)");
    // outside the stage's box nothing is dragged
    fireEvent.pointerDown(document.documentElement, { clientX: 20, clientY: 20 });
    fireEvent.pointerMove(document.documentElement, { clientX: 60, clientY: 60 });
    fireEvent.pointerUp(document.documentElement);
    expect(img.style.transform).toContain("translate(0px, 0px)");
  });
});
