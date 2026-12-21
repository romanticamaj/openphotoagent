// 分類 (ADR-0029): what the AI found, at a glance. Categories and tags with their counts, biggest first; choosing one
// narrows the photos below. Corrections act on checked IDs only. Copies stay drafts until approved.
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { api, type SearchBody } from "../../lib/api";
import { Classification } from "../explore/Classification";
import { HiddenMemories } from "../memories/HiddenMemories";
import { readOnlyDemo } from "../../lib/demo";
import { memoryGrid } from "../memories/OnThisDay";
import { Events, type StoryAll } from "../memories/Events";
import { Themes } from "../memories/Themes";
import { Lightbox } from "../viewer/Lightbox";
import type { GridApi } from "../viewer/PhotoGrid";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";

type Pick = { kind: "category" | "tag"; value: string; tag?: string } | null;
const TOP_TAGS = 16;
const PAGE = 120;
const byCount = (m: Record<string, number> = {}) => Object.entries(m).sort((a, b) => b[1] - a[1]);

// words that describe almost every photo of a room or a pose: also on the vocabulary blacklist, so new analyses drop them
const GENERIC = new Set(["地板", "木地板", "牆", "牆壁", "天花板", "背景", "坐姿", "穿著", "動作", "線條", "彩色", "手", "人", "互動", "活動", "燈光"]);

export type ExplorePick = Pick;

