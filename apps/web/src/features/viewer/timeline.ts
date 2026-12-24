// Timeline geometry (10 §2.2–2.3): month buckets stacked newest first; heights are estimated from the photo count
// until the bucket is laid out, so the scrubber can map any month to a y offset without loading thumbnails.
import { formatMonth } from "../../lib/dates";
import { TILE_GAP, TILE_TARGETS } from "../../lib/tiles";

export type Bucket = { month: string; count: number };
export const HEADER_H = 44;
const AVG_ASPECT = 1.4;
const TARGETS = TILE_TARGETS;
export type Density = keyof typeof TARGETS;

export function timelineSize(width: number, density: Density) {
  const gutter = width < 540 ? 48 : 64;
  const inner = Math.max(0, width - gutter);
  const limit = density === "comfortable" ? inner / 1.5 : density === "standard" ? inner / 2.9 : inner / 4.4;
  return { inner, target: Math.max(64, Math.min(TARGETS[density], Math.floor(limit))) };
}

/** Retain a reading position within the same month when the row height changes. */
export function reflowTop(before: TimelineModel, after: TimelineModel, top: number) {
  if (!before.buckets.length || !after.buckets.length || top <= 0) return 0;
  const i = before.indexAt(top);
  const next = after.buckets.findIndex((b) => b.month === before.buckets[i].month);
  if (next < 0) return 0;
  const fraction = Math.min(1, (top - before.offset(i)) / Math.max(1, before.height(i)));
  return after.offset(next) + fraction * after.height(next);
}

/** Where a month sits (VIEW-080). ``flow``: it does not fill a row and shares one with its neighbours, ``x`` px in and
 * ``w`` wide; ``lead`` is the first month of that row (itself for a month with a block of its own). */
export type Place = {
  flow: boolean; x: number; w: number; lead: number;
  /** the height of the photos in its shared row, once the row is scaled to the container (VIEW-093) */
  h?: number;
  /** whether its photos are stretched to ``w``; a month kept at the room for its name is not */
  fit?: boolean;
};
export const FLOW_GAP = 16;
/** room for a month's name above a single narrow photo */
export const FLOW_MIN = 112;
const FLOW_PAD = 12;

/** A shared row's height: the month names, one row of photos, and air below. */
export function flowHeight(target: number): number {
  return HEADER_H + target + FLOW_PAD;
}

/** A month's photos side by side at the row height, guessed from its count until they are loaded. */
export function estimateWidth(count: number, target: number, gap = TILE_GAP): number {
  return count * target * AVG_ASPECT + Math.max(0, count - 1) * gap;
}

/** Consecutive months whose photos do not fill a row continue on the same row (audit round 152: a month with one
 * photo left the rest of its row empty). ``widths``: each month's photos side by side at the row height. A month
 * that fills the width keeps its own block, and the months after it start a new row. */
export function flowMonths(widths: ArrayLike<number>, inner: number): Place[] {
  const out: Place[] = [];
  let x = 0;
  let lead = -1;
  for (let i = 0; i < widths.length; i++) {
    const w = Math.max(widths[i], FLOW_MIN);
    if (!(inner > 0) || !(widths[i] < inner) || w > inner) {
      out.push({ flow: false, x: 0, w: inner, lead: i });
      lead = -1;
      continue;
    }
    if (lead < 0 || x + w > inner) {
      lead = i;
      x = 0;
    }
    out.push({ flow: true, x, w, lead });
    x += w + FLOW_GAP;
  }
  return out;
}

const SCALE_MIN = 0.8;
const SCALE_MAX = 1.25;

/** ``flowMonths`` with the rows scaled to the container (audit round 153: tiles stayed at the size setting's width, so
 * every row ended in dead space). The size setting is a target: a row takes the number of months whose scale is
 * nearest 1, within [0.8, 1.25], and ends exactly at the right edge. The last row of a run keeps the scale of the row
 * above it, as a justified layout does not stretch its last row. */
