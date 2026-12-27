// The conversation of the 問 AI panel (ASK-UI-077): the panel is unmounted while it is closed, so its turns are in
// the tab's own storage, for a reload too. Nothing is kept once the window is closed; the server keeps, or does not
// keep, the text by its own retention setting (10 §10.3).
import type { Turn } from "./stream";

export type Thread = { id: string | null; turns: Turn[] };
const KEY = "opa.ask.thread";
const KEPT = 30; // turns
let here: Thread | null = null; // where the tab has no storage

export function loadThread(): Thread {
  let was: Thread | null = null;
  try {
    was = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Thread | null;
  } catch {
    was = here;
  }
  if (!was || !Array.isArray(was.turns)) return { id: null, turns: [] };
  // an answer nobody listens to any more has stopped
  return { ...was, turns: was.turns.map((t) => (t.status === "streaming" ? { ...t, status: "cancelled" } : t)) };
}

export function saveThread(thread: Thread): void {
  const kept = { ...thread, turns: thread.turns.slice(-KEPT) };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(kept));
    here = null;
  } catch {
    here = kept; // full or not allowed: until the page goes
  }
}

export function forgetThread(): void {
  here = null;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* nothing was kept */
  }
}
