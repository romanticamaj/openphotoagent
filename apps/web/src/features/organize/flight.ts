// 整理時的動畫 (04 §4.4 「縮圖飛入類別欄」, ADR-0081 補充): what the run board shows, as a pure function of the run's real
// progress. The plan's rows get their status only when the Worker hands the whole run back, so while it runs the
// only truth is done / total; the executor works through the plan in its own order (undo walks it backwards), so
// the first `done` rows are the ones dealt with. Nothing here knows about time: no step is shown before the run
// has counted it.
import type { PlanAction } from "../../lib/api";

export const CARDS_SHOWN = 8;
export const MAX_FLIGHTS = 6;
const CARD_THUMBS = 3;

export type Card = { dir: string; total: number; ids: string[] };
export type Board = {
  /** The destination folders, largest first, as the completion summary lists them; at most CARDS_SHOWN. */
  cards: Card[];
  /** Folders beyond those: they share one last card. */
  more: number;
  /** For every row of the plan, in the executor's order: the card it lands in, or -1 when it lands in no folder. */
  steps: Int16Array;
  assets: Array<string | null>;
};
export type Flight = { key: string; card: number; id: string | null; way: "in" | "out" };
export type Frame = {
  /** Files in each card; one more entry for the shared last card when there is one. Their sum never exceeds `to`. */
  landed: number[];
  /** Rows the run has not dealt with. */
  pile: number;
  pileIds: string[];
  flights: Flight[];
};

/** The first folder under the output root, as PlanOutcome's summary groups them: `sorted/藝術`. */
function topFolder(a: PlanAction): string {
  const cut = a.dst_rel.indexOf("/");
  return cut < 0 ? a.dst_alias : `${a.dst_alias}/${a.dst_rel.slice(0, cut)}`;
}

/** A trash goes to no folder; a row already known to be skipped or failed did not arrive in one. */
function lands(a: PlanAction): boolean {
  return a.action !== "trash" && a.status !== "failed" && a.status !== "skipped";
}

export function boardOf(actions: PlanAction[], shown = CARDS_SHOWN): Board {
  const groups = new Map<string, { total: number; ids: string[] }>();
  for (const a of actions) {
    if (!lands(a)) continue;
    const dir = topFolder(a);
    let g = groups.get(dir);
    if (!g) groups.set(dir, (g = { total: 0, ids: [] }));
    g.total++;
    if (a.asset_id && g.ids.length < CARD_THUMBS && !g.ids.includes(a.asset_id)) g.ids.push(a.asset_id);
  }
  const sorted = [...groups].sort((a, b) => b[1].total - a[1].total);
  const cards = sorted.slice(0, shown).map(([dir, g]) => ({ dir, total: g.total, ids: g.ids }));
  const at = new Map(sorted.map(([dir], i) => [dir, Math.min(i, shown)]));
  const steps = new Int16Array(actions.length);
  const assets = new Array<string | null>(actions.length);
  actions.forEach((a, i) => {
    steps[i] = lands(a) ? at.get(topFolder(a))! : -1;
    assets[i] = a.asset_id;
  });
  return { cards, more: Math.max(0, sorted.length - shown), steps, assets };
}

/**
 * The board when the run stands at `to` rows dealt with, having stood at `from` a moment ago. `held` (paused, waiting,
 * failed) shows the same numbers and lets nothing fly. `to` below `from` is an undo: the same thing backwards.
 */
export function frameOf(board: Board, from: number, to: number, held: boolean, cap = MAX_FLIGHTS): Frame {
  const n = board.steps.length;
  const clamp = (x: number) => (Number.isFinite(x) ? Math.min(n, Math.max(0, Math.trunc(x))) : 0);
  const now = clamp(to);
  const before = clamp(from);
  const landed = new Array<number>(board.cards.length + (board.more ? 1 : 0)).fill(0);
  for (let i = 0; i < now; i++) if (board.steps[i] >= 0) landed[board.steps[i]]++;
  const pileIds: string[] = [];
  for (let i = now; i < n && pileIds.length < CARD_THUMBS; i++) {
    const id = board.assets[i];
    if (id && board.steps[i] >= 0 && !pileIds.includes(id)) pileIds.push(id);
  }
  const flights: Flight[] = [];
  const lo = Math.min(before, now);
  const span = Math.abs(now - before);
  if (!held && span > 0) {
    const way = now > before ? "in" : "out";
    const count = Math.min(cap, span);
    for (let k = 0; k < count; k++) {
      // one from each equal stretch of the rows just dealt with: the first of the stretch that lands in a folder
      const end = lo + Math.floor(((k + 1) * span) / count);
      let i = lo + Math.floor((k * span) / count);
      while (i < end && board.steps[i] < 0) i++;
      if (i < end) flights.push({ key: `${way}:${i}`, card: board.steps[i], id: board.assets[i], way });
    }
    if (way === "out") flights.reverse(); // the last one in is the first one out
  }
  return { landed, pile: n - now, pileIds, flights };
}

/** The recap of a finished run is over within this long, however many files it had. */
export const RECAP_MS = 900;
/** When the recap's three steps are taken: the last step's thumbnails have landed before RECAP_MS. */
export const RECAP_TICKS = [40, 160, 280] as const;
/** Thumbnails per recap step (fewer than a live step: 2 × 45 ms of stagger, then the 520 ms trip). */
export const RECAP_FLIGHTS = 3;

export type CatchUp = {
  /** Rows the board draws as dealt with: on its way from what it last showed to where the run ended. */
  at: number;
  /** The count the status text states: always where the run really ended. */
  said: number;
  /** Nothing left to play: show the summary. */
  over: boolean;
};

/**
 * A run that ended ahead of the board (its progress arrived in one tick): what the board shows `elapsed` ms into the
 * recap. The text is the real count from the first frame; only the cards and thumbnails catch up, in three sampled
 * steps whatever the number of files. `done` below `shown` is an undo ending. Without motion there is no recap.
 */
export function catchUp(shown: number, done: number, total: number, elapsed: number, moving: boolean): CatchUp {
  const clamp = (x: number) => (Number.isFinite(x) ? Math.min(Math.max(0, Math.trunc(total)), Math.max(0, Math.trunc(x))) : 0);
  const from = clamp(shown);
  const to = clamp(done);
  if (!moving || from === to || !(elapsed < RECAP_MS)) return { at: to, said: to, over: true };
  const steps = RECAP_TICKS.length;
  const k = RECAP_TICKS.filter((ms) => elapsed >= ms).length;
  return { at: k >= steps ? to : from + Math.trunc(((to - from) * k) / steps), said: to, over: false };
}
