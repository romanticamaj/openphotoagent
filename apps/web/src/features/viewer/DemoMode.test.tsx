import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import i18n from "../../lib/i18n";
import { navSections } from "../../lib/nav";
import { FaceOptInCard } from "../people/FaceOptInCard";
import TimelineBatch from "./TimelineBatch";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: "/" }),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  document.documentElement.dataset.opaDemo = "readonly";
});
afterEach(() => {
  delete document.documentElement.dataset.opaDemo;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function show(content: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["face-settings"], { enabled: false, prompt_dismissed: false });
  client.setQueryData(["timeline", "buckets"], { buckets: [{ count: 12 }] });
  client.setQueryData(["albums"], []);
  render(<QueryClientProvider client={client}>{content}</QueryClientProvider>);
}

it("[STUDIO-DEMO-002] hides unsupported destinations without affecting the installed app", () => {
  const links = () => navSections(false).flatMap((section) => section.items.map((i) => i.to));
  expect(links()).toEqual(["/", "/videos", "/explore"]);
  delete document.documentElement.dataset.opaDemo;
  expect(links()).toContain("/organize");
});

it("[STUDIO-DEMO-003] the face prompt is replaced with a locally collapsible guide", () => {
  const dismiss = vi.spyOn(api, "dismissFacePrompt");
  show(<FaceOptInCard />);
  expect(screen.queryByTestId("faces-optin-card")).toBeNull();
  const toggle = screen.getByRole("button", { name: /唯讀示範/ });
  expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/search", "/videos", "/explore"]);
  fireEvent.click(toggle);
  expect(screen.queryByRole("link")).toBeNull();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(dismiss).not.toHaveBeenCalled();
});

it("[STUDIO-DEMO-004] writes never reach fetch while public search remains available", async () => {
  const network = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", network);
  await expect(api.createSelection({ asset_ids: ["sample"] })).rejects.toMatchObject({ body: { code: "DEMO_READ_ONLY" } });
  await expect(api.dismissFacePrompt()).rejects.toMatchObject({ body: { code: "DEMO_READ_ONLY" } });
  expect(network).not.toHaveBeenCalled();
  await api.search({ q: "cat" });
  expect(network).toHaveBeenCalledTimes(1);
});

it("[STUDIO-DEMO-005] selection offers preview without album, trash or share writes", () => {
  show(<TimelineBatch sel={{ all: false, ids: new Set(["aa", "bb"]), anchor: null }} onClear={vi.fn()} />);
  const bar = screen.getByTestId("timeline-batch");
  expect(bar.textContent).toMatch(/2.*預覽/);
  expect(bar.textContent).not.toMatch(/移到垃圾桶|加入相簿|分享|喜愛/);
});
