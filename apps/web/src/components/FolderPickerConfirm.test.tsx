// The confirm button of the folder picker is beside the folder's name (UX audit 153: it sat under the preview,
// 1,434 px down in an 836 px window).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeAll, expect, it, vi } from "vitest";
import i18n from "../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

vi.mock("../lib/api", async (orig) => ({
  ...(await orig<typeof import("../lib/api")>()),
  api: {
    roots: async () => [{ worker_id: "w", alias: "photos", mode: "ro" }],
    browse: async (_r: string, p: string) => ({ dirs: p === "" ? ["trip"] : [] }),
    folderPreview: async () => ({
      photos: 478, videos: 0, others: 0, bytes: 5_200_000_000, truncated: false, subfolders: [],
      samples: ["trip/a.jpg", "trip/b.jpg"], taken_from: "2024-04-03T09:00:00+08:00", taken_to: "2024-04-09T18:00:00+08:00",
    }),
    folderThumb: async () => ({ thumbnail_b64: "AAAA" }),
  },
}));

import { FolderPicker } from "./FolderPicker";

it("[ORG-UI-081] 「選擇此資料夾」在目前路徑旁邊、統計與樣本縮圖之前，捲動時留在上方", async () => {
  const pick = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <FolderPicker onPick={pick} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "photos" }));
  fireEvent.click(await screen.findByRole("button", { name: "trip" }));
  const pane = await screen.findByTestId("folder-preview");
  await within(pane).findByText("478");
  const head = within(pane).getByTestId("folder-preview-head");
  const use = within(head).getByRole("button", { name: "選擇此資料夾" });
  expect(head.textContent).toContain("photos / trip");
  expect(within(pane).getAllByTestId("use-folder")).toHaveLength(1);
  const stats = within(pane).getByText("478");
  expect(use.compareDocumentPosition(stats) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(readFileSync("src/components/FolderPicker.css", "utf8")).toMatch(/\.folder-preview-head\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0/);
  fireEvent.click(use);
  expect(pick).toHaveBeenCalledWith("photos", "trip");
});
