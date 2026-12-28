// What the search page shows before its answer (SRCH-UI-078/079). It loads with the shell, so the page is never blank
// while the search page's own code arrives; it says only what the first language chunk holds (STUDIO-LOAD-003).
import { type CSSProperties, type MutableRefObject, type RefObject, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { mediaUrl } from "../../lib/api";
import { PageShell } from "../../components/PageShell";

/** The placeholder tiles, under room kept for the rows a result brings: its filters, 「用原句找相似畫面」 and the line
 * that says how the photos were found. Without it the grid dropped 118 px when the answer came (UX audit 155). */
export const SKELETON_TILES = 18;

export function SearchSkeleton({ references, ghost, top, tilesRef, lit }: { references: boolean; /** the photos that were here a moment ago: they dim out in place (MOTION-041); only where motion is allowed */ ghost?: Array<{ id: string; ch?: string | null }>; /** where the photos began in the last answer, from the top of the page: the placeholders begin there too (SRCH-UI-096) */ top?: number | null; /** the placeholder tiles: the photos slide from where these stood (MOTION-066) */ tilesRef?: RefObject<HTMLDivElement | null>; /** how bright the last photos still were when the answer came: the next grid goes on from there (MOTION-075) */ lit?: MutableRefObject<number> }) {
  const { t } = useTranslation();
  const reserve = useRef<HTMLDivElement>(null);
  const tiles = useRef<HTMLDivElement>(null);
  useImperativeHandle(tilesRef, () => tiles.current!, []);
  useLayoutEffect(() => {
    const page = tiles.current?.closest(".studio-results");
    if (!top || !page || !reserve.current || !tiles.current) return;
    const off = top - (tiles.current.getBoundingClientRect().top - page.getBoundingClientRect().top);
    reserve.current.style.height = `${Math.max(0, reserve.current.offsetHeight + off)}px`;
  }, [top]);
  useLayoutEffect(() => {
    const box = tiles.current;
    return () => {
      const last = box?.querySelector(".search-ghost"); // still in the page: this runs before it is taken out
      if (lit) lit.current = last ? Number(getComputedStyle(last).opacity) || 1 : 1;
    };
  }, [lit]);
  return (
    <div className="search-progress">
      {/* the placeholder tiles say it to the eye; the words are for a screen reader (SRCH-UI-069) */}
      <p role="status" aria-label={t("search.busyLabel")} className="sr-only">
        {t("search.busy")}
      </p>
      <div ref={reserve} data-testid="search-reserve" aria-hidden="true" className="search-reserve">
        <div className="search-reserve-facets"><span /><span /><span /></div>
        {references ? <div className="search-reserve-ref" /> : null}
        <div className="search-reserve-reason" />
      </div>
      <div ref={tiles} data-testid="search-skeleton" aria-busy="true" className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-0.5">
        {Array.from({ length: Math.max(SKELETON_TILES, ghost?.length ?? 0) }, (_, i) => (
          // --i: the shimmer passes in reading order, left to right and top to bottom (MOTION-040)
          <div key={i} className="search-skeleton aspect-square" style={{ "--i": i } as CSSProperties}>
            {ghost?.[i] ? <img className="search-ghost" src={mediaUrl(ghost[i].id, "t256", ghost[i].ch)} alt="" aria-hidden="true" /> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The search route while its code loads: the title where the page's own h1 will be, and the same placeholder. Not a
 * heading: arriving focus and the window title wait for the real one (VIEW-054). */
export function SearchLoading({ q, title }: { q: string; title?: string }) {
  const { t } = useTranslation();
  return (
    <PageShell width="wide" as="div" className="studio-results space-y-4" aria-busy="true">
      <div className="flex items-baseline gap-3">
        <p className="page-title">{q && title ? title : q ? t("search.resultsFor", { q }) : t("search.results")}</p>
      </div>
      <SearchSkeleton references={Boolean(q)} />
    </PageShell>
  );
}
