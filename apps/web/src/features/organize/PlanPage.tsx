// Output plan (04 §3.5): one-sentence summary + expandable folder tree → approve (moves need a second confirmation,
// > 10,000 moves a typed string) → applying with cancel → outcome (renamed / identical skipped) → undo.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { api, ApiError, type Plan, type PlanAction } from "../../lib/api";
import { actionDestination, proposalError, ProposalWarning, unsupportedProposal } from "../mcp/ProposalWarning";
import { allowsMotion, MOTION, usePresence } from "../../lib/motion";
import { platform } from "../../lib/platform";
import { Blockers } from "./OrganizeWizard";
import { FolderIcon } from "./Destination";
import { useOutputSpace } from "./OutputSpace";
import { ApplyProgress, DoneSummary, KeptFiles, UndoDialog, UndoneSummary, UndoProgress } from "./PlanOutcome";
import { UndoReport } from "./UndoReport";
import { forgetChosen } from "../videos/chosen";
import { CopyTheRest, stoppedCopy, useVideoFrames, VideoStale } from "./VideoPlanFrames";
import { PlanProblems } from "./PlanProblems";
import { PlanThumbs, sampleIds } from "./PlanThumbs";
import { ApplyBoard, BoardGhost, recapEnd, RunRecap, UndoBoard } from "./RunBoard";
import { StudioIcon } from "../../components/StudioIcon";
import { shortName } from "../people/names";
import { planPerson } from "./fromPerson";
import { PageShell, PageTitle } from "../../components/PageShell";

const MOVE_TEXT_ABOVE = 10_000;
const GROUP_ABOVE = 6;
const DRAFT_POLL_MS = 2000;
const FINAL = new Set(["applied", "partially_applied", "cancelled", "failed", "undone", "superseded"]);

export function PlanPage({ planId }: { planId: string }) {
  // A previous plan's confirmation, typed text and mutation results must never follow a new URL.
  return <PlanContent key={planId} planId={planId} />;
}

