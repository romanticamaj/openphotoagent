// Eighth interface review: closing the panel or reloading lost the conversation, a follow-up knew nothing of the
// question before it, and a photo in an answer could not be opened.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const fake = vi.hoisted(() => ({ stream: vi.fn(), cancel: vi.fn() }));
vi.mock("./stream", async (original) => ({ ...(await original<typeof import("./stream")>()), streamAsk: fake.stream }));
vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: { assistantSettings: async () => ({ provider: "local" }), askSuggestions: async () => ({ suggestions: [] }), cancelAsk: fake.cancel },
}));
vi.mock("@tanstack/react-router", () => ({ Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a> }));
vi.mock("../viewer/Lightbox", () => ({
  Lightbox: ({ start, grid, onClose }: { start: number; grid: { total: number }; onClose: () => void }) => <div data-testid="lightbox"><span>{start}/{grid.total}</span><button onClick={onClose}>x</button></div>,
}));
import { AskPanel, AskPhoto } from "./AskPanel";
import { forgetThread } from "./thread";
import type { SseEvent } from "./stream";

type On = (e: SseEvent) => void;
const answer = (text: string, extra: SseEvent[] = [], conversation = "c1") => async (_b: unknown, on: On) => {
  on({ event: "turn.started", data: { turn_id: "t", conversation_id: conversation, mode: "local", intent: "count" } });
  extra.forEach(on);
  on({ event: "token", data: { text } });
  on({ event: "turn.completed", data: { status: "completed" } });
};
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const mount = () => wrap(<AskPanel open onClose={() => {}} local />);
async function send(text: string, field = "問點什麼") {
  const input = screen.getByRole("textbox", { name: field });
  fireEvent.change(input, { target: { value: text } });
  await act(async () => { fireEvent.submit(input.closest("form")!); });
}
beforeEach(async () => {
  vi.resetAllMocks();
  forgetThread();
  sessionStorage.clear();
  await i18n.changeLanguage("zh-TW");
});

it("[ASK-UI-077] 回歸：關閉面板再打開，或重新整理後，對話還在；追問帶著同一段對話", async () => {
  fake.stream.mockImplementation(answer("共有 5 張。"));
  const first = mount();
  await send("有幾張貓？");
  await screen.findByText("共有 5 張。");
  expect(fake.stream.mock.calls[0]![0]).toEqual({ message: "有幾張貓？" });
  first.unmount();
  const again = mount();
  expect(screen.getByText("共有 5 張。")).toBeTruthy();
  await send("那 2024 年的呢？");
  expect(fake.stream.mock.calls[1]![0]).toEqual({ message: "那 2024 年的呢？", conversation_id: "c1" });
  again.unmount();
  mount();
  expect(screen.getAllByTestId("ask-user").map((p) => p.textContent)).toEqual(["你：有幾張貓？", "你：那 2024 年的呢？"]);
});

it("[ASK-UI-077] 「新對話」清空並重新開始；沒有對話時不顯示", async () => {
  fake.stream.mockImplementation(answer("共有 5 張。"));
  mount();
  expect(screen.queryByRole("button", { name: "新對話" })).toBeNull();
  await send("有幾張貓？");
  fireEvent.click(await screen.findByRole("button", { name: "新對話" }));
  expect(screen.queryByText("共有 5 張。")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "問點什麼" }));
  await send("有幾張狗？");
  expect(fake.stream.mock.calls[1]![0]).toEqual({ message: "有幾張狗？" });
});

it("[ASK-UI-077] 回答到一半關閉：再打開時寫已取消，不會一直轉", async () => {
  fake.stream.mockImplementation((_b: unknown, on: On) => { on({ event: "turn.started", data: { turn_id: "t", conversation_id: "c1" } }); return new Promise(() => {}); });
  const first = mount();
  await send("有幾張貓？");
  first.unmount();
  mount();
  expect(screen.queryByTestId("ask-pending")).toBeNull();
  expect(screen.getByText("已停止")).toBeTruthy();
});

const photos: SseEvent = { event: "photos", data: { role: "candidates", total: 3, items: [{ id: "a" }, { id: "b" }, { id: "c" }] } };

it("[ASK-UI-078] 回歸：點回答裡的照片打開看圖器，可在這次的結果間切換；關閉後焦點回到那張", async () => {
  fake.stream.mockImplementation(answer("找到 3 張。", [photos]));
  mount();
  await send("找貓的照片");
  const strip = await screen.findByTestId("ask-photos");
  fireEvent.click(within(strip).getAllByRole("button")[1]!);
  expect((await screen.findByTestId("lightbox")).textContent).toContain("1/3");
  fireEvent.click(screen.getByText("x"));
  await waitFor(() => expect(document.activeElement).toBe(within(strip).getAllByRole("button")[1]));
});

