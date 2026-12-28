// Search (05 §2, 10 §6): keyword + text-to-image results with tag/year facets as removable chips, an indexing
// banner while vectors are being built, and selection → batch actions. "Select all" is a query handle (⌘A).
import { useSteady } from "./useSteady";
import { useTileGlide } from "./useTileGlide";
import { SearchSkeleton } from "./SearchLoading";
import { skipToken, useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Edited } from "../../lib/editView";
import { themeTitle } from "../memories/titles";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { COMPARE_MAX, CompareView } from "./CompareView";
import { Lightbox } from "../viewer/Lightbox";
import { tileOf, withCloseTransition } from "../viewer/transition";
import { allowsMotion, MOTION, useCountUp } from "../../lib/motion";
import { PhotoReferences } from "./PhotoReferences";
import type { GridApi } from "../viewer/PhotoGrid";
import { api, isDegraded, mediaUrl, type PossibleHit, type SearchBody } from "../../lib/api";
import { turnStyle } from "../../lib/turn";

import { AddToAlbum, FavoriteSelection, typingIn } from "../albums/AlbumButtons";
import { askAbout } from "../../lib/askBus";
import { CopyToFolderButton } from "../../components/CopyToFolder";
import { ShareSelection } from "../../components/ShareSelection";
import { AskSelection } from "../ask/AskSelection";
import { readOnlyDemo } from "../../lib/demo";
import { QuickSuggestions } from "../explore/QuickSuggestions";
import { TrashButton } from "../../components/TrashButton";
import { bodyFor, cappedNote, chipLabel, chipsFrom, dateWords, gridAssetOf, headerCount, loadMoreText, onlyByMeaning, placeName, placeText, relaxedText, softView, takenIn, tileLabel, type Chip, type SearchParams, weakNeedsMore, weakTail, withFacet, withoutFacet, withoutPerson, withoutPlace, withoutWords } from "./searchPlan";
import { useSettle } from "./useSettle";
import { PageShell, PageTitle } from "../../components/PageShell";

const sameChips = (a: Chip[], b: Chip[]) => a.length === b.length && a.every((c, i) => JSON.stringify(c) === JSON.stringify(b[i]));

/** words for the search itself, not for anything in a photo: 「找人」, 「找一個人」, 「人臉」 (FACE-UI-051) */
const PERSON_WORDS = /^(找|搜尋|尋)?(一個|某個)?(人|人物|人臉|臉)$|^(find|search)( for)?( a| one)? (person|people|face)$|^(face|faces|person)$/i;

/** tries for a search page beyond the first: the page says it failed instead of waiting through three (SRCH-UI-047) */
export const searchRetry = 1;
/** the first tiles come in one after another, 20 ms apart; the rest at once (SRCH-UI-069) */
const ENTER_STAGGER = 24;
const GHOSTS = 40; // as many as a large window shows

