import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const s = vi.hoisted(() => ({ plan: vi.fn(), mode: "ro", more: [] as unknown[] }));
vi.mock("@tanstack/react-router", async (orig) => ({ ...(await orig<typeof import("@tanstack/react-router")>()), useNavigate: () => vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    duplicates: async () => ({
      groups: [{ group_id: "g1", reason: "near", members: [{ asset_id: "a", ch: null, rel_path: "x/a.jpg", root_alias: "photos", width: 4000, height: 3000, size_bytes: 3_200_000 }, { asset_id: "b", ch: null, rel_path: "x/b.jpg", root_alias: "photos", width: 800, height: 600, size_bytes: 90_000 }], representative: { asset_id: "a" }, reclaimable_bytes: 10 }, ...s.more],
    }),
    roots: async () => [{ alias: "photos", mode: s.mode }, { alias: "sorted", mode: "rw" }],
    sources: async () => [{ id: "s1", root_alias: "photos", sub_path: "" }],
    cleanupPlan: s.plan,
  },
}));

vi.mock("../viewer/Lightbox", () => ({ Lightbox: ({ start }: { start: number }) => <div data-testid="lightbox-stub">{start}</div> }));

import { DuplicatesPage } from "./DuplicatesPage";

describe("clean-up on a read-only library (audit rounds 63-64)", () => {
  it("[SRCH-DUP-010] 回歸：圖庫資料夾都是唯讀時，「產生清理計畫」先說不能移到垃圾桶（驗證第 64 輪：仍承諾移到垃圾桶）", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DuplicatesPage />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: "全選" }));
    const b = await screen.findByRole("button", { name: /產生清理計畫/ });
    await waitFor(() => expect(b.getAttribute("aria-disabled")).toBe("true"));
    expect(document.getElementById(b.getAttribute("aria-describedby") ?? "")?.textContent).toContain("唯讀");
    fireEvent.click(b);
    expect(s.plan).not.toHaveBeenCalled();
    // the page says the same thing everywhere: no promise of the trash, no space to free (audit round 65)
    expect(screen.getByTestId("dup-intro").textContent).toContain("唯讀");
    expect(document.body.textContent).not.toContain("可釋放");
  });
});

describe("which file is which (fifth interface review)", () => {
  it("[SRCH-DUP-012] 回歸：代表張也寫檔名，資料夾另外一行，不截斷；桌面版可以開啟所在位置", async () => {
    const reveal = vi.fn(async () => undefined);
    window.__OPA_PLATFORM__ = { kind: "desktop", revealInFileManager: reveal } as never;
    try {
      render(<QueryClientProvider client={new QueryClient()}><DuplicatesPage /></QueryClientProvider>);
      const group = await screen.findByTestId("dup-group");
      expect(group.textContent).toMatch(/代表張.*a\.jpg/);
      expect(group.textContent).toContain("b.jpg");
      expect(group.textContent).toContain("photos/x");
      expect(group.querySelector(".truncate")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "開啟 b.jpg 的所在位置" }));
      expect(reveal).toHaveBeenCalledWith("photos", "x/b.jpg");
    } finally {
      delete window.__OPA_PLATFORM__;
    }
  });
});

it("[SRCH-DUP-013] 近似的照片寫出尺寸與檔案大小，看得出哪一張是原圖；點縮圖可以放大看", async () => {
  render(<QueryClientProvider client={new QueryClient()}><DuplicatesPage /></QueryClientProvider>);
  const group = await screen.findByTestId("dup-group");
  expect(group.textContent).toMatch(/4,?000 × 3,?000/);
  expect(group.textContent).toMatch(/800 × 600/);
  expect(group.textContent).toMatch(/3\.\d MB/);
  fireEvent.click(screen.getByRole("button", { name: "放大看 b.jpg" }));
  expect(await screen.findByTestId("lightbox-stub")).toBeTruthy();
});

afterEach(() => { s.mode = "ro"; s.more = []; s.plan.mockReset(); });
const open = async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><DuplicatesPage /></QueryClientProvider>);
  return screen.findAllByTestId("dup-group");
};
const exact = { group_id: "hash:z", reason: "hash", representative: { asset_id: "z" }, reclaimable_bytes: 50, members: ["1/z.jpg", "2/z.jpg"].map((r) => ({ asset_id: "z", source_id: "s1", rel_path: r, root_alias: "photos", size_bytes: 50_000 })) };