function PlanContent({ planId }: { planId: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [askUndo, setAskUndo] = useState(false);
  const undoButton = useRef<HTMLButtonElement>(null);
  // the completion reveal plays for a run this page watched finish, not for a plan opened later
  const watched = useRef(false);
  // this page showed the status line above a run: its row, and the box the run's heading stood in, stay for as long
  // as the page is open, so 「整理完成」 stands where 「套用中…」 stood, through the board and into the summary (ORG-UI-094)
  const hadStatusLine = useRef(false);
  // the button pressed goes away with the status it belonged to: the keyboard goes to the page title, then to the
  // result's title, never to <body> (ORG-UI-077). A plan opened as it stands leaves the focus alone.
  const pageTitle = useRef<HTMLHeadingElement>(null);
  const resultTitle = useRef<HTMLHeadingElement>(null);
  const seenStatus = useRef<string | null>(null);
  const plan = useQuery({
    queryKey: ["plan", planId],
    queryFn: () => api.plan(planId),
    refetchInterval: (q) => {
      const plan = q.state.data;
      // decided in another tab, or by whoever approves from the phone: this page follows (ORG-UI-116)
      if (plan?.status === "draft" && !plan.discarded) return DRAFT_POLL_MS;
      return plan && (plan.status === "draft" || plan.undo_progress?.state === "blocked" || FINAL.has(plan.status)) ? false : 300;
    },
  });
  const p = plan.data;
  const frames = useVideoFrames(p);
  const video = frames.video;
  const approve = useMutation({
    mutationFn: (body: { move_confirmed?: boolean; confirm_text?: string }) => api.approve(planId, body),
    onSuccess: () => {
      setConfirming(false);
      if (video) forgetChosen(); // a draft that is given up keeps them ticked (VID-DRAFT-UI-016)
      return qc.invalidateQueries({ queryKey: ["plan", planId] });
    },
    onError: (e) => {
      setConfirming(false);
      if (decidedElsewhere(e)) void plan.refetch();
    },
  });
  const cancel = useMutation({ mutationFn: () => api.cancelJob(p!.job_id) });
  // 暫停 stops between two files, 繼續 goes on from the next one (ADR-0093); null while no worker has the plan
  const run = !video && p?.status === "applying" ? p.run : undefined;
  const paused = run?.status === "paused";
  const hold = useMutation({
    mutationFn: () => (paused ? api.resumeOp(run!.operation_id) : api.pauseOp(run!.operation_id)),
    onSettled: () => qc.invalidateQueries({ queryKey: ["plan", planId] }),
  });
  // 捨棄計畫 (ORG-020): a plan you do not want; nothing on disk changes (ADR-0045)
  const discard = useMutation({
    mutationFn: () => api.discardPlan(planId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["plan", planId] }),
    onError: (e) => {
      if (decidedElsewhere(e)) void plan.refetch();
    },
  });
  // the button pressed goes away: focus to the way back (audit round 58: it fell to the page)
  const backRef = useRef<HTMLAnchorElement>(null);
  const discardedNow = Boolean(plan.data?.discarded);
  const space = useOutputSpace(plan, approve.error, approve.reset, p?.status === "draft" && !discardedNow);
  useEffect(() => {
    if (discardedNow && discard.isSuccess) backRef.current?.focus();
  }, [discardedNow, discard.isSuccess]);
  const undo = useMutation({
    mutationFn: () => api.undo(planId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["plan", planId] }),
  });
  const statusNow = plan.data?.status;
  // a run that ends while its board still shows less is played out before the summary (MOTION-051/053): decided in
  // the render that sees the status change, so the summary is never drawn first
  const boardAt = useRef<number | null>(null);
  const [statusWas, setStatusWas] = useState(statusNow);
  const [recap, setRecap] = useState<{ kind: "apply" | "undo"; from: number } | null>(null);
  if (statusWas !== statusNow) {
    setStatusWas(statusNow);
    const from = boardAt.current;
    boardAt.current = null;
    const kind = statusWas === "applying" && (statusNow === "applied" || statusNow === "partially_applied") ? "apply" : statusWas === "undoing" && statusNow === "undone" ? "undo" : null;
    // only when the board was behind: a run it kept up with goes straight to its summary
    setRecap(kind && from !== null && plan.data && from !== recapEnd(plan.data, kind) && allowsMotion() ? { kind, from } : null);
  }
  const endRecap = useCallback(() => setRecap(null), []);
  // …and when it is over the board fades out under the summary that takes its place (MOTION-060)
  const recapKind = useRef<"apply" | "undo" | null>(null);
  if (recap) recapKind.current = recap.kind;
  const boardOut = usePresence(recap !== null, MOTION.base);
  const ghost = boardOut.exiting ? recapKind.current : null;
  // the question leaves in a short fade; it is out of reach while it does (MOTION-039)
  const undoShown = usePresence(askUndo && (statusNow === "applied" || statusNow === "partially_applied"), MOTION.fast);
  useEffect(() => {
    if (!statusNow) return;
    const before = seenStatus.current;
    seenStatus.current = statusNow;
    if (before === null || before === statusNow) return;
    const at = document.activeElement;
    if (at && at !== document.body && at !== pageTitle.current && at !== resultTitle.current) return;
    (resultTitle.current ?? pageTitle.current)?.focus();
  }, [statusNow]);
  // waiting and failing happen inside the page's frame, under its title: the content arrives without a jump (ORG-UI-086)
  if (plan.isError || !p) {
    return (
      <PageShell width="narrow" className="org-plan space-y-6">
        <PageTitle ref={pageTitle} tabIndex={-1}>{t("organize.planTitle")}</PageTitle>
        {plan.isError
          ? <div role="alert">{t("organize.planFailed")} <Button onClick={() => void plan.refetch()}>{t("organize.checkAgain")}</Button></div>
          : <p className="org-busy" role="status">{t("common.working")}</p>}
      </PageShell>
    );
  }
  const plat = platform();
  const person = planPerson(p.id);
  const reveal = plat.kind === "desktop" ? plat.revealInFileManager : undefined;
  const target = p.actions?.[0]?.dst_alias ?? "";
  const status = p.status;
  if (status === "draft" || status === "applying") watched.current = true;
  const closeUndo = () => {
    setAskUndo(false);
    undoButton.current?.focus();
  };
  const interrupted = p.undo_progress?.state === "blocked";
  const counts = new Map<string, number>();
  for (const a of p.actions ?? []) counts.set(a.action, (counts.get(a.action) ?? 0) + 1);
  const moves = counts.get("move") ?? 0;
  const undated = (p.actions ?? []).filter((a) => a.date_source === "mtime").length;
  const isTrash = counts.has("trash") || Boolean(p.summary.trash);
  const assistant = p.origin === "assistant";
  const blocked = proposalError(approve.error) ?? p.approval_blocker ?? unsupportedProposal(p);
  const undoBlocker = proposalError(undo.error);
  const busy = approve.isPending || discard.isPending ? { code: "BUSY", message: t("common.working") } : null;

  const statusLine = interrupted || (status !== "applied" && status !== "undone");
  if (statusLine) hadStatusLine.current = true;
  const held = !statusLine && hadStatusLine.current;

  return (
    <PageShell width="narrow" className="org-plan space-y-6" onKeyDownCapture={(e) => { if (e.repeat && e.key === "Enter") e.preventDefault(); }}>
      <PageTitle ref={pageTitle} tabIndex={-1}>{t(video ? "videoDraft.plan" : isTrash ? "organize.planTitleTrash" : "organize.planTitle")}</PageTitle>
      {person && <Link to="/people/$personId" params={{ personId: person.id }} className="touch-row underline">{t("organize.backToPerson", { name: person.name ? shortName(person.name) : t("faces.thisPerson") })}</Link>}
      {/* 「整理完成」 and 「已復原」 are headings below: the pill would say it twice (audit 152) */}
      {statusLine && (
        <p data-testid="plan-status" className="text-sm text-[var(--text-muted)]">
          {interrupted ? t("restore.title") : p.discarded ? t("organize.planStatus.discarded") : paused ? t("organize.planStatus.paused") : video && status === "applying" ? t("videoDraft.applying") : t(`organize.planStatus.${stoppedCopy(p) ? "cancelled" : status}`, { defaultValue: status })}
        </p>
      )}
      {/* the row the status had, kept so the heading does not jump up: while the recap plays (ORG-UI-093) and after it
          (ORG-UI-094: the jump had only moved to the recap's end). It holds the finished status, in the status's own
          look: empty, it was a 50 px hole under the title (ORG-UI-096). The heading below says it to a screen reader */}
      {held && <p data-testid="plan-status-hold" aria-hidden="true" className="text-sm text-[var(--text-muted)] org-status-hold">{t(`organize.planStatus.${status}`, { defaultValue: status })}</p>}
      {status === "superseded" && (
        <div className="space-y-2" role="status">
          <p>{t("organize.proposal.replaced")}</p>
          <Link to={video ? "/videos" : "/organize"} className="underline">{t(video ? "videoDraft.back" : "organize.backToOrganize")}</Link>
        </div>
      )}
      {status === "draft" && p.discarded ? (
        <div data-testid="plan-discarded" role="status" className="space-y-2">
          <p>{t("organize.discarded")}</p>
          {/* what it would have done: opened from 活動 it said only 「已捨棄計畫…」 (audit round 132, ORG-023) */}
          <p className="text-sm text-[var(--text-muted)]">
            <ActionSummary plan={p} counts={counts} />
          </p>
          <PlanTree plan={p} />
          {/* after what it was: between the note and the tree it split them (round 134, ORG-024) */}
          <Link ref={backRef} to={video ? "/videos" : "/organize"} className="underline">
            {t(video ? "videoDraft.back" : "organize.backToOrganize")}
          </Link>
        </div>
      ) : null}
      {status === "draft" && !p.discarded && (
        <>
          {p.origin && !video && <p className="text-sm font-medium">{t(assistant ? "askCopy.source" : "organize.proposal.title")}</p>}
          <p data-testid="plan-summary" className="text-lg"><ActionSummary plan={p} counts={counts} /></p>
          {p.thresholds && p.thresholds.from !== "default" && (
            <p data-testid="plan-thresholds" className="tnum text-sm text-[var(--text-muted)]">
              {t("organize.planThresholds", { accept: p.thresholds.accept.toFixed(2), review: Math.max(0.55, p.thresholds.review).toFixed(2), from: t(`organize.thresholdsFrom.${p.thresholds.from}`) })}
            </p>
          )}
          {!blocked && (p.reviews_pending ?? 0) > 0 && (
            <div data-testid="plan-unanswered" role="note" className="org-banner">
              <span>{t("organize.planUnanswered", { n: p.reviews_pending!.toLocaleString(i18n.language) })}</span>
              <Link to="/review" search={{ job: p.job_id }} className="touch-row underline">{t("organize.startReview")}</Link>
            </div>
          )}
          {(p.summary.unsure ?? 0) > 0 && <p data-testid="plan-unsure" className="org-conflicts">{t("organize.unsure", { n: p.summary.unsure!.toLocaleString(i18n.language) })}</p>}
          {undated > 0 && !video && <p data-testid="plan-undated" className="org-conflicts">{t("organize.undated", { n: undated.toLocaleString(i18n.language) })}</p>}
          {moves > 0 && !video && <p className="org-conflicts">{t("organize.moveLimits")}</p>}
          {blocked ? video ? <VideoStale /> : <ProposalWarning reason={blocked} assistant={assistant} /> : <p className="text-sm text-[var(--text-muted)]">{t("organize.verifyPlan")}</p>}
          {!blocked && frames.view}
          <PlanTree plan={p} />
          <KeptFiles plan={p} />
          {space.view}
          {((!blocked && !space.refused && approve.error) || discard.error) && <Blockers error={discard.error ?? approve.error} />}
          <div data-testid="plan-actions" className="org-actionbar">
            {!blocked && (
              <Button disabledReason={busy ?? frames.reason ?? space.reason} onClick={() => (moves ? setConfirming(true) : approve.mutate({}))}>
                {t(video ? "videoDraft.approve" : "organize.approve")}
              </Button>
            )}
            {blocked !== "APPROVAL_REQUIRED" && (
              <Button variant="ghost" disabledReason={busy} onClick={() => discard.mutate()}>
                {t("organize.discard")}
              </Button>
            )}
          </div>
        </>
      )}
      {status === "applying" && (
        <div className="space-y-3">
          {paused && run?.reason ? (
            // it stopped by itself: what to put right, and that nothing is lost (OUT-EXE-039, ORG-UI-113)
            <p data-testid="run-stopped" className="org-run-head" role="status">{t(`organize.stopped.${run.reason}`, { defaultValue: t("organize.pausedHere") })}</p>
          ) : (
            <p className={paused ? "org-run-head" : "org-busy org-run-head"} role="status">{t(video ? "videoDraft.progress" : paused ? "organize.pausedHere" : "organize.applying")}</p>
          )}
          <ApplyProgress plan={p} />
          {!video && <ApplyBoard plan={p} shown={boardAt} />}
          <div className="org-actionbar">
            {run && (
              <Button variant={paused ? "primary" : "ghost"} disabledReason={hold.isPending || cancel.isPending ? { code: "BUSY", message: t("common.working") } : null} onClick={() => hold.mutate()}>
                {t(paused ? "organize.resume" : "organize.pause")}
              </Button>
            )}
            <Button variant="ghost" disabledReason={cancel.isPending ? { code: "BUSY", message: t("common.working") } : null} onClick={() => cancel.mutate()}>
              {t("organize.cancel")}
            </Button>
          </div>
          {run && <p data-testid="run-choices" className="text-sm text-[var(--text-muted)]">{t("organize.runChoices")}</p>}
          {hold.error && <Blockers error={hold.error} />}
        </div>
      )}
      {(status === "applied" || status === "partially_applied" || status === "cancelled" || status === "failed") && (
        <div className={recap?.kind === "apply" ? "space-y-3" : "space-y-4"}>
          {status === "applied" && (
            <h2 ref={resultTitle} tabIndex={-1} data-testid="done-title" data-celebrate={watched.current} className={`section-heading org-done-title${held ? " org-run-head" : ""}`}>
              <span aria-hidden="true"><StudioIcon name="check" size={16} /></span>{t(video ? "videoDraft.completed" : "organize.doneTitle")}
            </h2>
          )}
          {recap?.kind === "apply" && (
            <>
              <ApplyProgress plan={p} />
              <RunRecap plan={p} kind="apply" from={recap.from} onOver={endRecap} />
            </>
          )}
          {recap?.kind !== "apply" && <div className="org-swap">
          {ghost === "apply" && <div data-exiting="" aria-hidden="true" inert><BoardGhost plan={p} kind="apply" /></div>}
          <div className="space-y-4">
          {p.outcome && <DoneSummary plan={p} video={video} celebrate={watched.current} />}
          {!video && <PlanProblems plan={p} />}
          {/* the summary names the folders; every file is one disclosure away, not a second list (ORG-UI-085) */}
          <details data-testid="plan-files" className="org-files">
            <summary>{t("organize.fileDetails")}</summary>
            <PlanTree plan={p} />
          </details>
          <div data-testid="plan-actions" className="org-actionbar">
            {/* one main action: the folder itself where the app can open it, the library's search otherwise */}
            {reveal && (
              <Button data-primary="true" onClick={() => void reveal(target, "")}>
                {t("organize.openInFileManager")}
              </Button>
            )}
            {video ? <Link to="/videos" className="underline">{t("videoDraft.back")}</Link> : (
              <Link to="/search" search={{ q: "" }} data-primary={!reveal} className={reveal ? "org-quiet-link" : "org-primary-link"}>
                {t("organize.trySearch")}
              </Link>
            )}
            {stoppedCopy(p) && <CopyTheRest plan={p} />}
            {/* only when something was written: everything skipped leaves nothing to undo (VID-DRAFT-UI-012).
                What the computer could not tell may have been written (OUT-EXE-029). */}
            {status !== "cancelled" && status !== "failed" && !undoBlocker && !(video && p.outcome?.done === 0 && !p.actions?.some((a) => a.error === "APPLY_INTERRUPTED")) && (
              <Button ref={undoButton} variant="ghost" data-primary="false" disabledReason={undo.isPending ? { code: "BUSY", message: t("common.working") } : null} onClick={() => setAskUndo(true)}>
                {t(video ? "videoDraft.undo" : "organize.undo")}
              </Button>
            )}
          </div>
          </div>
          </div>}
        </div>
      )}
      {interrupted && <UndoReport plan={p} checking={plan.isFetching} />}
      {status === "undoing" && !interrupted && (
        <div className="space-y-3">
          <p className="org-busy org-run-head" role="status">{t("organize.planStatus.undoing")}</p>
          <UndoProgress plan={p} />
          {!video && <UndoBoard plan={p} shown={boardAt} />}
        </div>
      )}
      {status === "undone" && !interrupted && (
        <div className={recap?.kind === "undo" ? "space-y-3" : "space-y-4"}>
          <h2 ref={resultTitle} tabIndex={-1} data-testid="undone-title" className={`section-heading${held ? " org-run-head" : ""}`}>
            {t("organize.undoneTitle")}
          </h2>
          {recap?.kind === "undo" ? (
            <>
              <UndoProgress plan={p} />
              <RunRecap plan={p} kind="undo" from={recap.from} onOver={endRecap} />
            </>
          ) : (
            <div className="org-swap">
              {ghost === "undo" && <div data-exiting="" aria-hidden="true" inert><BoardGhost plan={p} kind="undo" /></div>}
              <UndoneSummary plan={p} video={video} />
            </div>
          )}
        </div>
      )}
      {undoShown.mounted && (
        <UndoDialog plan={p} video={video} closing={undoShown.exiting} onCancel={closeUndo} onConfirm={() => {
          closeUndo();
          undo.mutate();
        }} />
      )}
      {undoBlocker ? video ? <VideoStale /> : <ProposalWarning reason={undoBlocker} assistant={assistant} /> : (undo.error || cancel.error) && <Blockers error={undo.error ?? cancel.error} />}
      {confirming && !blocked && status === "draft" && !p.discarded && <MoveDialog n={moves} readOnly={p.read_only_moves} pending={approve.isPending} onCancel={() => setConfirming(false)} onConfirm={(text) => approve.mutate({ move_confirmed: true, confirm_text: text })} />}
    </PageShell>
  );
}

