import { keepPreviousData, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { readOnlyDemo } from "../../lib/demo";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { FolderPicker } from "../../components/FolderPicker";
import { StudioIcon } from "../../components/StudioIcon";
import { VisualReferences } from "../../components/VisualReferences";
import { api, type Operation, type VideoClip } from "../../lib/api";
import { formatDuration } from "../../lib/format";
import { useActivity } from "../activity/ActivityHost";
import { fromApi } from "../activity/model";
import { OperationProgress } from "../activity/OperationProgress";
import { DecoderHelp } from "./DecoderHelp";
import { VideoPreview, VideoTile } from "./VideoPreview";
import { CHOSEN } from "./chosen";
import { VideoChoice, VideoPreparation, VideoResultsGrid } from "./VideoCopy";
import "./videos.css";

type Filters = { q?: string; source?: string; from?: string; to?: string; visual?: boolean; date_basis?: string; prepare?: string };
const active = (op: Operation) => ["running", "queued", "waiting", "cancelling", "pausing"].includes(op.status);
const stalled = (op: Operation) => ["paused", "interrupted"].includes(op.status);
import { nextDay, validDay } from "./videoDates";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";
const sourceName = (s: { root_alias: string; sub_path: string }) => [s.root_alias, s.sub_path].filter(Boolean).join("/");

function Issue({ message, retry, label }: { message: string; retry?: () => void; label?: string }) {
  const { t } = useTranslation();
  return <div className="film-issue" role="alert">
    <StudioIcon name="alert" /><p>{message}</p>
    {retry ? <Button variant="ghost" onClick={retry}>{label ?? t("film.retry")}</Button> : null}
    {!readOnlyDemo() && <Link to="/system/doctor">{t("film.check")}</Link>}
  </div>;
}

/** The selection of this tab, after a reload. Checked again by version when the copy is prepared. */
function remembered(): VideoClip[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(CHOSEN) ?? "[]") as VideoClip[];
    return Array.isArray(list) && list.length <= 20 && list.every((v) => typeof v?.id === "string" && typeof v.generation === "string" &&
      typeof v.name === "string" && Array.isArray(v.frames_ms) && typeof v.size_bytes === "number") ? list : [];
  } catch {
    return [];
  }
}

/** One index at work, or resting: how far it is, and the ways to stop it or go on (VID-UI-023). */
function IndexRun({ op, folder, some, refresh }: { op: Operation; folder: string; /** there are videos to show already */ some: boolean; refresh: () => Promise<unknown> }) {
  const { t, i18n } = useTranslation();
  const act = useMutation({
    mutationFn: (what: "pause" | "resume" | "cancel") => what === "pause" ? api.pauseOp(op.id) : what === "resume" ? api.resumeOp(op.id) : api.cancelOp(op.id),
    onSettled: refresh,
  });
  const resting = stalled(op);
  const { done, total } = op.progress ?? {};
  const busy = act.isPending ? { code: "BUSY", message: t("film.working") } : null;
  const n = (value: number) => value.toLocaleString(i18n.language);
  return <section className="film-progress" data-resting={resting}>
    <strong>{(folder ? folder + " · " : "") + t(resting ? "film.paused" : "film.busy")}</strong>
    {total ? <span className="tnum">{t("film.count", { done: n(done ?? 0), total: n(total) })}</span> : null}
    <OperationProgress op={fromApi(op)} variant="inline" sayElapsed={(elapsed) => t("dock.elapsed", { elapsed })} />
    {readOnlyDemo() || ["cancelling", "pausing"].includes(op.status) ? null : <span className="film-run-actions">
      <Button variant={resting ? "primary" : "ghost"} disabledReason={busy} onClick={() => act.mutate(resting ? "resume" : "pause")}>
        <StudioIcon name={resting ? "play" : "pause"} size={14} /> {t(resting ? "film.resume" : "film.pause")}
      </Button>
      <Button variant="ghost" onClick={() => act.mutate("cancel")}>{t("film.cancel")}</Button>
    </span>}
    <p role="status">{t(some ? "film.partial" : "film.partialNone")}</p>
  </section>;
}