it("[SRCH-DUP-018] 可以改留另一張，計畫照選的做；唯讀圖庫沒有這個按鈕", async () => {
  s.mode = "rw";
  s.plan.mockResolvedValue({ plan_id: "p", trash: 1 });
  const [group] = await open();
  await waitFor(() => expect(screen.getByRole("button", { name: "改留 b.jpg" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "改留 b.jpg" }));
  const kept = group.querySelector('[data-kept="true"]')!;
  expect(kept.textContent).toContain("b.jpg");
  expect(kept.textContent).toContain("保留這張");
  expect(screen.getByRole("button", { name: "改留 a.jpg" })).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "全選" }));
  fireEvent.click(screen.getByRole("button", { name: /產生清理計畫/ }));
  await waitFor(() => expect(s.plan).toHaveBeenCalledWith(["g1"], { g1: "b" }));
});

it("[SRCH-DUP-018] 產生計畫失敗時說出原因並重新整理清單", async () => {
  const { ApiError } = await import("../../lib/api");
  s.mode = "rw";
  s.plan.mockRejectedValue(new ApiError(409, { code: "SELECTION_CHANGED" }));
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "全選" }));
  const make = screen.getByRole("button", { name: /產生清理計畫/ });
  await waitFor(() => expect(make.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(make);
  expect((await screen.findByRole("alert")).textContent).toContain("沒有建立計畫，也沒有動到任何檔案");
});

it("[SRCH-DUP-018] 資料夾唯讀時說的是唯讀，不是「照片可能剛有變動」", async () => {
  const { ApiError } = await import("../../lib/api");
  s.mode = "rw";
  s.plan.mockRejectedValue(new ApiError(409, { code: "FS_NOT_WRITABLE", roots: ["old"] }));
  await open();
  fireEvent.click(screen.getByRole("checkbox", { name: "全選" }));
  fireEvent.click(screen.getByRole("button", { name: /產生清理計畫/ }));
  const said = (await screen.findByRole("alert")).textContent;
  expect(said).toContain("old");
  expect(said).toContain("唯讀");
  expect(said).not.toContain("剛有變動");
});

it("[SRCH-DUP-027] 回歸：一張在這組保留、在另一組會被移走時，卡片說出來，不只寫代表張", async () => {
  s.mode = "rw";
  const y = (r: string) => ({ asset_id: "y", source_id: "s1", rel_path: r, root_alias: "photos", size_bytes: 1000 });
  s.more = [
    { group_id: "hash:y", reason: "hash", representative: { asset_id: "y" }, reclaimable_bytes: 1000, members: [y("1/y.jpg"), y("2/y.jpg")] },
    { group_id: "n2", reason: "near", representative: { asset_id: "x" }, reclaimable_bytes: 2000, members: [
      { asset_id: "x", rel_path: "x.jpg", root_alias: "photos", size_bytes: 9000, near: ["y"], locations: [{ root_alias: "photos", rel_path: "x.jpg" }] },
      { asset_id: "y", rel_path: "1/y.jpg", root_alias: "photos", size_bytes: 1000, near: ["x"], locations: [{ root_alias: "photos", rel_path: "1/y.jpg" }, { root_alias: "photos", rel_path: "2/y.jpg" }] },
    ] },
  ];
  const groups = await open();
  const exactCard = groups[1];
  expect(exactCard.textContent).not.toContain("另一組");
  fireEvent.click(screen.getByRole("checkbox", { name: "全選" }));
  expect(exactCard.querySelector('[data-kept="true"]')!.textContent).toContain("在另一組會移走");
  expect(groups[2].textContent).not.toContain("在另一組會移走"); // x stays everywhere
});

it("[SRCH-DUP-019] 開頭說多出幾個檔案、佔多少；可只看完全相同或近似，全選只選看得到的", async () => {
  s.more = [exact];
  expect(await open()).toHaveLength(2);
  expect(screen.getByTestId("dup-total").textContent).toBe("多出 2 個檔案，共 140 KB");
  fireEvent.click(screen.getByRole("button", { name: "完全相同 1" }));
  expect(screen.getAllByTestId("dup-group")).toHaveLength(1);
  fireEvent.click(screen.getByRole("checkbox", { name: "全選" }));
  expect(screen.getByRole("button", { name: /產生清理計畫（移到垃圾桶 1 張）/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "全部 2" }));
  expect((screen.getByRole("checkbox", { name: "全選" }) as HTMLInputElement).checked).toBe(false);
});