/** The plan is no longer the draft this page shows. */
function decidedElsewhere(e: unknown): boolean {
  return e instanceof ApiError && ["PLAN_NOT_DRAFT", "PLAN_DISCARDED"].includes(String((e.body as { code?: string } | null)?.code));
}

function ActionSummary({ plan, counts }: { plan: Plan; counts: Map<string, number> }) {
  const { t } = useTranslation();
  if (plan.origin === "video" || plan.summary.kind === "video-copy") {
    const { copy, same = 0, folders } = plan.summary;
    if (plan.discarded) return t("videoDraft.was", { n: copy });
    if (!copy && same) return t("videoDraft.allSame", { n: same });
    return t("videoDraft.summary", { n: copy, folders }) + (same ? " " + t("videoDraft.summarySame", { n: same }) : "");
  }
  const { discarded, summary } = plan;
  if (!counts.size) return t("organize.proposal.empty");
  return [...counts].map(([op, count]) => {
    const options = { count, folders: summary.folders };
    if (op === "copy") return t(discarded ? "organize.wasCopy" : "organize.summaryCopy", options);
    if (op === "move") {
      if (!discarded && plan.read_only_moves) return t("organize.proposal.requestMoves", options) + " " + t("organize.proposal.readOnly", { n: plan.read_only_moves });
      return t(discarded ? "organize.wasMove" : "organize.summaryMove", options);
    }
    if (op === "trash") {
      if (discarded) return t("organize.wasTrash", options);
      return t(summary.kind === "cleanup" && !plan.origin ? "organize.summaryTrash" : "organize.summaryTrashChosen", options);
    }
    const label = op === "symlink" ? t("organize.proposal.symlink")
      : op === "sidecar_csv" ? t("organize.proposal.csv")
      : op === "write_xmp" || op === "xmp" ? t("approval.action.sidecar_xmp")
      : ["hardlink", "sidecar_xmp", "sidecar_json"].includes(op) ? t(`approval.action.${op}`)
      : t("organize.proposal.unknown");
    return t("organize.proposal.items", { action: label, count });
  }).join(" · ");
}