/** After a cancelled index: said once, with what is missing, and the way to go on (VID-UI-024). */
function Cancelled({ op, folder, refresh }: { op: Operation; folder: string; refresh: () => Promise<unknown> }) {
  const { t, i18n } = useTranslation();
  const missing = (op as { result?: { missing?: number } | null }).result?.missing;
  const start = useMutation({ mutationFn: () => api.indexVideos(op.subject!.source_id!), onSettled: refresh });
  return <section className="film-progress" role="status">
    <p>{(folder ? folder + " · " : "") + (missing ? t("film.cancelled", { n: missing.toLocaleString(i18n.language) }) : t("film.cancelledPlain"))}</p>
    {readOnlyDemo() ? null : <Button variant="ghost" disabledReason={start.isPending ? { code: "BUSY", message: t("film.working") } : null}
      onClick={() => start.mutate()}>{t("film.goOn")}</Button>}
  </section>;
}

/** Video files the index did not take, by name and with the reason (VID-UI-025). */
function Skipped({ sources }: { sources: string[] }) {
  const { t, i18n } = useTranslation();
  const reports = useQueries({ queries: sources.map((id) => ({
    queryKey: ["videos-skipped", id], queryFn: () => api.videosSkipped(id), retry: false, staleTime: 30_000,
  })) }).flatMap((r) => r.data ? [r.data] : []);
  const total = reports.reduce((n, r) => n + r.total, 0);
  const items = reports.flatMap((r) => r.items);
  if (!total) return null;
  return <details className="film-skipped">
    <summary>{t("film.skipped", { n: total.toLocaleString(i18n.language) })}</summary>
    <ul>{items.map((f) => <li key={f.rel}><bdi>{f.rel}</bdi> <small>{t(`film.skipReason.${f.reason}`)}</small></li>)}</ul>
    {total > items.length ? <p>{t("film.skippedMore", { n: (total - items.length).toLocaleString(i18n.language) })}</p> : null}
  </details>;
}

function Estimate({ id, fresh, onStarted }: { id: string; fresh: boolean; onStarted: () => Promise<void> }) {
  const { t, i18n } = useTranslation();
  const estimate = useQuery({
    queryKey: ["video-estimate", id], queryFn: () => api.videoEstimate(id), retry: false, staleTime: 30_000,
  });
  const start = useMutation({ mutationFn: () => api.indexVideos(id), onSuccess: onStarted });
  const d = estimate.data;
  const empty = d?.expected_files === 0;
  if (estimate.isError) return <Issue message={t("film.failedEstimate")} retry={() => void estimate.refetch()} />;
  if (!d) return <p role="status">{t("film.calculating")}</p>;
  return (
    <div className="film-estimate">
      <div>
        <strong>{empty ? t("visualReference.emptyEstimate") : d.expected_files !== null && d.estimated_seconds !== null ?
          t(d.known_files ? "film.estimateKnown" : "film.estimate", { known: (d.known_files ?? 0).toLocaleString(i18n.language), n: d.expected_files.toLocaleString(i18n.language), time: formatDuration(1000 * d.estimated_seconds, i18n.language) }) :
          t("film.unknown")}</strong>
        {empty && <p>{t("visualReference.emptyHint")}</p>}
        <p>{t(d.decoder_issue === "decoder_unsupported" ? "frameIssue.decoder_unsupported" : !d.ffmpeg ? "film.noFF" : d.embedding ? "film.yesAI" : "film.noAI")}{" "}
          {!d.ffmpeg ? <Link to="/system/doctor">{t("film.check")}</Link> : !d.embedding ? <Link to="/models" className="touch-link">{t("film.models")}</Link> : null}
        </p>
      </div>
      <div className="film-estimate-actions">
        {(empty || !d.ffmpeg) && <Button variant={empty ? "primary" : "ghost"}
          disabledReason={estimate.isFetching || start.isPending ? { code: "BUSY", message: t("film.calculating") } : null}
          onClick={() => void estimate.refetch()}>
          <StudioIcon name="refresh" size={15} /> {t("visualReference.recheck")}
        </Button>}
        <Button variant={empty ? "ghost" : "primary"} disabledReason={start.isPending || estimate.isFetching ? { code: "BUSY", message: t("film.working") } : null} onClick={() => start.mutate()}>
          {t(empty ? "visualReference.manualScan" : fresh ? "film.build" : "film.again")}
        </Button>
      </div>
      {!d.ffmpeg && <DecoderHelp />}
      {start.isError ? <Issue message={t("film.failedIndex")} /> : null}
    </div>
  );
}

