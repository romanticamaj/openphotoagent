// 「一類一類看」 (REV-097, REV-098, ADR-0087): photos suggested as one category side by side. A wrong one is tapped away and
// waits to be looked at by itself; the others are confirmed together.
//
// Nothing is confirmed that was not seen (REV-103): the button waits until every photo has been drawn on screen, and
// the next batch comes only when it is asked for. A second tap used to confirm 48 photos nobody had looked at.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { api, ApiError, mediaUrl, type Review } from "../../lib/api";
import { waitingOf } from "./pages";
import { Asked } from "../people/ConfirmNo";
import "../people/find-person.css"; // the small window's look

/** about four screens of them, on a phone too */
const shown = () => (window.matchMedia?.("(max-width: 640px)").matches ? 24 : 48);

type Done = { ids: string[]; category: string; /** tapped away with it */ off: string[] };
type Kept = { category: string | null; later: Record<string, string[]>; done: Done[] };
const NOTHING: Kept = { category: null, later: {}, done: [] };
const HISTORY = 40;

/** Where someone was in this job, for as long as the window is open: a reload or a look at the other mode keeps it. */
function useKept(jobId: string): [Kept, (f: (k: Kept) => Kept) => void] {
  const key = `opa.review.batch.${jobId}`;
  const [kept, set] = useState<Kept>(() => {
    try {
      return { ...NOTHING, ...(JSON.parse(window.sessionStorage.getItem(key) ?? "{}") as Partial<Kept>) };
    } catch {
      return NOTHING;
    }
  });
  useEffect(() => {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(kept));
    } catch {
      /* it begins from the front again after a reload */
    }
  }, [key, kept]);
  return [kept, set];
}

function Tile({ r, n, name, off, tab, onToggle, onSeen, onBroken, onLarge }: {
  r: Review; n: number; name: string; off: boolean; tab: boolean;
  onToggle: () => void; onSeen: () => void; onBroken: () => void; onLarge: () => void;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLSpanElement>(null);
  const [drawn, setDrawn] = useState(false);
  const [inView, setInView] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (inView || !box.current) return;
    // most of the photo, or a window full of it where the window is lower than a photo
    const enough = (x: IntersectionObserverEntry) =>
      x.isIntersecting && (x.intersectionRatio >= 0.6 || x.intersectionRect.height >= 0.5 * (x.rootBounds?.height ?? window.innerHeight));
    const o = new IntersectionObserver((e) => e.some(enough) && setInView(true), { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6] });
    o.observe(box.current);
    return () => o.disconnect();
  }, [inView]);
  const seen = drawn && inView;
  const told = useRef(onSeen);
  told.current = onSeen;
  useEffect(() => {
    if (seen) told.current();
  }, [seen]);
  return (
    <span ref={box} className="review-tile" data-seen={seen || undefined}>
      <button type="button" data-tile tabIndex={tab ? 0 : -1} aria-pressed={!off} aria-label={t("review.batch.photo", { n, name })} onClick={onToggle}>
        <img src={mediaUrl(r.asset_id, "t512", r.ch)} alt="" onLoad={() => setDrawn(true)} onError={onBroken} />
        {off ? <span aria-hidden="true"><StudioIcon name="x" /></span> : null}
      </button>
      <button type="button" className="review-look" tabIndex={tab ? 0 : -1} aria-label={t("review.batch.large", { n })} title={t("review.batch.large", { n })} onClick={onLarge}><StudioIcon name="search" size={16} /></button>
    </span>
  );
}

