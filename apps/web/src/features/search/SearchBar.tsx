import { skipToken, useIsFetching, useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageIcon, StudioIcon } from "../../components/StudioIcon";
import { api } from "../../lib/api";
import { readOnlyDemo } from "../../lib/demo";
import { forgetSearches, recentSearches, rememberSearch } from "./recentSearches";

const MODEL_GATES = new Set(["MODEL_NOT_INSTALLED", "MODEL_DOWNLOADING"]);
/** What to offer someone who has not searched yet (SRCH-UI-076): fixed words, labelled as examples, photos only. */
const EXAMPLES = ["search.example.a", "search.example.b", "search.example.c", "search.example.d"] as const;

export function SearchBar({ local = true }: { local?: boolean }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const loc = useLocation();
  const videos = local && loc.pathname === "/videos";
  const params = loc.search as Record<string, unknown>;
  const current = (videos || loc.pathname === "/search") && typeof params.q === "string" ? params.q : "";
  const [q, setQ] = useState(current);
  const input = useRef<HTMLInputElement>(null);
  // a question on its way: the field shows a sweep along its bottom edge (MOTION-040). Not for 載入更多.
  const searching = useIsFetching({ queryKey: ["search"], predicate: (query) => query.state.status === "pending" }) > 0;
  // recent searches under the empty box (SRCH-UI-071): "auto" shows them while nothing is typed, ↓ asks for them
  const [menu, setMenu] = useState<"closed" | "auto" | "asked">("closed");
  const [recent, setRecent] = useState<string[]>([]);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => setQ(current), [current, loc.pathname]);
  useEffect(() => {
    const focus = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      if (!input.current || input.current.disabled || document.querySelector('[aria-modal="true"], dialog[open]')) return;
      e.preventDefault();
      input.current.focus();
      input.current.select();
    };
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, []);
  const pf = useQuery({
    queryKey: ["preflight", "search"],
    queryFn: () => api.preflight("search"),
    enabled: !videos,
    refetchInterval: (query) => (query.state.data?.blockers.some((b) => MODEL_GATES.has(b.code)) ? 1000 : 15_000),
  });
  // A missing photo model must not prevent local video metadata search.
  const gate = videos ? undefined : pf.data?.blockers.find((b) => MODEL_GATES.has(b.code));
  const reason = gate ? t(`search.unavailable.${gate.code}`, { pct: gate.params?.pct ?? 0 }) : null;
  // their own searches, or examples when there are none yet: the list under an empty box is never empty
  const examples = recent.length === 0 && !videos;
  const offered = examples ? EXAMPLES.map((k) => t(k)) : recent;
  // people whose name has the words being typed (FACE-UI-051): only names given here, and only while faces are on
  const faces = useQuery({ queryKey: ["face-settings"], queryFn: api.faceSettings ?? skipToken, staleTime: 30_000 });
  const finds = !videos && !readOnlyDemo() && faces.data?.enabled === true;
  const typed = q.trim();
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setAsked(typed), 150);
    return () => window.clearTimeout(id);
  }, [typed]);
  const named = useQuery({ queryKey: ["people-named", asked], queryFn: () => api.peopleNamed(asked), enabled: finds && Boolean(asked) && menu !== "closed", staleTime: 10_000 });
  const people = finds && typed && menu !== "closed"
    ? (named.data?.people ?? []).filter((p) => p.name?.toLowerCase().includes(typed.toLowerCase())).slice(0, 5)
    : [];
  const listed = people.length > 0 || !gate && offered.length > 0 && (menu === "asked" || (menu === "auto" && !q.trim()));
  const entries = () => [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
  const enter = useRef(false); // ↓ in the box: focus goes into the list once it is drawn
  useEffect(() => {
    if (!listed || !enter.current) return;
    enter.current = false;
    entries()[0]?.focus();
  }, [listed]);
  const run = (movie: boolean, value: string) => {
    if (value) setRecent(rememberSearch(value));
    setMenu("closed");
    if (movie) void nav({ to: "/videos", search: { ...(videos ? params : {}), q: value } });
    else void nav({ to: "/search", search: { q: value } });
  };
  return (
    <form role="search" className="studio-search" data-busy={searching || undefined}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMenu("closed");
      }}
      onKeyDown={(e) => {
        if (!listed || e.nativeEvent.isComposing) return;
        const all = entries();
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "Escape") {
          // the list only: the words stay, and the browser's own Esc does not empty the field (SRCH-UI-072)
          e.preventDefault();
          e.stopPropagation();
          setMenu("closed");
          input.current?.focus();
        } else if (e.key === "ArrowDown" && (at >= 0 || e.target === input.current)) {
          e.preventDefault();
          all[Math.min(at + 1, all.length - 1)]?.focus();
        } else if (e.key === "ArrowUp" && at >= 0) {
          e.preventDefault();
          (at === 0 ? input.current : all[at - 1])?.focus();
        }
      }}
      onSubmit={(e) => {
      e.preventDefault();
      if (!gate && (q.trim() || current || videos)) {
        run(videos, q.trim());
        // a finger: the on-screen keyboard and the widened box make way for the results (SRCH-UI-095)
        if (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) input.current?.blur();
      }
    }}>
      {local ? <div className="scope-toggle" role="group" aria-label={t("studio.scope")}>
        {([false, true] as const).map((movie) => (
          <button key={String(movie)} type="button" aria-label={t(movie ? "studio.video" : "studio.searchImages")}
            title={t(movie ? "studio.video" : "studio.searchImages")} aria-pressed={movie === videos}
            onClick={() => {
              if (movie !== videos) run(movie, q.trim());
              else input.current?.focus();
            }}>
            <StudioIcon name={movie ? "video" : "photo"} size={16} />
            <span>{t(movie ? "studio.movie" : "studio.image")}</span>
          </button>
        ))}
      </div> : null}
      <div className="search-field">
        <StudioIcon name="search" />
        <input ref={input} type="search" aria-keyshortcuts="Control+k Meta+k"
          aria-label={t(videos ? "studio.video" : "search.label")}
          placeholder={reason || t(videos ? "studio.videoPlaceholder" : "search.placeholder")}
          value={q} onChange={(e) => {
            setQ(e.target.value);
            if (menu === "asked") setMenu("auto");
          }}
          onFocus={() => {
            setRecent(recentSearches());
            if (menu === "closed") setMenu("auto");
          }}
          onClick={() => {
            if (menu === "closed") setMenu("auto");
          }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" || listed || e.nativeEvent.isComposing) return;
            const all = recentSearches();
            if ((!all.length && videos) || gate) return;
            e.preventDefault();
            e.stopPropagation(); // the list opens on this press; the form's handler moves within an open one
            setRecent(all);
            setMenu("asked");
            enter.current = true;
          }}
          // eslint-disable-next-line opa/no-bare-disabled -- visible reason and a link to models
          disabled={Boolean(gate)}
          aria-describedby={gate ? "search-why" : undefined} />
        {finds ? (
          <button type="button" className="search-person" aria-label={t("nav.findPerson")} title={t("nav.findPerson")} onClick={() => {
            setMenu("closed");
            void nav({ to: "/people/find" });
          }}><PageIcon path="/people" /></button>
        ) : null}
        {gate ? (
          <button type="button" id="search-why" onClick={() => void nav({ to: "/models" })}>
            <span className="sr-only">{reason}</span>{t("studio.openModel")}
          </button>
        ) : q || current ? (
          <button type="button" aria-label={t("studio.clear")} onClick={() => {
            setQ("");
            if (current) run(videos, "");
            input.current?.focus();
          }}><StudioIcon name="x" size={16} /></button>
        ) : (
          <kbd aria-hidden="true">{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
        )}
      </div>
      {people.length ? (
        <div ref={menuRef} className="search-recent" role="group" aria-label={t("nav.people")}>
          <p aria-hidden="true">{t("nav.people")}</p>
          <ul>
            {people.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => {
                  setMenu("closed");
                  void nav({ to: "/people/$personId", params: { personId: p.id } });
                }}><PageIcon path="/people" /><span>{t("nav.personRow", { name: p.name, n: p.asset_count })}</span></button>
              </li>
            ))}
          </ul>
        </div>
      ) : listed ? (
        <div ref={menuRef} className="search-recent" role="group" aria-label={t(examples ? "search.examples" : "search.recent")}>
          <p aria-hidden="true">{t(examples ? "search.examples" : "search.recent")} · {t(examples ? "search.examplesNote" : "search.recentNote")}</p>
          <ul>
            {offered.map((value) => (
              <li key={value}>
                <button type="button" onClick={() => {
                  setQ(value);
                  run(videos, value);
                  input.current?.focus();
                }}><StudioIcon name={examples ? "search" : "clock"} size={15} /><span>{value}</span></button>
              </li>
            ))}
          </ul>
          {examples ? null : <button type="button" className="search-recent-clear" onClick={() => {
            forgetSearches();
            setRecent([]);
            setMenu("closed");
            input.current?.focus();
          }}>{t("search.recentClear")}</button>}
        </div>
      ) : null}
    </form>
  );
}
