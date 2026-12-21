import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { askAbout, takePendingAsk } from "../../lib/askBus";

const fake = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock("./stream", async (original) => ({ ...(await original<typeof import("./stream")>()), streamAsk: fake.stream }));
vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  api: {
    assistantSettings: async () => ({ provider: "openai_compat" }), askSuggestions: async () => ({ suggestions: [] }),
  },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children }: { to: string; params?: Record<string, string>; children: ReactNode }) =>
    <a href={to.replace("$planId", params?.planId ?? "")}>{children}</a>,
}));
import { AskPanel, TurnView } from "./AskPanel";
import { initialTurn } from "./stream";
import * as selection from "./AskSelection";

const props = { open: true, onClose: vi.fn(), local: true };
const panel = () => <QueryClientProvider client={new QueryClient()}><AskPanel {...props} /></QueryClientProvider>;
const question = () => screen.getByRole("textbox", { name: "問點什麼" });
const folder = () => screen.getByRole("textbox", { name: /子資料夾名稱/ });
const create = () => screen.getByRole("button", { name: "建立複製草稿" });
const attach = () => fireEvent.click(screen.getByRole("button", { name: /問 AI 整理/ }));

beforeEach(async () => {
  takePendingAsk();
  vi.resetAllMocks();
  fake.stream.mockResolvedValue(undefined);
  await i18n.changeLanguage("zh-TW");
});

it("[STUDIO-DEMO-006] entering a folder previews only, including the Enter key", async () => {
  document.documentElement.dataset.opaDemo = "readonly";
  try {
    render(<selection.AskSelection ids={["aa", "bb"]} />);
    fireEvent.click(screen.getByRole("button"));
    render(panel());
    fireEvent.change(await screen.findByRole("textbox", { name: /子資料夾名稱/ }), { target: { value: "京都" } });
    expect(screen.getByText(/sorted\/京都/)).toBeTruthy();
    fireEvent.submit(folder().closest("form")!);
    expect(screen.queryByRole("button", { name: "建立複製草稿" })).toBeNull();
    expect(screen.getByText(/不會建立/)).toBeTruthy();
    expect(fake.stream).not.toHaveBeenCalled();
  } finally { delete document.documentElement.dataset.opaDemo; }
});

it("[STUDIO-DEMO-007] a chat request never goes to the assistant in a read-only demo", async () => {
  document.documentElement.dataset.opaDemo = "readonly";
  try {
    render(panel());
    fireEvent.change(question(), { target: { value: "幫我整理照片" } });
    fireEvent.submit(question().closest("form")!);
    expect(fake.stream).not.toHaveBeenCalled();
    expect(screen.getByText(/唯讀示範/)).toBeTruthy();
  } finally { delete document.documentElement.dataset.opaDemo; }
});

describe("copy a selection with the local assistant", () => {
  it("[ASK-COPY-001] retains a frozen selection before lazy mount but never sends it by itself", async () => {
    expect(selection).toHaveProperty("AskSelection");
    const ids = ["aa", "bb"];
    render(<selection.AskSelection ids={ids} />);
    attach();
    ids.push("cc");
    render(panel());
    expect(screen.getByText(/已選取 2 張/)).toBeTruthy();
    expect(fake.stream).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(folder());
    fireEvent.change(folder(), { target: { value: "京都" } });
    expect(screen.getByText(/sorted\/京都/)).toBeTruthy();
    expect(screen.queryByTestId("ask-cloud-warning")).toBeNull();
    fireEvent.click(create());
    await waitFor(() => expect(fake.stream).toHaveBeenCalledTimes(1));
    expect(fake.stream.mock.calls[0][0]).toEqual({
      message: "把這些照片複製到「京都」資料夾",
      context: { scope: "selection", photo_ids: ["aa", "bb"] },
    });
    expect(question()).toBeTruthy();
    expect(takePendingAsk()).toBeNull();
  });
  it("[ASK-COPY-001] select-all, no selection or more than 1000 explicit IDs cannot be expanded to the entire library", () => {
    expect(selection).toHaveProperty("AskSelection");
    for (const ids of [null, [], Array.from({ length: 1001 }, (_, i) => String(i))]) {
      const page = render(<selection.AskSelection ids={ids} />);
      const b = screen.queryByRole("button", { name: /問 AI 整理/ });
      if (b) {
        expect(b.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(b);
      }
      expect(takePendingAsk()).toBeNull();
      page.unmount();
    }
  });
  it("[ASK-COPY-002] attachment after opening, invalid paths and cancellation never spring a cloud prompt", async () => {
    expect(selection).toHaveProperty("AskSelection");
    render(<>{panel()}<selection.AskSelection ids={["aa"]} /></>);
    await screen.findByTestId("ask-cloud-warning");
    attach();
    expect(document.activeElement).toBe(folder());
    for (const name of ["", "../", "temp/2026", "CON", "COM5", " test", "test ", "a\\b", "x:y", "{file}", "x."]) {
      fireEvent.change(folder(), { target: { value: name } });
      fireEvent.submit(folder().closest("form")!);
      expect(create().getAttribute("aria-disabled")).toBe("true");
    }
    fireEvent.change(folder(), { target: { value: "京都 2025" } });
    expect(create().getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /取消選取的附件|取消草稿/ }));
    expect((question() as HTMLInputElement).value).toBe("");
    expect(fake.stream).not.toHaveBeenCalled();
    expect(screen.getByTestId("ask-cloud-warning")).toBeTruthy();

  });
  it("[ASK-COPY-002] a new ordinary question clears a previous attachment without submitting either", async () => {
    expect(selection).toHaveProperty("AskSelection");
    render(<>{panel()}<selection.AskSelection ids={["aa"]} /></>);
    attach();
    fireEvent.change(folder(), { target: { value: "Trip" } });
    askAbout("海邊的照片");
    await waitFor(() => expect((question() as HTMLInputElement).value).toBe("海邊的照片"));
    expect(fake.stream).not.toHaveBeenCalled();
  });
  it("[ASK-COPY-003] renders only the structured destination, with no approval action or JSON spill", () => {
    const turn = initialTurn("q");
    turn.text = "模型猜錯的數量";
    turn.cards.push({ kind: "plan", payload: { plan_id: "id", action: "copy", count: 2, needs_approval: true,
      target: { source: "sorted", path: "京都", ignored: "secret" } } });
    render(<TurnView turn={turn} onRerun={vi.fn()} />);
    const card = screen.getByTestId("ask-plan-card");
    expect(card.textContent).toContain("複製 2 張");
    expect(card.textContent).toContain("sorted/京都");
    expect(card.textContent).not.toMatch(/secret|\{|\}/);
    expect(screen.queryByRole("button", { name: /核准/ })).toBeNull();
    expect(screen.getByRole("link").getAttribute("href")).toBe("/plans/id");
  });
  it("[ASK-COPY-003] a clarification notice offers the organizing wizard without reprinting assistant content", () => {
    const turn = initialTurn("q");
    turn.notices = [{ code: "organize_clarify", text: "do not print twice", level: "info" }];
    render(<TurnView turn={turn} onRerun={vi.fn()} />);
    expect(screen.queryByRole("link", { name: /開啟整理精靈/ })?.getAttribute("href")).toBe("/organize");
    expect(screen.queryByText("do not print twice")).toBeNull();
  });
});