export function SearchPage({ q: asked, tag, year, name, title, tags, words }: { /** 「改用文字搜尋」: a place in the words stays a word */ words?: string; q: string; tag?: string; year?: string; name?: string; /** a memory's own name, from its card (SRCH-UI-065) */ title?: string; /** more tags from the address, comma-joined (SRCH-UI-085) */ tags?: string }) {
  // blanks alone are no query: a URL of 「　」 was titled 「「　」的搜尋結果」 over the whole library (SRCH-UI-061)
  const q = asked.trim();
  const caps = useQuery({ queryKey: ["capabilities"], queryFn: api.capabilities ?? skipToken, enabled: false });
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  // a theme's 「看全部」 asks by its tag and year, not by words (SRCH-UI-037)
  // …and so does every facet chosen here: the applied filters live in the address (SRCH-UI-086)
  const seed = useMemo<Chip[]>(
    () => [...[...(tag ? [tag] : []), ...(tags ? tags.split(",") : [])].map((value) => ({ kind: "tag" as const, value })), ...(year ? [{ kind: "year" as const, value: year }] : [])],
    [tag, year, tags],
  );
  const here: SearchParams = { q, ...(tag ? { tag } : {}), ...(name ? { name } : {}), ...(tags ? { tags } : {}), ...(year ? { year } : {}), ...(words ? { words } : {}) };
  /** The same page asked another way: the button that was pressed goes with the answer, so focus goes to the title. */
  const again = (search: SearchParams) => {
    void nav({ to: "/search", search });
    requestAnimationFrame(() => {
      const h = document.getElementById("search-h");
      h?.setAttribute("tabindex", "-1");
      h?.focus({ preventScroll: true });
    });
  };
  /** Without the place; when it was all that was asked, back to the photos, not to a search for nothing. */
  const leavePlace = (place: string) => {
    const left = withoutPlace(q, place);
    if (left || tag || year || tags) void nav({ to: "/search", search: { ...here, q: left, words: undefined } });
    else void nav({ to: "/" });
  };
  /** Without the date, the same way (SRCH-UI-108). */
  const leaveDate = (dates: string[]) => {
    const left = withoutWords(q, dates);
    if (left || tag || year || tags) void nav({ to: "/search", search: { ...here, q: left } });
    else void nav({ to: "/" });
  };
  const [chips, setChips] = useState<Chip[]>(seed);
  const [tagNames, setTagNames] = useState<Record<string, string>>({});
  // the rule planner runs once per query; its filters become chips and the rest of the words stay the query (05 §2.3)
  const [planned, setPlanned] = useState<{ text: string; dates: string[]; chips: Chip[]; place?: boolean; offers?: string[]; not?: string } | null>(null);
  const [sel, setSel] = useState<{ all: boolean; ids: Set<string>; anchor: number | null; multi?: boolean }>({ all: false, ids: new Set(), anchor: null });
  const [toast, setToast] = useState<string | null>(null);
  const [comparing, setComparing] = useState<string[] | null>(null);
  const [showWeak, setShowWeak] = useState(false);
  const [viewingPossible, setViewingPossible] = useState<number | null>(null);
  const reading = `${words ?? ""}|${q}`; // the same words read another way are another question
  const asking = useRef(reading);
  useEffect(() => {
    setSel({ all: false, ids: new Set(), anchor: null });
    if (asking.current === reading) {
      // the same words, other filters (a facet chosen, 上一頁): the plan for the words stands (SRCH-UI-088)
      setChips((now) => {
        const next = [...now.filter((c) => c.kind !== "tag" && c.kind !== "year"), ...seed];
        return sameChips(now, next) ? now : next;
      });
      return;
    }
    asking.current = reading;
    setShowWeak(false);
    setChips(seed);
    setPlanned(null);
  }, [reading, seed]);

  // the planned answer is the first one: while its chips stand as planned, ask the same question again for each page,
  // not a second search for the same answer (SRCH-UI-035); a chip the user changes asks anew
  const body: SearchBody = useMemo(
    () => (planned && sameChips(chips, planned.chips) ? bodyFor(q, [], null, Boolean(words)) : bodyFor(q, chips, planned, Boolean(words))),
    [q, chips, planned, words],
  );
  const res = useInfiniteQuery({
    queryKey: ["search", body],
    queryFn: ({ pageParam }) => api.search({ ...body, limit: 100, cursor: pageParam, facets: ["tags", "year"], lang: i18n.language }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    retry: searchRetry, // a failed page says so in a second, not after three tries (SRCH-UI-047)
  });
  const plannerOut = res.data?.pages[0]?.planner;
  // before the answer is painted: a frame without the plan had no 「用原句找相似畫面」, and the grid moved 52 px (SRCH-UI-096)
  useLayoutEffect(() => {
    if (planned || !plannerOut) return;
    const auto = chipsFrom(plannerOut);
    setChips([...auto, ...seed]); // the address's filters stand beside what the words asked for (SRCH-UI-087)
    setPlanned({ text: plannerOut.text, dates: dateWords(plannerOut.explain), chips: auto, place: auto.some((c) => c.kind === "place"), offers: plannerOut.place_offers, not: plannerOut.place_not });
  }, [plannerOut, planned, seed]);
  const index = useQuery({ queryKey: ["search-index"], queryFn: api.searchIndex, refetchInterval: 5000 });
  const first = res.data?.pages[0];
  const emptyLibrary = index.data?.total === 0;
  const hits = (res.data?.pages ?? []).flatMap((p) => p.items);
  const total = first?.total ?? 0;
  const count = sel.all ? total : sel.multi ? sel.ids.size : 0; // one clicked photo is not a batch
  // 「找到 N 張」 is the real number the moment an answer appears; it rolls only when the number changes while the
  // answer stays on screen (MOTION-007, MOTION-059: rolling up from 0 on every search looked cheap)
  const answered = useRef(false);
  const rolledTotal = useCountUp(total, answered.current && first ? MOTION.base : 0);
  useEffect(() => {
    answered.current = Boolean(first);
  });
  // what was on screen when the question changed: it dims out over the placeholders instead of vanishing (MOTION-041)
  const lastShown = useRef<Array<{ id: string; ch?: string | null }>>([]);
  useEffect(() => {
    if (hits.length) lastShown.current = hits.slice(0, GHOSTS).map((h) => ({ id: h.asset_id, ch: h.ch }));
  });

  // the photos slide from where the placeholders stood; not before the words' own filters are on the page (MOTION-066)
  const { waiting, grid: gridRef } = useSettle(res.isPending ? "asking" : hits.length && (planned || !plannerOut) ? "settled" : "answered");
  const lit = useRef(1); // how bright the last answer's photos were when this one came (MOTION-075)
  // where the photos begin: the next question's placeholders begin there too (SRCH-UI-096)
  const lastTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (hits.length && !res.isPending) lastTop.current = gridRef.current?.offsetTop || null;
  });
  // the results are a grid like the timeline (10 §5.5): one tab stop, arrows move, Space selects, Enter opens
  const [active, setActive] = useState(0);
  const [focusAt, setFocusAt] = useState<number | null>(null); // the first new photo after 載入更多 (SRCH-UI-041)
  const [viewing, setViewing] = useState<number | null>(null);
  const [picking, setPicking] = useState(false); // 「選取照片」: a finger has no Ctrl (SRCH-UI-109)
  const tiles = () => [...(gridRef.current?.querySelectorAll<HTMLElement>('[role="gridcell"]') ?? [])];
  const focusTile = (i: number) => {
    const all = tiles();
    const j = Math.max(0, Math.min(i, all.length - 1));
    setActive(j);
    all[j]?.focus();
    return j;
  };
  const [loadedNote, setLoadedNote] = useState("");
  useEffect(() => {
    if (focusAt !== null && tiles().length > focusAt) {
      focusTile(focusAt);
      setFocusAt(null);
      // a page that came is said, for a screen reader too (SRCH-UI-049)
      setLoadedNote(t("search.loadedNote", { n: tiles().length.toLocaleString(i18n.language), total: (first?.total ?? 0).toLocaleString(i18n.language) }));
    }
  });
  const columns = () => {
    const all = tiles();
    const top = all[0]?.offsetTop;
    return Math.max(1, all.filter((el) => el.offsetTop === top).length);
  };
  const gridApi: GridApi = useMemo(
    () => ({
      total: hits.length,
      ordinal: (p) => p.index,
      at: async (i) => {
        const h = hits[i];
        if (!h) return null;
        return {
          asset: gridAssetOf(h), // with its saved angle (ROT-005)
          pos: { bucket: 0, index: i },
        };
      },
    }),
    [hits],
  );
  // Esc clears the selection wherever focus is but a text field, as on the timeline (SRCH-UI-026: after 復原 focus
  // was on the page and Esc did nothing, so the next Ctrl-clicks took photos out instead of adding them)
  const choosingNow = sel.all || sel.ids.size > 0 || picking;
  useEffect(() => {
    if (!choosingNow || viewing !== null) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".ask-panel, .activity-center")) return;
      if ((e.target as HTMLElement | null)?.closest?.('[role="dialog"], [role="alertdialog"], [role="menu"]')) return; // theirs
      // from the bar, which goes with the selection: focus back on the results, not the page (round 127, SRCH-UI-055)
      const fromBar = Boolean((e.target as HTMLElement | null)?.closest?.('[data-testid="batch-bar"]'));
      // the bar's own empty fields too: Esc in 標籤… did nothing (audit round 128, SRCH-UI-056); a field elsewhere keeps it
      if (typingIn(e.target) && !(fromBar && !(e.target as HTMLInputElement).value)) return;
      setPicking(false);
      setSel({ all: false, ids: new Set(), anchor: null });
      if (fromBar)
        window.setTimeout(() => {
          const tiles = [...document.querySelectorAll<HTMLElement>('[data-testid="search-result"]')];
          (tiles.find((x) => x.tabIndex === 0) ?? tiles[0])?.focus();
        }, 0);
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [choosingNow, viewing]);
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSel({ all: true, ids: new Set(), anchor: sel.anchor, multi: true }); // every result, rendered or not (E2E-SEL-001)
      return;
    }
    if (e.key === "Escape") {
      setPicking(false);
      setSel({ all: false, ids: new Set(), anchor: null });
      return;
    }
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns(), ArrowUp: -columns() }[e.key];
    if (step !== undefined || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const to = e.key === "Home" ? 0 : e.key === "End" ? hits.length - 1 : active + (step ?? 0);
      const j = focusTile(to);
      if (e.shiftKey && hits[j]) clickHit(j, hits[j].asset_id, true); // Shift+arrow extends the selection
      return;
    }
    if (e.key === " " && hits[active]) {
      e.preventDefault();
      clickHit(active, hits[active].asset_id, e.shiftKey, !e.shiftKey);
      return;
    }
    if (e.key === "Enter" && hits[active]) {
      e.preventDefault();
      setViewing(active);
    }
  };
  const clickHit = (i: number, id: string, shift: boolean, toggle = false) => {
    if (toggle) {
      // ⌘/Ctrl-click adds or removes one photo (10 §4.1); the photo last opened is not part of it
      const ids = new Set(sel.all || !sel.multi ? [] : sel.ids);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      setSel({ all: false, ids, anchor: i, multi: true });
    } else if (shift && sel.anchor !== null) {
      const [a, b] = [Math.min(sel.anchor, i), Math.max(sel.anchor, i)];
      const ids = new Set(sel.multi ? sel.ids : []);
      for (const h of hits.slice(a, b + 1)) ids.add(h.asset_id);
      setSel({ all: false, ids, anchor: i, multi: true });
    } else if (shift) {
      const ids = new Set(sel.multi ? sel.ids : []);
      ids.add(id);
      setSel({ all: false, ids, anchor: i, multi: true });
    } else if (sel.all || sel.multi || picking) {
      // already choosing photos: a click adds or removes one, as in Google Photos (SRCH-UI-011)
      const ids = new Set(sel.all || !sel.multi ? [] : sel.ids);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      setSel({ all: false, ids, anchor: i, multi: true });
    } else {
      // a plain click opens the photo; it also becomes the current one, outlined (A11Y-005), not a batch to act on
      setSel({ all: false, ids: new Set([id]), anchor: i, multi: false });
      setActive(i);
      setViewing(i);
    }
  };
  const handle = async () =>
    sel.all ? api.createSelection({ query: body }) : api.createSelection({ asset_ids: [...sel.ids] });

  const soft = first ? softView(t, first.soft, total, chips, showWeak ? 0 : (first.weak ?? 0)) : null;
  const weak = first ? weakTail(t, first.weak_from, first.weak ?? 0, showWeak, hits.length) : null;
  const shownHits = weak ? hits.slice(0, weak.from) : hits;
  const entering = useTileGlide(gridRef, shownHits.map((h) => h.asset_id), () => {
    const now = lit.current;
    lit.current = 1; // told once: an answer that needed no wait finds them as they are
    return now;
  });
  const bar = useSteady(gridRef, count);
  // every photo here was found the same way: said once above the grid, not on each tile (SRCH-UI-067)
  const allByMeaning = shownHits.length > 0 && shownHits.every((h) => onlyByMeaning(h.matched_by));
  const loadWeak = weakNeedsMore(showWeak && Boolean(first?.weak), hits.length, total, Boolean(res.hasNextPage), res.isFetchingNextPage);
  useEffect(() => {
    if (loadWeak) void res.fetchNextPage(); // all the folded ones, not one more page (SRCH-SEM-009)
  }, [loadWeak, res]);
  return (
    <PageShell width="wide" className="studio-results space-y-4" aria-labelledby="search-h">
      <div className="flex items-baseline gap-3">
        <PageTitle id="search-h">
          {/* a memory theme's photos are titled with the theme (audit round 83) */}
          {tag && year && !q && chips.some((c) => c.kind === "tag" && c.value === tag) && chips.some((c) => c.kind === "year" && c.value === year) ? themeTitle(t, Number(year), { ...tagNames, ...first?.tag_names }[tag] ?? name ?? tag, first?.today) : first?.no_words ? t("search.noWordsTitle") : q && title ? title : q ? t("search.resultsFor", { q }) : t("search.results")}
        </PageTitle>
        {/* nothing found with words set aside: 「找不到」 says it once below (SRCH-UI-052), the count reads 「0 張」 as on
            every page that finds nothing (SRCH-UI-053, audit round 124) */}
        {/* marks alone: no echo and no 「0 張」 over the ask for words (SRCH-UI-060) */}
        {first && !first.no_words && (total > 0 || !first.possible_total) ? (
          // no count until the answer is here: 「0 張」 flashed before every result (audit round 2); none over
          // 「沒有確定符合的照片」 either, which says it (SRCH-UI-036)
          <span data-testid="result-count" className="tnum text-[var(--text-muted)]">
            {headerCount(t, rolledTotal, first.weak ?? 0, Boolean(first.total_capped), i18n.language, first.meaning_only || total === 0 ? [] : first.relaxed)}
            {first.collapsed ? ` · ${t("search.collapsed", { n: first.collapsed.toLocaleString(i18n.language) })}` : ""}
          </span>
        ) : null}
        {hits.length ? (
          // while photos are chosen the bar has the way out; the room stays, so the page does not move
          <button type="button" className="desk-pick ml-auto" style={count ? { visibility: "hidden" } : undefined} aria-pressed={picking} onClick={() => setPicking(!picking)}>
            {t(picking ? "photoDesk.reset" : "photoDesk.choose")}
          </button>
        ) : null}
      </div>
      {soft?.note ? (
        <p role="status" className="text-sm text-[var(--text-muted)]">{soft.note}</p>
      ) : null}
      {first && total > 0 && relaxedText(t, first.relaxed, Boolean(first.meaning_only), total) ? (
        <p role="status" className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-muted)]">
          <span>{relaxedText(t, first.relaxed, Boolean(first.meaning_only), total)}</span>
          {total > 0 && q ? (
            // part of the question went unanswered: the whole question can still go to 問 AI (SRCH-UI-033)
            <button type="button" className="chip" onClick={() => askAbout(q)}>
              {t("search.askInstead", { q })}
            </button>
          ) : null}
        </p>
      ) : null}
      {index.data && index.data.total > 0 && index.data.searchable < index.data.total && (
        <p data-testid="index-banner" role="status" className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
          {t("search.indexing", { have: index.data.searchable.toLocaleString(i18n.language), total: index.data.total.toLocaleString(i18n.language) })}
        </p>
      )}
      {first?.place && chips.some((c) => c.kind === "place") ? (
        // which photos these are and which nobody can tell: a library often has no position for most (ADR-0095)
        <div data-testid="place-note" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[var(--text-muted)]">
          <p role="status">{placeText(t, first.place, i18n.language)}</p>
          {q && planned?.chips.some((c) => c.kind === "place") ? (
            <button type="button" className="chip place-action" onClick={() => again({ ...here, words: "1" })}>
              {t("search.placeAsWords", { name: placeName(first.place.name) })}
            </button>
          ) : null}
        </div>
      ) : first?.place_none ? (
        <p role="status" className="text-sm text-[var(--text-muted)]">{t(total ? "search.placeNone" : "search.placeNoneAtAll", { name: first.place_none })}</p>
      ) : planned?.not ? (
        <p role="status" className="text-sm text-[var(--text-muted)]">{t("search.placeNot", { name: placeName(planned.not) })}</p>
      ) : planned?.offers?.length && !words ? (
        <div className="flex flex-wrap gap-2 text-sm">
          {planned.offers.map((name) => (
            <button key={name} type="button" className="chip place-action" onClick={() => again({ ...here, q: takenIn(q, name, planned.offers) })}>
              {t("search.placeOffer", { name: placeName(name) })}
            </button>
          ))}
        </div>
      ) : null}
      {/* not in an empty library: there is nothing to search, by words or by picture (EMPTY-014) */}
      {isDegraded(first) && !emptyLibrary && <p role="status">{t("search.degraded")}</p>}
      {/* one row that scrolls sideways: two wrapped rows of chips made the header busy (audit round 26) */}
      <div className="facet-row">
        {/* what is applied stands first in that row (SRCH-UI-092): as a row of its own above, choosing one pushed the
            grid down 46 px and the choice stood twice, as a chip and still among the choices */}
        <ul aria-label={t("search.chips")} className="active-chips">
          {chips.map((c) => (
            <li key={`${c.kind}:${c.value}`} className="flex items-center gap-1 rounded-full border border-[var(--border)] px-3 py-0.5 text-sm">
              {chipLabel(t, c, { ...tagNames, ...first?.tag_names }, first?.place?.label)}
              <button type="button" className="chip-remove" aria-label={t("search.remove", { what: chipLabel(t, c, { ...tagNames, ...first?.tag_names }, first?.place?.label) })} onClick={(e) => {
                  // focus stays in the chips, on the next one, or the search box (SRCH-UI-043)
                  const list = e.currentTarget.closest("ul");
                  const at = [...(list?.querySelectorAll("button") ?? [])].indexOf(e.currentTarget);
                  requestAnimationFrame(() => {
                    const left = [...(list?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
                    (left[Math.min(at, left.length - 1)] ?? document.querySelector<HTMLInputElement>('[role="search"] input'))?.focus();
                  });
                  return (
                  (c.kind === "tag" || c.kind === "year") && seed.some((x) => x.kind === c.kind && x.value === c.value)
                    ? // a filter that came from the address leaves the page and the address (SRCH-UI-039/040, 087)
                      (setChips(chips.filter((x) => x !== c)), void nav({ to: "/search", search: withoutFacet(here, c.kind, c.value) }))
                    : c.kind === "person"
                    ? void nav({ to: "/search", search: { q: withoutPerson(q, c.value) } }) // the box follows (SRCH-UI-013)
                    : c.kind === "place" && withoutPlace(q, c.value) !== q
                    ? leavePlace(c.value) // and so does the place (SRCH-UI-098)
                    : (c.kind === "range" || c.kind === "day") && planned?.dates.length && withoutWords(q, planned.dates) !== q
                      ? leaveDate(planned.dates) // the date leaves the box too (SRCH-UI-021)
                      : setChips(chips.filter((x) => x !== c)));
                }}>
                ×
              </button>
            </li>
          ))}
        </ul>
        <Facet
          label={t("search.tags")}
          values={first?.facets.tags}
          names={{ ...tagNames, ...first?.tag_names }}
          chosen={chips.filter((c) => c.kind === "tag").map((c) => c.value)}
          onPick={(v) => {
            if (first?.tag_names?.[v]) setTagNames((x) => ({ ...x, [v]: first.tag_names![v] }));
            if (chips.some((c) => c.kind === "tag" && c.value === v)) return;
            setChips([...chips, { kind: "tag", value: v }]);
            void nav({ to: "/search", search: withFacet(here, "tag", v, first?.tag_names?.[v]) }); // 上一頁 takes it off again
          }}
        />
        <Facet
          label={t("search.years")}
          values={first?.facets.year}
          chosen={chips.filter((c) => c.kind === "year").map((c) => c.value)}
          onPick={(v) => {
            setChips([...chips.filter((c) => c.kind !== "year"), { kind: "year", value: v }]);
            void nav({ to: "/search", search: withFacet(here, "year", v) });
          }}
        />
      </div>
      {count > 0 && (
        <div ref={bar} className="batch-dock">
        <BatchBar
          count={count}
          onClear={() => {
            setPicking(false);
            setSel({ all: false, ids: new Set(), anchor: null, multi: false });
          }}
          makeSelection={handle}
          onDone={(n) => setToast(t("batch.updated", { n: n.toLocaleString(i18n.language) }))}
          onCompare={sel.all ? undefined : () => setComparing([...sel.ids])}
          shareIds={sel.all ? null : [...sel.ids]}
        />
        </div>
      )}
      {comparing ? (
        <CompareView
          ids={comparing}
          onClose={() => {
            setComparing(null);
            window.setTimeout(() => document.querySelector<HTMLElement>("[data-compare-button]")?.focus(), 0);
          }}
        />
      ) : null}
      {res.isError && !first ? (
        <div className="search-failure" role="alert">
          <p>{t("studio.failure")}</p>
          <Button variant="ghost" onClick={() => void res.refetch()}>{t("studio.retry")}</Button>
        </div>
      ) : null}
      {res.isPending ? (
        // room is kept for the rows the answer brings, so the grid does not drop when it comes (SRCH-UI-078)
        <SearchSkeleton references={Boolean(caps.data?.single_user && q)} ghost={allowsMotion() ? lastShown.current : undefined} top={lastTop.current} tilesRef={waiting} lit={lit} />
      ) : null}
      {res.isSuccess && hits.length > 0 && first?.suggest?.length ? (
        // one or two found: the related words too, 跳房子 had 1 doubtful photo and no next step (round 148, SRCH-UI-066)
        <p data-testid="suggest-more" className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-muted)]">
          <span>{t("search.tryAlso")}</span>
          {first.suggest.map((x) => (
            <button key={x.q} type="button" className="chip" onClick={() => void nav({ to: "/search", search: { q: x.q } })}>
              {t("search.tryWord", { q: x.q, n: x.n })}
            </button>
          ))}
        </p>
      ) : null}
      {res.isSuccess && hits.length === 0 ? (
        // one empty state, as on every page that has nothing (SRCH-UI-070); the filters are the first thing to drop
        emptyLibrary ? (
          // nothing to search in: the step before this one, not advice about words or filters (EMPTY-011)
          <EmptyState icon="search" title={t("search.emptyLibrary")} body={t("search.emptyLibraryBody")}
            action={{ label: t("search.emptyLibraryAction"), onClick: () => void nav({ to: "/import" }) }} />
        ) : (
        <EmptyState
          icon="search"
          title={t(first?.no_words ? "search.noWords" : first?.possible_total ? "search.noneSure" : "search.none")}
          // dropping a filter is advice only where one is applied (EMPTY-012)
          body={first?.no_words || first?.possible_total ? undefined : t(chips.length ? "search.noneBody" : "search.noneBodyPlain")}
          action={PERSON_WORDS.test(q) ? { label: t("search.findPerson"), onClick: () => void nav({ to: "/people/find" }) } : chips.length && !first?.no_words && !(planned && !planned.text && !seed.length) ? {
            label: t("search.clearFilters"),
            onClick: () => {
              setChips([]);
              if (seed.length) void nav({ to: "/search", search: { q } }); // the address's filters leave it too (SRCH-UI-039)
            },
          } : undefined}
        />
        )
      ) : null}
      {(() => {
        // not while 以文搜圖 is down: it is the same engine, and the offer stood right under the notice (SRCH-UI-090)
        const references = caps.data?.single_user && first && !first.no_words && !res.isError && q && !isDegraded(first) ? (
          <PhotoReferences q={q} chips={chips} body={body} planned={planned} planner={plannerOut}
            loaded={[...hits, ...(first.possible ?? [])]} />
        ) : null;
        if (!(res.isSuccess && hits.length === 0)) return references;
        if (emptyLibrary) return null; // no other words find anything in an empty library
        // nothing found: 「用原句找相似畫面」 is one of the next steps, in their row under the hint (SRCH-UI-082)
        return (
          <div data-testid="empty-next" className="empty-next">
            {references}
            {/* the words inside the query that do find photos (SRCH-UI-030), and the same words for 問 AI
                (SRCH-UI-031): a page that finds nothing still has a next step, with or without 「可能相關」 (SRCH-UI-034) */}
        <p data-testid="suggest" className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-muted)]">
          {first?.suggest?.length ? <span>{t("search.tryInstead")}</span> : null}
          {(first?.suggest ?? []).map((x) => (
            <button
              key={x.q}
              type="button"
              className="chip"
              onClick={() => void nav({ to: "/search", search: { q: x.q } })}
            >
              {t("search.tryWord", { q: x.q, n: x.n })}
            </button>
          ))}
          {q && !first?.no_words ? (
            <button type="button" className="chip" onClick={() => askAbout(q)}>
              {t("search.askInstead", { q })}
            </button>
          ) : null}
          {/* a person who has no name here yet is found from a photo, not from words (FACE-UI-051) */}
          <button type="button" className="chip" onClick={() => void nav({ to: "/people/find" })}>{t("nav.findPerson")}</button>
          {/* and always a way to look around: a word whose suggestions have no photos left only 問 AI (audit round 120) */}
          <button type="button" className="chip" onClick={() => void nav({ to: "/explore", search: { category: undefined, tag: undefined } })}>
            {t("search.browseInstead")}
          </button>
        </p>
          </div>
        );
      })()}
      {allByMeaning ? (
        <p data-testid="matched-all" className="text-sm text-[var(--text-muted)]">{t("search.matchedAll")}</p>
      ) : null}
      <div ref={gridRef} onKeyDown={onKey} role="grid" aria-label={t("search.results")} aria-multiselectable="true" aria-rowcount={-1} data-count={shownHits.length} className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-0.5 outline-none">
        <div role="row" className="contents">
        {shownHits.map((h, i) => {
          const selected = sel.all || sel.ids.has(h.asset_id);
          return (
            <Fragment key={h.asset_id}>
            {soft?.at === i ? (
              // where the photos that show the expression end (SRCH-CNC-010)
              <div role="presentation" data-testid="soft-divider" className="col-span-full flex flex-wrap items-center gap-3 py-2 text-sm text-[var(--text-muted)]">
                <span>{soft.divider}</span>
                <button type="button" className="underline" onClick={() => setChips([...chips, soft.chip])}>
                  {soft.only}
                </button>
              </div>
            ) : null}
            <button
              key={h.asset_id}
              type="button"
              role="gridcell"
              aria-selected={selected}
              aria-label={tileLabel(t, h)}
              tabIndex={i === active ? 0 : -1}
              data-testid="search-result"
              data-enter={i < ENTER_STAGGER && entering.has(h.asset_id) ? "true" : undefined}
              data-asset={h.asset_id}
              className="tile relative aspect-square"
              style={{ position: "relative", ...(i < ENTER_STAGGER && entering.has(h.asset_id) ? { "--enter": entering.get(h.asset_id) } : {}) } as React.CSSProperties}
              onFocus={() => setActive(i)}
              onClick={(e) => clickHit(i, h.asset_id, e.shiftKey, e.ctrlKey || e.metaKey)}
            >
              <Edited edit={h.ed}>
                <img src={mediaUrl(h.asset_id, shownHits.length <= 3 ? "t512" : "t256", h.ch)} alt="" loading="lazy" style={turnStyle(h.rot)} onError={(e) => (e.currentTarget.style.visibility = "hidden")} />
              </Edited>
              {h.duplicates ? (
                // copies of this photo, folded into it (SRCH-UI-024): they were hidden without a word
                <span className="tile-copies tnum" aria-hidden="true" title={t("search.copies", { n: h.duplicates })}>
                  +{h.duplicates.toLocaleString(i18n.language)}
                </span>
              ) : null}
              <span data-matched={h.matched_by.join(" ")} className="absolute bottom-1 left-1 text-[10px]">
                {/* found by how it looks, not by its words: worth knowing (E2E-S-002); text and tag matches need no badge */}
                {!allByMeaning && onlyByMeaning(h.matched_by) ? <span className="rounded bg-black/55 px-1 text-white/90">{t("search.matched.image_vector")}</span> : null}
              </span>
            </button>
            </Fragment>
          );
        })}
        </div>
      </div>
      {viewing !== null ? (
        <Lightbox
          start={viewing}
          grid={gridApi}
          onClose={(id) => withCloseTransition(() => {
            setViewing(null);
            const i = Math.max(0, hits.findIndex((h) => h.asset_id === id));
            window.setTimeout(() => focusTile(id ? i : active), 0); // focus goes back to the photo you were on
          }, id ? tileOf(id) : null)}
        />
      ) : null}
      {weak ? (
        <Button
          variant="ghost"
          data-testid="weak-more"
          onClick={() => setShowWeak(true)}
        >
          {weak.more}
        </Button>
      ) : null}
      {first && !weak && cappedNote(t, total, Boolean(first.total_capped), Boolean(res.hasNextPage)) ? (
        <p data-testid="capped-note" className="text-sm text-[var(--text-muted)]">
          {cappedNote(t, total, Boolean(first.total_capped), Boolean(res.hasNextPage))}
        </p>
      ) : null}
      <p role="status" className="sr-only">{loadedNote}</p>
      {!weak && (res.hasNextPage || res.isFetchNextPageError) && (
        // one button that says 載入更多, 載入中…, 重試 or 重試中…, in one place: the failure turned it into another
        // button 120 px away (audit round 109, SRCH-UI-050); what failed is said after it, so it does not push it
        <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
          <Button
            variant="ghost"
            ref={(el: HTMLButtonElement | null) => {
              // the failure takes the place of 載入更多: focus goes with it (SRCH-UI-048)
              if (el && res.isFetchNextPageError && !res.isFetchingNextPage && document.activeElement === document.body) el.focus();
            }}
            onClick={() => {
              // the first new photo takes focus: it dropped to the page (SRCH-UI-041)
              if (res.isFetchingNextPage) return; // a press while a page loads sends nothing more (SRCH-UI-048)
              setFocusAt(hits.length); // focused once that photo is drawn, however long the page takes
              void res.fetchNextPage();
            }}
          >
            {res.isFetchNextPageError
              ? res.isFetchingNextPage
                ? t("search.retrying")
                : t("search.retry")
              : res.isFetchingNextPage
                ? t("search.loadingMore")
                : loadMoreText(t, total, hits.length, Boolean(first?.total_capped), i18n.language)}
          </Button>
          {res.isFetchNextPageError ? (
            // a page that did not come says so (SRCH-UI-046); the alert is not read with the button (audit round 106),
            // and is hidden, not emptied, while retrying (audit round 108)
            <p role="alert" className={res.isFetchingNextPage ? "invisible" : undefined}>{t("search.moreFailed")}</p>
          ) : null}
        </div>
      )}
      {first?.possible_total ? (
        // 「可能相關」 (ADR-0047): found by the image or caption models only, unlike the photos the words found; apart
        // from the count, the facets and 全選, folded until asked for
        <details data-testid="possible" className="possible-group space-y-2">
          <summary className="cursor-pointer text-sm text-[var(--text-muted)]">
            {t("search.possible", { n: first.possible_total.toLocaleString(i18n.language) })}
          </summary>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-0.5">
            {(first.possible ?? []).map((h, i) => (
              <button
                key={h.asset_id}
                type="button"
                className="tile relative aspect-square opacity-90"
                style={{ position: "relative" }} // in flow: .tile is absolutely positioned on the timeline (audit round 68)
                aria-label={tileLabel(t, h)}
                onClick={() => setViewingPossible(i)}
              >
                <img src={mediaUrl(h.asset_id, "t256", h.ch)} alt="" loading="lazy" />
              </button>
            ))}
          </div>
        </details>
      ) : null}
      {viewingPossible !== null && first?.possible ? (
        <Lightbox start={viewingPossible} grid={possibleGrid(first.possible)} onClose={() => setViewingPossible(null)} />
      ) : null}
      {toast && (
        <div role="status" className="toast" onAnimationEnd={() => undefined}>
          {toast}
        </div>
      )}
    </PageShell>
  );
}

