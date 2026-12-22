// The photos one person was found in (07 §4.5): how many first, then 「確定」 and 「可能」, one after the other. There can
// be thousands, so only the rows near the window are drawn, inside the page's own scrolling. One tile is in the Tab
// order and the arrows move it, as on the timeline.
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { mediaUrl } from "../../lib/api";
import { storedTileSize, TILE_GAP, TILE_TARGETS } from "../../lib/tiles";
import { Lightbox } from "../viewer/Lightbox";
import type { GridApi } from "../viewer/PhotoGrid";
import { tileOf, withCloseTransition, withTransition } from "../viewer/transition";
import type { FindResult, Found } from "./findMerge";

const NARROW = 720;
const NARROW_TILE = 100; // three across at 390 px: there may be thousands to go through
const HEAD_H = 56;
const HEAD_HINT_H = 92; // on a phone the keys of 「確認」 take two lines more

/** The results as a Lightbox's list: 「確定」 first, then 「可能」. */
function lightboxList(list: Found[]): GridApi {
  return {
    total: list.length,
    ordinal: (p) => p.index,
    at: async (i) => {
      const f = list[i];
      return f ? { asset: { id: f.asset_id, ch: f.ch ?? null, w: null, h: null, thumbhash: null, taken_at: null, flags: [] }, pos: { bucket: 0, index: i } } : null;
    },
  };
}

type Mark = "yes" | "no";
const NEXT: Record<Mark | "none", Mark | null> = { none: "yes", yes: "no", no: null };

/** Confirming 「可能」 for a person who has a page: what was marked goes out, and what came of the last time. */
export type Review = {
  busy: boolean;
  failed: boolean;
  /** `fresh`: photos the search with the confirmed faces added; null when there was nothing new to search with */
  done: { yes: number; no: number; fresh: number | null } | null;
  /** resolves to whether it was sent: marks stay when it was not */
  send: (yes: Found[], no: Found[]) => Promise<boolean>;
  undo: () => void;
};

type Row = { kind: "sure" | "maybe" } | { kind: "tiles"; from: number; n: number };

function layRows(sure: number, maybe: number, cols: number): Row[] {
  const out: Row[] = [];
  const section = (kind: "sure" | "maybe", from: number, count: number) => {
    if (!count) return;
    out.push({ kind });
    for (let i = 0; i < count; i += cols) out.push({ kind: "tiles", from: from + i, n: Math.min(cols, count - i) });
  };
  section("sure", 0, sure);
  section("maybe", sure, maybe);
  return out;
}

