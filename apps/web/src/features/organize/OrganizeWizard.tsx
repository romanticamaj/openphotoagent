// Organize (04 §3.2 + §8.2 single-user simplification): folder → how (by date / by content / custom categories) and
// where → for content methods a live 10-photo preview with threshold sliders, the library-wide forecast and custom
// category cards that accept dragged example photos → create the plan → the plan page (approve, apply, undo).
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, type DisabledReason } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { CompatBadge } from "../../components/CompatBadge";
import { useServerEvents } from "../../lib/events";
import { FolderPicker } from "../../components/FolderPicker";
import { LibraryFolders } from "../../components/LibraryFolders";
import { EmptyState } from "../../components/EmptyState";
import { ProblemCard, type Problem } from "../../components/ProblemCard";
import { SkipRest } from "../review/SkipRest";
import { WaitingPlans } from "./WaitingPlans";
import { ApiError, api, mediaUrl, type Category, type Job, type PreviewItem, type Thresholds } from "../../lib/api";
import { formatBytes, formatDuration } from "../../lib/format";
import { fromApi } from "../activity/model";
import { OperationProgress } from "../activity/OperationProgress";
import { PreviewProgress } from "./PreviewProgress";
import { modelName, shortModelName } from "./modelName";
import { Destination, SampleTree } from "./Destination";
import { folderProblem, useDestination } from "./destinationRules";
import { exampleDraftKey } from "./exampleDraft";
import { OutcomeSketch } from "./OutcomeSketch";
import "./organize.css";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";

type Method = "by-date" | "by-content-12" | "custom";

export async function waitForJob(jobId: string, until: (j: Job) => boolean, onTick?: (j: Job) => void): Promise<Job> {
  for (;;) {
    const j = await api.job(jobId);
    onTick?.(j);
    if (until(j)) return j;
    if (j.status === "failed") throw new Error("job failed");
    await new Promise((r) => setTimeout(r, 250));
  }
}

