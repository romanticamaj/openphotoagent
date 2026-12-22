import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const s = vi.hoisted(() => ({ nav: vi.fn(), detail: vi.fn(), search: vi.fn(), name: vi.fn(), cands: vi.fn(), review: vi.fn(), undoReview: vi.fn(), merge: vi.fn(), dismiss: vi.fn(), settings: null as null | { enabled: boolean }, people: [] as unknown[], merges: [] as unknown[] }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    people: async () => ({ people: s.people, others: 0, merge_suggestions: s.merges }),
    faceSettings: async () => s.settings ?? { enabled: true },
    search: s.search,
    namePerson: s.name,
    personCandidates: s.cands,
    reviewPerson: s.review,
    undoReview: s.undoReview,
    mergePeople: s.merge,
    dismissMerge: s.dismiss,
    person: s.detail,
  },
}));
vi.mock("../viewer/Lightbox", () => ({ Lightbox: ({ start }: { start: number }) => <div role="dialog" data-start={start} /> }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => s.nav,
}));

import { PeoplePage } from "./PeoplePage";

const row = { id: "p1", name: null, status: "unnamed", face_count: 12, asset_count: 9, cover: { asset_id: "a1", ch: null } };
const ui = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PeoplePage />
    </QueryClientProvider>,
  );

describe("finding a person (07 §4)", () => {
  beforeEach(() => {
    s.cands.mockResolvedValue({ items: [], references: 0 });
  });

  it("[FACE-UI-010] 還沒有人物時說明原因", async () => {
    s.people = [];
    ui();
    await screen.findByText(/正在把相同的臉分在一起/);
  });

  it("[FACE-MGT-010] 「可能是同一人？」：兩張臉並排，是就合併，不是就不再問", async () => {
    const p2 = { ...row, id: "p2", cover: { asset_id: "a2", ch: null, bbox: [0, 0, 0.2, 0.2] } };
    s.people = [{ ...row, cover: { asset_id: "a1", ch: null, bbox: [0, 0, 0.2, 0.2] } }, p2];
    s.merges = [{ a: "p1", b: "p2", score: 0.9 }];
    s.merge.mockResolvedValue({ undo_token: "t", moved: 3 });
    s.dismiss.mockResolvedValue({});
    ui();
    const card = await screen.findByTestId("merge-suggestion");
    expect(card.querySelectorAll(".face-crop")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "是同一人" }));
    await waitFor(() => expect(s.merge).toHaveBeenCalledWith("p2", "p1"));
    s.merges = [{ a: "p1", b: "p2", score: 0.9 }];
    fireEvent.click(await screen.findByRole("button", { name: "不是同一人" }));
    await waitFor(() => expect(s.dismiss).toHaveBeenCalledWith("p1", "p2"));
  });

  it("[FACE-MGT-013] 回歸：合併前看得到兩組各自的幾張臉（驗證第 5 輪）", async () => {
    const fc = (p: string, i: number) => ({ id: `${p}f${i}`, asset_id: `${p}a${i}`, ch: null, state: "auto", tier: 2, bbox: [0, 0, 0.2, 0.2] });
    s.detail.mockImplementation(async (id: string) => ({ id, faces: Array.from({ length: 9 }, (_, i) => fc(id, i)) }));
    s.people = [{ ...row, cover: { asset_id: "a1", ch: null, bbox: [0, 0, 0.2, 0.2] } }, { ...row, id: "p2", cover: { asset_id: "a2", ch: null, bbox: [0, 0, 0.2, 0.2] } }];
    s.merges = [{ a: "p1", b: "p2", score: 0.9 }];
    ui();
    const card = await screen.findByTestId("merge-suggestion");
    await waitFor(() => expect(card.querySelectorAll("[data-testid=merge-more] .face-crop")).toHaveLength(10)); // 5 a side
    expect(s.detail).toHaveBeenCalledWith("p1");
    expect(s.detail).toHaveBeenCalledWith("p2");
  });

  it("[FACE-MGT-015] 回歸：合併卡片的兩排臉各自標出是哪一組（驗證第 6 輪）", async () => {
    const fc = (p: string, i: number) => ({ id: `${p}f${i}`, asset_id: `${p}a${i}`, ch: null, state: "auto", tier: 2, bbox: [0, 0, 0.2, 0.2] });
    s.detail.mockImplementation(async (id: string) => ({ id, faces: Array.from({ length: 3 }, (_, i) => fc(id, i)) }));
    s.people = [
      { ...row, name: "小明", asset_count: 9, cover: { asset_id: "a1", ch: null, bbox: [0, 0, 0.2, 0.2] } },
      { ...row, id: "p2", asset_count: 4, cover: { asset_id: "a2", ch: null, bbox: [0, 0, 0.2, 0.2] } },
    ];
    s.merges = [{ a: "p1", b: "p2", score: 0.95 }];
    ui();
    await waitFor(() => expect(screen.getAllByTestId("merge-row-label")).toHaveLength(2));
    const labels = screen.getAllByTestId("merge-row-label").map((x) => x.textContent ?? "");
    expect(labels[0]).toContain("小明");
    expect(labels[0]).toContain("9");
    expect(labels[1]).toContain("4");
  });

  it("[FACE-MGT-011] 卡片挑兩組都在牆上的那一對", async () => {
    s.people = [{ ...row, cover: { asset_id: "a1", ch: null, bbox: [0, 0, 0.2, 0.2] } }, { ...row, id: "p2", cover: { asset_id: "a2", ch: null, bbox: [0, 0, 0.2, 0.2] } }];
    s.merges = [{ a: "p1", b: "folded", score: 0.95 }, { a: "p1", b: "p2", score: 0.8 }];
    ui();
    const card = await screen.findByTestId("merge-suggestion");
    expect(card.querySelectorAll(".face-crop")).toHaveLength(2);
  });

  it("[FACE-MGT-012] 「稍後再說」換下一對，不改任何東西", async () => {
    const face = (id: string) => ({ ...row, id, cover: { asset_id: `a${id}`, ch: null, bbox: [0, 0, 0.2, 0.2] } });
    s.people = [face("p1"), face("p2"), face("p3")];
    s.merges = [{ a: "p1", b: "p2", score: 0.9 }, { a: "p1", b: "p3", score: 0.8 }];
    s.merge.mockReset();
    s.dismiss.mockReset();
    ui();
    const first = await screen.findByTestId("merge-suggestion");
    expect(first.querySelectorAll("img")[1].getAttribute("src")).toContain("ap2");
    fireEvent.click(screen.getByRole("button", { name: "稍後再說" }));
    await waitFor(() => expect(screen.getByTestId("merge-suggestion").querySelectorAll("img")[1].getAttribute("src")).toContain("ap3"));
    expect(s.merge).not.toHaveBeenCalled();
    expect(s.dismiss).not.toHaveBeenCalled();
  });
});