export function Facet({ label, values, names, chosen, onPick }: { label: string; values?: Record<string, number>; names?: Record<string, string>; chosen?: string[]; onPick: (v: string) => void }) {
  const { t, i18n } = useTranslation();
  if (!values) return null;
  // a value already applied is the chip at the start of the row, not a choice again (SRCH-UI-092)
  const top = Object.entries(values)
    .filter(([v]) => !chosen?.includes(v))
    .sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))
    .slice(0, 12);
  if (top.length === 0) return null;
  return (
    <div role="group" aria-label={label} className="flex shrink-0 items-center gap-1 text-sm">
      <span className="text-[var(--text-muted)]">{label}</span>
      {top.map(([v, n]) => (
        // the name and the count are two things (SRCH-UI-093): a space between them is dropped by the flex row, and
        // 「2024」 beside 10 read as 202410
        <button key={v} type="button" data-value={v} onClick={() => onPick(v)} className="facet-chip" aria-label={t("search.facetChoice", { name: names?.[v] ?? v, n: n.toLocaleString(i18n.language) })}>
          {names?.[v] ?? v}
          <span className="tnum chip-count">{n.toLocaleString(i18n.language)}</span>
        </button>
      ))}
    </div>
  );
}

export function BatchBar({
  count,
  makeSelection,
  onDone,
  onClear,
  onCompare,
  shareIds = null,
}: {
  count: number;
  makeSelection: () => Promise<{ id: string; count: number }>;
  onDone: (n: number) => void;
  /** 「完成選取」, always at hand with the bar (SRCH-UI-109) */
  onClear?: () => void;
  onCompare?: () => void;
  /** the chosen photos one by one, for 分享 (ADR-0054); null when all are selected */
  shareIds?: string[] | null;
}) {
  const { t, i18n } = useTranslation();
  const [tag, setTag] = useState("");
  const [cat, setCat] = useState("");
  const preset = useQuery({ queryKey: ["preset", "by-content-12", i18n.language], queryFn: () => api.preset("by-content-12", i18n.language) });
  const labels = useMutation({
    mutationFn: async (body: { category?: string; tags?: string[] }) => {
      const s = await makeSelection();
      return api.selectionLabels(s.id, body);
    },
    onSuccess: (r) => onDone(r.updated),
  });
  const busy = labels.isPending ? { code: "BUSY", message: t("common.working") } : null;
  const [labelsOpen, setLabelsOpen] = useState(false);
  const labelsRef = useRef<HTMLButtonElement>(null);
  const tagRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (labelsOpen) tagRef.current?.focus(); // the popover takes the keyboard as it opens
  }, [labelsOpen]);
  // closing without adding drops what was typed or chosen: a draft came back on reopening (round 131, SRCH-UI-062)
  const rolled = useCountUp(count, MOTION.fast); // the count rolls to its new number (MOTION-007)
  const closeLabels = () => {
    setLabelsOpen(false);
    setTag("");
    setCat("");
  };
  return (
    <div data-testid="batch-bar" className="toolbar flex flex-wrap items-center rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-3">
      <strong className="tnum">{t("batch.selected", { n: rolled.toLocaleString(i18n.language) })}</strong>
      {onClear ? <Button variant="ghost" onClick={onClear}>{t("photoDesk.reset")}</Button> : null}
      {readOnlyDemo() ? <AskSelection ids={shareIds} /> : <>
      <Button
        variant="ghost"
        data-compare-button=""
        disabledReason={
          !onCompare || count < 2
            ? { code: "COMPARE_TOO_FEW", message: t("compare.tooFew") }
            : count > COMPARE_MAX
              ? { code: "COMPARE_TOO_MANY", message: t("compare.tooMany", { n: COMPARE_MAX }) }
              : null
        }
        onClick={() => onCompare?.()}
      >
        {t("compare.open")}
      </Button>
      {/* ★ and 加入相簿 for the selection (COL-015): only organising and tags were offered (audit round 49) */}
      <FavoriteSelection put={async (aid) => api.selectionAlbum((await makeSelection()).id, aid)} />
      <AddToAlbum put={async (aid) => api.selectionAlbum((await makeSelection()).id, aid)} />
      {/* tags and category in one popover: two fields made the bar two rows at 1024 px (round 130, ADR-0056 addendum 1) */}
      <span
        className="relative"
        onBlur={(e) => {
          if (labelsOpen && !e.currentTarget.contains(e.relatedTarget as Node | null)) closeLabels();
        }}
      >
        <Button ref={labelsRef} variant="ghost" aria-haspopup="dialog" aria-expanded={labelsOpen} onClick={() => (labelsOpen ? closeLabels() : setLabelsOpen(true))}>
          {t("batch.labels")}
        </Button>
        {labelsOpen ? (
          <div
            role="dialog"
            aria-label={t("batch.labelsTitle")}
            className="labels-popover"
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.stopPropagation(); // the popover first, the selection on the next Esc (SRCH-UI-056)
              closeLabels();
              labelsRef.current?.focus();
            }}
          >
            {/* named, not captioned: a caption above each field took a row of its own (round 126, SRCH-UI-054) */}
            <span className="flex items-center gap-2">
              <input
                ref={tagRef}
                aria-label={t("batch.tag")}
                placeholder={t("batch.tagHint")}
                value={tag}
                onChange={(e) => setTag(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape" || !tag) return;
                  e.stopPropagation(); // the words first (SRCH-UI-056)
                  setTag("");
                }}
                className="h-8 w-40 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2 text-sm"
              />
              {tag.trim() ? (
                <Button variant="ghost" disabledReason={busy} onClick={() => labels.mutate({ tags: [tag.trim()] })}>
                  {t("batch.addTag")}
                </Button>
              ) : null}
            </span>
            <span className="flex items-center gap-2">
              <select
                aria-label={t("batch.category")}
                value={cat}
                onChange={(e) => setCat(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape" || !cat) return;
                  e.stopPropagation(); // the choice first, like typed words (SRCH-UI-062)
                  setCat("");
                }}
                className="h-8 w-40 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-1.5 text-sm">
                <option value="">{t("batch.categoryHint")}</option>
                {(preset.data?.categories ?? []).map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.name}
                  </option>
                ))}
              </select>
              {cat ? (
                <Button variant="ghost" disabledReason={busy} onClick={() => labels.mutate({ category: cat })}>
                  {t("batch.applyCategory")}
                </Button>
              ) : null}
            </span>
          </div>
        ) : null}
      </span>
      <AskSelection ids={shareIds} />
      <QuickSuggestions ids={shareIds} />
      <ShareSelection ids={shareIds} count={count} check={api.facesPresent} />
      <TrashButton select={makeSelection} />
      <CopyToFolderButton select={makeSelection} />
      </>}
    </div>
  );
}

/** The 「可能相關」 photos as a Lightbox's list (ADR-0047). */
function possibleGrid(list: PossibleHit[]): GridApi {
  return {
    total: list.length,
    ordinal: (p) => p.index,
    at: async (i) => (list[i] ? { asset: { id: list[i].asset_id, ch: list[i].ch, w: null, h: null, thumbhash: null, taken_at: list[i].taken_at, flags: [] }, pos: { bucket: 0, index: i } } : null),
  };
}

