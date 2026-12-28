// The card that stays in the corner on every page while photos are being added or organized (ADR-0029). Users could
// not tell whether anything was happening when progress lived only behind the Activity button: the most common
// complaint about the photo apps we studied, too. It answers four questions: how far along, which folders, which
// photo right now, and what the AI just found.
import { createPortal } from "react-dom";
import { readOnlyDemo } from "../../lib/demo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, mediaUrl, type AnalysisStatus } from "../../lib/api";
import { etaText, formatDuration } from "../../lib/format";
import { useActivity } from "./ActivityHost";
import type { Op } from "./model";

const STAGES = ["scan", "job.label", "face.cluster", "output.apply", "output.undo"];
const LIVE = ["running", "queued", "waiting", "paused", "pausing"];
const REFRESH_MS = 5000;
const DETAIL_MS = 1500;
const DONE_MARK = "✓ ";

type Progress = { done?: number; total?: number };
const progressOf = (o: Op) => (o.progress ?? {}) as Progress;
type Stage = { type: string; done: number; total: number; eta: Op["eta"]; started?: string | null; /** worked, pauses left out: the server's own clock */ active?: number; paused?: boolean };

/** Several folders can be in the same stage: one bar for the stage, the folders listed underneath. */
export function stagesOf(ops: Op[]): Stage[] {
  return STAGES.flatMap((type) => {
    const list = ops.filter((o) => o.type === type);
    if (!list.length) return [];
    // an organize that asks no model (依日期) is 「整理」, not 「AI 分析」 (ACT-020, OP-025)
    const noAi = type === "job.label" && list.every((o) => (o.subject as { uses_ai?: boolean } | undefined)?.uses_ai === false);
    const sum = (f: (p: Progress) => number | undefined) => list.reduce((n, o) => n + (f(progressOf(o)) ?? 0), 0);
    const run = list.find((o) => o.status === "running");
    return [
      {
        type: noAi ? "job.organize" : type,
        done: sum((p) => p.done),
        total: sum((p) => p.total),
        eta: list.find((o) => o.status === "running" && o.eta)?.eta ?? null,
        started: (run as { started_at?: string | null } | undefined)?.started_at ?? null,
        active: run?.active_ms,
        paused: list.every((o) => o.status === "paused"),
      },
    ];
  });
}

/** What a stage with no count yet is waiting for (ACT-019): only an analysis loads the AI model. */
export function waitNoteKey(type: string, scanning: boolean): string {
  if (type === "scan") return "dock.scanning";
  if (scanning) return "dock.waitingScan";
  return type === "job.label" ? "dock.preparing" : "dock.waiting";
}

/** The card's title and closing note say what is running (ACT-UI-020): photos only 「陸續出現」 while a scan or an
 * analysis runs; an undo puts files back, an apply writes them. */
export function dockCopy(stages: Stage[], videos = false): { title: string; note: string } {
  const types = stages.map((s) => s.type);
  // nothing is being written while it is paused, and the card said it was (ACT-030)
  if (types.length > 0 && stages.every((s) => s.paused)) return { title: "dock.titlePaused", note: "dock.pausedNote" };
  if (types.length > 0 && types.every((x) => x === "output.undo")) return { title: "dock.titleUndo", note: "dock.undoNote" };
  if (types.length > 0 && types.every((x) => x === "output.apply" || x === "output.undo")) return { title: videos ? "dock.titleVideo" : "dock.title", note: "dock.applyNote" };
  return { title: "dock.title", note: "dock.keepUsing" };
}

/** Nothing runs in the read-only demo, so its sidebar has no card (ADR-0076). */
export function ProgressDock() {
  return readOnlyDemo() ? null : <Dock />;
}

