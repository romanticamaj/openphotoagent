// The two banners above the timeline (the face hint and 那年今日) and where the photos are (an independent review:
// they came 50 and 250 ms after the first photos and pushed the grid from 140 to 184 to 226 px on every load).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

type Face = { enabled: boolean; prompt_dismissed: boolean };
const s = vi.hoisted(() => ({
  face: null as null | Promise<unknown>,
  memories: { today: "2026-12-22", scope: "day", groups: [] as unknown[] },
}));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    buckets: async () => ({ buckets: [{ month: "2024-12", count: 40 }] }),
    faceSettings: () => s.face,
    onThisDay: async () => s.memories,
  },
}));
vi.mock("./PhotoGrid", () => ({ PhotoGrid: () => <div data-testid="grid" /> }));
vi.mock("./Lightbox", () => ({ Lightbox: () => <div data-testid="viewer" /> }));
vi.mock("../people/FaceOptInCard", () => ({ FaceOptInCard: () => <aside data-testid="faces-optin-card" /> }));

import { PhotosPage } from "./PhotosPage";

const year = { year: 2025, years_ago: 1, photos: ["a", "b", "c", "d"].map((asset_id) => ({ asset_id, ch: null, taken_at: null })) };
const page = (qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) =>
  render(<QueryClientProvider client={qc}><PhotosPage /></QueryClientProvider>);
/** the timeline's box is kept out of sight until the banners above it are decided */
const held = () => screen.getByTestId("grid").parentElement!.hasAttribute("data-held");
const card = () => screen.queryByTestId("faces-optin-card");
const strip = () => document.querySelector("section.on-this-day");
const off: Face = { enabled: false, prompt_dismissed: false };

describe("the banners above the timeline do not move the photos", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh-TW");
    s.face = Promise.resolve(off);
    s.memories = { today: "2026-12-22", scope: "day", groups: [] };
    window.localStorage.clear();
  });

  it("[VIEW-159] 回歸：人臉提示決定之前時間軸先不露出，決定後提示與時間軸一起出現（原本提示晚 50 ms 出現，把照片往下推 44 px）", async () => {
    let answer: (v: Face) => void = () => undefined;
    s.face = new Promise<Face>((r) => (answer = r));
    page();
    expect(held()).toBe(true);
    expect(card()).toBeNull();
    answer(off);
    await waitFor(() => expect(card()).toBeTruthy());
    expect(held()).toBe(false);
  });

  it("[VIEW-160] 人臉設定回得慢時時間軸不會一直等：約 300 ms 後露出，之後才到的提示這次不插在照片上方", async () => {
    let answer: (v: Face) => void = () => undefined;
    s.face = new Promise<Face>((r) => (answer = r));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    page(qc);
    expect(held()).toBe(true);
    await waitFor(() => expect(held()).toBe(false), { timeout: 2000 });
    answer(off);
    await waitFor(() => expect(qc.getQueryData(["face-settings"])).toEqual(off));
    await Promise.resolve();
    expect(card()).toBeNull();
  });

  it("[VIEW-161] 回歸：那年今日在照片出現之後才到時不插在上方（原本再推 42 px），改成浮在時間軸上的一顆按鈕；按下才展開。已經有資料（回到這一頁）時照舊直接顯示", async () => {
    s.memories.groups = [year];
    const first = page();
    await waitFor(() => expect(held()).toBe(false));
    const pill = await screen.findByRole("button", { name: "那年今日" }, { timeout: 2000 });
    expect(pill.className).toContain("otd-pill");
    expect(pill.getAttribute("aria-expanded")).toBe("false");
    expect(strip()).toBeNull();
    fireEvent.click(pill);
    expect(strip()).toBeTruthy();
    expect(screen.getByRole("heading", { name: "那年今日" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "那年今日" })).toBeNull();
    first.unmount();
    // the page again, its memories already read: in its place from the first frame
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["on-this-day"], s.memories);
    page(qc);
    expect(strip()).toBeTruthy();
    expect(screen.queryByRole("button", { name: "那年今日" })).toBeNull();
  });

  it("[VIEW-163] 回歸：橫放的手機上，單張或精簡樣式的回憶也不顯示（那些樣式的選擇器較具體，原本蓋過了隱藏規則）", () => {
    const css = readFileSync(`${process.cwd()}/src/features/viewer/photo-desk.css`, "utf-8").replace(/\s+/g, " ");
    const low = css.slice(css.indexOf("@media (max-height: 479px) { /* desk landscape */"));
    const block = low.slice(0, low.indexOf("/* end desk landscape */"));
    for (const variant of ["data-single", "data-compact", "data-years"]) expect(block).toMatch(new RegExp(`\\.photo-desk \\.on-this-day\\[${variant}\\][^{]*\\{ display: none; \\}`));
  });

  it("[VIEW-162] 樣式：等待中的時間軸不可見但佔位；浮動按鈕不佔版面，動態只在 no-preference；橫放的手機（高度不到 480 px）兩個橫幅與按鈕都不顯示", () => {
    const css = readFileSync(`${process.cwd()}/src/features/viewer/photo-desk.css`, "utf-8").replace(/\s+/g, " ");
    expect(css).toContain(".desk-scroll[data-held] { visibility: hidden; }");
    expect(css).toMatch(/\.photo-desk \.otd-pill \{[^}]*position: absolute;/);
    const low = css.slice(css.indexOf("@media (max-height: 479px) { /* desk landscape */"));
    expect(low.startsWith("@media")).toBe(true);
    expect(low.slice(0, low.indexOf("/* end desk landscape */"))).toContain(
      '.photo-desk [data-testid="faces-optin-card"], .photo-desk .on-this-day, .photo-desk .otd-pill { display: none; }',
    );
    const anim = css.indexOf("animation: otd-pill-in");
    expect(anim).toBeGreaterThan(-1);
    expect(css.lastIndexOf("@media (prefers-reduced-motion: no-preference)", anim)).toBeGreaterThan(css.lastIndexOf("} }", anim));
  });
});