export function ReviewBatch({ jobId, names, onOne, onConfirmed }: {
  jobId: string;
  names: Map<string, string>;
  /** these, one at a time */
  onOne: (category: string, ids: string[]) => void;
  onConfirmed: () => void;
}) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const qc = useQueryClient();
  const [kept, keep] = useKept(jobId);
  const [off, setOff] = useState<Set<string>>(new Set()); // tapped away in this batch
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const [broken, setBroken] = useState<Set<string>>(new Set()); // cannot be shown, so not confirmed either
  const [between, setBetween] = useState(false); // a batch is done: the next one waits to be asked for
  const [large, setLarge] = useState<Review | null>(null);
  const [at, setAt] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const groups = useQuery({ queryKey: ["review-groups", jobId], queryFn: () => api.reviewGroups(jobId), refetchInterval: 3000 });
  // in the order they were first told: the buttons do not change places under the finger
  const order = useRef<string[]>([]);
  const all = (groups.data?.groups ?? []).filter((g) => g.category !== "other");
  for (const g of all) if (!order.current.includes(g.category)) order.current.push(g.category);
  all.sort((a, b) => order.current.indexOf(a.category) - order.current.indexOf(b.category));
  // it stays until someone chooses another, however the numbers change
  const category = kept.category ?? all[0]?.category ?? null;
  useEffect(() => {
    if (!kept.category && all[0]) keep((k) => ({ ...k, category: all[0].category }));
  }, [kept.category, all, keep]);
  const put = category ? (kept.later[category] ?? []) : [];
  // answered since, one at a time or in another window: they do not wait any more
  const still = useQuery({ queryKey: ["review-later", jobId, put], queryFn: () => api.waitingReviews(put), enabled: put.length > 0, refetchInterval: 3000 });
  const later = still.data && put.length ? put.filter((x) => still.data.waiting.includes(x)) : put;
  const [turn, setTurn] = useState(0); // every batch is asked for anew
  const batch = useQuery({
    queryKey: ["review-batch", jobId, category, turn],
    queryFn: () => waitingOf(jobId, category!, (r) => !put.includes(r.id), shown()),
    gcTime: 0,
    enabled: Boolean(category) && !between,
    staleTime: Infinity, // a batch does not change under the finger…
    refetchInterval: (q) => (q.state.data && !q.state.data.length ? 3000 : false), // …but an empty one is filled as photos arrive
  });
  const items = between ? [] : (batch.data ?? []);
  const good = items.filter((r) => !broken.has(r.id));
  const yes = good.filter((r) => !off.has(r.id));
  const unseen = good.filter((r) => !seen.has(r.id)).length;
  const called = (key: string) => names.get(key) ?? key;
  const count = all.find((g) => g.category === category)?.count ?? 0;
  const left = Math.max(0, count - later.length); // of this category, not looked at yet
  const other = all.find((g) => g.category !== category && g.count > (kept.later[g.category]?.length ?? 0));
  const loose = Math.max(0, (groups.data?.count ?? 0) - all.reduce((x, g) => x + g.count, 0));
  const last = kept.done.at(-1);

  const fresh = () => {
    setOff(new Set());
    setSeen(new Set());
    setBroken(new Set());
    setAt(0);
    setTurn((x) => x + 1);
  };
  const again = () => Promise.all(["review-groups", "review-later", "reviews", "job"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const busy = useRef(false); // two taps can come before anything is drawn
  type Batch = { category: string; ids: string[]; off: string[] };
  const passed = (b: Batch, ids: string[]) =>
    keep((k) => ({
      ...k,
      later: { ...k.later, [b.category]: [...new Set([...(k.later[b.category] ?? []), ...b.off])] },
      done: ids.length ? [...k.done, { ids, category: b.category, off: b.off }].slice(-HISTORY) : k.done,
    }));
  const confirm = useMutation({
    mutationFn: async (b: Batch) => (b.ids.length ? (await api.confirmReviews(b.category, b.ids)).confirmed : []),
    onSuccess: (ids, b) => {
      undo.reset();
      passed(b, ids);
      setBetween(true);
      fresh();
      onConfirmed();
      window.setTimeout(() => top.current?.focus(), 0);
      void again();
    },
    onSettled: () => void (busy.current = false),
  });
  const undo = useMutation({
    mutationFn: (d: Done) => api.reopenReviews(d.ids),
    onSuccess: (_, d) => {
      confirm.reset();
      // its photos wait again, those tapped away with it too: the next batch begins with them
      keep((k) => ({ category: d.category, later: { ...k.later, [d.category]: (k.later[d.category] ?? []).filter((x) => !d.off.includes(x)) }, done: k.done.filter((x) => x !== d) }));
      setBetween(false);
      fresh();
      window.setTimeout(() => top.current?.focus(), 0);
      void again();
    },
    // copied already: there is nothing left to press
    onError: (e, d) => void (e instanceof ApiError && e.status === 409 && keep((k) => ({ ...k, done: k.done.filter((x) => x !== d) }))),
    onSettled: () => void (busy.current = false),
  });
  const working = confirm.isPending || undo.isPending;
  const go = () => {
    if (busy.current || !category || !items.length || unseen) return;
    busy.current = true;
    confirm.mutate({ category, ids: yes.map((r) => r.id), off: items.filter((r) => off.has(r.id) || broken.has(r.id)).map((r) => r.id) });
  };
  const take = () => {
    if (busy.current || !last) return;
    busy.current = true;
    undo.mutate(last);
  };
  const choose = (c: string) => {
    if (busy.current) return;
    keep((k) => ({ ...k, category: c }));
    setBetween(false);
    fresh();
  };
  const toggle = (id: string) =>
    setOff((x) => {
      const next = new Set(x);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const move = (to: number) => {
    const i = Math.max(0, Math.min(items.length - 1, to));
    setAt(i);
    grid.current?.querySelectorAll<HTMLElement>("[data-tile]")[i]?.focus();
  };
  const keys = (e: React.KeyboardEvent) => {
    if (!(e.target as HTMLElement).matches("[data-tile]") || e.ctrlKey || e.metaKey || e.altKey) return;
    const tiles = [...(grid.current?.querySelectorAll<HTMLElement>("[data-tile]") ?? [])];
    const i = tiles.indexOf(e.target as HTMLElement);
    const row = Math.max(1, tiles.filter((x) => x.offsetTop === tiles[0].offsetTop).length);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + row, ArrowUp: i - row, Home: 0, End: tiles.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    move(to);
  };
  const failed = confirm.isError || undo.isError;
  const applied = undo.error instanceof ApiError && undo.error.status === 409;
  const name = category ? called(category) : "";
  const reason = working || batch.isFetching && !items.length
    ? { code: "BUSY", message: t("common.working") }
    : unseen ? { code: "NOT_SEEN", message: t("review.batch.unseen", { n: n(unseen) }) } : null;
  return (
    <div className="review-batch">
      {applied ? null : <p className="review-what">{t("review.batch.what")}</p>}
      <div role="group" aria-label={t("review.batch.categories")} className="review-kinds">
        {all.map((g) => (
          <button key={g.category} type="button" className="facet-chip tnum" aria-pressed={g.category === category} aria-disabled={working || undefined} onClick={() => choose(g.category)}>
            <span>{called(g.category)}</span> {n(g.count)}
          </button>
        ))}
      </div>
      <div ref={top} tabIndex={-1} role="status" className="review-said">
        {last ? (
          <p data-testid="batch-done" className="batch-done">
            <span className="tnum">{t("review.batch.done", { n: n(last.ids.length), name: called(last.category) })}</span>{" "}
            <button type="button" className="underline" aria-disabled={working || undefined} onClick={take}>{t(kept.done.length > 1 ? "review.batch.undoLast" : "review.batch.undo")}</button>
          </p>
        ) : null}
        {category && !items.length && !batch.isLoading && (between ? left === 0 : true) ? <p>{t("review.batch.end", { name })}</p> : null}
      </div>
      {failed ? <p role="alert" className="review-error">{t(applied ? "review.batch.applied" : "review.saveError")}</p> : batch.isError ? <p role="alert" className="review-error">{t("review.loadError")}</p> : null}
      {between && left ? (
        <Button size="lg" onClick={() => (setBetween(false), window.setTimeout(() => top.current?.focus(), 0))}>{t("review.batch.next", { n: n(left), name })}</Button>
      ) : null}
      {!items.length && !batch.isLoading && !(between && left) && other ? (
        <Button size="lg" onClick={() => choose(other.category)}>{t("review.batch.other", { n: n(other.count - (kept.later[other.category]?.length ?? 0)), name: called(other.category) })}</Button>
      ) : null}
      {items.length ? (
        <>
          <p className="text-sm text-[var(--text-muted)]">{t("review.batch.hint", { name })}</p>
          <div ref={grid} role="group" aria-label={t("review.batch.photos", { name })} aria-busy={working || undefined} className="review-tiles" key={`${category} ${turn}`} onKeyDown={keys}>
            {items.map((r, i) => (
              <Tile
                key={r.id} r={r} n={i + 1} name={name} off={off.has(r.id) || broken.has(r.id)} tab={i === at}
                onToggle={() => (setAt(i), broken.has(r.id) || toggle(r.id))}
                onSeen={() => setSeen((x) => new Set(x).add(r.id))}
                onBroken={() => setBroken((x) => new Set(x).add(r.id))}
                onLarge={() => (setAt(i), setLarge(r))}
              />
            ))}
          </div>
          {broken.size ? <p className="text-sm">{t("review.batch.broken", { n: n(broken.size) })}</p> : null}
          <div className="review-go">
            <Button size="lg" disabledReason={reason} onClick={go}>
              {!good.length ? t("review.batch.passBroken") : yes.length ? t(yes.length === 1 ? "review.batch.confirmOne" : "review.batch.confirm", { n: n(yes.length), name }) : t("review.batch.none", { name })}
            </Button>
            {unseen && !working ? (
              <Button size="lg" variant="ghost" onClick={() => grid.current?.querySelector(".review-tile:not([data-seen])")?.scrollIntoView({ block: "center" })}>{t("review.batch.show")}</Button>
            ) : null}
          </div>
        </>
      ) : null}
      {category && later.length ? (
        <p className="tnum text-sm text-[var(--text-muted)]">
          {t("review.batch.later", { n: n(later.length), name })} <button type="button" className="underline" onClick={() => onOne(category, later)}>{t("review.batch.lookLater")}</button>
        </p>
      ) : null}
      {loose ? <p className="tnum text-sm text-[var(--text-muted)]">{t("review.batch.loose", { n: n(loose) })}</p> : null}
      {large ? (
        <Asked label={t("review.batch.largeTitle")} onClose={() => setLarge(null)}>
          <img className="review-large" src={mediaUrl(large.asset_id, "p1024", large.ch)} alt="" />
          <div className="one-acts">
            <Button size="lg" variant="ghost" onClick={() => setLarge(null)}>{t("organize.close")}</Button>
            <Button size="lg" onClick={() => (toggle(large.id), setLarge(null))}>{t(off.has(large.id) ? "review.batch.putBack" : "review.batch.takeOut", { name })}</Button>
          </div>
        </Asked>
      ) : null}
    </div>
  );
}
