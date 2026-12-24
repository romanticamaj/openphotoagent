// UX audit 153: 「還需下載 8 MB」 stood beside rows marked 「● 可用」. 可用 is compatibility; whether the files are on
// this computer is a second fact, and the row now says it.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("./CaptionIndex", () => ({ CaptionIndex: () => null }));
const v = (key: string, status: string | null, level = "ok") => ({
  id: key.split("@")[1], key, pin_state: "pinned", trust_remote_code: false, runtime: "onnx", size_bytes: 4_000_000, size_estimated: false,
  vram_gb: {}, ram_gb: null, compat: { level, reasons: [] }, installation: status ? { id: "i" + key, status } : null, perf: { basis: "prior", prior: null },
});
const model = (id: string, name: string, variant: ReturnType<typeof v>) => ({
  id, display_name: name, kind: "vlm", capabilities: [], license: { spdx: "Apache-2.0" }, best_variant: variant.id, variants: [variant],
});
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    roots: async () => [{ worker_id: "w", alias: "photos", mode: "ro" }],
    faceSettings: async () => ({ enabled: false }),
    models: async () => ({ items: [
      model("qwen", "Qwen3-VL 8B", v("qwen@q4", null)),
      model("siglip", "SigLIP2", v("siglip@f16", "installed")),
      model("big", "Too Big", v("big@q8", null, "blocked")),
    ] }),
    recommendation: async () => ({
      mode: "standard", hardware: { os: "windows", gpu: "Example GPU", vram_gb: 16, ram_gb: 64 },
      combo: { variants: ["qwen@q4", "siglip@f16"], packs: [], download_bytes: 4_000_000, download_minutes: 1, installed: ["siglip@f16"], in_progress: [], blocked: [] },
    }),
  },
}));

import { ModelsPage } from "./ModelsPage";

describe("compatible is not installed", () => {
  it("[MDL-PLAN-007] 回歸：相容但還沒下載的版本在「可用」旁寫「尚未下載」；已安裝的寫「已安裝」；不相容的不提下載（UX 稽核 153：「還需下載」旁是「可用」）", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ModelsPage />
      </QueryClientProvider>,
    );
    const todo = (await screen.findByText("Qwen3-VL 8B")).closest("tr")!;
    expect((await screen.findByText(/還需下載/)).textContent).toContain("4 MB");
    // compatibility is said as before, by the same badge
    expect(within(todo).getByTestId("compat-badge").getAttribute("data-level")).toBe("ok");
    expect(within(todo).getByTestId("install-state").textContent).toBe("尚未下載");
    const done = screen.getByText("SigLIP2").closest("tr")!;
    expect(done.textContent).toContain("已安裝");
    expect(done.textContent).not.toContain("尚未下載");
    expect(within(done).queryByTestId("install-state")).toBeNull();
    const no = screen.getByText("Too Big").closest("tr")!;
    expect(within(no).queryByTestId("install-state")).toBeNull();
  });
});