describe("finding one person starts here", () => {
  it("[FACE-UI-033] 人物頁有「找一個人」，還沒有分組時也有；人臉辨識沒開時沒有", async () => {
    s.people = [];
    s.settings = { enabled: true };
    const view = ui();
    expect((await screen.findByRole("link", { name: "找一個人" })).getAttribute("href")).toBe("/people/find");
    await screen.findByText(/正在把相同的臉分在一起/);
    view.unmount();
    s.settings = { enabled: false };
    ui();
    await waitFor(() => expect(screen.queryByRole("link", { name: "找一個人" })).toBeNull());
    s.settings = null;
  });
});

describe("faces are off", () => {
  it("[FACE-UI-049] 人臉辨識沒開時，人物頁不說正在分組，而是說沒有開啟並帶去設定", async () => {
    s.people = [];
    s.settings = { enabled: false };
    ui();
    expect((await screen.findByTestId("empty-state")).textContent).toContain("人臉辨識沒有開啟");
    expect(screen.queryByText(/正在把相同的臉分在一起/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "去開啟人臉辨識" }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/settings/faces" });
    s.settings = null;
  });
});

// Changed in the second review (FACE-UI-070): a person opened from the wall and from a search were two pages with
// different functions. The page is 「找一個人」's now; what the old one did is asserted in PersonPage.test.tsx.
describe("the wall and a person's page", () => {
  it("[FACE-UI-010] [FACE-UI-023] 人物卡片有照片；點了就到這個人的頁面（網址是這個人）", async () => {
    s.people = [row, { ...row, id: "p2", name: "測試B", cover: { asset_id: "a2", ch: null } }];
    s.nav.mockReset();
    ui();
    const cards = await screen.findAllByTestId("person");
    expect(cards[0].querySelector("img")?.getAttribute("src")).toBe("/m/a1");
    fireEvent.click(screen.getByRole("button", { name: /未命名/ }));
    expect(s.nav).toHaveBeenCalledWith({ to: "/people/$personId", params: { personId: "p1" } });
  });

  it("[FACE-UI-024] 回歸：從人物頁回來，焦點在剛才那個人的卡片上（驗證第 62 輪：回到最上面、焦點掉到頁面）", async () => {
    s.people = [row, { ...row, id: "p2", name: "測試B", cover: { asset_id: "a2", ch: null } }];
    const view = ui();
    fireEvent.click(await screen.findByRole("button", { name: /測試B/ }));
    view.unmount(); // their page
    ui(); // and back
    const card = await screen.findByRole("button", { name: /測試B/ });
    await waitFor(() => expect(document.activeElement).toBe(card));
    expect(card.classList.contains("just-returned")).toBe(true); // a ring you can see, mouse or keyboard (audit round 64)
  });
});
