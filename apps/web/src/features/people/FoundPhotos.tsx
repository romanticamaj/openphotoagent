// The photos one person was found in (07 §4.5): 「確定」, then 「可能」, each by date with the timeline's month headings and
// scrubber, or the most alike first. How many there are, the order and what can be done stay in one bar at the top. There
// can be thousands, so only the rows near the window are drawn, inside the page's own scrolling. One tile is in the Tab
// order and the arrows move it; choosing photos and what can be done with them are the timeline's (FACE-UI-045).
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { mediaUrl } from "../../lib/api";
import { useBackCloses } from "../../lib/backCloses";
import { withLanguage } from "../../lib/i18n";
import { storedTileSize, TILE_GAP, TILE_TARGETS } from "../../lib/tiles";
import { typingIn } from "../../lib/typing";
import { Lightbox, type FaceMatch, type Judge } from "../viewer/Lightbox";
import type { GridApi } from "../viewer/PhotoGrid";
import { Scrubber } from "../viewer/Scrubber";
import { NONE, pick, span, type Selection } from "../viewer/selection";
import { monthLabel, TimelineModel, timelineSize, type Bucket } from "../viewer/timeline";
import { tileOf, withCloseTransition, withTransition } from "../viewer/transition";
import { AnswerNote } from "./AnswerNote";
import { cropToFace } from "./faceCrop";
import { inOrder, monthOf, type FindResult, type Found, type Order } from "./findMerge";
import { shortName } from "./names";
import { OneByOne } from "./OneByOne";
import type { History } from "./history";
import type { Answers } from "./useAnswers";

const TimelineBatch = lazy(() => withLanguage(import("../viewer/TimelineBatch")));

const NARROW = 720;
const NARROW_TILE = 92; // three across at 390 px: there may be thousands to go through
const HEAD_H = 40;
const HEAD_HINT_H = 64; // on a phone the line beside 「可能」 goes under it
const MONTH_H = 34;

type Tier = "sure" | "maybe";
type Row = { kind: "head"; tier: Tier } | { kind: "month"; tier: Tier; month: string; count: number } | { kind: "tiles"; tier: Tier; from: number; n: number };

function layRows(tiers: Record<Tier, Found[]>, cols: number, byDate: boolean): Row[] {
  const out: Row[] = [];
  let from = 0;
  for (const tier of ["sure", "maybe"] as const) {
    const list = tiers[tier];
    if (!list.length) continue;
    out.push({ kind: "head", tier });
    for (let i = 0; i < list.length; ) {
      const month = byDate ? monthOf(list[i]) : "";
      let end = byDate ? i + 1 : list.length;
      while (end < list.length && monthOf(list[end]) === month) end++;
      if (byDate) out.push({ kind: "month", tier, month, count: end - i });
      for (; i < end; i += cols) out.push({ kind: "tiles", tier, from: from + i, n: Math.min(cols, end - i) });
      i = end;
    }
    from += list.length;
  }
  return out;
}

/** The results as a Lightbox's list. */
export function lightboxList(list: Found[]): GridApi {
  return {
    total: list.length,
    ordinal: (p) => p.index,
    at: async (i) => {
      const f = list[i];
      return f ? { asset: { id: f.asset_id, ch: f.ch ?? null, w: null, h: null, thumbhash: null, taken_at: f.taken_at ?? null, flags: [] }, pos: { bucket: 0, index: i } } : null;
    },
  };
}