/** Count the complete plan, mounting a small page per folder instead of dropping everything past 2,000. */
function PlanTree({ plan }: { plan: Plan }) {
  const { t } = useTranslation();
  const groups = new Map<string, PlanAction[]>();
  let conflicts = 0;
  for (const a of plan.actions ?? []) {
    const dst = actionDestination(plan.id, a);
    const dir = dst.slice(0, dst.lastIndexOf("/"));
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir)!.push(a);
    if (conflictKey(a)) conflicts++;
  }
  return (
    <section data-testid="plan-tree" aria-label={t("organize.planTree")} className="org-tree text-sm">
      {conflicts > 0 && (
        <p data-testid="plan-conflicts" className="org-conflicts">{t("organize.conflictNotice", { n: conflicts })}</p>
      )}
      {grouped(groups).map((row) => row.folders
        ? <PlanGroup key={row.dir} dir={row.dir} folders={row.folders} />
        : <PlanFolder key={row.dir} dir={row.dir} list={row.list} />)}
    </section>
  );
}

type TreeRow = { dir: string; list: PlanAction[]; folders?: Array<[string, PlanAction[]]> };

/** More than a handful of folders: those that share a parent become one row (`sorted/2023`, twelve months inside),
 * in the order the plan lists them. A parent with a single folder, and a short plan, stay as they are. */
