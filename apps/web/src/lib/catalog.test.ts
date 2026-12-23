import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import zh from "@opa/i18n/locales/zh-TW.json";
import en from "@opa/i18n/locales/en.json";
import zhFirst from "@opa/i18n/locales/zh-TW.json?opa-library";
import zhMore from "@opa/i18n/locales/zh-TW.json?opa-features";
import enFirst from "@opa/i18n/locales/en.json?opa-library";
import enMore from "@opa/i18n/locales/en.json?opa-features";
import * as intl from "./i18n";

function flatten(data: object, prefix = ""): Record<string, unknown> {
  return Object.fromEntries(Object.entries(data).flatMap(([key, value]) => {
    const full = prefix + key;
    return typeof value === "object" && value ? Object.entries(flatten(value, full + ".")) : [[full, value]];
  }));
}

describe("initial library catalog", () => {
  for (const [name, all, first, later] of [["zh", zh, zhFirst, zhMore], ["en", en, enFirst, enMore]] as const) {
    it(`[STUDIO-LOAD-001] ${name} has a complete disjoint partition including the keyboard-only surfaces`, () => {
      const a = flatten(first);
      const b = flatten(later);
      expect(a["firstLook.sample"]).toBeUndefined();
      expect(a["models.title"]).toBeUndefined();
      expect(a["approval.approve"]).toBeUndefined();
      for (const key of ["boot.starting", "viewer.grid", "photoDesk.size", "approval.card", "approval.open",
        "search.label", "search.placeholder", "search.unavailable.MODEL_NOT_INSTALLED", "lightbox.close", "ask.open",
        "studio.video", "faces.card", "faces.learnMore", "faces.later", "dock.title", "activity.open", "nav.photos",
        "auth.signOut", "memories.picked", "common.working"]) expect(a[key], key).toBeTruthy();
      expect(Object.keys(a).some((key) => key in b)).toBe(false);
      expect({ ...a, ...b }).toEqual(flatten(all));
      expect(gzipSync(JSON.stringify(first)).byteLength).toBeLessThan(8 * 1024);
    });
  }
  // UX audit 155: on a fresh load of `/`, the focused search box read `search.examples · search.examplesNote` until
  // the second language chunk arrived. Everything the always-mounted shell can say is in the first chunk.
  const SHELL = [
    "src/router.tsx", "src/features/search/SearchBar.tsx", "src/features/search/recentSearches.ts",
    "src/features/search/SearchLoading.tsx", "src/features/ask/shortcut.ts", "src/components/PageShell.tsx",
    "src/features/activity/ActivityHost.tsx", "src/features/activity/ProgressDock.tsx",
    "src/features/activity/OperationProgress.tsx", "src/components/NotFound.tsx", "src/components/StudioIcon.tsx",
    "src/lib/nav.ts", "src/lib/navDrawer.ts", "src/lib/notify.ts", "src/lib/pageTitle.ts",
  ];
  for (const [name, all, first] of [["zh", zh, zhFirst], ["en", en, enFirst]] as const) {
    it(`[STUDIO-LOAD-003] ${name}: every key the shell's own components name is in the first chunk`, async () => {
      const fs = await import("node:fs");
      const every = flatten(all);
      const eager = flatten(first);
      const missing: string[] = [];
      let seen = 0;
      for (const file of SHELL) {
        const source = fs.readFileSync(`${process.cwd()}/${file}`, "utf-8");
        // whole keys, as string literals…
        for (const m of source.matchAll(/["'`]([A-Za-z]\w*(?:\.[\w-]+)+)["'`]/g)) {
          if (!(m[1] in every)) continue;
          seen++;
          if (!(m[1] in eager)) missing.push(`${file}: ${m[1]}`);
        }
        // …and families built at run time: `activity.status.${…}`
        for (const m of source.matchAll(/["'`]([A-Za-z]\w*(?:\.\w+)*)\.\$\{/g)) {
          for (const key of Object.keys(every)) if (key.startsWith(`${m[1]}.`) && !(key in eager)) missing.push(`${file}: ${key}`);
        }
      }
      expect(seen).toBeGreaterThan(40); // the scan really read keys
      expect(missing).toEqual([]);
      for (const key of ["search.examples", "search.examplesNote", "search.example.a", "search.recent", "search.recentNote",
        "search.recentClear", "notFound.title", "nav.ask", "activity.open"]) expect(eager[key], key).toBeTruthy();
    });
  }
  it("[STUDIO-LOAD-002] overlapping requests share one load and can retry after failure", async () => {
    expect(intl).toHaveProperty("loadOnce");
    let tries = 0;
    const load = intl.loadOnce(async (language: string) => {
      tries++;
      if (tries === 1) throw new Error("offline");
      return language;
    });
    const pending = load("en");
    expect(load("en")).toBe(pending);
    await expect(pending).rejects.toThrow("offline");
    expect(await load("en")).toBe("en");
    expect(await load("en")).toBe("en");
    expect(await load("zh-TW")).toBe("zh-TW");
    expect(tries).toBe(3);
  });
});
