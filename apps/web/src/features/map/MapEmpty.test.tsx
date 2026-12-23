// The map with no located photo (UX audit 155): a world map with nothing on it explained nothing.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ basemap: vi.fn(), nav: vi.fn(), maps: 0 }));
vi.mock("maplibre-gl", () => {
  class Map {
    constructor() { s.maps++; }
    on() { return this; }
    resize() {}
    remove() {}
    getZoom() { return 1; }
    fitBounds() {}
    setMaxZoom() {}
    setStyle() {}
  }
  class Marker {
    setLngLat() { return this; }
    addTo() { return this; }
    remove() {}
  }
  return { Map, Marker };
});
vi.mock("./worker", () => ({}));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api: { basemap: s.basemap } }));
vi.mock("@tanstack/react-router", async (orig) => ({ ...(await orig<typeof import("@tanstack/react-router")>()), useNavigate: () => s.nav }));

import { MapPage } from "./MapPage";

function points(body: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => body })));
}
beforeEach(async () => {
  vi.clearAllMocks();
  s.maps = 0;
  s.basemap.mockResolvedValue({ region: "tw", available: false, bytes: 0, operation_id: null });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  await i18n.changeLanguage("zh-TW");
});
afterEach(() => vi.unstubAllGlobals());
/** the map's own box: the page section carries the same name */
const mapBox = () => document.querySelector<HTMLElement>("div[role=region][aria-label=地圖]")!;
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MapPage /></QueryClientProvider>);

it("[EMPTY-009] 沒有任何照片帶位置時，地圖頁顯示共用的空狀態並說明照片怎麼會有位置，不是一張空的世界地圖", async () => {
  points({ points: [], without_location: 20 });
  show();
  const box = await screen.findByTestId("empty-state");
  expect(within(box).getByRole("heading", { level: 2 }).textContent).toBe("還沒有照片帶有位置");
  expect(box.textContent).toContain("GPS");
  expect(mapBox().hidden).toBe(true); // the blank world is not shown
  // Changed in UX round 156-8 (the reviewer rejected it): this asserted the line 「沒有位置：20 張」 above the empty
  // state, which says the same number in its own sentence two lines below (EMPTY-016).
  expect(screen.queryByTestId("map-no-location")).toBeNull();
  expect(screen.queryByRole("button", { name: "下載台灣街道圖" })).toBeNull(); // no street map offered for nothing
  // Changed in UX round 156-7 (the reviewer rejected it): this asserted one 匯入照片 button here. The library has
  // 20 photos; importing more is not what is missing, and the app has no way to add a place to a photo, so the
  // state is one sentence and no button. The empty library keeps the button (EMPTY-015).
  expect(box.querySelectorAll("button, a")).toHaveLength(0);
  expect(box.querySelector("p")?.textContent).toBe("這 20 張照片的檔案裡都沒有 GPS 位置，所以地圖上沒有東西可以顯示。位置多半來自手機拍的照片。");
  expect(s.nav).not.toHaveBeenCalled();
});

it("[EMPTY-015] 圖庫裡一張照片都沒有時，地圖的空狀態才帶到匯入（UX 稽核 156-7）", async () => {
  points({ points: [], without_location: 0 });
  show();
  const box = await screen.findByTestId("empty-state");
  expect(box.textContent).toContain("匯入後會自動出現在地圖上");
  expect(box.querySelectorAll("button")).toHaveLength(1);
  fireEvent.click(within(box).getByRole("button", { name: "匯入照片" }));
  expect(s.nav).toHaveBeenCalledWith({ to: "/import" });
});

it("[EMPTY-016] 空狀態出現時不再另外寫一行「沒有位置：N 張」（空圖庫時是「0 張」）；有地圖而且有照片沒位置時才寫（UX 稽核 156-8）", async () => {
  points({ points: [], without_location: 0 });
  const empty = show();
  await screen.findByTestId("empty-state");
  expect(screen.queryByTestId("map-no-location")).toBeNull();
  expect(document.body.textContent).not.toContain("沒有位置：");
  empty.unmount();
  // every photo has a place: 「沒有位置：0 張」 is not worth a line either
  points({ points: [{ id: "a", lat: 25, lon: 121.5, ch: null }], without_location: 0 });
  show();
  await waitFor(() => expect(mapBox().hidden).toBe(false));
  expect(screen.queryByTestId("map-no-location")).toBeNull();
});

it("[EMPTY-009] 有帶位置的照片時是地圖，沒有空狀態；載入中也不先閃空狀態", async () => {
  points({ points: [{ id: "a", lat: 25, lon: 121.5, ch: null }], without_location: 3 });
  show();
  expect(screen.queryByTestId("empty-state")).toBeNull(); // still loading
  await waitFor(() => expect(screen.getByTestId("map-no-location").textContent).toBe("沒有位置：3 張"));
  expect(screen.queryByTestId("empty-state")).toBeNull();
  expect(mapBox().hidden).toBe(false);
  expect(s.maps).toBe(1);
});
