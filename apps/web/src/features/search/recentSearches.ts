// The last few searches, for the list under the empty search box (SRCH-UI-071). They stay in this browser's
// localStorage: never sent to the API, a worker or a model, and one button clears them (SRCH-UI-073).
const KEY = "opa.search.recent";
export const RECENT_MAX = 8;

export function recentSearches(): string[] {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, RECENT_MAX) : [];
  } catch {
    return []; // no storage, or not ours: nothing remembered
  }
}

export function rememberSearch(q: string): string[] {
  const value = Array.from(q.trim()).slice(0, 200).join("");
  if (!value) return recentSearches();
  const next = [value, ...recentSearches().filter((x) => x !== value)].slice(0, RECENT_MAX);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* a full or closed storage loses the history, not the search */
  }
  return next;
}

export function forgetSearches(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* nothing to forget */
  }
}
