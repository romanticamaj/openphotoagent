import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { PhotosPage } from "./PhotosPage";
import { PhotoGrid } from "./PhotoGrid";
import * as timeline from "./timeline";

const fake = vi.hoisted(() => ({
  buckets: vi.fn(), bucket: vi.fn(), videos: vi.fn(), onThisDay: vi.fn(), timeline: vi.fn(),
  items: [] as Array<{ key: string; index: number; start: number; end: number; size: number; lane: number }>,
}));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: { videos: fake.videos, buckets: fake.buckets, bucket: fake.bucket, onThisDay: fake.onThisDay },
}));
vi.mock("../people/FaceOptInCard", () => ({ FaceOptInCard: () => <aside data-testid="faces-optin-card" /> }));
vi.mock("../activity/ActivityHost", () => ({ useActivity: () => ({ data: [] }) }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>, useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => fake.items.slice(0, count), measure: vi.fn(), getTotalSize: () => 350, scrollToIndex: vi.fn(),
  }),
}));
const months = [{ month: "2025-10", count: 3 }, { month: "2024-03", count: 2 }];
const open = (standalone = false) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}>
    {standalone ? <PhotoGrid onOpen={fake.timeline} /> : <PhotosPage />}
  </QueryClientProvider>);
};
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  localStorage.clear();
  fake.items = [];
  fake.buckets.mockResolvedValue({ buckets: months });
  fake.onThisDay.mockResolvedValue({ today: "2026-10-08", groups: [] });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
describe("photo work surface", () => {
  it("[VID-UI-031] someone who has only videos is sent to them, not told that the library is empty", async () => {
    fake.buckets.mockResolvedValue({ buckets: [] });
    fake.videos.mockResolvedValue({ items: [], total: 9, indexed: 9 });
    const page = open(true);
    expect(await screen.findByText("還沒有照片，你的影片在另一頁")).toBeTruthy();
    expect(screen.getByText(/9 部影片/)).toBeTruthy();
    expect(screen.getByText("前往影片")).toBeTruthy();
    page.unmount();
    fake.videos.mockResolvedValue({ items: [], total: 0, indexed: 0 });
    open(true);
    expect(await screen.findByText(i18n.t("viewer.empty"))).toBeTruthy();
    await waitFor(() => expect(fake.videos).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("前往影片")).toBeNull();
  });
  it("[STUDIO-GRID-001] density persists locally and changing it does not clear the selection", async () => {
    const page = open();
    expect(await screen.findByRole("heading", { name: "照片" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "縮圖大小" })).toBeTruthy();
    await screen.findByText("共 5 張");
    expect(screen.getByRole("button", { name: "標準縮圖", pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "小縮圖" }));
    expect(screen.getByTestId("photo-grid").getAttribute("data-density")).toBe("compact");
    page.unmount();
    open();
    expect(screen.getByRole("button", { name: "小縮圖", pressed: true })).toBeTruthy();
    expect((await screen.findByTestId("photo-grid")).getAttribute("data-density")).toBe("compact");
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    fireEvent.click(screen.getByRole("button", { name: "大縮圖" }));
    expect(screen.getByTestId("photo-grid").getAttribute("data-density")).toBe("comfortable");
    write.mockRestore();
  });
  it("[STUDIO-GRID-001] select mode is explicit and keeps its context across layout changes", async () => {
    open();
    await screen.findByText("共 5 張");
    const select = screen.getByRole("button", { name: "選取照片" });
    fireEvent.click(select);
    expect(screen.getByTestId("photo-grid").getAttribute("data-selecting")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "小縮圖" }));
    expect(screen.getByTestId("photo-grid").getAttribute("data-selecting")).toBe("true");
    expect(screen.queryByTestId("timeline-batch")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("photo-grid").getAttribute("data-selecting")).not.toBe("true");
  });
  it("[STUDIO-GRID-002] narrow windows, cached geometry and the month anchor survive a density change", () => {
    expect(timeline).toHaveProperty("timelineSize");
    expect(timeline.timelineSize(390, "standard").target).toBeLessThanOrEqual(120);
    expect(timeline.timelineSize(390, "compact").target).toBeLessThan(timeline.timelineSize(390, "standard").target);
    expect(timeline.timelineSize(1280, "standard").target).toBe(180);
    const a = new timeline.TimelineModel(months, 840, 180, [1000, 400]);
    const b = new timeline.TimelineModel(months, 840, 120, [540, 200]);
    expect(a.height(0)).toBe(1000);
    expect(b.offset(1)).toBe(540);
    expect(timeline.reflowTop(a, b, 1200)).toBeCloseTo(640);
    expect(timeline.reflowTop(b, a, 640)).toBeCloseTo(1200);
    expect(timeline.reflowTop(a, b, 0)).toBe(0);
  });
  it("[STUDIO-GRID-003] delayed and failed requests never masquerade as an empty collection", async () => {
    fake.buckets.mockRejectedValueOnce(new Error("do not echo"));
    open(true);
    expect(screen.queryByRole("status")?.textContent).toContain("正在載入照片");
    expect((await screen.findByRole("alert")).textContent).not.toContain("do not echo");
    fireEvent.click(screen.getByRole("button", { name: "重新載入照片" }));
    await waitFor(() => expect(fake.buckets).toHaveBeenCalledTimes(2));
    await screen.findByTestId("photo-grid");
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("[STUDIO-GRID-003] a failed month is retried separately", async () => {
    fake.items = [{ key: "a", start: 0, end: 350, size: 350, index: 0, lane: 0 }];
    fake.bucket.mockRejectedValueOnce(new Error("month")).mockResolvedValue({ assets: [] });
    open(true);
    expect((await screen.findByRole("alert")).textContent).toMatch(/2025.*10/);
    fireEvent.click(screen.getByRole("button", { name: "重新載入這個月" }));
    await waitFor(() => expect(fake.bucket).toHaveBeenCalledTimes(2));
    expect(fake.buckets).toHaveBeenCalledTimes(1);
  });
  it("[STUDIO-GRID-004] a single anniversary uses the compact layout and leaves the timeline reachable", async () => {
    fake.onThisDay.mockResolvedValue({ today: "2026-10-08", groups: [{ year: 2025, years_ago: 1, photos: [{ asset_id: "demo" }] }] });
    open();
    // read after the photos are on screen, 那年今日 no longer pushes them down: it is a button until pressed
    // (VIEW-161; this test, new in 421ab3b, expected the strip to insert itself above the grid)
    fireEvent.click(await screen.findByRole("button", { name: "那年今日" }));
    expect(document.querySelector(".on-this-day")?.getAttribute("data-years")).toBe("1");
    expect(screen.getByTestId("photo-grid")).toBeTruthy();
    expect(screen.getByTestId("faces-optin-card")).toBeTruthy();
  });
});
