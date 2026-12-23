// The albums page with nothing in it (UX audit 155): the shared empty state, not a dashed box without a title.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ albums: vi.fn(), nav: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({ ...(await orig<typeof import("../../lib/api")>()), api: { albums: s.albums } }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => s.nav,
}));

import { AlbumsPage } from "./AlbumsPage";

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage("zh-TW");
});
const show = () => render(<QueryClientProvider client={new QueryClient()}><AlbumsPage /></QueryClientProvider>);

it("[EMPTY-008] 相簿頁還沒有任何收藏或相簿：共用的空狀態（圖示、標題、一句說明、一個主要動作），不是虛線框", async () => {
  s.albums.mockResolvedValue({ albums: [{ id: "fav", kind: "favorites", name: "", count: 0, cover: null }] });
  show();
  const wrap = await screen.findByTestId("albums-empty");
  const box = within(wrap).getByTestId("empty-state");
  expect(within(box).getByRole("heading", { level: 2 }).textContent).toBe("還沒有收藏或相簿");
  // the library may be full of photos: the sentence says how an album starts, not that there are no photos (UX 稽核 156)
  expect(box.textContent).toContain("在任何照片上按 ★ 或「加入相簿」，它們就會出現在這裡。");
  expect(box.textContent).not.toContain("還沒有照片");
  expect(box.querySelector("svg")!.getAttribute("width")).toBe("48");
  expect(wrap.className).not.toContain("album-empty"); // the dashed box is gone
  expect(box.querySelectorAll("button")).toHaveLength(1);
  fireEvent.click(within(box).getByRole("button", { name: "到照片挑選" }));
  expect(s.nav).toHaveBeenCalledWith({ to: "/" });
  expect(screen.getByTestId("album-list").hidden).toBe(true);
});

it("[EMPTY-008] 有收藏或相簿時不顯示空狀態", async () => {
  s.albums.mockResolvedValue({ albums: [{ id: "fav", kind: "favorites", name: "", count: 2, cover: null }] });
  show();
  await screen.findByText("2 張");
  expect(screen.queryByTestId("empty-state")).toBeNull();
  expect(screen.getByTestId("album-list").hidden).toBe(false);
});
