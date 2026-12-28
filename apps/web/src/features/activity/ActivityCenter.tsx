import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { groupOps, needsYou, type Op, opModelId, opStatusKey, opTypeKey, planStateKey } from "./model";
import { OperationProgress } from "./OperationProgress";
import { MOTION, usePresence } from "../../lib/motion";
import { PanelClose } from "../../components/PanelClose";
import { formatDate } from "../../lib/dates";

/** 06 §6.1 Activity Center drawer: operations grouped by worker × lane; failed rows show the problem's fixes. */
export function ActivityCenter({
  open,
  ops,
  onClose,
  onToggle,
  onFix,
  actions,
  onOpenPlan,
  onOpenVideoDraft,
  recent = [],
}: {
  open: boolean;
  ops: Op[];
  recent?: Array<Pick<Op, "id" | "type" | "status"> & { subject?: unknown; finished_at?: string | null }>;
  onClose: () => void;
  onToggle?: () => void;
  onFix?: (op: Op, fixId: string) => void;
  actions?: (op: Op) => ReactNode;
  onOpenPlan?: (planId: string) => void;
  onOpenVideoDraft?: (operationId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        // not behind a modal dialog (the Lightbox): it opened where no key reached it (ACT-UI-026)
        if (open || !document.querySelector('[aria-modal="true"], dialog[open]')) onToggle?.();
      }
      if (e.key === "Escape" && open) onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose, onToggle]);
  // the keyboard goes in as it opens and back to 「活動」 as it closes: 15 Tabs to the first row, and Esc dropped
  // focus on the page (audit round 132, ACT-024)
  const box = useRef<HTMLElement>(null);
  const was = useRef(false);
  const shown = usePresence(open, MOTION.base); // it leaves as it came (MOTION-030)
  useEffect(() => {
    if (open && !was.current) box.current?.focus();
    if (!open && was.current) {
      const a = document.activeElement;
      // the drawer is still there while it leaves: what has the focus inside it is as good as gone
      if (!a || a === document.body || !document.contains(a) || box.current?.contains(a)) document.querySelector<HTMLElement>('[data-testid="activity-button"]')?.focus();
    }
    was.current = open;
  }, [open]);
  if (!shown.mounted) return null;
  type Row = (typeof recent)[number];
  const opName = (op: Row | Op) => {
    const type = t(`activity.type.${opTypeKey(op)}`, { defaultValue: op.type });
    const model = opModelId(op);
    return model ? `${type} · ${t(`models.names.${model}`, { defaultValue: model })}` : type;
  };
  /** one finished or waiting row: what it was, which plan, how many and where to, and a way back to it */
  const row = ({ op, times }: { op: Row; times: number }) => {
      const sub = (op.subject ?? {}) as { plan_id?: string; photos?: number; written?: number; target?: string; plan_kind?: string; reviews_pending?: number };
      // what kind of plan (ACT-026): a copy and a 依日期 plan read alike
      const kind = sub.plan_kind ? t(`activity.planKind.${sub.plan_kind}`, { defaultValue: "" }) : "";
      // in the user's words (ACT-UI-023): 「掃描／套用／復原」 alone named the machinery, not what happened
      const plain = PLAIN[opTypeKey(op)];
      const typeName = plain ? t(`activity.recentType.${plain}`) : opName(op);
      const name = times > 1 ? t("activity.repeated", { name: typeName, n: times }) : typeName;
      const planState = planStateKey(op);
      // which plan, how many and where to, and a way back to it (ACT-022)
      const detail = `${kind ? ` · ${kind}` : ""}${sub.photos != null ? ` · ${t(sub.written != null ? (sub.target ? "activity.planPartTo" : "activity.planPartN") : sub.target ? "activity.planTo" : "activity.planN", { n: sub.photos, done: sub.written, target: sub.target })}` : ""}${sub.reviews_pending ? ` · ${t("organize.stillToAnswer", { n: sub.reviews_pending })}` : ""}`;
      const when = (
        <span className="tnum whitespace-nowrap text-xs text-[var(--text-muted)]">
          {planState ? t(planState, { defaultValue: op.status }) : t(`activity.status.${opStatusKey(op)}`, { defaultValue: op.status })}
          {op.finished_at ? <>{" · "}<time dateTime={op.finished_at}><span className="whitespace-nowrap">{formatDate(op.finished_at, "time", i18n.language)}</span></time></> : ""}
        </span>
      );
      return (
        <li key={op.id}>
          {op.type === "video.copy.prepare" && onOpenVideoDraft ? (
            <button type="button" className="recent-row" onClick={() => onOpenVideoDraft(op.id)}>
              <span>{name}</span>{when}
            </button>
          ) : sub.plan_id && onOpenPlan ? (
            <button type="button" className="recent-row" onClick={() => onOpenPlan(sub.plan_id!)}>
              <span>{name}{detail}</span>
              {when}
            </button>
          ) : (
            <span className="flex justify-between gap-2">
              <span>{name}{detail}</span>
              {when}
            </span>
          )}
        </li>
      );
  };
  // a plan waiting for the person is the most important thing here (ACT-UI-027): its own group, above the rest
  const waiting = needsYou(recent);
  // …and only there: a plan the server says is still a draft is not finished (ACT-UI-030). A row from a server that
  // does not say where its plan stands stays in the list below as before
  const stillDraft = new Set(waiting.filter((op) => (op.subject as { plan_status?: string } | undefined)?.plan_status === "draft"));
  // nor is one that is being carried out: its run is above, paused or not (ACT-UI-038)
  const running = new Set(ops.map((op) => (op.subject as { run_of?: string } | undefined)?.run_of).filter(Boolean));
  const finished = oneRowPerPlan(recent).filter((op) => !stillDraft.has(op) && !running.has((op.subject as { plan_id?: string } | undefined)?.plan_id));
  return (
    <aside ref={box} tabIndex={-1} role="dialog" aria-modal="false" aria-label={t("activity.title")} className="activity-center" data-exiting={shown.exiting || undefined} inert={shown.exiting || undefined}>
      <h2 className="section-heading">{t("activity.title")}</h2>
      {waiting.length > 0 ? (
        <section role="region" aria-labelledby="needs-you-h" className="needs-you">
          <h3 id="needs-you-h" className="text-xs font-semibold">{t("activity.needsYou")}</h3>
          <ul aria-labelledby="needs-you-h" className="space-y-1 text-sm">
            {waiting.map((op) => row({ op, times: 1 }))}
          </ul>
        </section>
      ) : null}
      {ops.length === 0 ? <p className="text-[var(--text-muted)]">{t("activity.empty")}</p> : null}
      {groupOps(ops).map((g) => (
        <section key={g.key} aria-label={g.key}>
          <h3 className="text-xs text-[var(--text-muted)]">{t(`activity.group.${g.key}`, { defaultValue: g.key })}</h3>
          <ul>
            {g.ops.map((op) => (
              <li key={op.id} data-op={op.id}>
                {op.type === "video.copy.prepare" && onOpenVideoDraft ?
                  <button type="button" className="underline" onClick={() => onOpenVideoDraft(op.id)}>{t("activity.type.video.copy.prepare")}</button> :
                  <span>{opName(op)}</span>}
                <OperationProgress op={op} variant="compact" />
                {op.auto_resumed ? <span className="text-xs text-[var(--text-muted)]">{t("activity.autoResumed")}</span> : null}
                {op.status === "waiting" && op.error ? (
                  <p role="status" className="text-sm">{t(`errors.${op.error.code}.title`, { ...(op.error as { params?: object }).params, defaultValue: op.error.code })}</p>
                ) : null}
                {actions?.(op)}
                {op.status === "failed" && op.error ? (
                  <div role="group" aria-label={t(`errors.${op.error.code}.title`, { defaultValue: op.error.code })}>
                    <p>{t(`errors.${op.error.code}.message`, { defaultValue: op.error.code })}</p>
                    {(op.error.fixes ?? []).map((f) => (
                      <button key={f.id} type="button" onClick={() => onFix?.(op, f.id)}>
                        {t(`fix.${f.id}`, { defaultValue: f.id })}
                      </button>
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {finished.length > 0 ? (
        // what just finished stays visible: the drawer went blank the moment a job ended (ACT-008)
        <section aria-labelledby="recent-h" className="space-y-1">
          <h3 id="recent-h" className="text-xs text-[var(--text-muted)]">{t("activity.recent")}</h3>
          <ul aria-labelledby="recent-h" className="space-y-1 text-sm">
            {repeatsAsOne(finished).map(row)}
          </ul>
        </section>
      ) : null}
      {/* after the rows, so the first Tab still lands on the first row (ACT-024); drawn in the top corner (ACT-UI-025) */}
      <PanelClose className="activity-close" label={t("activity.close")} onClose={onClose} />
    </aside>
  );
}

type Recent = Pick<Op, "type"> & { subject?: unknown };
const PLAIN: Record<string, string> = { scan: "scan", "output.apply": "apply", "output.undo": "undo" };

/** Four scans in a row were four identical rows (ACT-UI-023): one row, the newest, with how many times. */
export function repeatsAsOne<T extends Recent & { status?: string }>(ops: T[]): Array<{ op: T; times: number }> {
  const out: Array<{ op: T; times: number }> = [];
  for (const op of ops) {
    const last = out[out.length - 1];
    if (last && op.type === "scan" && last.op.type === "scan" && last.op.status === op.status) last.times++;
    else out.push({ op, times: 1 });
  }
  return out;
}

/** A plan and the job that made it were two rows (ACT-023): the job's row names the plan, so the plan's goes. */
export function oneRowPerPlan<T extends Recent>(ops: T[]): T[] {
  const named = new Set(ops.map((o) => (o.subject as { plan_id?: string } | undefined)?.plan_id).filter(Boolean));
  return ops.filter((o) => !(o.type === "output.plan" && named.has((o.subject as { id?: string } | undefined)?.id)));
}