export function fluidMonths(widths: ArrayLike<number>, inner: number, target: number): Place[] {
  const n = widths.length;
  const flows = (i: number) => inner > 0 && widths[i] < inner && Math.max(widths[i], FLOW_MIN) <= inner;
  const natural = (from: number, to: number) => {
    let s = FLOW_GAP * (to - from - 1);
    for (let i = from; i < to; i++) s += Math.max(widths[i], FLOW_MIN);
    return s;
  };
  /** the scale at which months [from, to) end at the right edge; those narrower than their name's room stay there */
  const fill = (from: number, to: number) => {
    let s = 1;
    let held = "";
    for (let pass = 0; pass < 4; pass++) {
      let flex = 0;
      let fixed = FLOW_GAP * (to - from - 1);
      let now = "";
      for (let i = from; i < to; i++) {
        if (widths[i] * s < FLOW_MIN) {
          fixed += FLOW_MIN;
          now += `${i},`;
        } else flex += widths[i];
      }
      if (pass > 0 && now === held) break;
      held = now;
      if (!(flex > 0)) return 1;
      s = (inner - fixed) / flex;
    }
    return s;
  };
  const out: Place[] = [];
  const emit = (from: number, to: number, s: number) => {
    let x = 0;
    for (let i = from; i < to; i++) {
      const fit = widths[i] * s >= FLOW_MIN;
      const w = fit ? widths[i] * s : FLOW_MIN;
      out.push({ flow: true, x, w, lead: from, h: target * s, fit });
      x += w + FLOW_GAP;
    }
    return x - FLOW_GAP;
  };
  const row = (from: number, to: number, s: number) => {
    const at = out.length;
    if (emit(from, to, s) <= inner + 0.01) return;
    out.length = at; // the months held at their minimum did not settle: natural size, which fits
    emit(from, to, 1);
  };
  let i = 0;
  while (i < n) {
    if (!flows(i)) {
      out.push({ flow: false, x: 0, w: inner, lead: i });
      i++;
      continue;
    }
    let above: number | null = null; // the scale of the row above, in this run of sparse months
    while (i < n && flows(i)) {
      let end = i + 1;
      while (end < n && flows(end) && natural(i, end + 1) <= inner) end++;
      if (end >= n || !flows(end)) {
        row(i, end, Math.min(fill(i, end), above ?? SCALE_MAX, SCALE_MAX)); // the run's last row
        i = end;
        break;
      }
      const up = fill(i, end);
      const down = fill(i, end + 1);
      if (down >= SCALE_MIN && down < 1 && 1 / down < up) {
        end++;
        above = down;
      } else above = Math.min(up, SCALE_MAX);
      row(i, end, above);
      i = end;
    }
  }
  return out;
}

export class TimelineModel {
  /** each month as a block of its own: estimated, cached or laid out */
  private own: number[];
  private heights: number[];
  private leads: number[] | null = null;
  private offsets: number[] = [];
  private cum: number[] = [];
  readonly totalCount: number;

  constructor(readonly buckets: Bucket[], readonly width: number, readonly target: number, cached?: (number | undefined)[]) {
    this.own = buckets.map((b, i) => cached?.[i] ?? HEADER_H + estimate(b.count, width, target));
    this.heights = [...this.own];
    let c = 0;
    for (const b of buckets) {
      this.cum.push(c);
      c += b.count;
    }
    this.totalCount = c;
    this.reflow();
  }

  private reflow() {
    let y = 0;
    this.offsets = this.heights.map((h) => {
      const o = y;
      y += h;
      return o;
    });
  }