it("[ASK-UI-079] 回歸：「找到 3 張。」下面不再接一行「找到 3 張」：張數只說一次", async () => {
  fake.stream.mockImplementationOnce(answer("找到 3 張。", [photos]));
  mount();
  await send("找貓的照片");
  await screen.findByTestId("ask-photos");
  expect(screen.getAllByText(/找到 3 張/)).toHaveLength(1);
  cleanup();
  forgetThread();
  fake.stream.mockImplementationOnce(answer("有，找到 3 張，如下。", [photos]));
  mount();
  await send("有沒有貓？");
  await screen.findByTestId("ask-photos");
  expect(screen.queryByTestId("ask-photos-total")).toBeNull();
  cleanup();
  forgetThread();
  fake.stream.mockImplementationOnce(answer("這些是貓。", [photos]));
  mount();
  await send("找貓的照片");
  expect((await screen.findByTestId("ask-photos-total")).textContent).toBe("找到 3 張");
});

it("[ASK-UI-080] 追問沿用的主題顯示成可移除的標籤", async () => {
  fake.stream.mockImplementation(answer("共有 1 張。", [{ event: "filters", data: { applied_filters: { taken_at: { from: "2024-01-01", to: "2025-01-01" } }, text: "貓", carried: true } }]));
  mount();
  await send("那 2024 年的呢？");
  fireEvent.click(await screen.findByRole("button", { name: "移除條件：文字「貓」" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "以這些條件重新執行" })); });
  expect(fake.stream.mock.calls[1]![0]).toMatchObject({ text: "", filters: { taken_at: { from: "2024-01-01", to: "2025-01-01" } } });
});

it.each([["go_duplicates", "/duplicates", "開啟重複照片"], ["about_app", "/settings/assistant", "開啟助手設定"], ["place_unused", "/map", "開啟地圖"], ["faces_off", "/settings/faces", "開啟人臉設定"]])("[ASK-UI-081] 答不了的問題帶到能做的地方：%s", async (code, to, name) => {
  fake.stream.mockImplementation(answer("說明", [{ event: "notice", data: { code, text: "x", level: "info" } }]));
  mount();
  await send("問題");
  expect((await screen.findByRole("link", { name })).getAttribute("href")).toBe(to);
});

it("[ASK-UI-082] 回歸：「問這張」保留問答，看得到自己問了什麼，前一個回答不會被蓋掉", async () => {
  fake.stream.mockImplementationOnce(answer("一隻貓。")).mockImplementationOnce(answer("晴天。"));
  wrap(<AskPhoto assetId="p1" />);
  await send("裡面有什麼？", "問這張照片");
  await send("天氣呢？", "問這張照片");
  const log = screen.getByRole("log");
  expect([...log.querySelectorAll("[data-who]")].map((p) => p.textContent)).toEqual(["裡面有什麼？", "一隻貓。", "天氣呢？", "晴天。"]);
});

it("[ASK-UI-082] 回歸：換到別張再回來，每張照片各自保留自己的問答", async () => {
  fake.stream.mockImplementation(answer("一隻貓。"));
  const first = wrap(<AskPhoto assetId="q1" />);
  await send("裡面有什麼？", "問這張照片");
  first.unmount(); // the viewer builds its panel again for the next photo
  const second = wrap(<AskPhoto assetId="q2" />);
  expect(screen.queryByRole("log")).toBeNull();
  await send("天氣呢？", "問這張照片");
  expect([...screen.getByRole("log").querySelectorAll('[data-who="you"]')].map((p) => p.textContent)).toEqual(["天氣呢？"]);
  second.unmount();
  wrap(<AskPhoto assetId="q1" />);
  expect([...screen.getByRole("log").querySelectorAll('[data-who="you"]')].map((p) => p.textContent)).toEqual(["裡面有什麼？"]);
});

it("[ASK-UI-080] 回歸：同一個詞不出現兩個標籤；移除時文字與標籤一起拿掉", async () => {
  fake.stream.mockImplementation(answer("共有 1 張。", [{ event: "filters", data: { applied_filters: { tags_any: ["animal.cat"], taken_at: { from: "2024-01-01", to: "2025-01-01" } }, text: "貓", carried: true, tag_names: { "animal.cat": "貓" } } }]));
  mount();
  await send("那 2024 年的呢？");
  const chips = await screen.findAllByRole("button", { name: /^移除條件：/ });
  expect(chips.map((b) => b.getAttribute("aria-label"))).toEqual(["移除條件：標籤 貓", "移除條件：日期 2024-01-01–2024-12-31"]);
  fireEvent.click(chips[0]!);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "以這些條件重新執行" })); });
  expect(fake.stream.mock.calls[1]![0]).toMatchObject({ text: "", filters: { taken_at: { from: "2024-01-01", to: "2025-01-01" } } });
  expect((fake.stream.mock.calls[1]![0] as { filters: object }).filters).not.toHaveProperty("tags_any");
});