/** ``initial`` and ``onPick`` keep the choice in the URL (IMP-025): a category can be linked and survives a reload. */
export function ExplorePage({ initial = null, onPick }: { initial?: Pick; onPick?: (p: Pick) => void } = {}) {
  const { t, i18n } = useTranslation();
  const [pick, setPickState] = useState<Pick>(initial);
  const category = pick?.kind === "category" ? pick.value : undefined;
  const tag = pick?.kind === "tag" ? pick.value : pick?.tag;
  const [term, setTerm] = useState("");
  const [expanded, setExpanded] = useState(false);
  const setPick = (p: Pick) => {
    setPickState(p);
    setTerm("");
    setViewing(null);
    onPick?.(p);
  };
  const [viewing, setViewing] = useState<number | null>(null);
  const [memory, setMemory] = useState<{ start: number; grid: GridApi; play?: boolean; title?: string; all?: StoryAll } | null>(null);
  const navigate = useNavigate();
  const preset = useQuery({ queryKey: ["preset", "by-content-12", i18n.language], queryFn: () => api.preset("by-content-12", i18n.language) });
  const names = useMemo(() => new Map((preset.data?.categories ?? []).map((c) => [c.key, c.name])), [preset.data]);
  const all = useQuery({
    queryKey: ["explore", "facets", i18n.language],
    // every photo counts: folding copies hid 180 analysed photos (20 groups of 10) from 「已分析」 (IMP-039)
    queryFn: () => api.search({ q: null, limit: 1, facets: ["category", "tags"], lang: i18n.language, collapse_duplicates: false }),
    refetchInterval: 5000, // counts grow while a folder is being analysed
  });
  const library = useQuery({ queryKey: ["timeline", "buckets"], queryFn: api.buckets });
  const filters: SearchBody["filters"] = { ...(category && { category }), ...(tag && { tags_all: [tag] }) };
  const res = useInfiniteQuery({
    queryKey: ["explore", "photos", filters, i18n.language],
    queryFn: ({ pageParam }) => api.search({ q: null, filters, limit: PAGE, cursor: pageParam, lang: i18n.language, collapse_duplicates: false }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
  });
  const hits = (res.data?.pages ?? []).flatMap((p) => p.items);
  // photos added before analysis was automatic: photos already labelled come back from the cache (Q-014)
  const rest = useMutation({
    mutationFn: async () => {
      for (const s of await api.sources()) await api.analyzeSource(s.id);
    },
  });
  const grid: GridApi = useMemo(
    () => ({
      total: hits.length,
      ordinal: (p) => p.index,
      at: async (i) => {
        const h = hits[i];
        if (!h) return null;
        return { asset: { id: h.asset_id, ch: h.ch, w: null, h: null, thumbhash: null, taken_at: h.taken_at, flags: [] }, pos: { bucket: 0, index: i } };
      },
    }),
    [hits],
  );
  const categories = byCount(all.data?.facets.category);
  // concepts first, then free tags, never the generic ones (IMP-020, IMP-026): those stay searchable
  const named = (k: string) => all.data?.tag_names?.[k] !== undefined;
  const availableTags = byCount(all.data?.facets.tags)
    .filter(([k]) => !GENERIC.has(k))
    .sort((a, b) => Number(named(b[0])) - Number(named(a[0])));
  const needle = term.trim().normalize("NFKC").toLowerCase();
  const tagName = (key: string) => all.data?.tag_names?.[key] ?? key;
  const tags = needle
    ? availableTags.filter(([key]) => tagName(key).normalize("NFKC").toLowerCase().includes(needle))
    : availableTags.filter(([key], index) => expanded || key === tag || index < TOP_TAGS);
  const analysed = categories.reduce((n, [, c]) => n + c, 0);
  const total = (library.data?.buckets ?? []).reduce((n, b) => n + b.count, 0);
  const left = Math.max(0, total - analysed);
  const num = (n: number) => n.toLocaleString(i18n.language);
  // what was picked, named over the photos with its count (IMP-038)
  const categoryName = category ? names.get(category) ?? category : "";
  const pickedName = category && tag
    ? t("explore.tagAndCategory", { category: categoryName, tag: tagName(tag) })
    : categoryName || (tag ? tagName(tag) : "");
  const pickedCount = category && tag ? res.data?.pages[0]?.total
    : category ? all.data?.facets.category?.[category] : tag ? all.data?.facets.tags?.[tag] : 0;
  const chip = (next: NonNullable<Pick>, label: string, count: number) => {
    const on = (next.kind === "category" ? category : tag) === next.value;
    const toggle = () => {
      const nextCategory = next.kind === "category" ? (on ? undefined : next.value) : category;
      const nextTag = next.kind === "tag" ? (on ? undefined : next.value) : tag;
      setPick(nextCategory
        ? { kind: "category", value: nextCategory, ...(nextTag && { tag: nextTag }) }
        : nextTag ? { kind: "tag", value: nextTag } : null);
    };
    return (
      <button key={next.kind + "-" + next.value} type="button" aria-pressed={on} className="chip" onClick={toggle}>
        {label}
        <span className="tnum chip-count">{num(count)}</span>
      </button>
    );
  };
  if (all.isSuccess && analysed === 0) {
    return (
      // the shared empty state under the page's own title (EXPLORE-013): it was a second h1, left-aligned
      <PageShell width="wide" as="div" className="space-y-3">
        <PageHeader>
          <PageTitle>{t("explore.title")}</PageTitle>
        </PageHeader>
        <EmptyState icon="grid" title={t("explore.none")} body={t("explore.noneHint")}>
          {/* a link, as IMP-020 reads it, drawn as the shared button */}
          <Link to="/import" className="btn btn-md mt-2 rounded-[var(--radius-md)] bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-fg)] hover:brightness-110">
            {t("viewer.emptyAction")}
          </Link>
        </EmptyState>
      </PageShell>
    );
  }
  return (
    <PageShell width="wide" as="div" className="classification space-y-4">
      <PageHeader>
        <PageTitle>{t("explore.title")}</PageTitle>
        <PageLede data-testid="explore-summary">
          {t(readOnlyDemo() ? "studio.demoCategories" : "explore.analysed", { n: num(analysed) })}
          {left ? ` ${t("explore.left", { n: num(left) })}` : ""}
        </PageLede>
        {left && !readOnlyDemo() ? (
          <Button variant="ghost" disabledReason={rest.isPending || rest.isSuccess ? { code: "BUSY", message: t("explore.started") } : null} onClick={() => rest.mutate()}>
            {t("explore.analyseRest", { n: num(left) })}
          </Button>
        ) : null}
      </PageHeader>
      {/* a year's frequent subjects, before the counts (MEM-011) */}
      {!pick && !readOnlyDemo() && <>
        <Events onOpen={(photos, start, play, title, all) => setMemory({ start, grid: memoryGrid(photos), play, title, all })} />
        <Themes onOpen={(photos, start, play, title, all) => setMemory({ start, grid: memoryGrid(photos), play, title, all })} />
        <HiddenMemories />
      </>}
      {/* each row says what it is: 類別 (one per photo) and 標籤 (any number) were two unlabelled rows (IMP-038) */}
      <section aria-labelledby="explore-cat-h" className="explore-row">
        <h2 id="explore-cat-h" className="explore-row-h">{t("explore.categoryRow")}</h2>
        <div className="flex flex-wrap gap-2">{categories.map(([k, n]) => chip({ kind: "category", value: k }, names.get(k) ?? k, n))}</div>
      </section>
      {availableTags.length > 0 ? (
        <section aria-labelledby="explore-tag-h" className="explore-row">
          <h2 id="explore-tag-h" className="explore-row-h">{t("explore.tags")}</h2>
          <div className="classify-tags">
            <input type="search" value={term} aria-label={t("explore.findTag")} placeholder={t("explore.findTag")} onChange={(e) => setTerm(e.target.value)} />
            {tags.map(([k, n]) => chip({ kind: "tag", value: k }, tagName(k), n))}
            {!tags.length && <p role="status">{t("explore.noTags")}</p>}
            {!needle && availableTags.length > TOP_TAGS && (
              <button type="button" className="underline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {t(expanded ? "explore.hideTags" : "explore.showTags", { n: availableTags.length })}
              </button>
            )}
          </div>
        </section>
      ) : null}
      {pick && (
        <div className="classify-line">
          <h2 className="section-heading">
            {pickedName} {pickedCount !== undefined && <span className="tnum text-sm font-normal text-[var(--text-muted)]">{t("albums.count", { n: num(pickedCount) })}</span>}
          </h2>
          <button type="button" className="underline text-sm" onClick={() => setPick(null)}>{t("explore.clearFilters")}</button>
        </div>
      )}
      {(all.isError || res.isError || rest.isError) && (
        <p role="alert">
          {t("explore.fetchError")} <button type="button" className="underline" onClick={() => {
            if (all.isError) void all.refetch();
            if (res.isError) void res.refetch();
            if (rest.isError) rest.reset();
          }}>{t("organize.checkAgain")}</button>
        </p>
      )}
      {res.isPending && <p className="classify-loading" role="status">{t("common.working")}</p>}
      {res.isSuccess && !hits.length && <p role="status">{t("explore.noMatch")}</p>}
      <Classification key={JSON.stringify(filters)} hits={hits} names={names} open={setViewing}
        suggested={tag ? tagName(tag) : category === "other" ? "" : categoryName} />
      {res.hasNextPage ? (
        <Button variant="ghost" disabledReason={res.isFetchingNextPage ? { code: "BUSY", message: t("common.working") } : null} onClick={() => void res.fetchNextPage()}>
          {t("explore.more")}
        </Button>
      ) : null}
      {viewing !== null ? <Lightbox start={viewing} grid={grid} onClose={() => setViewing(null)} /> : null}
      {memory ? <Lightbox start={memory.start} grid={memory.grid} autoplay={memory.play}
          title={memory.title}
          seeAll={
            memory.all
              ? {
                  n: memory.all.n,
                  go: () => {
                    const search = memory.all!.search;
                    setMemory(null);
                    void navigate({ to: "/search", search });
                  },
                }
              : undefined
          }
          onClose={() => setMemory(null)} /> : null}
    </PageShell>
  );
}
