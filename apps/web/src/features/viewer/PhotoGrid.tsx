// <PhotoGrid> (10 §2.2): month buckets with known counts are stacked by TimelineModel (estimated heights until
// laid out); TanStack Virtual decides which buckets mount, and inside a bucket only the rows near the viewport
// render (≤ ~400 tiles on a 4K screen). Layout runs in a Web Worker. ThumbHash paints every tile before its image.
import { Edited } from "../../lib/editView";
import { Link } from "@tanstack/react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActivity } from "../activity/ActivityHost";
import { api, mediaUrl, type TimelineAsset } from "../../lib/api";
import { turnStyle } from "../../lib/turn";
import { placeholder } from "../../lib/thumbhash";
import type { Layout } from "./layout";
import { DAY_H, fitRow, single, thumbVariant, visibleTiles } from "./layout";
import { layoutAsync } from "./layoutClient";
import { Scrubber } from "./Scrubber";
import { HEADER_H, TimelineModel, estimateWidth, flowHeight, fluidMonths, mergedMonths, monthLabel, reflowTop, timelineSize, type Bucket, type Density } from "./timeline";
import { formatDate, formatMonthRange } from "../../lib/dates";


/** The first grid photo has come: the memory card's thumbnails may load now (round 142, MEM-056). Once a page. */
function firstPhoto(): void {
  const w = window as Window & { __opaFirstPhoto?: boolean };
  if (w.__opaFirstPhoto) return;
  w.__opaFirstPhoto = true;
  window.dispatchEvent(new Event("opa:first-photo"));
}

export type GridPos = { bucket: number; index: number };
const ACTION = "btn btn-md rounded-[var(--radius-md)] px-4 font-semibold";
/** Its own component: the activity query ticks every second, and the grid must not render with it. */
function EmptyLibrary() {
  const { t, i18n } = useTranslation();
  const working = useActivity().data?.some((o) => ["scan", "job.label"].includes(o.type)) ?? false;
  // someone who has only videos: the library is not empty, they are on another page (VID-UI-031)
  const videos = useQuery({ queryKey: ["videos", "any"], queryFn: () => api.videos({ limit: 1, offset: 0 }), retry: false, staleTime: 30_000 }).data?.indexed ?? 0;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-base font-semibold">{t(working ? "viewer.arriving" : videos ? "viewer.onlyVideos" : "viewer.empty")}</p>
      {working ? null : (
        <>
          <p className="max-w-md text-[var(--text-muted)]">{videos ? t("viewer.onlyVideosHint", { n: videos.toLocaleString(i18n.language) }) : t("viewer.emptyHint")}</p>
          {videos ? <Link to="/videos" className={`${ACTION} bg-[var(--accent)] text-[var(--accent-fg)]`}>{t("viewer.toVideos")}</Link> : null}
          <Link to="/import" className={`${ACTION} ${videos ? "border border-[var(--border)]" : "bg-[var(--accent)] text-[var(--accent-fg)]"}`}>
            {t("viewer.emptyAction")}
          </Link>
        </>
      )}
    </div>
  );
}

/** A month's layout is redone when its data changes, not only its width: a photo turned in the Lightbox kept its old
 * tile shape until a reload (ROT-004). */
export function layoutKey(month: string | undefined, width: number, target: number, shapes: string): string {
  return `${month}@${width}@${target}@${shapes}`;
}

/** The tile shapes of a month, cheap to compare: a refetch with the same shapes keeps its layout. */
export function shapesOf(assets: Array<{ w: number | null; h: number | null }>): string {
  let n = 0;
  for (const a of assets) n = (Math.imul(n, 31) + (a.w ?? 0) * 7 + (a.h ?? 0)) | 0;
  return `${assets.length}:${n}`;
}

export type GridApi = {
  total: number;
  ordinal: (p: GridPos) => number;
  at: (ordinal: number) => Promise<{ asset: TimelineAsset; pos: GridPos } | null>;
};


