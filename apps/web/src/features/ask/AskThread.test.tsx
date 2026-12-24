// UX audit 153: after the second answer the thread stayed at the top and clipped the newest card; an empty panel
// offered one chip.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

const fake = vi.hoisted(() => ({ stream: vi.fn(), suggestions: vi.fn() }));
vi.mock("./stream", async (original) => ({ ...(await original<typeof import("./stream")>()), streamAsk: fake.stream }));
vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  api: { assistantSettings: async () => ({ provider: "local" }), askSuggestions: fake.suggestions },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
import { AskPanel } from "./AskPanel";
import type { SseEvent } from "./stream";

type Emit = (e: SseEvent) => void;
let emit: Emit = () => {};

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><AskPanel open onClose={() => {}} local /></QueryClientProvider>);
}
function send(text: string) {
  const input = screen.getByRole("textbox", { name: "問點什麼" });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(input.closest("form")!);
}
/** jsdom lays nothing out: give the thread a height taller than its box. */
function sized(height: number) {
  const el = screen.getByTestId("ask-thread");
  let h = height;
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => h });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 300 });
  return { el, grow: (to: number) => { h = to; } };
}

beforeEach(async () => {
  vi.resetAllMocks();
  emit = () => {};
  fake.suggestions.mockResolvedValue({ suggestions: [] });
  fake.stream.mockImplementation((_body: unknown, on: Emit) => {
    emit = on;
    return new Promise(() => {});
  });
  await i18n.changeLanguage("zh-TW");
});

describe("the thread follows the newest message", () => {
  it("[ASK-UI-067] 回歸：送出問題後，對話捲到最新的訊息；回答變長時跟著捲（UX 稽核 153：第二個回答的卡片被切掉）", async () => {
    mount();
    const { el, grow } = sized(900);
    send("找貓的照片");
    await waitFor(() => expect(el.scrollTop).toBe(900));
    grow(1400);
    act(() => emit({ event: "token", data: { text: "找不到符合條件的照片。" } }));
    await waitFor(() => expect(el.scrollTop).toBe(1400));
  });

  it("[ASK-UI-068] 使用者往上捲去看舊訊息時，回答變長不會把畫面拉走；再送出問題才回到最新", async () => {
    mount();
    const { el, grow } = sized(900);
    send("找貓的照片");
    await waitFor(() => expect(el.scrollTop).toBe(900));
    el.scrollTop = 100;
    fireEvent.scroll(el);
    grow(1400);
    act(() => emit({ event: "token", data: { text: "找不到符合條件的照片。" } }));
    await screen.findByText("找不到符合條件的照片。");
    expect(el.scrollTop).toBe(100);
    act(() => emit({ event: "turn.completed", data: {} }));
    grow(1800);
    send("幫我把照片依內容整理");
    await waitFor(() => expect(el.scrollTop).toBe(1800));
  });
});

describe("an empty panel", () => {
  const chips = () => screen.getByRole("list", { name: "建議問題" }).querySelectorAll("button");

  it("[ASK-UI-069] 圖庫只給一個建議時，補上起手問題，共 3～4 個，不重複", async () => {
    fake.suggestions.mockResolvedValue({ suggestions: [{ text: "2024 年的照片", kind: "retrieval" }] });
    mount();
    await screen.findByRole("button", { name: "2024 年的照片" });
    const labels = Array.from(chips()).map((b) => b.textContent);
    expect(labels.length).toBeGreaterThanOrEqual(3);
    expect(labels.length).toBeLessThanOrEqual(4);
    expect(labels[0]).toBe("2024 年的照片");
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("[ASK-UI-070] 沒有任何建議時仍有起手問題；按下只是送出那句問題，不做別的", async () => {
    mount();
    await waitFor(() => expect(chips().length).toBeGreaterThanOrEqual(3));
    const first = chips()[0]!;
    const text = first.textContent!;
    fireEvent.click(first);
    await waitFor(() => expect(fake.stream).toHaveBeenCalledTimes(1));
    expect(fake.stream.mock.calls[0]![0]).toEqual({ message: text });
    expect(screen.getByTestId("ask-user").textContent).toContain(text);
  });

  it("[ASK-UI-072] 回歸：按起手問題後，按鈕消失，焦點到提問欄，可以直接接著問（UX 稽核 155：焦點掉到 body）", async () => {
    mount();
    await waitFor(() => expect(chips().length).toBeGreaterThanOrEqual(3));
    const first = chips()[0]!;
    first.focus();
    fireEvent.click(first);
    await waitFor(() => expect(fake.stream).toHaveBeenCalledTimes(1));
    expect(document.contains(first)).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "問點什麼" }));
  });
});
