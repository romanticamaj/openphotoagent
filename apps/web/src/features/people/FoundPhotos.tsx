// The photos one person was found in (07 §4.5): how many first, then 「確定」 and 「可能」, one after the other. There can
// be thousands, so only the rows near the window are drawn, inside the page's own scrolling. One tile is in the Tab
// order and the arrows move it, as on the timeline.
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, mediaUrl } from "../../lib/api";
import { platform } from "../../lib/platform";
import { storedTileSize, TILE_GAP, TILE_TARGETS } from "../../lib/tiles";
import { Lightbox } from "../viewer/Lightbox";
import type { GridApi } from "../viewer/PhotoGrid";
import { tileOf, withCloseTransition, withTransition } from "../viewer/transition";
import type { FindResult, Found } from "./findMerge";

const NARROW = 720;
const NARROW_TILE = 100; // three across at 390 px: there may be thousands to go through
const HEAD_H = 56;

/** The desktop app reads thumbnails from the cache by content hash, and /faces/find does not give one (FACE-UI-035). */
const hashQuery = (id: string) => ({
  queryKey: ["asset-hash", id],
  queryFn: async () => ((await api.asset(id)) as { content_hash?: string | null }).content_hash ?? null,
  staleTime: Infinity,
});
const needsHash = (f: Found) => !f.ch && platform().kind === "desktop";

function FoundImage({ photo }: { photo: Found }) {
  const need = needsHash(photo);
  const hash = useQuery({ ...hashQuery(photo.asset_id), enabled: need });
  if (need && hash.isPending) return null; // the tile's own background until then
  return <img src={mediaUrl(photo.asset_id, "t256", photo.ch ?? hash.data ?? null)} alt="" loading="lazy" decoding="async" draggable={false} />;
}

/** The results as a Lightbox's list: 「確定」 first, then 「可能」. */
function lightboxList(list: Found[], qc: QueryClient): GridApi {
  return {
    total: list.length,
    ordinal: (p) => p.index,
    at: async (i) => {
      const f = list[i];
      if (!f) return null;
      const ch = needsHash(f) ? await qc.fetchQuery(hashQuery(f.asset_id)).catch(() => null) : (f.ch ?? null);
      return { asset: { id: f.asset_id, ch, w: null, h: null, thumbhash: null, taken_at: null, flags: [] }, pos: { bucket: 0, index: i } };
    },
  };
}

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
export function FoundPhotos({ found, children }: { found: FindResult; children?: ReactNode }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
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

  const virt = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => box.current?.closest<HTMLElement>(".page") ?? null,
    estimateSize: (i) => (rows[i]?.kind === "tiles" ? side + TILE_GAP : HEAD_H),
    overscan: 3,
    scrollMargin: margin,
    // the tile the keyboard is on stays drawn, or focus would fall to the page when it scrolls away
    rangeExtractor: (r) => {
      const shown = defaultRangeExtractor(r);
      return activeRow < 0 || shown.includes(activeRow) ? shown : [...shown, activeRow].sort((a, b) => a - b);
    },
  });
  useLayoutEffect(() => virt.measure(), [virt, side, rows]);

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
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const keys: Record<string, () => void> = {
      ArrowRight: () => goTo(active + 1),
      ArrowLeft: () => goTo(active - 1),
      ArrowDown: () => step(true),
      ArrowUp: () => step(false),
      Home: () => goTo(0),
      End: () => goTo(list.length - 1),
    };
    if (!keys[e.key]) return;
    e.preventDefault();
    keys[e.key]();
  };

  // the list as it was when the photo was opened: a reference added meanwhile must not change the photo on screen
  const [viewing, setViewing] = useState<{ start: number; grid: GridApi } | null>(null);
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
      </div>
      {children}
      <div ref={box} role="grid" aria-label={t("faces.find.results")} aria-rowcount={rows.length} aria-readonly="true" onKeyDown={onKeyDown} style={{ position: "relative", height: virt.getTotalSize() }}>
        {virt.getVirtualItems().map((v) => {
          const row = rows[v.index];
          if (!row) return null;
          const top = v.start - margin;
          if (row.kind !== "tiles") {
            return (
              <div key={row.kind} role="row" aria-rowindex={v.index + 1} className="found-head" style={{ top, height: HEAD_H }}>
                <div role="columnheader">
                  <h3 className="section-heading">{t(`faces.find.${row.kind}Title`)}</h3>
                  {row.kind === "maybe" ? <p>{t("faces.find.maybeHint")}</p> : null}
                </div>
              </div>
            );
          }
          return (
            <div key={`r${row.from}`} role="row" aria-rowindex={v.index + 1} className="found-row" style={{ top, height: side }}>
              {list.slice(row.from, row.from + row.n).map((f, k) => {
                const i = row.from + k;
                const certain = i < sure.length;
                return (
                  <button
                    key={f.asset_id}
                    type="button"
                    role="gridcell"
                    className="tile"
                    data-testid="found"
                    data-asset={f.asset_id}
                    data-photo={i}
                    tabIndex={i === active ? 0 : -1}
                    aria-label={t(certain ? "faces.find.sureTile" : "faces.find.maybeTile", { n: n(certain ? i + 1 : i + 1 - sure.length) })}
                    style={{ left: k * (side + TILE_GAP), width: side, height: side }}
                    onFocus={() => setAt(i)}
                    onClick={(e) => {
                      setAt(i);
                      withTransition(() => setViewing({ start: i, grid: lightboxList(list, qc) }), e.currentTarget);
                    }}
                  >
                    <FoundImage photo={f} />
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      {viewing ? (
        // 「找這個人的所有照片」 for the search already on screen goes nowhere: the viewer closes on its results
        <div className="contents" onClick={(e) => (e.target as Element).closest('a[href*="/people/find"]') && setViewing(null)}>
          <Lightbox start={viewing.start} grid={viewing.grid} onClose={close} />
        </div>
      ) : null}
    </section>
  );
}