function grouped(groups: Map<string, PlanAction[]>): TreeRow[] {
  const flat = [...groups].map(([dir, list]) => ({ dir, list }));
  if (groups.size <= GROUP_ABOVE) return flat;
  const parentOf = (dir: string) => dir.slice(0, Math.max(0, dir.lastIndexOf("/")));
  const siblings = new Map<string, Array<[string, PlanAction[]]>>();
  for (const entry of groups) {
    const parent = parentOf(entry[0]);
    if (!siblings.has(parent)) siblings.set(parent, []);
    siblings.get(parent)!.push(entry);
  }
  const rows: TreeRow[] = [];
  const placed = new Set<string>();
  for (const { dir, list } of flat) {
    const parent = parentOf(dir);
    const folders = siblings.get(parent)!;
    if (!parent || folders.length < 2) rows.push({ dir, list });
    else if (!placed.has(parent)) {
      placed.add(parent);
      rows.push({ dir: parent, list: [], folders });
    }
  }
  return rows;
}

function PlanGroup({ dir, folders }: { dir: string; folders: Array<[string, PlanAction[]]> }) {
  const { t } = useTranslation();
  // the folders inside mount when the row is opened: a year of months costs one row until then
  const [open, setOpen] = useState(false);
  const files = folders.reduce((n, [, list]) => n + list.length, 0);
  return (
    <details data-testid="plan-group" className="org-group" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <FolderIcon />{dir} <span>{t("organize.groupCount", { folders: folders.length, files })}</span>
        <PlanThumbs ids={sampleIds(folders.map(([, list]) => list))} />
      </summary>
      {open && (
        <div className="org-group-body">
          {folders.map(([sub, list]) => <PlanFolder key={sub} dir={sub} label={sub.slice(dir.length + 1)} list={list} />)}
        </div>
      )}
    </details>
  );
}

