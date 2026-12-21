// What the search page shows before its answer (SRCH-UI-078/079). It loads with the shell, so the page is never blank
// while the search page's own code arrives; it says only what the first language chunk holds (STUDIO-LOAD-003).
import { useTranslation } from "react-i18next";
import { PageShell } from "../../components/PageShell";

/** The placeholder tiles, under room kept for the rows a result brings: its filters, 「用原句找相似畫面」 and the line
 * that says how the photos were found. Without it the grid dropped 118 px when the answer came (UX audit 155). */
export function SearchSkeleton({ references }: { references: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="search-progress">
      {/* the placeholder tiles say it to the eye; the words are for a screen reader (SRCH-UI-069) */}
      <p role="status" aria-label={t("search.busyLabel")} className="sr-only">
        {t("search.busy")}
      </p>
      <div data-testid="search-reserve" aria-hidden="true" className="search-reserve">
        <div className="search-reserve-facets"><span /><span /><span /></div>
        {references ? <div className="search-reserve-ref" /> : null}
        <div className="search-reserve-reason" />
      </div>
      <div data-testid="search-skeleton" aria-busy="true" className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-0.5">
        {Array.from({ length: 18 }, (_, i) => (
          <div key={i} className="search-skeleton aspect-square" />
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