const FAST_SCREENS_PER_S = 4;
// the tiles below come from React state, a frame behind the browser's scroll: a wheel flick moves three screens in that
// frame. Only ThumbHash backgrounds are painted while scrolling fast, so reaching further ahead is cheap (VIEW-003).
const FAST_OVERSCAN_ROWS = 30;
/** how many animation frames (about a second) the timeline waits for the tile of the photo the viewer closed on */
const RETURN_FRAMES = 60;

function aspect(a: TimelineAsset): number {
  return a.w && a.h ? Math.min(Math.max(a.w / a.h, 0.25), 4) : 1.5;
}

export function PhotoGrid({
  density = "standard",
  onOpen,
  focusAsset,
  chosen,
  choosing: anyChosen = false,
  onPick,
  onPickAll,
  onScrolledAway,
  onSpan,
}: {
  density?: Density;
  onOpen: (pos: GridPos, api: GridApi) => void;
  focusAsset?: string | null;
  /** photos chosen on the timeline (VIEW-038); with `onPick`, Ctrl/⌘-click, Shift-click, Space and Shift+arrows choose */
  chosen?: (id: string) => boolean;
  choosing?: boolean;
  onPick?: (id: string, how: "toggle" | "range", order: string[]) => void;
  /** Ctrl/⌘+A: the whole library (VIEW-042), not the page's text */
  onPickAll?: () => void;
  /** a Shift range from `anchor` to `to` (VIEW-045): the page adds it to what was chosen before the range began */
  onSpan?: (anchor: string, to: string, order: string[]) => void;
  /** whether the timeline is scrolled away from its top (MEM-009: 那年今日 steps aside) */
  onScrolledAway?: (away: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [viewport, setViewport] = useState(800);
  const [scrollTop, setScrollTop] = useState(0);
  const [jumped, setJumped] = useState<string | null>(null);
  const [fast, setFast] = useState(false);
  const [, bump] = useState(0);
  const [focus, setFocus] = useState<GridPos>({ bucket: 0, index: 0 });
  const layouts = useRef(new Map<string, Layout>());
  const { inner: innerWidth, target } = timelineSize(width, density);
  const shown = useRef(new Map<string, Layout>());
  const qc = useQueryClient();

  const buckets = useQuery({ queryKey: ["timeline", "buckets"], queryFn: api.buckets });
  const list: Bucket[] = useMemo(() => buckets.data?.buckets ?? [], [buckets.data]);
  const hasPhotos = list.length > 0;
  const model = useMemo(() => new TimelineModel(list, innerWidth || 1, target, list.map((month) => {
    const old = shown.current.get(`${month.month}@${innerWidth}@${target}`);
    return old ? HEADER_H + old.height : undefined;
  })), [list, innerWidth, target]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth);
      setViewport(el.clientHeight);
    });
    ro.observe(el);
    setWidth(el.clientWidth);
    setViewport(el.clientHeight);
    return () => ro.disconnect();
  }, [hasPhotos]); // the empty state has no scroller: measure again when the first photos arrive (IMP-014)

  const virt = useVirtualizer({
    count: list.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => model.height(i),
    overscan: 1,
    // every month of a shared row with the row (VIEW-092): only its first month has a height for the virtualizer
    rangeExtractor: (r) => {
      const [from, to] = model.span(Math.max(0, r.startIndex - r.overscan), Math.min(r.count - 1, r.endIndex + r.overscan));
      return Array.from({ length: Math.max(0, to - from + 1) }, (_, k) => from + k);
    },
  });

  // fast scroll: paint ThumbHash only, load images once scrolling settles for 120 ms (10 §2.2)
  const last = useRef({ y: 0, t: 0 });
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const awayCb = useRef(onScrolledAway);
  awayCb.current = onScrolledAway;
  const away = useRef(false);
  const onScroll = useCallback(() => {
    const el = scrollRef.current!;
    // past the first rows the card above steps aside; it comes back only at the very top, so it does not flicker
    const next = away.current ? el.scrollTop > 8 : el.scrollTop > 120;
    if (next !== away.current) {
      away.current = next;
      awayCb.current?.(next);
    }
    const now = performance.now();
    const v = Math.abs(el.scrollTop - last.current.y) / Math.max(1, now - last.current.t);
    last.current = { y: el.scrollTop, t: now };
    setScrollTop(el.scrollTop);
    if (v * 1000 > FAST_SCREENS_PER_S * el.clientHeight) setFast(true);
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => setFast(false), 120);
  }, []);

  const items = virt.getVirtualItems();
  const mounted = items.map((v) => list[v.index]?.month).filter(Boolean) as string[];
  const bucketData = useQueries({
    queries: list.map((b) => ({
      queryKey: ["timeline", "bucket", b.month],
      queryFn: () => api.bucket(b.month),
      enabled: mounted.includes(b.month),
      staleTime: 60_000,
    })),
  });

  // months that do not fill a row share one (VIEW-080): placed from their photos' widths, guessed until they load
  const flowH = flowHeight(target);
  const flowLayouts = useRef(new Map<string, Layout>());
  const flowLayout = (i: number): Layout | undefined => {
    const data = bucketData[i]?.data;
    if (!data) return undefined;
    const key = layoutKey(list[i]?.month, 0, target, shapesOf(data.assets));
    let l = flowLayouts.current.get(key);
    if (!l) flowLayouts.current.set(key, (l = single(data.assets.map(aspect), target)));
    return l;
  };
  // the row is then scaled to end at the right edge (VIEW-093): the size setting is a target, not a fixed width
  const places = fluidMonths(list.map((b, i) => {
    // surely a full row, however narrow its photos: not measured (a month of thousands, on every scroll frame)
    if (estimateWidth(b.count, target * 0.25) >= innerWidth) return Infinity;
    return flowLayout(i)?.width ?? estimateWidth(b.count, target);
  }), innerWidth, target);
  const merges = mergedMonths(places, list, innerWidth);
  const placed = useRef(new Map<string, Layout>());
  /** a month's photos in its place in a shared row: stretched to it, at the row's height */
  const placedLayout = (i: number): Layout | undefined => {
    const data = bucketData[i]?.data;
    const place = places[i];
    if (!data || !place) return undefined;
    const h = place.h ?? target;
    const key = `${layoutKey(list[i]?.month, place.w, h, shapesOf(data.assets))}@${place.fit}`;
    let l = placed.current.get(key);
    if (!l) {
      if (placed.current.size > 600) placed.current.clear(); // a window dragged wider leaves a layout a pixel
      const shapes = data.assets.map(aspect);
      placed.current.set(key, (l = place.fit ? fitRow(shapes, place.w, h) : single(shapes, h)));
    }
    return l;
  };
  useLayoutEffect(() => {
    if (!model.setFlow(places, flowH)) return;
    virt.measure();
    bump((n) => n + 1);
  });

  // The virtualizer also caches sizes. Invalidate those when returning to a previously measured density.
  const lastModel = useRef(model);
  useLayoutEffect(() => {
    const previous = lastModel.current;
    lastModel.current = model;
    if (previous === model) return;
    // (after the shared rows above are in the new model: the reading position is kept against its real heights)
    const el = scrollRef.current;
    const y = el?.scrollTop ?? 0;
    virt.measure();
    if (el && previous.buckets === model.buckets && y > 0) {
      el.scrollTop = reflowTop(previous, model, y);
      setScrollTop(el.scrollTop);
    }
  }, [model, virt]);

  // A jump lands on guessed heights. Until a hand or a key moves the timeline it follows its month as the real ones
  // come in (VIEW-166): the timeline stopped short, with the scrubber on another month. Held only once it is there,
  // since the scroller may not be as tall yet as the model already is.
  const landed = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const i = jumped == null ? -1 : list.findIndex((b) => b.month === jumped);
    if (!el || i < 0) {
      landed.current = null;
      return;
    }
    const top = model.landing(i, viewport);
    if (landed.current != null && Math.abs(landed.current - top) < 1) return;
    if (Math.abs(el.scrollTop - top) > 2) {
      el.scrollTop = top;
      setScrollTop(el.scrollTop);
    }
    landed.current = Math.abs(el.scrollTop - top) <= 2 ? top : null;
  });

  // lay out loaded buckets off the main thread; replace estimates with real heights. A pending layout is never
  // dropped by a re-render (that left months stuck empty); only unmounting discards results.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (settle.current) clearTimeout(settle.current);
    };
  }, []);
  const pendingLayout = useRef(new Map<string, Layout>());
  useEffect(() => {
    if (!innerWidth) return;
    list.forEach((b, i) => {
      const data = bucketData[i]?.data;
      const key = layoutKey(b.month, innerWidth, target, data ? shapesOf(data.assets) : "");
      if (!data || layouts.current.has(key) || pendingLayout.current.has(key)) return;
      const placeholder: Layout = { rows: [], height: model.height(i) - HEADER_H, width: innerWidth };
      pendingLayout.current.set(key, placeholder);
      void layoutAsync(data.assets.map(aspect), innerWidth, target, dayGroups(data.assets)).then((l) => {
        pendingLayout.current.delete(key);
        if (!alive.current) return;
        layouts.current.set(key, l);
        shown.current.set(`${b.month}@${innerWidth}@${target}`, l); // the month's latest, until the next is ready
        const current = lastModel.current;
        if (current.width !== innerWidth || current.target !== target) return;
        const idx = current.buckets.findIndex((x) => x.month === b.month);
        if (idx >= 0) current.setHeight(idx, HEADER_H + l.height);
        virt.measure();
        bump((n) => n + 1);
      });
    });
  });

  // a re-layout (a photo turned, ROT-004) shows the previous one until it is ready: tiles never blink out
  const layoutOf = (i: number) => {
    if (places[i]?.flow) return placedLayout(i);
    const data = bucketData[i]?.data;
    const exact = data ? layouts.current.get(layoutKey(list[i]?.month, innerWidth, target, shapesOf(data.assets))) : undefined;
    return exact ?? shown.current.get(`${list[i]?.month}@${innerWidth}@${target}`);
  };
  const assetsOf = (i: number) => bucketData[i]?.data?.assets;
  /** the loaded photos in timeline order: what a Shift-click range spans */
  const loadedOrder = () => list.flatMap((_, i) => (assetsOf(i) ?? []).map((a) => a.id));
  const choosing = Boolean(onPick && anyChosen);
  const pick = (id: string | undefined, how: "toggle" | "range") => id && onPick?.(id, how, loadedOrder());

  const gridApi: GridApi = useMemo(
    () => ({
      total: model.totalCount,
      ordinal: (p) => {
        let n = 0;
        for (let i = 0; i < p.bucket; i++) n += list[i].count;
        return n + p.index;
      },
      at: async (ord) => {
        if (ord < 0 || ord >= model.totalCount) return null;
        let b = 0;
        let n = ord;
        while (b < list.length && n >= list[b].count) n -= list[b++].count;
        const month = list[b].month;
        const data = await qc.fetchQuery({ queryKey: ["timeline", "bucket", month], queryFn: () => api.bucket(month) });
        const asset = data.assets[n];
        return asset ? { asset, pos: { bucket: b, index: n } } : null;
      },
    }),
    [list, model, qc],
  );

  // keep the Lightbox's current photo in view when it closes (focus restore). The viewer may have gone on to a photo
  // whose row, or whose month, the timeline is not drawing (VIEW-150/151): its month was read by the viewer, so it
  // is found there; the timeline scrolls to its row, and the tile is focused once it is drawn. Not for ever
  // (VIEW-152): after RETURN_FRAMES the timeline itself takes focus, so the keyboard still has a place.
  const drawn = useRef({ layoutOf, model });
  drawn.current = { layoutOf, model };
  const seeking = useRef(0);
  const stopSeeking = () => {
    cancelAnimationFrame(seeking.current);
    seeking.current = 0;
  };
  useEffect(() => {
    if (!focusAsset) return;
    let bucket = -1;
    let index = -1;
    for (let b = 0; b < list.length && index < 0; b++) {
      const assets = assetsOf(b) ?? qc.getQueryData<{ assets: TimelineAsset[] }>(["timeline", "bucket", list[b].month])?.assets;
      index = assets?.findIndex((a) => a.id === focusAsset) ?? -1;
      if (index >= 0) bucket = b;
    }
    if (index < 0) return;
    setJumped(null); // the way back to the viewer's photo is not pulled to a month asked for before
    setFocus({ bucket, index });
    let sent: number | null = null;
    let asked = false;
    const seek = (left: number) => {
      seeking.current = 0;
      const tile = document.querySelector<HTMLElement>(`[data-asset="${focusAsset}"]`);
      if (tile) {
        // in the middle of the timeline, not flush with the edge focus alone would stop at (VIEW-158)
        tile.focus({ preventScroll: true });
        return tile.scrollIntoView?.({ block: "center" });
      }
      const el = scrollRef.current;
      if (left <= 0 || !el) return el?.focus({ preventScroll: true });
      const now = drawn.current;
      const row = now.layoutOf(bucket)?.rows.find((r) => r.tiles.some((x) => x.index === index));
      if (row) {
        // its row in the middle of the window; again only when the months above it changed height
        const top = Math.max(0, Math.round(now.model.anchor(bucket) + HEADER_H + row.y - (el.clientHeight - row.height) / 2));
        if (top !== sent) el.scrollTop = sent = top;
      } else if (!asked) {
        asked = true;
        virt.scrollToIndex(now.model.lead(bucket), { align: "start" });
      }
      seeking.current = requestAnimationFrame(() => seek(left - 1));
    };
    seeking.current = requestAnimationFrame(() => seek(RETURN_FRAMES));
    return stopSeeking;
  }, [focusAsset]);

  let moved: string | undefined; // the photo the last moveFocus went to (Shift+arrow, VIEW-043)
  const spanAnchor = useRef<string | null>(null); // where the current Shift range began
  const moveFocus = (dir: "left" | "right" | "up" | "down") => {
    const l = layoutOf(focus.bucket);
    const assets = assetsOf(focus.bucket);
    if (!l || !assets) return;
    let { bucket, index } = focus;
    if (dir === "left" || dir === "right") {
      index += dir === "left" ? -1 : 1;
      if (index < 0 && bucket > 0) {
        bucket--;
        index = (assetsOf(bucket)?.length ?? 1) - 1;
      } else if (index >= assets.length && bucket < list.length - 1) {
        bucket++;
        index = 0;
      }
    } else {
      const r = l.rows.findIndex((row) => index >= row.tiles[0].index && index < row.tiles[0].index + row.count);
      const tile = l.rows[r]?.tiles.find((x) => x.index === index);
      const nr = l.rows[r + (dir === "up" ? -1 : 1)];
      if (nr && tile) {
        const cx = tile.x + tile.w / 2;
        index = nr.tiles.reduce((best, x) => (Math.abs(x.x + x.w / 2 - cx) < Math.abs(best.x + best.w / 2 - cx) ? x : best)).index;
      } else if (!nr && dir === "down") {
        // out of this row: the months beside it in a shared row are not below it (VIEW-083)
        let next = bucket + 1;
        while (next < list.length && model.lead(next) === model.lead(bucket)) next++;
        if (next < list.length) {
          bucket = next;
          index = 0;
        }
      } else if (!nr && dir === "up" && model.lead(bucket) > 0) {
        bucket = model.lead(bucket) - 1;
        index = 0;
      }
    }
    index = Math.max(0, index);
    setFocus({ bucket, index });
    const id = assetsOf(bucket)?.[index]?.id;
    moved = id;
    if (bucket !== focus.bucket) virt.scrollToIndex(model.lead(bucket), { align: "start" });
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-asset="${id}"]`);
      el?.focus();
      el?.scrollIntoView({ block: "nearest" });
    });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    setJumped(null);
    const el = scrollRef.current!;
    if (!e.shiftKey && e.key !== "Shift") spanAnchor.current = null; // a key without Shift ends the range
    // Shift+arrow extends the choice to the photo it moves to, as in Finder (VIEW-043)
    const arrow = (dir: "left" | "right" | "up" | "down") => {
      const from = assetsOf(focus.bucket)?.[focus.index]?.id;
      moved = undefined;
      moveFocus(dir);
      if (!e.shiftKey || !onSpan || !moved || moved === from || !from) return;
      // the range runs from where Shift began to here, so going back shrinks it, past the start too (VIEW-044/045)
      spanAnchor.current ??= from;
      onSpan(spanAnchor.current, moved, loadedOrder());
    };
    if ((e.key === "a" || e.key === "A") && (e.ctrlKey || e.metaKey) && onPickAll) {
      e.preventDefault(); // not the page's text (audit round 52)
      onPickAll();
      return;
    }
    const keys: Record<string, () => void> = {
      ArrowLeft: () => arrow("left"),
      ArrowRight: () => arrow("right"),
      ArrowUp: () => arrow("up"),
      ArrowDown: () => arrow("down"),
      // the focused tile may scroll out and unmount: keep keyboard focus on the grid container itself
      PageUp: () => (el.focus({ preventScroll: true }), el.scrollBy({ top: -el.clientHeight })),
      PageDown: () => (el.focus({ preventScroll: true }), el.scrollBy({ top: el.clientHeight })),
      Home: () => (el.focus({ preventScroll: true }), el.scrollTo({ top: 0 })),
      End: () => (el.focus({ preventScroll: true }), el.scrollTo({ top: el.scrollHeight })),
      Enter: () => onOpen(focus, gridApi),
      ...(onPick ? { " ": () => pick(assetsOf(focus.bucket)?.[focus.index]?.id, e.shiftKey ? "range" : "toggle") } : {}),
    };
    const f = keys[e.key];
    if (f) {
      e.preventDefault();
      f();
    }
  };

  const jumpTo = (bucket: number) => {
    landed.current = null;
    setJumped(list[bucket]?.month ?? null);
    virt.scrollToIndex(model.lead(bucket), { align: "start" }); // the row it is in, when it shares one
  };

  if (buckets.isPending) return (
    <div role="status" className="desk-loading search-progress">{t("photoDesk.loading")}</div>
  );
  if (buckets.isError && !list.length) return (
    <div role="alert" className="desk-loading">
      {t("photoDesk.failed")}
      <button type="button" onClick={() => void buckets.refetch()}>{t("photoDesk.retry")}</button>
    </div>
  );
  if (buckets.isSuccess && list.length === 0) {
    return <EmptyLibrary />;
  }

  // global row numbering for aria-rowindex (unlaid buckets count their estimated rows)
  const rowBase: number[] = [];
  let rows = 0;
  list.forEach((b, i) => {
    rowBase.push(rows);
    rows += 1 + (layoutOf(i)?.rows.length || Math.max(1, Math.round((model.height(i) - HEADER_H) / (target + 2))));
  });

  return (
    <div className="relative h-full">
      <div
        ref={scrollRef}
        className="timeline"
        onScroll={onScroll}
        // …and a hand on the timeline ends the way back to the viewer's photo: it is not scrolled under it
        onWheelCapture={() => (setJumped(null), stopSeeking())}
        onPointerDownCapture={() => (setJumped(null), stopSeeking())}
        role="grid"
        aria-label={t("viewer.grid")}
        aria-rowcount={rows}
        aria-readonly="true"
        aria-multiselectable={onPick ? true : undefined}
        onKeyDown={onKeyDown}
        tabIndex={-1}
        data-testid="photo-grid"
        data-density={density}
        data-selecting={anyChosen || undefined}
        // every mounted month has its photos and its real layout (tests and snapshots wait for this)
        data-settled={items.length > 0 && items.every((v) => assetsOf(v.index) && (layoutOf(v.index)?.rows.length ?? 0) > 0) ? "true" : "false"}
      >
        <div style={{ height: virt.getTotalSize(), position: "relative" }}>
          {items.map((v) => {
            const b = list[v.index];
            const l = layoutOf(v.index);
            const assets = assetsOf(v.index);
            const place = places[v.index];
            const flow = Boolean(place?.flow);
            // in a shared row only the first month has the row's height: the others start where it ends
            const top = flow ? model.anchor(v.index) : v.start;
            const rowH = flow ? flowHeight(place.h ?? target) : v.size;
            const label = monthLabel(b.month, i18n.language) ?? t("viewer.unknownDate");
            // a narrow screen, a row of months with a photo or two each: one range over the row (VIEW-125)
            const merged = merges[v.index];
            const range = merged && merged !== "in" ? formatMonthRange(list[merged.to].month, list[merged.from].month, i18n.language) : null;
            const local = scrollTop - top - HEADER_H;
            const tiles = l && assets ? visibleTiles(l, local, viewport, fast ? FAST_OVERSCAN_ROWS : 2) : [];
            const rowOf = new Map<number, number>();
            l?.rows.forEach((r, ri) => r.tiles.forEach((x) => rowOf.set(x.index, ri)));
            const byRow = new Map<number, typeof tiles>();
            for (const x of tiles) {
              const ri = rowOf.get(x.index)!;
              if (!byRow.has(ri)) byRow.set(ri, []);
              byRow.get(ri)!.push(x);
            }
            return (
              <section
                key={b.month}
                data-month={b.month}
                role="rowgroup"
                aria-label={label}
                data-flow={flow || undefined}
                style={flow
                  ? { position: "absolute", top, left: place.x, width: place.w, height: rowH }
                  : { position: "absolute", top, left: 0, width: innerWidth, height: v.size }}
              >
                <div className="bucket-header" role="row" aria-rowindex={rowBase[v.index] + 1}>
                  {/* a heading inside the column header (VIEW-096): screen readers step month by month */}
                  <span role="columnheader" title={flow && !merged ? label : undefined} data-merged={merged ? "" : undefined}>
                    {/* still this month's own heading, read but not drawn; the range is drawn and not read twice */}
                    <h2 className={merged ? "sr-only" : undefined}>{label}</h2>
                    {range ? <span data-month-range="" aria-hidden="true">{range}</span> : null}
                  </span>
                  {/* beside other months there is room for the name only; the count is the photos themselves */}
                  {flow ? null : <span className="tnum text-[var(--text-muted)]">{t("viewer.count", { count: b.count })}</span>}
                </div>
                {bucketData[v.index].isError && !assets ? (
                  <div role="row">
                    <div role="gridcell">
                      <div className="desk-loading" role="alert">
                        {t("photoDesk.monthError", { month: label })}
                        <button type="button" onClick={() => void bucketData[v.index].refetch()}>{t("photoDesk.retryMonth")}</button>
                      </div>
                    </div>
                  </div>
                ) : null}
                {(l?.heads ?? []).map((h) => (
                  <div key={`d${h.first}`} className="day-header" style={{ position: "absolute", top: HEADER_H + h.y, left: 0, height: DAY_H }}>
                    {dayLabel(assets?.[h.first]?.taken_at ?? null, i18n.language) ?? t("viewer.unknownDate")}
                  </div>
                ))}
                {[...byRow].map(([ri, rowTiles]) => {
                  const r = l!.rows[ri];
                  return (
                    <div
                      key={ri}
                      role="row"
                      aria-rowindex={rowBase[v.index] + 2 + ri}
                      style={{ position: "absolute", top: HEADER_H + r.y, left: 0, height: r.height, width: flow ? place.w : innerWidth }}
                    >
                      {rowTiles.map((x) => {
                        const a = assets![x.index];
                        const isFocus = focus.bucket === v.index && focus.index === x.index;
                        const ph = placeholder(a.thumbhash);
                        return (
                          <button
                            type="button"
                            key={a.id}
                            role="gridcell"
                            className={choosing ? "tile choosing" : "tile"}
                            aria-selected={onPick ? Boolean(chosen?.(a.id)) : undefined}
                            data-asset={a.id}
                            tabIndex={isFocus ? 0 : -1}
                            aria-label={t("viewer.photoAlt", { date: a.taken_at?.slice(0, 10) ?? t("viewer.unknownDate") })}
                            style={{ left: x.x, width: x.w, height: r.height, backgroundImage: ph ? `url(${ph})` : undefined }}
                            onFocus={() => setFocus({ bucket: v.index, index: x.index })}
                            onClick={(e) => {
                              spanAnchor.current = null; // a click starts afresh
                              setFocus({ bucket: v.index, index: x.index });
                              // Ctrl/⌘ toggles, Shift spans; while choosing, or on the check mark, a click chooses
                              const onCheck = (e.target as HTMLElement).closest("[data-check]") !== null;
                              if (onPick && e.shiftKey) return pick(a.id, "range");
                              if (onPick && (e.ctrlKey || e.metaKey || choosing || onCheck)) return pick(a.id, "toggle");
                              onOpen({ bucket: v.index, index: x.index }, gridApi);
                            }}
                          >
                            {!fast && (
                              <Edited edit={a.ed} aspect={a.w && a.h ? a.w / (a.ed?.crop?.w ?? 1) / (a.h / (a.ed?.crop?.h ?? 1)) : undefined}>
                              <img
                                src={mediaUrl(a.id, thumbVariant(x.w, r.height, window.devicePixelRatio || 1), a.ch)}
                                // the turn fills the whole photo's box, before its crop (EDIT-002)
                                style={turnStyle(a.rot, x.w / (a.ed?.crop?.w ?? 1), r.height / (a.ed?.crop?.h ?? 1))}
                                alt=""
                                decoding="async"
                                loading="lazy"
                                draggable={false}
                                onLoad={firstPhoto}
                                onError={(e) => (e.currentTarget.style.visibility = "hidden")}
                              />
                              </Edited>
                            )}
                            {onPick ? (
                              <span data-check="" className="tile-check" aria-hidden="true">
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                                </svg>
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </section>
            );
          })}
        </div>
      </div>
      {list.length > 0 && (
        <Scrubber model={model} current={model.visibleMonth(scrollTop, viewport, jumped)} onJump={jumpTo} />
      )}
    </div>
  );
}

/** Photos of one calendar day (local time) are one group; the timeline is newest first, so groups follow the list. */
export function dayGroups(assets: Array<{ taken_at: string | null }>): number[] {
  const out: number[] = [];
  let prev: string | null | undefined;
  for (const a of assets) {
    const d = a.taken_at ? localDay(a.taken_at) : null;
    if (out.length && d === prev) out[out.length - 1]++;
    else out.push(1);
    prev = d;
  }
  return out;
}

function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function dayLabel(iso: string | null, lang: string): string | null {
  if (!iso) return null;
  return formatDate(iso, "weekday", lang) || null;
}
