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
  expect(screen.getByTestId("map-no-location").textContent).toBe("沒有位置：20 張"); // the count is still stated
  expect(screen.queryByRole("button", { name: "下載台灣街道圖" })).toBeNull(); // no street map offered for nothing
  expect(box.querySelectorAll("button")).toHaveLength(1);
  fireEvent.click(within(box).getByRole("button", { name: "匯入照片" }));
  expect(s.nav).toHaveBeenCalledWith({ to: "/import" });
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