export function VideosPage(filters: Filters = {}) {
  const { t } = useTranslation();
  const caps = useQuery({ queryKey: ["capabilities"], queryFn: () => api.capabilities(), enabled: false });
  if (caps.data?.single_user === false) return (
    <PageShell width="wide" as="div" className="films"><PageHeader><PageTitle>{t("film.title")}</PageTitle><PageLede>{t("frameIssue.local")}</PageLede></PageHeader><Link to="/">{t("nav.photos")}</Link></PageShell>
  );
  return <LocalVideos {...filters} />;
}

function LocalVideos(filters: Filters) {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const client = useQueryClient();
  const { q = "", source, from, to, visual = true } = filters;
  const basis = filters.date_basis === "created" || filters.date_basis === "best" ? filters.date_basis : "modified";
  const invalidBasis = filters.date_basis !== undefined && filters.date_basis !== basis;
  const [manage, setManage] = useState(false);
  const [adding, setAdding] = useState(false);
  const [folded, setFolded] = useState(true); // the filters, on a narrow screen
  const [chosen, setChosen] = useState<VideoClip[]>(remembered);
  useEffect(() => {
    try {
      if (chosen.length) sessionStorage.setItem(CHOSEN, JSON.stringify(chosen));
      else sessionStorage.removeItem(CHOSEN);
    } catch { /* private mode: it lasts until the reload */ }
  }, [chosen]);
  // a video that was being prepared is ready, or not: its tile asks again
  const plays = (useActivity().data ?? []).filter((o) => o.type === "video.play").map((o) => o.id).sort().join();
  const before = useRef(plays);
  useEffect(() => {
    if (before.current.split(",").some((id) => id && !plays.includes(id))) void client.invalidateQueries({ queryKey: ["videos"] });
    before.current = plays;
  }, [plays, client]);
  const [selected, select] = useState<{ clip: VideoClip; trigger: HTMLButtonElement } | null>(null);
  const change = (patch: Filters) => void nav({ to: "/videos", search: { ...filters, ...patch } });
  const clear = () => void nav({ to: "/videos", search: {} });
  const sources = useQuery({ queryKey: ["sources"], queryFn: api.sources });
  const all = sources.data ?? [];
  const missing = source && sources.isSuccess && !all.some((s) => s.id === source);
  const id = source || (all.length === 1 ? all[0].id : "");
  const add = useMutation({
    mutationFn: ({ alias, path }: { alias: string; path: string }) => api.createSource(alias, path),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: ["sources"] });
      setAdding(false);
      setManage(true);
      change({ source: result.id });
    },
  });
  const ops = useQuery({
    queryKey: ["operations", "video.index"], queryFn: () => api.operations("status=all&type=video.index"),
    refetchInterval: (row) => row.state.data?.some(active) ? 1500 : 15_000,
  });
  const scoped = (ops.data ?? []).filter((o) => o.type === "video.index" && (!id || o.subject?.source_id === id));
  const running = scoped.filter(active);
  const last = scoped[0];
  // Operations are newest-first across the entire library. A later scan of another
  // directory cannot clear this directory's warning or hide its completion.
  const byFolder = new Map<string, Operation>();
  for (const op of scoped) {
    const key = op.subject?.source_id ?? "";
    if (!byFolder.has(key)) byFolder.set(key, op);
  }
  const newest = [...byFolder.values()];
  const problems = newest.filter((op) => op.status === "failed");
  const atWork = [...running, ...newest.filter(stalled)];
  const dropped = newest.filter((op) => op.status === "cancelled");
  const finished = newest.filter((op) => op.status === "succeeded").map((op) => op.subject!.source_id!).filter(Boolean);
  const locked = atWork.length > 0;
  const folderOf = (op: Operation) => {
    const folder = all.find((s) => s.id === op.subject?.source_id);
    return folder ? sourceName(folder) : "";
  };
  const refreshOps = () => Promise.all([ops.refetch(), client.invalidateQueries({ queryKey: ["videos"] })]);
  const error = invalidBasis ? "film.badBasis" : !validDay(from) || !validDay(to) || (to && from && to < from) ? "film.badDate" :
    Array.from(q).length > 200 ? "film.badQ" : missing ? "film.unavailable" : undefined;
  const query = (offset: number, suggest?: boolean) => api.videos({
    q, source_id: source, from, to: to ? nextDay(to) : undefined, date_basis: basis, visual, limit: 24, offset, suggest,
  });
  const movies = useInfiniteQuery({
    queryKey: ["videos", { q, source, from, to, visual, date_basis: filters.date_basis }],
    queryFn: ({ pageParam }) => query(pageParam),
    initialPageParam: 0,
    getNextPageParam: (page, pages) => {
      const offset = pages.reduce((n, p) => n + p.items.length, 0);
      return page.items.length && offset < page.total ? offset : undefined;
    },
    enabled: !error, retry: false,
    // the last answer stays in sight until the next one is there: no skeleton, no empty card in between (VID-UI-027)
    placeholderData: keepPreviousData,
    refetchInterval: running.length && !q ? 4500 : false,
  });
  const previous = useRef<string | undefined>(undefined);
  const stamp = JSON.stringify(scoped.map((op) => op.id + ":" + op.status).sort());
  useEffect(() => {
    if (!ops.isSuccess) return;
    if (previous.current !== undefined && stamp !== previous.current) {
      void client.invalidateQueries({ queryKey: ["videos"] });
      void client.invalidateQueries({ queryKey: ["video-estimate"] });
      void client.invalidateQueries({ queryKey: ["videos-skipped"] });
    }
    previous.current = stamp;
  }, [client, stamp, ops.isSuccess]);
  const info = movies.data?.pages[0];
  const list = Array.from(new Map(movies.data?.pages.flatMap((p) => p.items.map((i) => [i.id, i] as const))).values());
  const embedded = info?.current_embedded ?? info?.embedded ?? 0;
  const fresh = info?.indexed === 0;
  const panel = !readOnlyDemo() && (manage || fresh || all.length === 0);
  const number = (n: number) => n.toLocaleString(i18n.language);
  const reset = <Button variant="ghost" onClick={clear}>{t("film.reset")}</Button>;
  // nothing indexed yet: no dates or frames to filter by (EMPTY-005), and which folder to index is asked in the
  // setup card, not in a filter bar (EMPTY-007); a filter that is already set stays in sight, to change or remove
  const narrowed = Boolean(q || from || to || !visual || filters.date_basis);
  const showFilters = narrowed || Boolean(info && !fresh);
  const set = [source, from || to, !visual, filters.date_basis].filter(Boolean).length;
  const firstIndex = fresh && !locked && last?.status !== "succeeded";
  const addFolder = all.length ? <Button variant="ghost" aria-expanded={adding} onClick={() => setAdding(!adding)}>
    <StudioIcon name="import" size={16} /> {t("film.add")}
  </Button> : null;
  return (
    <PageShell width="wide" as="div" className="films">
      {filters.prepare && !readOnlyDemo() && <VideoPreparation key={filters.prepare} id={filters.prepare} dismiss={() => change({ prepare: undefined })} />}
      <div className="film-head">
        <PageHeader>
          <PageTitle>{t("film.title")}</PageTitle>
          <PageLede>{info?.indexed ? t("film.summary", { n: number(info.indexed), p: number(info.previewed), e: number(embedded) }) : t("film.intro")}</PageLede>
        </PageHeader>
        {!readOnlyDemo() && all.length && !fresh ? <Button variant="ghost" aria-expanded={manage} onClick={() => setManage(!manage)}>
          <StudioIcon name="refresh" size={16} /> {t("film.manage")}
        </Button> : null}
        {/* on a phone, beside 「管理索引」: a row each pushed the first video down (VID-UI-036) */}
        {all.length && showFilters ? <button type="button" className="film-fold btn btn-lg" aria-expanded={!folded} aria-controls="film-filters" onClick={() => setFolded(!folded)}>
          <StudioIcon name="settings" size={16} /> {set ? t("film.filtersOn", { n: set }) : t("film.filters")}
        </button> : null}
      </div>
      {all.length && showFilters ? <div className="film-filters" id="film-filters" data-open={!folded}>
        <label>
          <StudioIcon name="folder" size={16} /><span className="sr-only">{t("film.source")}</span>
          <select value={source ?? ""} onChange={(e) => change({ source: e.target.value || undefined })}>
            <option value="">{all.length === 1 ? sourceName(all[0]) : t("film.all")}</option>
            {all.length > 1 || source ? all.map((s) => <option key={s.id} value={s.id}>{sourceName(s)}</option>) : null}
          </select>
        </label>
        {showFilters ? <>
        <label>
          <StudioIcon name="calendar" size={16} /><span className="sr-only">{t("film.dateBasis")}</span>
          <select value={basis} aria-describedby={basis === "modified" ? undefined : "film-basis-note"}
            onChange={(e) => change({ date_basis: e.target.value === "modified" ? undefined : e.target.value })}>
            <option value="modified">{t("film.modified")}</option>
            <option value="created">{t("film.createdOnly")}</option>
            <option value="best">{t("film.createdFirst")}</option>
          </select>
        </label>
        <div className="film-period">
          <label className="film-date">
            <span aria-hidden="true">{t("film.start")}</span>
            <input type="date" aria-label={t(basis === "modified" ? "film.from" : basis === "created" ? "film.createdFrom" : "film.rangeFrom")}
              max={to || "9999-12-30"} value={from ?? ""} onChange={(e) => change({ from: e.target.value || undefined })} />
          </label>
          <label className="film-date">
            <span aria-hidden="true">{t("film.to")}</span>
            <input type="date" aria-label={t(basis === "modified" ? "film.until" : basis === "created" ? "film.createdUntil" : "film.rangeUntil")}
              min={from} max="9999-12-30" value={to ?? ""} onChange={(e) => change({ to: e.target.value || undefined })} />
          </label>
        </div>
        <label className="film-visual">
          <input type="checkbox" checked={visual} onChange={() => change({ visual: !visual })} />
          {t("film.visual")}
        </label>
        {basis !== "modified" ? <p id="film-basis-note">{t(basis === "created" ? "film.createdHint" : "film.fallbackHint")}</p> : null}
        </> : null}
      </div> : null}
      {error ? <div role="alert" className="film-issue">{t(error)} {reset}</div> : null}
      {sources.isError ? <Issue message={t("film.failedSource")} retry={() => void sources.refetch()} /> : null}
      {ops.isError ? <Issue message={t("film.failedOps")} retry={() => void ops.refetch()} /> : null}
      {problems.map((op) => <Issue key={op.id} message={(folderOf(op) ? folderOf(op) + " · " : "") + t("film.failedIndex")}
        retry={readOnlyDemo() ? undefined : () => void api.indexVideos(op.subject!.source_id!).finally(refreshOps)} />)}
      {atWork.map((op) => <IndexRun key={op.id} op={op} folder={folderOf(op)} some={Boolean(info?.indexed)} refresh={refreshOps} />)}
      {dropped.map((op) => <Cancelled key={op.id} op={op} folder={folderOf(op)} refresh={refreshOps} />)}
      {panel && sources.isSuccess && !missing ? <section className="film-setup">
        {firstIndex ? <EmptyState icon="video" title={t("film.ready")} body={t("film.note")}>{addFolder}</EmptyState> :
        <div className="film-setup-row">
          <div>
            <h2>{t("film.manage")}</h2>
            <p>{t("film.note")}</p>
          </div>
          {addFolder}
        </div>}
        {all.length === 0 || adding ?
          <FolderPicker title={t("film.choose")} action={t("film.use")} onPick={(alias, path) => { if (!add.isPending) add.mutate({ alias, path }); }} /> :
          <>
          {!showFilters && all.length > 1 ? <label className="film-index-folder">
            <span>{t("film.indexFolder")}</span>
            <select value={source ?? ""} onChange={(e) => change({ source: e.target.value || undefined })}>
              <option value="">{t("film.choose")}</option>
              {all.map((s) => <option key={s.id} value={s.id}>{sourceName(s)}</option>)}
            </select>
          </label> : null}
          {!id ? <p>{t("film.select")}</p> :
          !locked && ops.isSuccess ? <>
            {fresh && last?.status === "succeeded" ? <p>{t("film.last")}</p> : null}
            <Estimate key={id} id={id} fresh={fresh} onStarted={async () => {
              setManage(false);
              await Promise.all([ops.refetch(), client.invalidateQueries({ queryKey: ["videos"] })]);
            }} />
          </> : null}
          </>}
        {add.isError ? <Issue message={t("film.failedAdd")} /> : null}
        {add.isPending ? <p role="status">{t("film.working")}</p> : null}
      </section> : null}
      {!error && movies.isPending ? <div className="search-progress" aria-busy="true">
        <p role="status">{t("film.querying")}</p>
        <div className="film-grid" aria-hidden="true">{Array.from({ length: 6 }, (_, i) => <div className="film-skeleton" key={i} />)}</div>
      </div> : null}
      {movies.isError ? <Issue message={t("studio.failure")} label={t("studio.retry")}
        retry={() => void (movies.isFetchNextPageError ? movies.fetchNextPage() : movies.refetch())} /> : null}
      {info && !fresh && !error ? <>
        {visual && info.embedded > embedded ? <p className="film-help">{t("visualReference.changed")}</p> : null}
        {visual && q && (info.visual_status === "unavailable" || embedded < info.indexed) ?
          <p className="film-help">{t(!embedded ? "film.noVisual" : info.visual_status === "unavailable" ? "visualReference.limited" : "film.partialVisual")}{" "}
            {!embedded && !readOnlyDemo() ? <Link to="/models" className="touch-link">{t("film.models")}</Link> : null}
          </p> : null}
        {q.trim() && visual && embedded > 0 && !movies.isError ? (
          <VisualReferences<VideoClip> video more={list.some((item) => item.match === "visual")} key={JSON.stringify([source, q, from, to, basis, stamp])}
            itemId={(item) => item.id} exclude={new Set(list.map((item) => item.id))}
            request={async () => {
              const page = await query(0, true);
              return { status: page.suggestion_status ?? "unavailable",
                items: (page.suggested ?? []).filter((item) => item.match === "suggested" && item.matched_at_ms != null) };
            }}>
            {(rows) => <div className="film-grid">{rows.map((clip) =>
              <VideoTile key={clip.id} clip={clip} open={(trigger) => select({ clip, trigger })} />
            )}</div>}
          </VisualReferences>
        ) : null}
        <VideoChoice clips={list} chosen={chosen} setChosen={setChosen} />
        <div className="film-results" aria-busy={movies.isPlaceholderData}>
        {list.length ? <>
          <div className="film-count"><h2 aria-live="polite">{t("film.results", { n: number(info.total) })}</h2>
            {q || source || from || to || !visual || basis !== "modified" ? reset : <span>{t("film.updateHint")}</span>}
          </div>
          <VideoResultsGrid clips={list} total={info.total} chosen={chosen} setChosen={setChosen}
            open={(clip, trigger) => select({ clip, trigger })} />
          {movies.hasNextPage && !movies.isFetchNextPageError ? <div className="film-more">
            <Button variant="ghost" disabledReason={movies.isFetchingNextPage ? { code: "BUSY", message: t("film.working") } : null}
              onClick={() => void movies.fetchNextPage()}>{t("film.more")}</Button>
          </div> : null}
        </> : !locked && !movies.isError ? <EmptyState icon="search" title={t("film.noResults")} body={t("film.noMatch")}
          action={basis === "created" ? { label: t("film.includeModified"), onClick: () => change({ date_basis: "best" }) } : { label: t("film.reset"), onClick: clear }}
          secondary={basis === "created" ? { label: t("film.reset"), onClick: clear } : undefined} /> : null}
        </div>
        <Skipped sources={finished} />
      </> : null}
      {selected ? <VideoPreview {...selected} onDismiss={() => select(null)} onManage={() => setManage(true)} /> : null}
    </PageShell>
  );
}
