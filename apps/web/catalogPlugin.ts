import type { Plugin } from "vite";

// Keep the first library view (including its empty states, notices and keyboard controls) small.
// Split at the second level so nested groups such as search.unavailable stay together.
const library = new Set([
  "boot", "auth", "app", "nav", "studio", "activity", "common", "viewer", "photoDesk",
  "memories", "dock", "notify", "waiting", "eta", "notFound",
]);
const shared: Record<string, string[]> = {
  approval: ["card", "open"],
  ask: ["open"],
  faces: ["card", "learnMore", "later"],
  lightbox: ["close"],
  // the search box is in the top bar of every page: its list of recent searches and examples too (STUDIO-LOAD-003)
  search: ["label", "placeholder", "unavailable", "recent", "recentNote", "recentClear", "examples", "examplesNote", "example",
    "results", "resultsFor", "busy", "busyLabel"], // …and the search page's title and placeholder (SRCH-UI-079)
};

/** Compile disjoint chunks from the checked translation sources, without runtime filtering. */
export function catalogPlugin(): Plugin {
  return {
    name: "opa-catalog",
    enforce: "pre",
    transform(source, id) {
      const match = /\/locales\/(?:zh-TW|en)\.json\?opa-(library|features)$/.exec(id);
      if (!match) return;
      const initial = match[1] === "library";
      const output: Record<string, unknown> = {};
      for (const [group, section] of Object.entries(JSON.parse(source))) {
        const keys = shared[group];
        if (keys) {
          const entries = Object.entries(section as object).filter(([key]) => keys.includes(key) === initial);
          if (entries.length) output[group] = Object.fromEntries(entries);
        } else if (library.has(group) === initial) output[group] = section;
      }
      return { code: "export default " + JSON.stringify(output), map: null };
    },
  };
}
