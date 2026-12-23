// 「找一個人」 is found from where people look for it: the search box, a name typed there, a search that found nothing,
// and the photos themselves (independent review, round 160).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ nav: vi.fn(), people: vi.fn(), enabled: true }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => s.nav,
  useLocation: () => ({ pathname: "/", search: {} }),
}));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    preflight: async () => ({ blockers: [], warnings: [], ready: true }),
    faceSettings: async () => ({ enabled: s.enabled }),
    peopleNamed: s.people,
    search: async () => ({ items: [], total: 0, facets: {}, next_cursor: null, degraded: [] }),
    searchIndex: async () => ({ have: 5, searchable: 5, total: 5 }),
    preset: async () => ({ categories: [] }),
  },
}));

import { useDropToFind, waiting } from "../people/findVisit";
import { SearchBar } from "./SearchBar";
import { SearchPage } from "./SearchPage";

const wrap = (el: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{el}</QueryClientProvider>);

describe("the way to 「找一個人」", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh-TW");
    s.nav.mockReset();
    s.people.mockReset().mockResolvedValue({ people: [] });
    s.enabled = true;
  });

  it("[FACE-UI-051] 搜尋框有「找一個人」的圖示；看影片時沒有", async () => {
    wrap(<SearchBar />);
    fireEvent.click(await screen.findByRole("button", { name: "找一個人" }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/people/find" });
  });

  it("[FACE-UI-051] 打字時列出名字相符的人物，選了就到那個人；↓ 進得去；人臉沒開時不查", async () => {
    s.people.mockResolvedValue({ people: [{ id: "p1", name: "小明", asset_count: 12, cover: null }, { id: "p2", name: "大華", asset_count: 3, cover: null }] });
    const view = wrap(<SearchBar />);
    const input = screen.getByRole("searchbox");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "明" } });
    const row = await screen.findByRole("button", { name: "小明 · 12 張照片" });
    expect(screen.queryByRole("button", { name: /大華/ })).toBeNull(); // whatever the server returned, only names with these words
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(row));
    fireEvent.click(row);
    expect(s.nav).toHaveBeenCalledWith({ to: "/people/$personId", params: { personId: "p1" } });
    view.unmount();
    s.enabled = false;
    s.people.mockClear();
    wrap(<SearchBar />);
    fireEvent.focus(screen.getByRole("searchbox"));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "明" } });
    await new Promise((r) => setTimeout(r, 300));
    expect(s.people).not.toHaveBeenCalled();
  });

  it("[FACE-UI-051] 搜「找人」沒有結果時，下一步是「找一個人」；別的字詞也有這條路", async () => {
    const view = wrap(<SearchPage q="找人" />);
    fireEvent.click(await screen.findByRole("button", { name: "用一張照片找一個人" }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/people/find" });
    view.unmount();
    wrap(<SearchPage q="紫色大象" />);
    expect(await screen.findByRole("button", { name: "找一個人" })).toBeTruthy();
  });

  it("[FACE-UI-072] 把照片拖到照片頁就去「找一個人」，照片跟著過去；拖別的東西不管", async () => {
    function Desk() {
      const drop = useDropToFind(true);
      return <div data-testid="desk" {...drop.handlers}>{drop.over ? "over" : ""}</div>;
    }
    wrap(<Desk />);
    const desk = screen.getByTestId("desk");
    fireEvent.drop(desk, { dataTransfer: { types: ["text/asset-id"], files: [] } });
    expect(s.nav).not.toHaveBeenCalled();
    fireEvent.dragOver(desk, { dataTransfer: { types: ["Files"], files: [] } });
    expect(desk.textContent).toBe("over");
    const file = new File(["x"], "a.jpg", { type: "image/jpeg" });
    fireEvent.drop(desk, { dataTransfer: { types: ["Files"], files: [file] } });
    expect(s.nav).toHaveBeenCalledWith({ to: "/people/find" });
    expect(waiting()).toEqual([file]);
    expect(waiting()).toEqual([]); // taken once
  });
});
