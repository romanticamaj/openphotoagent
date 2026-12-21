// Round 155-4: 問 AI closed with a text button 「關閉」 and 活動 with an × icon. One kind of panel, one close control.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  api: { assistantSettings: async () => ({ provider: "local" }), askSuggestions: async () => ({ suggestions: [] }) },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
import { ActivityCenter } from "../activity/ActivityCenter";
import { AskPanel } from "./AskPanel";

beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
});

describe("the two right-hand panels", () => {
  it("[ASK-UI-074] 問 AI 與活動用同一個關閉按鈕：× 圖示、有自己的名稱（「關閉問 AI」「關閉活動」）、同樣的樣式；標題都是 h2；問 AI 仍是 complementary", () => {
    const closeAsk = vi.fn();
    const ask = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AskPanel open onClose={closeAsk} local /></QueryClientProvider>);
    const panel = screen.getByRole("complementary", { name: "問你的照片" });
    const askClose = within(panel).getByRole("button", { name: "關閉問 AI" });
    expect(within(panel).getByRole("heading", { level: 2 }).textContent).toBe("問你的照片");
    expect(askClose.textContent).toBe(""); // the icon only; the name is the label
    expect(askClose.title).toBe("關閉問 AI");
    fireEvent.click(askClose);
    expect(closeAsk).toHaveBeenCalledTimes(1);
    const askMarkup = askClose.innerHTML;
    const askClass = askClose.className;
    ask.unmount();

    render(<ActivityCenter open ops={[]} onClose={() => {}} />);
    const drawer = screen.getByRole("dialog", { name: "活動" });
    const activityClose = within(drawer).getByRole("button", { name: "關閉活動" });
    expect(within(drawer).getByRole("heading", { level: 2 }).textContent).toBe("活動");
    expect(activityClose.innerHTML).toBe(askMarkup);
    expect(askClass.split(" ")).toEqual(expect.arrayContaining(["panel-close", "icon-button"]));
    expect(activityClose.className.split(" ")).toEqual(expect.arrayContaining(["panel-close", "icon-button"]));
  });
});
