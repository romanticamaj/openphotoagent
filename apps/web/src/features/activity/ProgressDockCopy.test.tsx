import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const state = vi.hoisted(() => ({ ops: [] as unknown[], finals: [] as unknown[], status: { jobs: [], current: [], recent: [] } as unknown }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  mediaUrl: (id: string) => `/m/${id}`,
  api: {
    operations: async (params?: string) => (params?.includes("type=job.label") ? state.finals : state.ops),
    analysisStatus: async () => state.status,
  },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
}));

import { ProgressDock } from "./ProgressDock";

const op = (type: string, done?: number, total?: number, extra: Record<string, unknown> = {}) => ({
  id: type,
  type,
  status: "running",
  progress: total ? { done, total } : {},
  ...extra,
});
const ui = () => {
  const qc = new QueryClient();
  render(
    <QueryClientProvider client={qc}>
      <ProgressDock />
    </QueryClientProvider>,
  );
  return qc;
};

afterEach(() => {
  state.ops = [];
});

describe("the card says what is really happening (UX audit 152)", () => {
  it("[ACT-UI-020] 復原時不說「照片會陸續出現」：標題與說明都是復原的", async () => {
    state.ops = [op("output.undo", 5, 20)];
    ui();
    const dock = await screen.findByTestId("progress-dock");
    await waitFor(() => expect(dock.textContent).toContain("5 / 20"));
    expect(dock.textContent).not.toContain("照片會陸續出現");
    expect(dock.textContent).not.toContain("正在處理照片");
    expect(dock.textContent).toContain("正在復原整理");
    expect(dock.textContent).toContain("正在把檔案還原成整理前的樣子");
  });

  it("[ACT-UI-021] 複製檔案時說檔案正在寫入輸出資料夾；掃描與分析時仍說照片會陸續出現", async () => {
    state.ops = [op("output.apply", 5, 20)];
    const qc = ui();
    const dock = await screen.findByTestId("progress-dock");
    await waitFor(() => expect(dock.textContent).toContain("5 / 20"));
    expect(dock.textContent).not.toContain("照片會陸續出現");
    expect(dock.textContent).toContain("檔案正在寫入輸出資料夾");
    state.ops = [op("scan", 1, 9), op("output.undo", 5, 20)];
    await qc.invalidateQueries();
    await waitFor(() => expect(dock.textContent).toContain("1 / 9"));
    expect(screen.getByTestId("progress-dock").textContent).toContain("照片會陸續出現");
    expect(screen.getByTestId("progress-dock").textContent).toContain("正在處理照片");
  });
});