export function OrganizeWizard() {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [draft, setDraft] = useState(() => qc.getQueryData<Category>(exampleDraftKey));
  useEffect(() => {
    if (draft) qc.removeQueries({ queryKey: exampleDraftKey, exact: true });
  }, [draft, qc]);
  const [folder, setFolder] = useState<{ root: string; path: string; source: string; photos?: number } | null>(null);
  const [method, setMethod] = useState<Method | null>(draft ? "custom" : null);
  const [allowMove, setAllowMove] = useState(false);
  const [cats, setCats] = useState<Category[]>(draft ? [draft] : []);
  const originalCount = (draft?.examples?.length ?? 0).toLocaleString(i18n.language);
  function clearExamples() {
    setDraft(undefined);
    setMethod(null);
    setCats([]);
  }
  // null until a slider is moved: the server then uses the library's own (ORG-UI-102, ADR-0092)
  const [thresholds, setThresholds] = useState<Thresholds | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  // a sample preview has come back for this method and these categories: creating the plan is the next step
  const [previewed, setPreviewed] = useState(false);
  const stepTitle = useRef<HTMLHeadingElement>(null);
  const [examplesChanged, setExamplesChanged] = useState(false);
  const [running, setRunning] = useState<Job | null>(null);
  const [preflight, setPreflight] = useState<{ key: string; reason: DisabledReason | null } | null>(null);
  const [autoStart, setAutoStart] = useState(false);
  const [announce, setAnnounce] = useState("");
  const live = (
    <p data-testid="readiness-live" aria-live="polite" className="text-sm">
      {announce}
    </p>
  );
  const roots = useQuery({ queryKey: ["roots"], queryFn: api.roots });
  // the same query as the folder list below it: known empty only once it has answered (EMPTY-013)
  const sources = useQuery({ queryKey: ["sources"], queryFn: api.sources ?? skipToken, refetchInterval: 5000 });
  const emptyLibrary = sources.isSuccess && sources.data.length === 0;
  const { writable, alias, setChosen } = useDestination(roots.data);
  const readOnlySource = roots.data?.some((r) => r.alias === folder?.root && r.mode === "ro");
  const [subfolder, setSubfolder] = useState("");
  const problem = folderProblem(subfolder, folder?.root === alias ? folder.path : undefined);
  const target = alias && !problem ? { root_alias: alias, sub_path: subfolder } : null;
  const preflightKey = JSON.stringify([folder?.source, method, target]);
  const gate = preflight?.key === preflightKey ? preflight.reason : { code: "CHECKING", message: t("common.loading") };
  const intro = t(allowMove && !readOnlySource ? "organize.introMove" : "organize.intro"); // never 「不會動」 over a move (ORG-UI-123)
  const destination = target ? [alias, subfolder].filter(Boolean).join("/") : "—";
  const source = folder ? [folder.root, folder.path].filter(Boolean).join("/") : t("organize.pickSource");
  const preset = useQuery({
    queryKey: ["preset", "by-content-12", i18n.language],
    queryFn: () => api.preset("by-content-12", i18n.language),
  });
  const names = useMemo(() => {
    const m = new Map((preset.data?.categories ?? []).map((c) => [c.key, c.name]));
    for (const c of cats) m.set(c.key, c.name);
    return m;
  }, [preset.data, cats]);

  const pick = useMutation({
    mutationFn: async ({ root, path }: { root: string; path: string }) => {
      const s = await api.createSource(root, path);
      setFolder({ root, path, source: s.id });
    },
  });
  const previewRequest = useRef(0);
  const invalidatePreview = () => {
    previewRequest.current++;
    setPreviewId(null);
    setPreviewed(false);
    setAutoStart(false);
  };
  const startPreview = useMutation({
    mutationFn: async () => {
      const request = ++previewRequest.current;
      const p = await api.createPreview(folder!.source, method!, method === "custom" ? cats : undefined);
      if (request === previewRequest.current) setPreviewId(p.id);
    },
  });
  const preview = useQuery({
    queryKey: ["preview", previewId],
    queryFn: () => api.preview(previewId!),
    enabled: Boolean(previewId),
    refetchInterval: (q) => (q.state.data?.status === "ready" && q.state.data.estimate ? false : 500),
  });

  const sampled = Boolean(previewId) && preview.data?.status === "ready";
  useEffect(() => {
    if (sampled) setPreviewed(true);
  }, [sampled]);
  // the button that chose the folder is gone: the keyboard goes to the next step's title, not <body> (ORG-UI-078)
  const picked = folder?.source;
  useEffect(() => {
    if (picked) stepTitle.current?.focus();
  }, [picked]);

  const create = useMutation({
    mutationFn: async () => {
      if (!target || !method || !folder) return;
      const extra: Record<string, unknown> = {};
      if (allowMove) Object.assign(extra, { action: "move", advanced: { allow_move: true } });
      if (method === "custom") extra.categories = cats;
      if (method !== "by-date" && thresholds) extra.thresholds = thresholds;
      const j = await api.createJob(folder.source, method, target, extra);
      const ready = await waitForJob(j.id, (x) => x.status === "awaiting_approval", setRunning);
      if ((ready.reviews_pending ?? 0) > 0) {
        setRunning(ready);
        return;
      }
      void nav({ to: "/plans/$planId", params: { planId: ready.plan_id! } });
    },
  });

  // what 整理 is, on every screen (ADR-0044): three steps, and where the copies go with the originals untouched
  // …the same three on every screen and for every way of organizing (ORG-UI-095): 依日期 lost its third step the
  // moment it was chosen, a step the first screen had just shown. Its 預覽 builds the plan, and that is its third step
  const stepKeys = ["organize.step1", "organize.step2", "organize.step3"] as const;
  const frame = (step: 1 | 2 | 3) => {
    return (
    <div className="org-head">
      <ol aria-label={t("organize.steps")} className="organize-steps">
        {stepKeys.map((k, i) => (
          <li key={k} aria-current={i + 1 === step ? "step" : undefined}>
            <span className="organize-step-n tnum">{i + 1}</span>
            {t(k)}
          </li>
        ))}
      </ol>
      <p data-testid="organize-strip" className="organize-strip">
        <span>{t("organize.stripFrom")} <strong><bdi>{source}</bdi></strong></span>
        <span>{t("organize.stripTo")} <strong data-testid="output-target"><bdi>{destination}</bdi></strong></span>
        <span className="org-mode" data-move={allowMove}>{t(allowMove ? (readOnlySource ? "organize.readOnlyMove" : "organize.stripMove") : "organize.stripCopy")}</span>
      </p>
    </div>
    );
  };

  useEffect(() => {
    if (!examplesChanged || method !== "custom" || !target || gate || startPreview.isPending || create.isPending) return;
    const pending = setTimeout(() => {
      setExamplesChanged(false);
      startPreview.mutate();
    }, 400);
    return () => clearTimeout(pending);
  }, [examplesChanged, cats, method, alias, problem, gate, startPreview.isPending, create.isPending]);

  if (!folder) {
    // 整理 starts from what is already in the library (IMP-033): photo sources as tiles; a folder outside the library
    // stays one click away, folded, so the page no longer looks like 匯入 (ADR-0044)
    return (
      <PageShell width="narrow" as="div" className="org-workspace org-start">
        <PageHeader>
          <PageTitle>{t("organize.title")}</PageTitle>
          <PageLede>{intro}</PageLede>
        </PageHeader>
        {frame(1)}
        <WaitingPlans />
        {draft && (
          <div className="org-example-scope">
            <div>
              {draft.name && <strong><bdi>{draft.name}</bdi></strong>}
              <p>{t("organize.exampleSource", { n: originalCount })}</p>
            </div>
            <Button variant="ghost" onClick={clearExamples}>{t("organize.clearExamples")}</Button>
          </div>
        )}
        <div className="org-sources">
          <section className="space-y-4">
            {emptyLibrary ? (
              // nothing to pick from yet: the step before this one (EMPTY-013)
              <EmptyState icon="folder" title={t("organize.emptyLibraryTitle")} body={t("organize.emptyLibraryBody")}
                action={{ label: t("organize.emptyLibraryAction"), onClick: () => void nav({ to: "/import" }) }} />
            ) : (
              <h2><StudioIcon name="folder" />{t("organize.fromLibrary")}</h2>
            )}
            <LibraryFolders action={() => t("organize.organizeThis")} onAct={(s) => setFolder({ root: s.root_alias, path: s.sub_path, source: s.id, photos: s.tree_photos ?? s.photos })} />
            <details className="organize-outside">
              <summary id="org-outside">{t("organize.outside")}</summary>
              <FolderPicker labelledBy="org-outside" onPick={(root, path) => pick.mutate({ root, path })} />
            </details>
          </section>
          <nav aria-labelledby="org-pick-h" className="org-pick">
            <h2 id="org-pick-h">{t("organize.selectIndividually")}</h2>
            <p>{t("organize.fromPhotosHint")}</p>
            <Link to="/search" search={{ q: "" }}>
              <StudioIcon name="search" /><span>{t("organize.fromPhotos")}</span><StudioIcon name="next" size={16} />
            </Link>
            <Link to="/explore" search={{ category: undefined, tag: undefined }}>
              <StudioIcon name="grid" /><span>{t("organize.fromCategories")}</span><StudioIcon name="next" size={16} />
            </Link>
            <Link to="/albums">
              <StudioIcon name="albums" /><span>{t("organize.fromAlbums")}</span><StudioIcon name="next" size={16} />
            </Link>
          </nav>
        </div>
        <p className="org-assurance"><StudioIcon name="review" />{t("organize.confirmFirst")}</p>
      </PageShell>
    );
  }

  // a running job: progress, waiting reason, pending reviews
  if (running && (create.isPending || (running.reviews_pending ?? 0) > 0)) {
    return (
      <>
        {live}
        <PageShell width="narrow" as="div" className="org-workspace">
          {/* the same title row as the step before: the steps below it do not jump up while the plan is built (ORG-UI-087) */}
          <PageHeader>
            <div className="org-toolbar"><PageTitle>{t("organize.title")}</PageTitle></div>
            <PageLede>{intro}</PageLede>
          </PageHeader>
          {frame(3)}<JobProgress job={running} onSkipped={(planId) => void nav({ to: "/plans/$planId", params: { planId } })} />
        </PageShell>
      </>
    );
  }

  const categoryNames = cats.map((c) => c.name.normalize("NFKC").trim().toLowerCase());
  const categoryProblem = method !== "custom" ? null
    : !cats.length || categoryNames.includes("") ? "needCategory"
    : new Set([...categoryNames, "other", "其他"]).size !== categoryNames.length + 2 ? "duplicateCategory"
    : cats.some((c) => folderProblem(c.name)) ? "badFolder"
    : null;
  function editCategories(next: Category[]) {
    invalidatePreview();
    setExamplesChanged(false);
    setCats(next);
  }
  function updateExamples(key: string, id: string, remove = false) {
    const cat = cats.find((c) => c.key === key);
    if (!cat) return;
    const existing = cat.examples ?? [];
    if (!remove && (!preview.data?.items.some((item) => item.asset_id === id) || existing.includes(id))) return;
    const examples = remove ? existing.filter((v) => v !== id) : [...existing, id];
    previewRequest.current++;
    setCats(cats.map((c) => c === cat ? { ...c, examples } : c));
    setExamplesChanged(Boolean(previewId));
  }
  const methodReason = !method
    ? { code: "METHOD_REQUIRED", message: t("organize.pickMethodFirst") }
    : !target
      ? { code: "FS_NOT_WRITABLE", message: t("organize." + (problem ?? (writable.length ? "chooseTarget" : "noWritableTarget"))) }
      : categoryProblem ? { code: "CATEGORY_INVALID", message: t("organize." + categoryProblem) }
      : null;
  const previewBusy = Boolean(previewId && (preview.isPending || preview.data?.status === "running"));
  const busy = startPreview.isPending || create.isPending || (examplesChanged && target && !gate) || previewBusy ? { code: "BUSY", message: t("common.working") } : null;
  const contentGate = method && method !== "by-date" ? gate : null;
  const byDate = method === "by-date";
  const actionReason = byDate ? methodReason ?? busy : methodReason ?? contentGate ?? busy;
  // what the click does, before it is made (ORG-UI-079): 依日期 has no samples to show, so its 「預覽」 is the draft
  // plan itself; after a sample preview the plan is the next step, and still only a draft
  const hintKey = byDate ? "organize.previewDateHint" : previewed ? "organize.createPlanHint" : null;
  const hintId = hintKey ? "org-action-hint" : undefined;
  const previewButton = (
    <ActionButton key="preview" id="org-preview" primary={byDate || !previewed} reason={actionReason} noteId="why-org-preview" ownsNote
      hint={byDate ? hintId : undefined} onClick={() => (byDate ? create.mutate() : startPreview.mutate())}>
      {t(previewed && !byDate ? "organize.previewAgain" : "organize.preview")}
    </ActionButton>
  );
  const planButton = (
    <ActionButton key="plan" primary={previewed} reason={actionReason} noteId="why-org-preview" hint={hintId} onClick={() => create.mutate()}>
      {t("organize.createPlan")}
    </ActionButton>
  );

  function changeSource() {
    setFolder(null); clearExamples(); invalidatePreview(); setExamplesChanged(false);
    setAllowMove(false); setPreflight(null); setSubfolder(""); setRunning(null);
    setThresholds(null);
  }

  return (
    <PageShell width="narrow" className="org-workspace">
      {/* the sentence under the title stays on every step: without it the steps below moved up 26 px (ORG-UI-089) */}
      <PageHeader>
      <div className="org-toolbar">
        <PageTitle ref={stepTitle} tabIndex={-1}>{t("organize.title")}</PageTitle>
        {/* busy for the reason written under 「預覽」: it points there, and the title row keeps its height (ORG-UI-082) */}
        {busy && actionReason === busy
          ? <ActionButton primary={false} reason={busy} noteId="why-org-preview" onClick={changeSource}>{t("organize.changeSource")}</ActionButton>
          : <Button variant="ghost" disabledReason={busy} onClick={changeSource}>{t("organize.changeSource")}</Button>}
      </div>
      <PageLede>{intro}</PageLede>
      </PageHeader>
      {live}
      {frame(previewId ? 3 : 2)}
      {draft && (
        <p className="org-example-scope" role="note">
          {t(folder.photos === undefined ? "organize.exampleWholeFolder" : "organize.exampleFolderCount", {
            n: originalCount, countText: folder.photos?.toLocaleString(i18n.language), source,
          })}
        </p>
      )}
      <div className="org-columns">
      <div className="org-setup">
      <fieldset className="org-methods">
        <legend className="text-lg font-semibold">{t("organize.method")}</legend>
        {(
          [
            ["by-date", "organize.byDate", "organize.byDateHint"],
            ["by-content-12", "organize.byContent", "organize.byContentHint"],
            ["custom", "organize.custom", "organize.customHint"],
          ] as const
        ).map(([m, label, hint]) => (
          <label key={m} className="flex items-center gap-2">
            <input
              type="radio"
              name="method"
              value={m}
              checked={method === m}
              onChange={() => {
                setMethod(m);
                setPreflight(null);
                setExamplesChanged(false);
                invalidatePreview();
              }}
            />
            <span><strong>{t(label)}</strong>
              <span className="block text-sm text-[var(--text-muted)]">{t(hint)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <Destination roots={writable} alias={alias} problem={problem} name={subfolder}
        choose={(v) => { setChosen(v); setAutoStart(false); }}
        rename={(v) => { setSubfolder(v); setAutoStart(false); }}
        refresh={() => void roots.refetch()} />
      <details className="space-y-2">
        <summary className="cursor-pointer">{t("organize.advanced")}</summary>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={allowMove} onChange={(e) => setAllowMove(e.target.checked)} />
          {t("organize.allowMove")}
        </label>
        {allowMove && (
          <p role="note" className="text-sm" style={{ color: "var(--warning)" }}>
            ⚠ {t(readOnlySource ? "organize.readOnlyMove" : "organize.moveWarning")}
          </p>
        )}
      </details>

      {method === "custom" && (
        <CategoryEditor
          cats={cats}
          setCats={editCategories}
          hits={examplesChanged ? undefined : preview.data?.estimate?.distribution}
          removeExample={(key, id) => updateExamples(key, id, true)}
          addExample={updateExamples}
          problem={categoryProblem}
        />
      )}

      </div>
      <div className="org-output">
      {method && <div className="org-template"><bdi>{destination}</bdi> / {t(method === "by-date" ? "organize.dateLayout" : "organize.contentLayout")}</div>}
      {/* until a preview fills this column, it shows what the method will produce (ORG-UI-088) */}
      {!previewId && (
        <OutcomeSketch method={method} destination={target ? destination : ""}
          categories={method === "custom" ? cats.map((c) => c.name.trim()) : (preset.data?.categories ?? []).map((c) => c.name)} />
      )}

      {method && method !== "by-date" && folder && target && (
        <Readiness
          key={preflightKey}
          params={{ kind: "organize", preset: method, source_id: folder.source, target }}
          onGate={(reason) => setPreflight({ key: preflightKey, reason })}
          autoStart={autoStart}
          setAutoStart={setAutoStart}
          onReady={() => {
            setAnnounce(t("readiness.ready"));
            if (autoStart && !busy && !methodReason) create.mutate();
          }}
        />
      )}

      <div className="org-actions">
        {/* one reason for both (ORG-UI-070): it is written under 「預覽」, the other points at it. After a sample
            preview the plan is the primary action and comes first (ORG-UI-080) */}
        {byDate ? previewButton : previewed ? [planButton, previewButton] : [previewButton, planButton]}
      </div>
      {hintKey && <p id={hintId} data-testid="org-action-hint" className="text-sm text-[var(--text-muted)]">{t(hintKey)}</p>}
      {(create.error || startPreview.error) && <Blockers error={create.error ?? startPreview.error} />}
      {/* one line says what is running, always in the same place (ORG-UI-082) */}
      <div data-testid="org-status" className="org-status">
        {create.isPending ? <p className="org-busy text-sm text-[var(--text-muted)]" role="status">{t("organize.planning")}</p>
          : previewId && !byDate && preview.data ? <PreviewProgress status={preview.data.status} progress={preview.data.progress} hasEstimate={Boolean(preview.data.estimate)} />
          : startPreview.isPending || (previewId && preview.isPending) ? <p className="org-busy text-sm text-[var(--text-muted)]" role="status">{t("organize.previewStarting")}</p>
          : null}
      </div>
      {previewId && preview.isError && <p role="alert">{t("organize.previewFailed")}</p>}
      {previewId && method !== "by-date" && preview.data && (
        <div aria-busy={previewBusy}>
          <PreviewPanel key={previewId} source={source} target={target ? destination : ""}
            loading={preview.data.status === "running" && preview.data.items.length === 0} placeholders={preview.data.progress?.total}
            previewId={previewId} items={preview.data.items} estimate={preview.data.estimate}
            categories={method === "custom" ? cats : []} addExample={updateExamples}
            names={names} chosen={thresholds} library={preview.data.thresholds} setThresholds={setThresholds} lang={i18n.language} />
        </div>
      )}
      </div>
      </div>


    </PageShell>
  );
}

/** ReadinessChecklist (06 §6.3): the models this job would use with their CompatBadge, the first blocker as the
 * buttons' reason, and automatic re-check when a download finishes (PF-077). */
function Readiness({
  params,
  onGate,
  autoStart,
  setAutoStart,
  onReady,
}: {
  params: Record<string, unknown>;
  onGate: (g: DisabledReason | null) => void;
  autoStart: boolean;
  setAutoStart: (v: boolean) => void;
  onReady: () => void;
}) {
  const { t, i18n } = useTranslation();
  const pf = useQuery({
    queryKey: ["preflight", "job.start", params],
    queryFn: () => api.preflightFull("job.start", params),
    // SSE is the trigger; a slow poll covers a dropped connection
    refetchInterval: (q) => (q.state.data && !q.state.data.ready ? 5000 : false),
  });
  useServerEvents(["model.installed", "doctor.changed"], () => void pf.refetch());
  const wasBlocked = useRef(false);
  const blocker = pf.data?.blockers[0];
  // the model this would use is not here yet: which, how large, and the button that gets it (ORG-UI-109)
  const wanted = blocker?.code === "MODEL_NOT_INSTALLED" ? String(blocker.params?.model ?? "") : "";
  const needed = wanted.includes("@") ? wanted : null;
  const bytes = Number(blocker?.params?.size);
  const size = needed && bytes > 0 ? formatBytes(bytes, i18n.language) : "";
  const roots = useQuery({ queryKey: ["roots"], queryFn: api.roots, enabled: Boolean(needed) });
  const worker = roots.data?.[0]?.worker_id ?? roots.data?.find((r) => r.worker_id)?.worker_id;
  const download = useMutation({
    mutationFn: () => api.installCombo(worker!, [needed!]),
    onSettled: () => void pf.refetch(),
  });
  const refused = download.isError || Boolean(download.data?.blocked?.length);
  useEffect(() => {
    if (pf.isError || (pf.data && !pf.data.ready && !blocker)) {
      onGate({ code: "PREFLIGHT_INCOMPLETE", message: t("organize.checkFailed") });
      return;
    }
    if (!pf.data) return;
    if (blocker) {
      wasBlocked.current = true;
      onGate({ code: blocker.code, message: needed ? t(size ? "organize.needModel" : "organize.needModelPlain", { model: shortModelName(t, needed), size }) : t(`errors.${blocker.code}.message`, { ...blocker.params, defaultValue: blocker.code }) });
    } else {
      onGate(null);
      if (wasBlocked.current) {
        wasBlocked.current = false;
        onReady();
      }
    }
  }, [pf.data, pf.isError]);
  if (pf.isError || (pf.data && !pf.data.ready && !blocker)) {
    return <Button variant="ghost" onClick={() => void pf.refetch()}>{t("organize.checkAgain")}</Button>;
  }
  return (
    <ReadinessChecklist models={pf.data?.models ?? []} missing={needed} blocked={Boolean(blocker)} autoStart={autoStart} setAutoStart={setAutoStart}>
      {needed && worker ? (
        <Button disabledReason={download.isPending ? { code: "BUSY", message: t("common.working") } : null} onClick={() => download.mutate()}>
          {t(size ? "organize.downloadModel" : "organize.downloadModelPlain", { size })}
        </Button>
      ) : null}
      {needed && (refused || (roots.isSuccess && !worker)) ? (
        <p role="alert" className="text-sm">{refused ? t("organize.downloadRefused") : null} <Link to="/models" className="underline">{t("organize.toModels")}</Link></p>
      ) : null}
    </ReadinessChecklist>
  );
}

/** Presentational ReadinessChecklist (06 §6.3): the models with their CompatBadge and the auto-start option. */
export function ReadinessChecklist({
  models,
  missing,
  children,
  blocked,
  autoStart,
  setAutoStart,
}: {
  models: Array<{ key: string; compat: { level: string; reasons: Array<{ code: string; params?: Record<string, unknown> }> } }>;
  /** the one that has to be downloaded first: 「可用」 says it would run here, not that it is here */
  missing?: string | null;
  children?: React.ReactNode;
  blocked: boolean;
  autoStart: boolean;
  setAutoStart: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <section data-testid="readiness" aria-label={t("readiness.title")} className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] p-3">
      <h2 className="text-sm font-semibold">{t("readiness.title")}</h2>
      <ul>
        {models.map((m) => (
          <li key={m.key} data-testid={`model-${m.key}`} className="flex items-center gap-3 text-sm">
            <span title={m.key}>
              {t("readiness.model")}: {modelName(t, m.key)}
            </span>
            <CompatBadge compat={m.compat} />
            {m.key === missing ? <span className="text-[var(--text-muted)]">{t("organize.notDownloaded")}</span> : null}
          </li>
        ))}
      </ul>
      {children}
      {blocked && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} />
          {t("readiness.autoStart")}
        </label>
      )}
    </section>
  );
}

/** The wizard's own action button. Blocked, it stays focusable and says why (invariant 8): the button that owns
 * the note writes the reason under itself, the others point at that note instead of writing the sentence again
 * (ORG-UI-070). A hint under the row is read with the button too. */
function ActionButton({ id, primary, reason, noteId, ownsNote = false, hint, onClick, children }: {
  id?: string; primary: boolean; reason: DisabledReason | null; noteId: string; ownsNote?: boolean; hint?: string; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <span className="inline-flex flex-col gap-1 self-start">
      <button
        type="button"
        id={id}
        data-primary={primary}
        aria-disabled={reason ? true : undefined}
        aria-describedby={[reason ? noteId : null, hint].filter(Boolean).join(" ") || undefined}
        data-reason={reason?.code}
        onClick={() => { if (!reason) onClick(); }}
        className={`rounded-[var(--radius-md)] px-4 py-2 text-sm font-medium aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:grayscale ${
          primary ? "bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110" : "border border-[var(--border)] hover:bg-[var(--surface-2)]"}`}
      >
        {children}
      </button>
      {reason && ownsNote && <span id={noteId} role="note" className="text-xs text-[var(--text-muted)]">{reason.message}</span>}
    </span>
  );
}

function PreviewPanel({
  loading,
  placeholders,
  categories,
  addExample,
  source,
  target,
  previewId,
  items,
  estimate,
  names,
  chosen,
  library = DEFAULT_THRESHOLDS,
  setThresholds,
  lang,
}: {
  /** the preview is running and no sample has come back yet: placeholders, not zeros (ORG-UI-069) */
  loading: boolean;
  placeholders?: number;
  categories: Category[];
  addExample: (key: string, id: string) => void;
  source: string;
  target: string;
  previewId: string;
  items: PreviewItem[];
  estimate: { total: number; distribution: Record<string, number>; time: { p50_s: number } } | null;
  names: Map<string, string>;
  /** what the sliders were moved to; null while they stand where the library's own are */
  chosen: Thresholds | null;
  library?: Thresholds;
  setThresholds: (t: Thresholds) => void;
  lang: string;
}) {
  const { t } = useTranslation();
  // thresholds never re-run inference (invariant 7): the server re-derives decisions from the stored stages
  const changed = chosen !== null;
  const { accept, review } = chosen ?? library;
  const shownAt = { accept: Math.max(THRESHOLD_FLOOR, accept), review: Math.max(THRESHOLD_FLOOR, review) };
  // the one that moves takes the other along: asked about above the value it is accepted at, nothing would be asked
  const move = (k: keyof Thresholds, v: number) =>
    setThresholds(k === "accept" ? { accept: v, review: Math.min(shownAt.review, v) } : { accept: Math.max(shownAt.accept, v), review: v });
  const projected = useQuery({
    queryKey: ["preview-decisions", previewId, chosen, items.map((item) => item.asset_id)],
    queryFn: () => api.rerender(previewId, chosen!),
    enabled: changed && items.length > 0,
    retry: false,
  });
  const shown = changed && projected.data ? projected.data.items : items;
  const before = new Map(items.map((it) => [it.asset_id, it.decision]));
  const unasked = changed ? shown.filter((it) => it.decision === "other" && before.get(it.asset_id) !== "other").length : 0;
  const time = estimate && estimate.time.p50_s > 0 ? formatDuration(estimate.time.p50_s * 1000, lang).trim() : "";
  if (loading) {
    return (
      <section aria-label={t("organize.samplesLoading")} className="space-y-4">
        <div data-testid="sample-skeleton" aria-hidden="true" className="org-samples org-skeleton">
          {Array.from({ length: Math.min(10, placeholders || 10) }, (_, i) => <div key={i} />)}
        </div>
      </section>
    );
  }
  return (
    <section aria-labelledby="samples-h" className="space-y-4">
      {changed && projected.isError && (
        <p role="alert">{t("organize.previewFailed")} <Button onClick={() => void projected.refetch()}>{t("organize.checkAgain")}</Button></p>
      )}
      <h2 id="samples-h" className="section-heading">{t("organize.sampleCount", { n: shown.length })}</h2>
      <p data-testid="sample-summary" className="org-counts" aria-live="polite">
        {["accepted", "needs_review", "other"].map((decision) => (
          <span key={decision} data-decision={decision}>{t("organize.decision." + decision)} {shown.filter((it) => it.decision === decision).length}</span>
        ))}
      </p>
      <div className="org-samples">
        {shown.map((it) => (
          <figure
            key={it.asset_id}
            data-testid="sample-card"
            data-decision={it.decision}
            draggable
            onDragStart={(e) => e.dataTransfer.setData("text/asset-id", it.asset_id)}
            className="space-y-1 rounded-[var(--radius-md)] bg-[var(--surface)] p-1"
          >
            <img src={mediaUrl(it.asset_id, "t256", it.ch)} alt="" className="aspect-square w-full rounded-[var(--radius-photo)] object-cover" />
            <figcaption className="text-xs">
              <span>{it.decision === "needs_review" && it.suggested ? t("organize.sampleSuggested", { name: names.get(it.suggested) ?? it.suggested }) : it.decision === "other" ? names.get("other") ?? "other" : (names.get(it.category_key) ?? it.category_key)}</span>{" "}
              <span className="tnum text-[var(--text-muted)]">{t("common.percent", { n: Math.round((it.confidence ?? 0) * 100) })}</span>{" "}
              <span data-testid="sample-decision" className="org-chip">{t(`organize.decision.${it.decision}`, { defaultValue: it.decision })}</span>
              {categories.some((c) => !c.examples?.includes(it.asset_id)) && (
                <select value="" aria-label={t("organize.chooseSample", { file: it.rel })} onChange={(e) => addExample(e.target.value, it.asset_id)}>
                  <option value="">{t("organize.addExample")}</option>
                  {categories.filter((c) => !c.examples?.includes(it.asset_id)).map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
                </select>
              )}
            </figcaption>
          </figure>
        ))}
      </div>
      {target && shown.length > 0 && <SampleTree items={shown} source={source} target={target} />}
      {/* the defaults suit most libraries: the sliders wait folded, one key away (ORG-UI-072) */}
      <details data-testid="thresholds" className="org-thresholds">
        <summary>{t("organize.thresholdsAdvanced")}</summary>
        <p id="preview-threshold-note" className="text-sm text-[var(--text-muted)]">{t("organize.previewThresholdNote")}</p>
        <div className="grid max-w-xl grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
          {(["accept", "review"] as const).map((k) => (
            <ThresholdRow
              key={k}
              label={t(k === "accept" ? "organize.acceptThreshold" : "organize.reviewThreshold")}
              value={shownAt[k]}
              onChange={(v) => move(k, v)}
            />
          ))}
        </div>
        {/* said at the slider: 20 photos went to 「其他」 without a question and only the samples' chips showed it (ORG-UI-106) */}
        {unasked > 0 && <p data-testid="threshold-warning" role="status" className="org-conflicts">{t("organize.thresholdWarning", { n: unasked })}</p>}
      </details>
      {/* while the estimate is on its way the line above the samples says so, once (ORG-UI-069) */}
      {estimate && (
        <section aria-labelledby="dist-h">
          <h3 id="dist-h" className="font-semibold">{t("organize.distribution")}</h3>
            <ul data-testid="library-distribution" className="grid grid-cols-3 gap-1 text-sm">
              {Object.entries(estimate.distribution)
                .sort((a, b) => b[1] - a[1])
                .map(([k, n]) => (
                  <li key={k} className="tnum">
                    {names.get(k) ?? k} {t("search.count", { n: n.toLocaleString(lang) })}
                  </li>
                ))}
            </ul>
            {time && (
              <p data-testid="library-time" className="tnum">
                {t("organize.libraryTime", { time })}
              </p>
            )}
        </section>
      )}
    </section>
  );
}

/** Under this every photo is 「其他」, whatever the sliders say (the server's own floor). */
const THRESHOLD_FLOOR = 0.55;
const DEFAULT_THRESHOLDS: Thresholds = { accept: 0.8, review: 0.5 };

function ThresholdRow({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <>
      <span>{label}</span>
      <input type="range" className="min-w-0 w-full" min={THRESHOLD_FLOOR} max={1} step={0.01} value={value} aria-label={label} aria-describedby="preview-threshold-note" onChange={(e) => onChange(Number(e.target.value))} />
      <span className="tnum">{value.toFixed(2)}</span>
    </>
  );
}

function CategoryEditor({
  cats,
  setCats,
  hits,
  addExample,
  removeExample,
  problem,
}: {
  cats: Category[];
  setCats: (c: Category[]) => void;
  hits?: Record<string, number>;
  addExample: (key: string, id: string) => void;
  removeExample: (key: string, id: string) => void;
  problem: string | null;
}) {
  const { t, i18n } = useTranslation();
  const nextKey = useRef(1);
  const update = (i: number, patch: Partial<Category>) => setCats(cats.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <section aria-label={t("organize.custom")} className="space-y-3">
      <p className="text-sm text-[var(--text-muted)]">{t("organize.categoryHint")}</p>
      {problem && <p role="alert" className="text-sm">{t("organize." + problem)}</p>}
      {cats.map((c, i) => (
        <article
          key={c.key}
          data-testid="category-card"
          className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-3"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const id = e.dataTransfer.getData("text/asset-id");
            if (id) addExample(c.key, id);
          }}
        >
          <span className="hidden">{c.name}</span>
          <label className="flex flex-col text-sm">
            {t("organize.categoryName")}
            <input value={c.name} onChange={(e) => update(i, { name: e.target.value })} className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1" />
          </label>
          <label className="flex flex-col text-sm">
            {t("organize.categoryDescription")}
            <input value={c.description} onChange={(e) => update(i, { description: e.target.value })} className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1" />
          </label>
          <div aria-label={t("organize.examples")} className="flex min-h-12 flex-wrap gap-1">
            {(c.examples ?? []).map((id, index) => (
              <button key={id} type="button" className="org-example" onClick={() => removeExample(c.key, id)}
                aria-label={t("organize.removeExample", { name: c.name, n: index + 1 })}>
                <img data-testid="example" src={mediaUrl(id, "t256")} alt="" className="h-12 w-12 rounded-[var(--radius-photo)] object-cover" />
                <span aria-hidden="true">×</span>
              </button>
            ))}
            {(c.examples ?? []).length === 0 && <span className="text-xs text-[var(--text-muted)]">{t("organize.dropHint")}</span>}
          </div>
          <button type="button" className="text-sm underline" onClick={() => setCats(cats.filter((x) => x.key !== c.key))}>
            {t("organize.removeCategory")}
          </button>
          {hits && c.key in hits && (c.examples ?? []).length > 0 && (
            <p data-testid="library-hits" className="tnum text-sm">
              {t("organize.libraryHits", { n: hits[c.key].toLocaleString(i18n.language) })}
            </p>
          )}
        </article>
      ))}
      <button
        type="button"
        className="btn btn-md rounded-[var(--radius-md)] border border-[var(--border)] px-3"
        onClick={() => {
          while (cats.some((c) => c.key === "c" + nextKey.current)) nextKey.current++;
          setCats([...cats, { key: "c" + nextKey.current++, name: "", description: "", examples: [] }]);
        }}
      >
        {t("organize.addCategory")}
      </button>
    </section>
  );
}

