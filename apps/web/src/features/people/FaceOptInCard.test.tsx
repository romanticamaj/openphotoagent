import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import i18n from "../../lib/i18n";
import { FaceOptInCard } from "./FaceOptInCard";

vi.mock("@tanstack/react-router", () => ({
  useLocation: () => ({ pathname: "/" }),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

it("[VIEW-085] 人臉提示是一行：完整的說明仍在（截短時滑鼠停留可讀），「稍後」照樣關掉（第 152 輪：卡片把照片往下推）", async () => {
  await i18n.changeLanguage("zh-TW");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["face-settings"], { enabled: false, prompt_dismissed: false });
  const dismiss = vi.spyOn(api, "dismissFacePrompt").mockResolvedValue({ enabled: false, prompt_dismissed: true } as never);
  render(<QueryClientProvider client={client}><FaceOptInCard /></QueryClientProvider>);
  const card = screen.getByTestId("faces-optin-card");
  const words = "想用人臉找照片嗎？人臉辨識預設關閉，只在這台電腦上計算。";
  expect(card.getAttribute("data-compact")).toBe("true");
  expect(screen.getByText(words).getAttribute("title")).toBe(words);
  expect(screen.getByRole("link", { name: "了解並設定" }).getAttribute("href")).toBe("/settings/faces");
  fireEvent.click(screen.getByRole("button", { name: "稍後" }));
  await waitFor(() => expect(dismiss).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByTestId("faces-optin-card")).toBeNull());
});