function conflictKey(a: PlanAction) {
  if (a.conflict === "name_collision" || (a.conflict === "exists_diff" && a.status === "done")) return "organize.renameConflict";
  if (a.conflict === "exists_diff") return "organize.differentConflict";
  if (a.conflict === "exists_same") return "organize.sameConflict";
  return null;
}

function PlanFolder({ dir, label, list }: { dir: string; label?: string; list: PlanAction[] }) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(50);
  return (
    <details>
      <summary>
        <FolderIcon />{label ?? dir} <span>({list.length})</span>
        <PlanThumbs ids={sampleIds([list])} />
      </summary>
      <ul>
        {list.slice(0, limit).map((a) => {
          const conflict = conflictKey(a);
          return (
            <li key={a.id}>
              <bdi>{a.src_alias && a.src_alias + "/"}{a.src_rel}</bdi>
              <StudioIcon name="arrow" size={16} />
              <bdi>{a.dst_rel.slice(a.dst_rel.lastIndexOf("/") + 1)}
                {conflict && <small className="block">{t(conflict)}</small>}
              </bdi>
            </li>
          );
        })}
      </ul>
      {limit < list.length && (
        <button className="my-2 underline" type="button" onClick={() => setLimit((n) => n + 50)}>
          {t("organize.showFiles", { n: list.length - limit })}
        </button>
      )}
    </details>
  );
}