/** The photo in its square, cut towards the face that matched, with that face outlined (FACE-UI-047). */
export function FaceTile({ photo, side }: { photo: Found; side: number }) {
  const [dims, setDims] = useState<[number, number] | null>(null);
  const crop = dims && photo.bbox ? cropToFace(photo.bbox, dims, side) : null;
  const large = side * (window.devicePixelRatio || 1) > 200;
  return (
    <>
      <img
        src={mediaUrl(photo.asset_id, large ? "t512" : "t256", photo.ch)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        style={crop ? { position: "absolute", maxWidth: "none", left: crop.left, top: crop.top, width: crop.width, height: crop.height } : undefined}
        onLoad={(e) => e.currentTarget.naturalWidth && setDims([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
        onError={(e) => (e.currentTarget.style.visibility = "hidden")}
      />
      {crop ? <span data-testid="found-face" aria-hidden="true" className="found-face" style={crop.box} /> : null}
    </>
  );
}

export function FoundPhotos({ found, answers, history, quiet, onUndo, listed, doubts, name, person, reference }: {
  found: FindResult;
  /** 是／不是, once there is a person to say it about */
  answers: Answers | null;
  history?: History;
  /** the last change is said elsewhere on the page, with its 「復原」 */
  quiet?: boolean;
  /** …and this takes it back, for Ctrl+Z */
  onUndo?: () => void;
  /** the list of changes is open, with its own 「復原」 */
  listed?: boolean;
  /** face → 「看不清」 or 「不太像」, where the API says so (ADR-0035) */
  doubts?: Map<string, string>;
  name: string | null;
  /** whose page this is */
  person: string | null;
  /** the face these were compared with, for 「一張一張確認」 */
  reference: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const n = (count: number) => count.toLocaleString(i18n.language);
  const box = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [order, setOrder] = useState<Order>("date");
  const sure = useMemo(() => inOrder(found.sure, order), [found.sure, order]);
  const maybe = useMemo(() => inOrder(found.maybe, order), [found.maybe, order]);
  const list = useMemo(() => [...sure, ...maybe], [sure, maybe]);
  const ids = useMemo(() => list.map((f) => f.asset_id), [list]);
  const [width, setWidth] = useState(0);
  const [margin, setMargin] = useState(0); // what the page has above the first row
  const [barH, setBarH] = useState(0);
  // the photo the keyboard is on, by its id: an answer or another order moves the photos around it
  const [at, setAt] = useState<{ id: string | null; index: number }>({ id: null, index: 0 });
  const kept = at.id ? ids.indexOf(at.id) : -1;
  const active = kept >= 0 ? kept : Math.max(0, Math.min(at.index, list.length - 1));

  useLayoutEffect(() => {
    const el = box.current;
    const page = el?.closest<HTMLElement>(".page");
    if (!el || !page) return;
    const measure = () => {
      setWidth(el.clientWidth);
      setBarH(bar.current?.offsetHeight ?? 0);
      setMargin(Math.round(el.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (bar.current) ro.observe(bar.current);
    // the reference photos above grow and shrink: the rows start further down or up
    const shell = el.closest(".page-shell");
    for (const part of shell?.children ?? []) ro.observe(part);
    if (shell) ro.observe(shell);
    return () => ro.disconnect();
  }, []);

  const byDate = order === "date";
  const months = useMemo(() => {
    const count = (l: Found[]) => {
      const by = new Map<string, number>();
      for (const f of l) by.set(monthOf(f), (by.get(monthOf(f)) ?? 0) + 1);
      return [...by].map(([month, c]): Bucket => ({ month, count: c }));
    };
    return { sure: count(sure), maybe: count(maybe) };
  }, [sure, maybe]);
  const rail = byDate && Math.max(months.sure.length, months.maybe.length) > 1;
  const inner = rail ? timelineSize(width, "standard").inner : width;
  const target = width < NARROW ? NARROW_TILE : TILE_TARGETS[storedTileSize()];
  const cols = Math.max(2, Math.floor((inner + TILE_GAP) / (target + TILE_GAP)));
  const side = Math.max(1, (inner - (cols - 1) * TILE_GAP) / cols);
  const rows = useMemo(() => layRows({ sure, maybe }, cols, byDate), [sure, maybe, cols, byDate]);
  const activeRow = rows.findIndex((r) => r.kind === "tiles" && active >= r.from && active < r.from + r.n);
  const rowH = (r: Row | undefined) => (r?.kind === "tiles" ? side + TILE_GAP : r?.kind === "month" ? MONTH_H : r?.tier === "maybe" && width < NARROW ? HEAD_HINT_H : HEAD_H);

  const virt = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => box.current?.closest<HTMLElement>(".page") ?? null,
    estimateSize: (i) => rowH(rows[i]),
    overscan: 3,
    scrollMargin: margin,
    scrollPaddingStart: barH, // the bar at the top never covers the tile the keyboard goes to
    // the tile the keyboard is on stays drawn, or focus would fall to the page when it scrolls away
    rangeExtractor: (r) => {
      const shown = defaultRangeExtractor(r);
      return activeRow < 0 || shown.includes(activeRow) ? shown : [...shown, activeRow].sort((a, b) => a - b);
    },
  });
  useLayoutEffect(() => virt.measure(), [virt, side, rows]);

  const [move, setMove] = useState(0); // a step of the keyboard: focus follows once the tile is drawn
  const part = useRef<Tier | null>(null); // a press on a count: that part's heading goes to the top, under the bar
  const goTo = (i: number, id: string | undefined = ids[Math.max(0, Math.min(i, ids.length - 1))]) => {
    setAt({ id: id ?? null, index: i });
    setMove((x) => x + 1);
  };
  useEffect(() => {
    if (!move) return;
    // the first row of a part comes with its heading
    const r = rows[activeRow];
    if (activeRow >= 0) virt.scrollToIndex(r?.kind === "tiles" && (r.from === 0 || r.from === sure.length) ? Math.max(0, activeRow - (byDate ? 2 : 1)) : activeRow, { align: "auto" });
    if (activeRow >= 0) virt.scrollToIndex(activeRow, { align: "auto" });
    const head = part.current ? rows.findIndex((x) => x.kind === "head" && x.tier === part.current) : -1;
    part.current = null;
    if (head >= 0) virt.scrollToIndex(head, { align: "start" });
    box.current?.querySelector<HTMLElement>(`[data-photo="${active}"]`)?.focus({ preventScroll: true });
    // only a move takes focus: new results or a new width leave it where it is
  }, [move]);

  const step = (from: number, down: boolean): number => {
    let r = rows.findIndex((x) => x.kind === "tiles" && from >= x.from && from < x.from + x.n);
    const here = rows[r];
    if (here?.kind !== "tiles") return from;
    do r += down ? 1 : -1;
    while (rows[r] && rows[r].kind !== "tiles");
    const next = rows[r];
    return next?.kind === "tiles" ? next.from + Math.min(from - here.from, next.n - 1) : from;
  };

  // ---- the part of the results in view: which count is current, which months the scrubber shows
  const top = (virt.scrollOffset ?? 0) + barH;
  const firstShown = virt.getVirtualItems().find((v) => v.end > top + 1);
  const topRow = firstShown ? rows[firstShown.index] : rows[0];
  const tier: Tier = topRow?.tier ?? "sure";
  const model = useMemo(() => new TimelineModel(months[tier], inner || 1, side), [months, tier, inner, side]);
  const monthAt = (() => {
    for (let i = firstShown?.index ?? 0; i >= 0; i--) {
      const r = rows[i];
      if (r?.kind === "month" && r.tier === tier) return Math.max(0, months[tier].findIndex((b) => b.month === r.month));
    }
    return 0;
  })();

  // ---- choosing photos, as on the timeline
  const [picking, setPicking] = useState(false);
  const [sel, setSel] = useState<Selection>(NONE);
  const spanBase = useRef<{ anchor: string; base: Selection } | null>(null);
  const choosing = picking || sel.ids.size > 0;
  const clear = useCallback(() => {
    setPicking(false);
    setSel(NONE);
    setMove((x) => x + 1); // the bar's buttons go with the choice: back to the photo
  }, []);
  const choose = (how: "toggle" | "range", id: string) => {
    spanBase.current = null;
    setSel((s) => pick(s, id, how, ids));
  };
  const chooseAll = (which: Found[]) => setSel((s) => ({ ids: new Set([...s.ids, ...which.map((f) => f.asset_id)]), anchor: s.anchor }));

  // ---- opening a photo; the list is as it was then, so an answer or another reference does not change what is on screen
  const [viewing, setViewing] = useState<{ start: number; list: Found[] } | null>(null);
  // a photo said not to be them while it is open leaves the list there too, and comes back with 「復原」 (FACE-UI-079)
  const rejected = answers?.rejected;
  const out = rejected ? [...rejected].sort().join() : "";
  const grid = useMemo(() => (viewing ? lightboxList(viewing.list.filter((f) => !f.face_id || !rejected?.has(f.face_id))) : null), [viewing, out]);
  const seen = useRef<string | null>(null);
  const openPhoto = (i: number, from: Element | null) => {
    setAt({ id: ids[i] ?? null, index: i });
    seen.current = ids[i] ?? null;
    withTransition(() => setViewing({ start: i, list }), from);
  };
  const close = (id: string | null) =>
    withCloseTransition(() => {
      setViewing(null);
      window.setTimeout(() => goTo(active, id ?? undefined), 0); // on the photo you were on
    }, id ? tileOf(id) : null);
  useBackCloses(viewing !== null, "viewer", () => close(seen.current));
  const matches = useMemo(() => new Map(list.map((f, i) => [f.asset_id, { f, sure: i < sure.length }])), [list, sure.length]);
  const opened = useRef(matches); // as it was when the viewer opened: an answered photo leaves the list
  if (!viewing) opened.current = matches;
  const match = useCallback((id: string): FaceMatch | null => {
    const m = matches.get(id) ?? opened.current.get(id);
    return m?.f.bbox ? { bbox: m.f.bbox, sure: m.sure, label: t(m.sure ? "faces.find.sureTitle" : "faces.find.maybeTitle") } : null;
  }, [matches, t]);

  // ---- 是／不是, saved as they are given
  const [one, setOne] = useState<Tier | null>(null);
  const oneButton = useRef<HTMLButtonElement>(null);
  const closeOne = () => {
    setOne(null);
    window.setTimeout(() => (oneButton.current ? oneButton.current.focus() : goTo(active)), 0);
  };
  useBackCloses(one !== null, "confirm", closeOne);
  const answer = (i: number, yes: boolean) => {
    const f = list[i];
    if (!answers || !f?.face_id || (yes && i < sure.length)) return;
    // on to the next one of the same part, or the one before at its end
    const [from, to] = i < sure.length ? [0, sure.length] : [sure.length, list.length];
    const next = i + 1 < to ? list[i + 1] : i - 1 >= from ? list[i - 1] : undefined;
    if (answers.answer(yes ? [f] : [], yes ? [] : [f])) goTo(i, next?.asset_id);
  };

  // what 「復原」 brought back is where to go on from; its button is gone (FACE-UI-066)
  const restored = answers?.restored;
  useEffect(() => {
    if (restored?.at && restored.ids[0] && !one) goTo(ids.indexOf(restored.ids[0]), restored.ids[0]);
  }, [restored?.at]);
  const notThem = () => {
    if (answers?.answer([], list.filter((f) => f.face_id && sel.ids.has(f.asset_id)))) clear();
  };
  const undoLast = useRef(() => {});
  undoLast.current = () => {
    const older = history?.items.find((c) => c.undoable);
    if (answers?.last) answers.undo();
    else if (onUndo) onUndo();
    else if (older) void history!.undo(older);
  };
  // the viewer asks the same question of the photo on screen
  const judge: Judge | undefined = answers
    ? {
        name,
        left: maybe.length,
        undo: answers.last ? answers.undo : undefined,
        state: (id) => {
          const m = opened.current.get(id);
          if (!m?.f.face_id) return null;
          if (answers.rejected.has(m.f.face_id)) return "no";
          if (answers.confirmed.has(m.f.face_id)) return "yes";
          return m.sure ? "certain" : "possible";
        },
        answer: (id, yes) => {
          const m = opened.current.get(id);
          if (!m?.f.face_id) return "stay";
          if (!answers.answer(yes ? [m.f] : [], yes ? [] : [m.f])) return "asked";
          return yes ? "stay" : "gone";
        },
      }
    : undefined;

  // photos that are no longer here are no longer chosen: 「不是」 for many is saved after its question
  useEffect(() => {
    if (![...sel.ids].some((id) => !ids.includes(id))) return;
    const left = new Set([...sel.ids].filter((id) => ids.includes(id)));
    setSel({ ids: left, anchor: null });
    if (!left.size) setPicking(false);
  }, [ids]);

  const state = useRef({ sure, maybe, tier });
  state.current = { sure, maybe, tier };
  useEffect(() => {
    if (viewing || one) return;
    const keys = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typingIn(e.target)) return;
      if ((e.key === "a" || e.key === "A") && (e.ctrlKey || e.metaKey)) {
        e.preventDefault(); // the photos of the part you are in, never the page's text
        const s = state.current;
        const on = box.current?.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.photo : undefined;
        const inMaybe = on !== undefined ? Number(on) >= s.sure.length : s.tier === "maybe";
        chooseAll(inMaybe ? s.maybe : s.sure);
      } else if (e.key.toLowerCase() === "z" && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        e.preventDefault();
        undoLast.current();
      } else if (e.key === "Escape" && choosing && !document.querySelector(".ask-panel, .activity-center, [role=dialog], dialog[open]")) clear();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [viewing, one, choosing, clear]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const on = (e.target as HTMLElement).dataset.photo; // the photo the key was pressed on
    if (on === undefined) return;
    const here = Number(on);
    const go = (to: number) => {
      const next = Math.max(0, Math.min(to, list.length - 1));
      if (e.shiftKey && ids[here]) {
        const anchor = spanBase.current?.anchor ?? ids[here];
        setSel((s) => {
          if (spanBase.current?.anchor !== anchor) spanBase.current = { anchor, base: s };
          return span(spanBase.current!.base, anchor, ids[next], ids);
        });
      } else spanBase.current = null;
      goTo(next);
    };
    const possible = here >= sure.length;
    const keys: Record<string, () => void> = {
      ArrowRight: () => go(here + 1),
      ArrowLeft: () => go(here - 1),
      ArrowDown: () => go(step(here, true)),
      ArrowUp: () => go(step(here, false)),
      Home: () => go(0),
      End: () => go(list.length - 1),
      " ": () => choose(e.shiftKey ? "range" : "toggle", ids[here]),
      ...(answers ? { n: () => answer(here, false) } : {}),
      ...(answers && possible ? { y: () => answer(here, true), s: () => goTo(here + 1) } : {}),
    };
    const key = keys[e.key] ?? (e.key.length === 1 ? keys[e.key.toLowerCase()] : undefined);
    if (!key) return;
    e.preventDefault();
    key();
  };

  const counted = (which: Tier, count: number, first: number) =>
    count ? (
      <button type="button" className="found-count tnum" aria-current={tier === which ? "true" : undefined} onClick={() => {
          part.current = which;
          goTo(first);
        }}>
        {t(`faces.find.${which}`, { n: n(count) })}
      </button>
    ) : (
      <span className="found-count tnum">{t(`faces.find.${which}`, { n: n(0) })}</span>
    );

  return (
    <section aria-labelledby="found-h" className="found" style={{ "--found-bar": `${barH}px` } as React.CSSProperties}>
      <h2 id="found-h" className="sr-only">{t("faces.find.results")}</h2>
      <div ref={bar} data-testid="found-bar" className="found-bar">
        <div className="found-bar-row">
          <div data-testid="found-summary" className="found-counts">
            {counted("sure", sure.length, 0)}
            {counted("maybe", maybe.length, sure.length)}
          </div>
          {answers && !one ? <div className="found-note"><AnswerNote answers={answers} history={quiet ? undefined : history} listed={listed} /></div> : null}
          <label className="found-order">
            <span className="sr-only">{t("faces.find.order")}</span>
            <select value={order} onChange={(e) => setOrder(e.target.value as Order)}>
              <option value="date">{t("faces.find.byDate")}</option>
              <option value="alike">{t("faces.find.byAlike")}</option>
            </select>
          </label>
          {answers && maybe.length && !choosing ? <Button ref={oneButton} variant="ghost" onClick={() => setOne("maybe")}>{t("faces.find.oneByOne")}</Button> : null}
          <Button variant="ghost" aria-pressed={choosing} onClick={() => (choosing ? clear() : setPicking(true))}>{t(choosing ? "photoDesk.reset" : "photoDesk.choose")}</Button>
          {answers && sel.ids.size ? (
            <Button variant="ghost" data-not="" onClick={notThem}>{t("faces.find.notThem", { n: n(sel.ids.size), name: name ? shortName(name) : t("faces.thisPerson") })}</Button>
          ) : null}
          {choosing && sure.length ? <Button variant="ghost" onClick={() => chooseAll(sure)}>{t("faces.find.chooseSure", { n: n(sure.length) })}</Button> : null}
        </div>
        {sel.ids.size ? (
          <Suspense fallback={<p role="status" className="desk-hint">{t("common.loading")}</p>}><TimelineBatch sel={sel} person={person ? { id: person, name } : undefined} onClear={clear} /></Suspense>
        ) : null}
      </div>
      <div className="found-body">
        {rail ? (
          <div className="found-rail">
            <Scrubber
              model={model}
              current={monthAt}
              onJump={(i) => {
                const row = rows.findIndex((r) => r.kind === "month" && r.tier === tier && r.month === months[tier][i]?.month);
                if (row >= 0) virt.scrollToIndex(row, { align: "start" });
              }}
            />
          </div>
        ) : null}
        <div ref={box} role="grid" aria-label={t("faces.find.results")} aria-rowcount={rows.length} aria-readonly="true" aria-multiselectable="true" onKeyDown={onKeyDown} style={{ position: "relative", height: virt.getTotalSize() }}>
          {virt.getVirtualItems().map((v) => {
            const row = rows[v.index];
            if (!row) return null;
            const y = v.start - margin;
            if (row.kind === "head") {
              return (
                <div key={row.tier} role="row" aria-rowindex={v.index + 1} className="found-head" style={{ top: y, height: rowH(row) }}>
                  <div role="columnheader">
                    <h3 className="section-heading">{t(`faces.find.${row.tier}Title`)}</h3>
                    {row.tier === "maybe" ? (
                      <p>
                        {t(answers ? "faces.find.maybeHint" : "faces.find.saveFirst")}
                        {answers ? <span className="find-for-mouse"> {t("faces.find.keysHint")}</span> : null}
                      </p>
                    ) : answers ? (
                      // a wrong one among the certain ones is found by looking at the faces, not at thumbnails
                      <button type="button" className="text-sm underline" onClick={() => setOne("sure")}>{t("faces.find.checkSure")}</button>
                    ) : null}
                  </div>
                </div>
              );
            }
            if (row.kind === "month") {
              return (
                <div key={`${row.tier}${row.month}`} role="row" aria-rowindex={v.index + 1} className="found-month" style={{ top: y, height: MONTH_H, width: inner || undefined }}>
                  <div role="columnheader">
                    <h4 data-testid="found-month">{monthLabel(row.month, i18n.language) ?? t("viewer.unknownDate")}</h4>
                    <span className="tnum">{t("viewer.count", { count: row.count })}</span>
                  </div>
                </div>
              );
            }
            return (
              <div key={`r${row.from}`} role="row" aria-rowindex={v.index + 1} className="found-row" style={{ top: y, height: side }}>
                {list.slice(row.from, row.from + row.n).map((f, k) => {
                  const i = row.from + k;
                  const certain = i < sure.length;
                  const nth = n(certain ? i + 1 : i + 1 - sure.length);
                  const picked = sel.ids.has(f.asset_id);
                  const doubt = f.face_id ? doubts?.get(f.face_id) : undefined;
                  const label = t(certain ? "faces.find.sureTile" : "faces.find.maybeTile", { n: nth, date: f.taken_at?.slice(0, 10) ?? t("viewer.unknownDate") });
                  return [
                    <button
                      key={f.asset_id}
                      type="button"
                      role="gridcell"
                      className={choosing ? "tile choosing" : "tile"}
                      data-testid="found"
                      data-asset={f.asset_id}
                      data-photo={i}
                      aria-selected={picked}
                      tabIndex={i === active ? 0 : -1}
                      aria-label={doubt ? `${label} · ${doubt}` : label}
                      aria-keyshortcuts={answers ? (certain ? "N" : "Y N S") : undefined}
                      style={{ left: k * (side + TILE_GAP), width: side, height: side }}
                      onFocus={() => setAt({ id: f.asset_id, index: i })}
                      onClick={(e) => {
                        const onCheck = (e.target as HTMLElement).closest("[data-check]") !== null;
                        if (e.shiftKey) return choose("range", f.asset_id);
                        if (e.ctrlKey || e.metaKey || choosing || onCheck) return choose("toggle", f.asset_id);
                        openPhoto(i, e.currentTarget);
                      }}
                    >
                      <FaceTile photo={f} side={side} />
                      {doubt ? <span aria-hidden="true" className="candidate-hard found-doubt">{doubt}</span> : null}
                      <span data-check="" className="tile-check" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M5 12.5l4.5 4.5L19 7.5" />
                        </svg>
                      </span>
                    </button>,
                    // one press each, for the mouse and a finger; the keyboard has Y and N on the photo itself
                    answers && f.face_id && !choosing ? (
                      <span key={`a${f.asset_id}`} role="gridcell" className="found-answer" data-certain={certain || undefined} style={{ left: k * (side + TILE_GAP), width: side }}>
                        <button type="button" tabIndex={-1} data-answer="no" aria-label={t(certain ? "faces.find.noSureTile" : "faces.find.noTile", { n: nth })} onClick={() => answer(i, false)}>
                          <span><StudioIcon name="x" size={15} /></span>
                        </button>
                        {certain ? null : (
                          <button type="button" tabIndex={-1} data-answer="yes" aria-label={t("faces.find.yesTile", { n: nth })} onClick={() => answer(i, true)}>
                            <span><StudioIcon name="check" size={15} /></span>
                          </button>
                        )}
                      </span>
                    ) : null,
                  ];
                })}
              </div>
            );
          })}
        </div>
      </div>
      {one && answers ? <OneByOne name={name} reference={reference} list={one === "sure" ? sure : found.maybe} certain={one === "sure"} answers={answers} onClose={closeOne} /> : null}
      {viewing ? (
        // 「找這個人的所有照片」 for the search already on screen goes nowhere: the viewer closes on its results
        <div className="contents" onClick={(e) => (e.target as Element).closest('a[href*="/people/find"]') && setViewing(null)}>
          <Lightbox start={viewing.start} grid={grid!} onClose={close} onAt={(id) => (seen.current = id)} match={match} judge={judge} />
        </div>
      ) : null}
    </section>
  );
}