/** `children`: what can be done with the answer, between the counts and the photos. */
export function FoundPhotos({ found, review, children }: { found: FindResult; review: Review | null; children?: ReactNode }) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const { sure, maybe } = found;
  const list = useMemo(() => [...sure, ...maybe], [sure, maybe]);
  const [width, setWidth] = useState(0);
  const [margin, setMargin] = useState(0); // what the page has above the first row
  const [at, setAt] = useState(0);
  const active = Math.max(0, Math.min(at, list.length - 1));

  useLayoutEffect(() => {
    const el = box.current;
    const page = el?.closest<HTMLElement>(".page");
    if (!el || !page) return;
    const measure = () => {
      setWidth(el.clientWidth);
      setMargin(Math.round(el.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // the reference photos above grow and shrink: the rows start further down or up
    const shell = el.closest(".page-shell");
    for (const part of shell?.children ?? []) ro.observe(part);
    if (shell) ro.observe(shell);
    return () => ro.disconnect();
  }, []);

  const target = width < NARROW ? NARROW_TILE : TILE_TARGETS[storedTileSize()];
  const cols = Math.max(2, Math.floor((width + TILE_GAP) / (target + TILE_GAP)));
  const side = Math.max(1, (width - (cols - 1) * TILE_GAP) / cols);
  const rows = useMemo(() => layRows(sure.length, maybe.length, cols), [sure.length, maybe.length, cols]);
  const activeRow = rows.findIndex((r) => r.kind === "tiles" && active >= r.from && active < r.from + r.n);

  const [on, setOn] = useState(false); // 「確認可能的照片」
  const reviewing = on && Boolean(review) && maybe.length > 0;
  const headH = (kind: Row["kind"]) => (kind === "maybe" && reviewing && width < NARROW ? HEAD_HINT_H : HEAD_H);

  const virt = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => box.current?.closest<HTMLElement>(".page") ?? null,
    estimateSize: (i) => (rows[i]?.kind === "tiles" ? side + TILE_GAP : headH(rows[i]?.kind)),
    overscan: 3,
    scrollMargin: margin,
    // the tile the keyboard is on stays drawn, or focus would fall to the page when it scrolls away
    rangeExtractor: (r) => {
      const shown = defaultRangeExtractor(r);
      return activeRow < 0 || shown.includes(activeRow) ? shown : [...shown, activeRow].sort((a, b) => a - b);
    },
  });
  useLayoutEffect(() => virt.measure(), [virt, side, rows, reviewing]);

  const [move, setMove] = useState(0); // a step of the keyboard: focus follows once the tile is drawn
  const goTo = (i: number) => {
    setAt(Math.max(0, Math.min(i, list.length - 1)));
    setMove((n) => n + 1);
  };
  useEffect(() => {
    if (!move) return;
    if (activeRow >= 0) virt.scrollToIndex(activeRow, { align: "auto" });
    box.current?.querySelector<HTMLElement>(`[data-photo="${active}"]`)?.focus({ preventScroll: true });
    // only a move takes focus: new results or a new width leave it where it is
  }, [move]);

  const step = (down: boolean) => {
    const here = rows[activeRow];
    if (here?.kind !== "tiles") return;
    let r = activeRow + (down ? 1 : -1);
    while (rows[r] && rows[r].kind !== "tiles") r += down ? 1 : -1;
    const next = rows[r];
    if (next?.kind === "tiles") goTo(next.from + Math.min(active - here.from, next.n - 1));
  };
  // 「確認可能的照片」, as the People page's candidates are decided (FACE-UI-019): a press goes 是 → 不是 → nothing, Y, N
  // and S decide and go on. Nothing is marked for anyone; what is not marked is not sent (07 §2.5)
  const [marks, setMarks] = useState<Record<string, Mark>>({}); // by face
  const markOf = (f: Found) => (f.face_id && marks[f.face_id]) || "none";
  const setMark = (f: Found, m: Mark | null) =>
    setMarks((all) => {
      const next = { ...all };
      if (m) next[f.face_id!] = m;
      else delete next[f.face_id!];
      return next;
    });
  const marked = (m: Mark) => maybe.filter((f) => markOf(f) === m);
  const yes = marked("yes");
  const no = marked("no");
  const note = useRef<HTMLParagraphElement>(null);
  const send = async () => {
    if (review && !review.busy && (await review.send(yes, no))) setMarks({});
  };
  const done = review?.done;
  useEffect(() => {
    // the last possible photo was decided: the bar went, and focus with it
    if (done && document.activeElement === document.body) note.current?.focus({ preventScroll: true });
  }, [done]);

  // the list as it was when the photo was opened: a reference added meanwhile must not change the photo on screen
  const [viewing, setViewing] = useState<{ start: number; grid: GridApi } | null>(null);
  const openPhoto = (i: number, from: Element | null) => {
    setAt(i);
    withTransition(() => setViewing({ start: i, grid: lightboxList(list) }), from);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const here = list[active];
    const decide = (m: Mark | null) => {
      if (m) setMark(here, m);
      goTo(active + 1);
    };
    const keys: Record<string, () => void> = {
      ...(reviewing && active >= sure.length
        ? {
            y: () => decide("yes"),
            n: () => decide("no"),
            s: () => decide(null),
            Enter: () => openPhoto(active, document.activeElement), // the press marks: Enter is how to look closer
          }
        : {}),
      ArrowRight: () => goTo(active + 1),
      ArrowLeft: () => goTo(active - 1),
      ArrowDown: () => step(true),
      ArrowUp: () => step(false),
      Home: () => goTo(0),
      End: () => goTo(list.length - 1),
    };
    const key = keys[e.key] ?? (e.key.length === 1 ? keys[e.key.toLowerCase()] : undefined);
    if (!key) return;
    e.preventDefault();
    key();
  };

  const close = (id: string | null) => {
    const back = id ? list.findIndex((f) => f.asset_id === id) : -1;
    withCloseTransition(() => {
      setViewing(null);
      window.setTimeout(() => goTo(back >= 0 ? back : active), 0); // on the photo you were on
    }, id ? tileOf(id) : null);
  };
  const n = (count: number) => count.toLocaleString(i18n.language);

  return (
    <section aria-labelledby="found-h" className="found">
      <div data-testid="found-summary" className="found-summary">
        <h2 id="found-h" className="sr-only">{t("faces.find.results")}</h2>
        <strong className="tnum">{t("faces.find.sure", { n: n(sure.length) })}</strong>
        {maybe.length && sure.length ? (
          // below every certain photo: one press goes there
          <button type="button" className="found-jump tnum" onClick={() => goTo(sure.length)}>
            {t("faces.find.maybe", { n: n(maybe.length) })}
          </button>
        ) : (
          <span className="tnum text-[var(--text-muted)]">{t("faces.find.maybe", { n: n(maybe.length) })}</span>
        )}
        {review && maybe.length ? (
          <Button
            variant="ghost"
            onClick={() => {
              setOn(!reviewing);
              if (!reviewing) goTo(Math.max(active, sure.length));
            }}
          >
            {t(reviewing ? "faces.find.reviewStop" : "faces.find.reviewStart")}
          </Button>
        ) : null}
      </div>
      {review ? (
        <div role="status" className="empty:hidden">
          {done ? (
            <p ref={note} tabIndex={-1} data-testid="review-done" className="found-done">
              <span>{t("faces.reviewSent", { yes: n(done.yes), no: n(done.no) })}</span>
              {done.fresh === null ? null : <span>{done.fresh ? t("faces.find.fresh", { n: n(done.fresh) }) : t("faces.find.freshNone")}</span>}
              <button type="button" className="underline" onClick={review.undo}>{t("faces.undoReview")}</button>
            </p>
          ) : null}
        </div>
      ) : null}
      {review?.failed ? <p role="alert" className="found-done">{t("faces.find.reviewFailed")}</p> : null}
      {children}
      <div ref={box} role="grid" aria-label={t("faces.find.results")} aria-rowcount={rows.length} aria-readonly="true" onKeyDown={onKeyDown} style={{ position: "relative", height: virt.getTotalSize() }}>
        {virt.getVirtualItems().map((v) => {
          const row = rows[v.index];
          if (!row) return null;
          const top = v.start - margin;
          if (row.kind !== "tiles") {
            return (
              <div key={row.kind} role="row" aria-rowindex={v.index + 1} className="found-head" style={{ top, height: headH(row.kind) }}>
                <div role="columnheader">
                  <h3 className="section-heading">{t(`faces.find.${row.kind}Title`)}</h3>
                  {row.kind === "maybe" ? <p>{t(reviewing ? "faces.find.reviewHint" : "faces.find.maybeHint")}</p> : null}
                </div>
              </div>
            );
          }
          return (
            <div key={`r${row.from}`} role="row" aria-rowindex={v.index + 1} className="found-row" style={{ top, height: side }}>
              {list.slice(row.from, row.from + row.n).map((f, k) => {
                const i = row.from + k;
                const certain = i < sure.length;
                const marking = reviewing && !certain && Boolean(f.face_id);
                const m = markOf(f);
                const label = t(certain ? "faces.find.sureTile" : "faces.find.maybeTile", { n: n(certain ? i + 1 : i + 1 - sure.length) });
                return (
                  <Fragment key={f.asset_id}>
                  <button
                    type="button"
                    role="gridcell"
                    className="tile"
                    data-testid="found"
                    data-asset={f.asset_id}
                    data-photo={i}
                    tabIndex={i === active ? 0 : -1}
                    data-mark={marking ? m : undefined}
                    aria-label={marking ? t("faces.find.markTile", { n: n(i + 1 - sure.length), mark: t(`faces.mark.${m}`) }) : label}
                    style={{ left: k * (side + TILE_GAP), width: side, height: side }}
                    onFocus={() => setAt(i)}
                    onClick={(e) => {
                      setAt(i);
                      if (marking) setMark(f, NEXT[m]);
                      else openPhoto(i, e.currentTarget);
                    }}
                  >
                    <img src={mediaUrl(f.asset_id, "t256", f.ch)} alt="" loading="lazy" decoding="async" draggable={false} />
                    {marking && m !== "none" ? <span aria-hidden="true" className="found-mark">{m === "yes" ? "✓" : "✕"}</span> : null}
                  </button>
                  {marking ? (
                    // for the mouse and a finger, where a press marks; the keyboard has Enter
                    <button type="button" tabIndex={-1} aria-hidden="true" data-testid="found-open" className="found-open" style={{ left: k * (side + TILE_GAP) }} onClick={() => openPhoto(i, document.querySelector(tileOf(f.asset_id)))}>
                      <StudioIcon name="eye" size={16} />
                    </button>
                  ) : null}
                  </Fragment>
                );
              })}
            </div>
          );
        })}
      </div>
      {reviewing ? (
        <div data-testid="review-bar" className="found-bar">
          <Button
            onClick={() => void send()}
            disabledReason={
              review!.busy ? { code: "BUSY", message: t("common.working") } : yes.length + no.length ? null : { code: "NOTHING_MARKED", message: t("faces.find.markFirst") }
            }
          >
            {t("faces.send", { yes: n(yes.length), no: n(no.length) })}
          </Button>
        </div>
      ) : null}
      {viewing ? (
        // 「找這個人的所有照片」 for the search already on screen goes nowhere: the viewer closes on its results
        <div className="contents" onClick={(e) => (e.target as Element).closest('a[href*="/people/find"]') && setViewing(null)}>
          <Lightbox start={viewing.start} grid={viewing.grid} onClose={close} />
        </div>
      ) : null}
    </section>
  );
}