function Dock() {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const qc = useQueryClient();
  const ops = (useActivity().data ?? []).filter((o) => STAGES.includes(o.type) && LIVE.includes(o.status));
  const stages = stagesOf(ops);
  const [small, setSmall] = useState(false);
  const [finished, setFinished] = useState<number | null>(null);
  const analysed = useRef<number | null>(null);
  const busy = ops.length > 0;
  const analysing = stages.some((s) => s.type === "job.label");
  const detail = useQuery({
    queryKey: ["analysis-status", i18n.language],
    queryFn: () => api.analysisStatus(i18n.language),
    enabled: analysing && !small,
    refetchInterval: DETAIL_MS,
  });

  const label = stages.find((s) => s.type === "job.label");
  if (label) analysed.current = Math.max(label.total, analysed.current ?? 0);
  const labelIds = useRef(new Set<string>()); // the analyses seen, to read their final count (ACT-014)
  for (const o of ops) if (o.type === "job.label") labelIds.current.add(o.id);
  useEffect(() => {
    if (busy) {
      setFinished(null);
      // photos appear while the scan runs (IMP-006)
      const h = setInterval(() => void qc.invalidateQueries({ queryKey: ["timeline"] }), REFRESH_MS);
      return () => clearInterval(h);
    }
    if (analysed.current !== null) {
      const seen = analysed.current;
      const ids = new Set(labelIds.current);
      analysed.current = null;
      labelIds.current = new Set();
      void qc.invalidateQueries({ queryKey: ["timeline"] });
      if (seen > 0) setFinished(seen);
      else {
        // it ended before the card saw its count: the analysis's own final count says whether anything was new (ACT-014)
        void api
          .operations("status=all&type=job.label")
          .then((all) => {
            const total = all.filter((o) => ids.has(o.id)).reduce((n, o) => n + (progressOf(o as unknown as Op).total ?? 0), 0);
            setFinished(total);
          })
          .catch(() => setFinished(0));
      }
    }
    return undefined;
  }, [busy, qc]);

  if (finished !== null) {
    // on a phone the sidebar is a closed drawer: nobody heard that it was done, nor what comes next (ACT-031)
    const phone = typeof matchMedia === "function" && matchMedia("(max-width: 720px)").matches;
    const card = (
      <aside data-testid="progress-dock" aria-label={t("dock.label")} className="progress-dock">
        <p className="font-semibold">
          <span aria-hidden="true" style={{ color: "var(--success)" }}>{DONE_MARK}</span>
          {finished ? t("dock.doneCount", { n: finished.toLocaleString(i18n.language) }) : t("dock.nothingNew")}
        </p>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Link to="/" className="touch-row underline">{t("dock.seePhotos")}</Link>
          {finished ? <Link to="/organize" className="touch-row underline">{t("dock.organize")}</Link> : null}
          <button type="button" className="touch-row ml-auto underline" onClick={() => setFinished(null)}>{t("dock.close")}</button>
        </div>
      </aside>
    );
    return phone ? createPortal(<div role="status" className="dock-phone" onClick={(e) => { if ((e.target as Element).closest("a")) setFinished(null); }}>{card}</div>, document.body) : card;
  }
  if (!busy) return null;
  const pctOf = (s: Stage) => (s.total ? Math.round((100 * s.done) / s.total) : 0);
  const lead = stages.find((s) => s.total) ?? stages[0];
  if (small) {
    return (
      <aside data-testid="progress-dock" aria-label={t("dock.label")} className="progress-dock progress-dock-small">
        <button type="button" onClick={() => setSmall(false)} className="flex w-full justify-between gap-3">
          <span>{t(`dock.stage.${lead.type}`)}</span>
          <span className="tnum">{t("common.percent", { n: pctOf(lead) })}</span>
        </button>
      </aside>
    );
  }
  const num = (n: number) => n.toLocaleString(i18n.language);
  const held = ops.map((o) => (o.status === "paused" ? (o.subject as { run_of?: string } | undefined)?.run_of : undefined)).find(Boolean);
  const copy = dockCopy(stages, ops.every((o) => (o.subject as { media?: string } | undefined)?.media === "video"));
  return (
    <aside data-testid="progress-dock" aria-label={t("dock.label")} className="progress-dock">
      <div className="flex items-center justify-between">
        <p className="font-semibold">{t(copy.title)}</p>
        <button type="button" className="text-sm underline" onClick={() => setSmall(true)}>{t("dock.minimize")}</button>
      </div>
      {stages.map((s) => {
        const eta = s.eta ? etaText(s.eta, i18n.language) : null;
        // how long it has been, and the time left once there is one (ETA-031, invariant 9)
        const worked = s.active ?? (s.started ? Math.max(0, now - Date.parse(s.started)) : null);
        const elapsed = worked !== null ? formatDuration(worked, i18n.language) : null;
        const timing = [elapsed ? t("dock.elapsed", { elapsed }) : null, eta ?? (s.total && s.done < s.total && !s.paused ? t("dock.estimating") : null)].filter(Boolean).join(" · ");
        return (
          <div key={s.type} className="space-y-1">
            <div className="flex justify-between gap-3 text-sm">
              <span className="shrink-0 whitespace-nowrap">{t(`dock.stage.${s.type}`)}</span>
              <span className="tnum text-[var(--text-muted)]">
                {s.total ? `${num(s.done)} / ${num(s.total)}` : null}
              </span>
            </div>
            <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pctOf(s)} aria-label={t(`dock.stage.${s.type}`)} className="h-1.5 w-full overflow-hidden rounded bg-[var(--surface-2)]">
              <div className="op-fill h-full rounded bg-[var(--accent)]" style={{ transform: `scaleX(${pctOf(s) / 100})`, transformOrigin: "left" }} />
            </div>
            {!s.total ? (
              // its own line: beside the stage name it squeezed both (ACT-011)
              <p className="text-xs text-[var(--text-muted)]">{t(waitNoteKey(s.type, stages.some((x) => x.type === "scan")))}</p>
            ) : null}
            {timing ? <p className="tnum text-xs text-[var(--text-muted)]">{timing}</p> : null}
          </div>
        );
      })}
      {detail.data ? <Detail status={detail.data} /> : null}
      <p className="text-xs text-[var(--text-muted)]">{t(copy.note)}</p>
      {held ? <Link to="/plans/$planId" params={{ planId: held }} className="text-sm underline">{t("dock.backToPlan")}</Link> : null}
    </aside>
  );
}

