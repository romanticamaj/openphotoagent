import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

const s = vi.hoisted(() => ({ asset: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: { asset: s.asset, preset: async () => ({ categories: [] }), nameFace: vi.fn() },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ to, search, children, ...rest }: { to: string; search?: object; children: React.ReactNode; "aria-label"?: string }) => (
    <a href={to} data-search={JSON.stringify(search ?? {})} aria-label={rest["aria-label"]}>{children}</a>
  ),
}));

import { InfoPanel } from "./Lightbox";

describe("from a face on a photo to every photo of them", () => {
  it("[FACE-UI-032] 資訊面板的每張臉都有「找這個人的所有照片」：沒分組的用臉的 id，已知的人用人物 id", async () => {
    s.asset.mockResolvedValue({
      id: "a1", width: 4, height: 3, taken_at: null, date_source: null, size_bytes: 1, exif: {}, human_label: null, locations: [], labels: [],
      people: [{ id: "p7", name: "測試A" }], people_faces: { p7: { bbox: [0, 0, 0.2, 0.2], ch: null } },
      unknown_faces: [{ id: "f9", bbox: [0.5, 0.1, 0.2, 0.2], small: false }, { id: "f10", bbox: [0.9, 0.1, 0.01, 0.01], small: true }],
      faces_found: { total: 2, small: 1 }, faces_state: "on",
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <InfoPanel id="a1" onSaved={() => {}} />
      </QueryClientProvider>,
    );
    const row = await screen.findByTestId("name-face-row"); // the one too small to recognise has none
    const link = within(row).getByRole("link", { name: "找這個人的所有照片" });
    expect(link.getAttribute("href")).toBe("/people/find");
    expect(JSON.parse(link.getAttribute("data-search")!)).toEqual({ face: "f9", photo: "a1" });
    const known = screen.getByRole("link", { name: "找測試A的所有照片" });
    expect(JSON.parse(known.getAttribute("data-search")!)).toEqual({ person: "p7" });
    expect(known.textContent).toContain("找照片"); // [FACE-UI-051] words, not only a magnifier
  });
});