function MoveDialog({ n, readOnly, pending, onCancel, onConfirm }: { n: number; readOnly?: number; pending: boolean; onCancel: () => void; onConfirm: (text?: string) => void }) {
  const { t, i18n } = useTranslation();
  const [ack, setAck] = useState(false);
  const [text, setText] = useState("");
  const expected = `MOVE ${n}`;
  const needText = n > MOVE_TEXT_ABOVE;
  const reason = !ack
    ? { code: "CONFIRM_REQUIRED", message: t("organize.moveNeedAck") }
    : needText && text !== expected
      ? { code: "CONFIRM_TEXT_REQUIRED", message: t("organize.moveNeedText") }
      : pending
        ? { code: "BUSY", message: t("common.working") }
        : null;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="move-title" className="fixed inset-0 z-40 grid place-items-center bg-black/50" onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <div className="max-w-md space-y-4 rounded-[var(--radius-lg)] bg-[var(--surface)] p-6">
        <h2 id="move-title" className="section-heading">
          {t("organize.moveTitle")}
        </h2>
        <p>{readOnly ? t("organize.proposal.moveBody", { count: n }) : t("organize.moveBody", { n: n.toLocaleString(i18n.language) })}</p>
        {readOnly ? <p>{t("organize.proposal.readOnly", { n: readOnly })}</p> : null}
        <p className="text-sm">{t("organize.moveLimits")}</p>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} autoFocus />
          {t(readOnly ? "organize.proposal.moveAck" : "organize.moveAck")}
        </label>
        {needText && (
          <label className="flex flex-col gap-1 text-sm">
            {t("organize.moveTypeLabel", { expected })}
            <input value={text} onChange={(e) => setText(e.target.value)} className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1 font-mono" />
          </label>
        )}
        <div className="flex gap-2">
          <Button id="move-go" disabledReason={reason} onClick={() => onConfirm(needText ? text : undefined)}>
            {t("organize.moveGo")}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            {t("organize.close")}
          </Button>
        </div>
      </div>
    </div>
  );
}