/** 依日期 asks no model: it builds the plan, it does not analyse (ORG-022, ACT-020). */
export function runningKey(job: Pick<Job, "params">): string {
  return job.params?.preset === "by-date" ? "organize.planning" : "organize.running";
}

function JobProgress({ job, onSkipped }: { job: Job; onSkipped: (planId: string) => void }) {
  const { t, i18n } = useTranslation();
  const work = job.status === "awaiting_approval" ? null : job.operation;
  const { done, total } = work?.progress ?? {};
  const [asking, setAsking] = useState(false);
  const skip = useMutation({
    mutationFn: async () => {
      await api.skipRest(job.id);
      const j = await api.job(job.id);
      onSkipped(j.plan_id!);
    },
  });
  return (
    <section className="space-y-4">
      <p className={job.status === "awaiting_approval" || job.waiting_reason ? "org-paused" : "org-busy"}>
        {job.status !== "awaiting_approval" && <span>{t(work?.type === "job.label" && total && done === total ? "organize.planning" : runningKey(job))}</span>}
        <span data-testid="source-status" className="rounded-[var(--radius-sm)] border border-[var(--border)] px-2 text-xs">
          {job.source_status === "offline" ? t("organize.sourceOffline") : t("organize.sourceOnline")}
        </span>
      </p>
      {/* how far it is, how long it has taken and how long is left (ORG-UI-100, invariant 9) */}
      {work && (
        <div data-testid="job-progress" className="org-work">
          {total || done ? (
            <span data-testid="job-count" className="tnum">
              {total ? t("organize.planCount", { done: (done ?? 0).toLocaleString(i18n.language), total: total.toLocaleString(i18n.language) }) : t("organize.planRead", { n: done!.toLocaleString(i18n.language) })}
            </span>
          ) : null}
          <OperationProgress op={fromApi(work)} variant="inline" unknown={!total} sayElapsed={(elapsed) => t("organize.elapsed", { elapsed })} />
        </div>
      )}
      {job.waiting_reason && (
        <p data-testid="job-waiting" role="status">
          {job.waiting_reason === "SOURCE_OFFLINE" ? t("organize.waitingSource") : t(`waiting.${job.waiting_reason}.text`, { defaultValue: job.waiting_reason })}
        </p>
      )}
      {(job.reviews_pending ?? 0) > 0 && <PrefetchReview />}
      {(job.reviews_pending ?? 0) > 0 && (
        <div data-testid="review-banner" className="org-banner">
          <span>{t("organize.reviewBanner", { n: job.reviews_pending })}</span>
          <Link to="/review" search={{ job: job.id }} className="btn btn-md rounded-[var(--radius-md)] bg-[var(--accent)] px-3 text-[var(--accent-fg)]">
            {t("organize.startReview")}
          </Link>
          {job.status === "awaiting_approval" && (
            <button type="button" onClick={() => setAsking(true)} className="btn btn-md rounded-[var(--radius-md)] border border-[var(--border)] px-3">
              {t("organize.skipAllToOther")}
            </button>
          )}
        </div>
      )}
      {asking && <SkipRest n={job.reviews_pending ?? 0} busy={skip.isPending} failed={skip.isError} onSkip={() => skip.mutate()} onClose={() => setAsking(false)} />}
    </section>
  );
}