it("[SRCH-DUP-020] 唯讀圖庫可以複製檔案清單，自己處理；沒有複製成功時說出來", async () => {
  const write = vi.fn(async () => undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: write } });
  s.more = [exact];
  await open();
  fireEvent.click(screen.getByRole("button", { name: "複製檔案清單" }));
  await screen.findByText("已複製 2 組的清單");
  expect(write).toHaveBeenCalledWith("保留\tphotos/x/a.jpg\n多的\tphotos/x/b.jpg\n\n保留\tphotos/1/z.jpg\n多的\tphotos/2/z.jpg");
  write.mockRejectedValueOnce(new Error("denied"));
  fireEvent.click(screen.getByRole("button", { name: "複製檔案清單" }));
  expect((await screen.findByRole("alert")).textContent).toContain("沒有複製成功");
  vi.unstubAllGlobals();
});

it("[SRCH-DUP-021] 近似的一組可以並排比較，關閉後焦點回到按鈕；完全相同的不需要", async () => {
  s.more = [exact];
  await open();
  const buttons = screen.getAllByRole("button", { name: "並排比較" });
  expect(buttons).toHaveLength(1);
  fireEvent.click(buttons[0]);
  const view = await screen.findByRole("dialog");
  expect([...view.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual(["/m/a", "/m/b"]);
  // which one is which, and which one stays (eighth interface review)
  const [a, b] = screen.getAllByTestId("compare-pane").map((p) => p.textContent);
  expect(a).toMatch(/保留.*a\.jpg.*4,000 × 3,000.*3\.2 MB/);
  expect(b).toMatch(/b\.jpg.*800 × 600.*90 KB/);
  expect(b).not.toContain("保留");
  fireEvent.keyDown(view, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(buttons[0]));
});

it("[SRCH-DUP-026] 先前特地留下的那張說明原因，仍可以選它來保留；選了之後沒有可移走的，按鈕說出來", async () => {
  s.mode = "rw";
  const m = (id: string, near: string[], held = false) => ({ asset_id: id, rel_path: `${id}.jpg`, root_alias: "photos", size_bytes: 1000, near, held, locations: [{ root_alias: "photos", rel_path: `${id}.jpg` }] });
  s.more = [{ group_id: "n3", reason: "near", representative: { asset_id: "x" }, reclaimable_bytes: 1000, members: [m("x", ["h", "z"]), m("h", ["x"], true), m("z", ["x"])] }];
  const card = (await open())[1];
  expect(card.textContent).toContain("先前清理時為另一張留下的");
  fireEvent.click(await screen.findByRole("button", { name: "改留 z.jpg" }));
  fireEvent.click(card.querySelector('input[type="checkbox"]')!);
  expect(screen.getByRole("button", { name: /移到垃圾桶 1 張/ }).getAttribute("aria-disabled")).not.toBe("true"); // x goes, h stays
  fireEvent.click(screen.getByRole("button", { name: "改留 h.jpg" }));
  expect(card.querySelector('[data-kept="true"]')!.textContent).toContain("h.jpg");
});

it("[SRCH-DUP-029] 勾了一組但其中沒有可移走的照片時，說出原因，不送出空的計畫", async () => {
  s.mode = "rw";
  const m = (id: string, near: string[], held = false) => ({ asset_id: id, rel_path: `${id}.jpg`, root_alias: "photos", size_bytes: 1000, near, held, locations: [{ root_alias: "photos", rel_path: `${id}.jpg` }] });
  s.more = [{ group_id: "n4", reason: "near", representative: { asset_id: "h" }, reclaimable_bytes: 1000, members: [m("h", ["z"], true), m("z", ["h"])] }];
  const card = (await open())[1];
  fireEvent.click(await screen.findByRole("button", { name: "改留 z.jpg" }));
  fireEvent.click(card.querySelector('input[type="checkbox"]')!);
  const b = screen.getByRole("button", { name: /產生清理計畫/ });
  expect(b.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(b.getAttribute("aria-describedby")!)!.textContent).toBe("勾選的組裡沒有可以移走的照片");
  fireEvent.click(b);
  expect(s.plan).not.toHaveBeenCalled();
});