  height(i: number): number {
    return this.heights[i];
  }
  offset(i: number): number {
    return this.offsets[i] ?? this.total();
  }
  total(): number {
    return this.heights.reduce((a, b) => a + b, 0);
  }
  setHeight(i: number, h: number) {
    if (Math.abs(this.own[i] - h) < 0.5) return;
    this.own[i] = h;
    if (this.leads && this.leads[i] >= 0) return; // in a shared row: kept for when it has a block of its own again
    this.heights[i] = h;
    this.reflow();
  }
  /** Shared rows (VIEW-081): the first month of a row carries the row's height and the others none, so every month
   * of the row is mounted with it. Returns whether anything moved. */
  setFlow(places: Place[], rowHeight: number): boolean {
    const leads = this.buckets.map((_, i) => (places[i]?.flow ? places[i].lead : -1));
    // a row scaled to the container (VIEW-094) is as tall as its own photos
    const next = this.own.map((h, i) => (leads[i] < 0 ? h : leads[i] === i ? (places[i].h != null ? flowHeight(places[i].h!) : rowHeight) : 0));
    const same = next.every((h, i) => Math.abs(h - this.heights[i]) < 0.5) && leads.every((l, i) => l === (this.leads?.[i] ?? -1));
    this.leads = leads;
    if (same) return false;
    this.heights = next;
    this.reflow();
    return true;
  }
  /** the first month of the row ``i`` is in (itself, with a block of its own) */
  lead(i: number): number {
    const l = this.leads?.[i] ?? -1;
    return l < 0 ? i : l;
  }
  /** the top of the row or block month ``i`` is drawn in */
  anchor(i: number): number {
    return this.offset(this.lead(i));
  }
  /** Months ``start``…``end`` widened to whole shared rows (VIEW-092): the months after a row's first have no height
   * of their own, so a virtualizer leaves them out while their row is only partly in view. */
  span(start: number, end: number): [number, number] {
    const last = this.buckets.length - 1;
    let to = Math.min(end, last);
    while (to < last && this.leads && this.leads[to + 1] >= 0 && this.leads[to + 1] === this.lead(to)) to++;
    return [Math.min(start, this.lead(Math.max(0, start))), Math.max(end, to)];
  }
  indexAt(y: number): number {
    return Math.max(0, upper(this.offsets, y) - 1);
  }
  /** where a jump to month ``i`` comes to rest: its row at the top, or the end of the timeline */
  landing(i: number, viewport: number): number {
    return Math.min(this.anchor(i), Math.max(0, this.total() - viewport));
  }
  /** Several short months can share the same final scroll position. Keep the slider on the one requested. */
  visibleMonth(top: number, viewport: number, requested: string | null): number {
    if (requested != null) {
      const i = this.buckets.findIndex((b) => b.month === requested);
      if (i >= 0) {
        if (Math.abs(top - this.landing(i, viewport)) <= 2) return i;
      }
    }
    return this.indexAt(top);
  }
  offsetOfMonth(month: string): number {
    const i = this.buckets.findIndex((b) => b.month === month);
    return i < 0 ? 0 : this.offset(i);
  }
  /** Scrubber: each month takes space proportional to its photo count (10 §2.3). */
  scrubFraction(i: number): number {
    return this.totalCount ? this.cum[i] / this.totalCount : 0;
  }
  indexAtScrub(f: number): number {
    const n = Math.min(Math.max(f, 0), 1) * this.totalCount;
    return Math.min(this.buckets.length - 1, Math.max(0, upper(this.cum, n) - 1));
  }
}

function estimate(count: number, width: number, target: number): number {
  const perRow = Math.max(1, Math.floor(width / (target * AVG_ASPECT)));
  return Math.ceil(count / perRow) * (target + 2);
}

/** first index whose value is > x */
function upper(a: number[], x: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function monthLabel(month: string, lang: string): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  return formatMonth(Number(m[1]), Number(m[2]), lang);
}

/** below this width a shared row of sparse months is named once, as a range */
export const MERGE_BELOW = 540;
const SPARSE = 2;

/**
 * Which month names a narrow screen draws (VIEW-125): on a phone two months share a row, and with one or two photos
 * each nearly every photo stood under a month name of its own. A shared row whose months all have at most two photos
 * is named once, over the row: its first month carries the range `{ from, to }` (indices, newest first), the others
 * are "in" it. `null` is a month under its own name: wider screens, rows of one, fuller months, photos with no date.
 */
export function mergedMonths(places: ArrayLike<Place | undefined>, buckets: ArrayLike<Bucket>, inner: number): Array<null | "in" | { from: number; to: number }> {
  const n = Math.min(places.length, buckets.length);
  const out: Array<null | "in" | { from: number; to: number }> = Array.from({ length: places.length }, () => null);
  if (!(inner > 0) || inner >= MERGE_BELOW) return out;
  let i = 0;
  while (i < n) {
    const lead = places[i]?.flow ? places[i]!.lead : -1;
    let end = i + 1;
    while (lead === i && end < n && places[end]?.flow && places[end]!.lead === lead) end++;
    let sparse = end - i >= 2;
    for (let k = i; sparse && k < end; k++) sparse = buckets[k].count <= SPARSE && /^\d{4}-\d{2}$/.test(buckets[k].month);
    if (sparse) {
      out[i] = { from: i, to: end - 1 };
      for (let k = i + 1; k < end; k++) out[k] = "in";
    }
    i = end;
  }
  return out;
}