/** A refused action shows why and how to fix it (invariant 8): the server's preflight blockers as ProblemCards. */
export function Blockers({ error }: { error: unknown }) {
  const body = error instanceof ApiError ? (error.body as { detail?: { code?: string; blockers?: Problem[] } } | null) : null;
  const detail = body?.detail ?? (body as { code?: string; blockers?: Problem[] } | null);
  const nav = useNavigate();
  const found: Problem[] = detail?.blockers ?? (detail?.code ? [{ code: detail.code, params: {}, fixes: [] }] : [{ code: "INTERNAL", params: {}, fixes: [] }]);
  // the other plan of this folder can be opened from here; 「排在後面」 has nothing behind it on this page (ORG-UI-110)
  const list = found.map((p) => (p.code === "JOB_CONFLICT_RUNNING" ? { ...p, fixes: p.fixes?.filter((f) => f.id === "view_job") } : p));
  const openJob = async (id: unknown) => {
    const plan = (await api.job(String(id)).catch(() => null))?.plan_id;
    void (plan ? nav({ to: "/plans/$planId", params: { planId: plan } }) : nav({ to: "/review", search: { job: String(id) } }));
  };
  return (
    <div className="space-y-2" role="alert">
      {list.map((p, i) => (
        <ProblemCard key={`${p.code}-${i}`} problem={p} tone="danger" onFix={(f) => { if (f.id === "view_job") void openJob(p.params?.job); }} />
      ))}
    </div>
  );
}

/** The review page is its own chunk (PERF-003): fetch it as soon as its entry point is on screen. */
function PrefetchReview() {
  useEffect(() => {
    void import("../review/ReviewPage").catch(() => undefined);
  }, []);
  return null;
}