function Detail({ status }: { status: AnalysisStatus }) {
  const { t, i18n } = useTranslation();
  const num = (n: number) => n.toLocaleString(i18n.language);
  const now = status.current[0];
  const last = status.recent[0];
  const base = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);
  const state = (j: AnalysisStatus["jobs"][number]) => (j.state === "analysing" ? `${num(j.done)} / ${num(j.total)}` : t(`dock.state.${j.state}`));
  return (
    <>
      {now ? (
        <div className="dock-photo">
          <img src={mediaUrl(now.asset_id, "t256", now.ch)} alt="" />
          <div className="min-w-0">
            <p className="text-xs text-[var(--text-muted)]">{t("dock.now")}</p>
            <p className="truncate text-sm">{base(now.rel)}</p>
          </div>
        </div>
      ) : null}
      {last ? (
        <div className="dock-photo">
          <img src={mediaUrl(last.asset_id, "t256", last.ch)} alt="" />
          <div className="min-w-0">
            <p className="text-xs text-[var(--text-muted)]">
              {t("dock.latest")}
              {last.category_name ? ` · ${last.category_name}` : ""}
            </p>
            <p className="dock-caption text-sm">{last.caption ?? base(last.rel)}</p>
          </div>
        </div>
      ) : null}
      {status.jobs.length > 0 ? (
        <ul aria-label={t("dock.folders")} className="dock-folders">
          {status.jobs.map((j) => (
            <li key={j.job_id}>
              <span className="truncate">{j.folder}</span>
              <span className="tnum flex-none text-[var(--text-muted)]">
                {state(j)}
                {j.failed ? ` · ${t("dock.failed", { n: num(j.failed) })}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const h = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(h);
  }, []);
  return now;
}
