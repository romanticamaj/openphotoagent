// The page's half of coming back from the viewer (VIEW-150): which photo the timeline is told to return to.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GridApi, GridPos } from "./PhotoGrid";

const seen = vi.hoisted(() => ({
  grid: null as null | { focusAsset?: string | null; onOpen: (pos: GridPos, api: GridApi) => void },
  close: null as null | ((id: string | null) => void),
}));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: { buckets: async () => ({ buckets: [{ month: "2024-12", count: 40 }] }) },
}));
vi.mock("./PhotoGrid", () => ({
  PhotoGrid: (props: NonNullable<typeof seen.grid>) => {
    seen.grid = props;
    return <div data-testid="grid" data-back={props.focusAsset ?? ""} />;
  },
}));
vi.mock("./Lightbox", () => ({
  Lightbox: ({ onClose }: { onClose: (id: string | null) => void }) => {
    seen.close = onClose;
    return <div data-testid="viewer" />;
  },
}));
vi.mock("../memories/OnThisDay", () => ({ OnThisDay: () => null, memoryGrid: () => null }));
vi.mock("../people/FaceOptInCard", () => ({ FaceOptInCard: () => null }));

import { PhotosPage } from "./PhotosPage";

const api: GridApi = { total: 40, ordinal: (p) => p.index, at: async () => null };

describe("the photos page when the viewer closes", () => {
  beforeEach(() => {
    seen.grid = null;
    seen.close = null;
  });

  it("[VIEW-153] 回歸：同一張照片上關第二次也算一次新的返回：開啟燈箱時忘掉上次返回的照片，關閉時再告訴時間軸（原本值沒變，時間軸不再捲過去）", async () => {
    render(<QueryClientProvider client={new QueryClient()}><PhotosPage /></QueryClientProvider>);
    const back = () => screen.getByTestId("grid").dataset.back;
    await waitFor(() => expect(seen.grid).toBeTruthy());
    act(() => seen.grid!.onOpen({ bucket: 0, index: 0 }, api));
    await screen.findByTestId("viewer");
    act(() => seen.close!("p19"));
    expect(back()).toBe("p19");
    expect(screen.queryByTestId("viewer")).toBeNull();
    // scrolled away by hand, the first photo opened again
    act(() => seen.grid!.onOpen({ bucket: 0, index: 0 }, api));
    await screen.findByTestId("viewer");
    expect(back()).toBe("");
    act(() => seen.close!("p19"));
    expect(back()).toBe("p19");
  });
});
