// Activity Center wiring (06 §6.1): top-bar indicator, ⌘J drawer, row actions (resume / cancel with modes),
// and the recovery card after a restart (OP-006).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { Collapse } from "../../components/Presence";
import { StudioIcon } from "../../components/StudioIcon";
import { ApiError, api, type Operation } from "../../lib/api";
import { formatDuration } from "../../lib/format";
import { loadLanguage } from "../../lib/i18n";
import { ActivityCenter } from "./ActivityCenter";
import { fromApi, indicatorState, needsYou, type Op, opTypeKey, opModelId, worthListing } from "./model";

// its words and its question are only needed while something downloads
const DownloadControl = lazy(() => import("../models/DownloadControl").then((m) => ({ default: m.DownloadControl })));

export function useActivity() {
  return useQuery({
    queryKey: ["operations", "active"],
    queryFn: async () => (await api.operations("status=active")).map((o) => fromApi(o as unknown as Op)),
    refetchInterval: 1000,
  });
}

/** Plans waiting for approval are finished operations, so the active list never has them (ACT-UI-028). */
export function useNeedsYou() {
  return useQuery({
    queryKey: ["operations", "needs-you"],
    queryFn: async () => needsYou((await api.operations("status=all&limit=40")) as unknown as Op[]),
    refetchInterval: 5000,
  });
}

export function ActivityButton({ onToggle, expanded = false }: { onToggle: () => void; expanded?: boolean }) {
  const { t } = useTranslation();
  const ops = useActivity().data ?? [];
  const ind = indicatorState(ops);
  const waiting = useNeedsYou().data?.length ?? 0;
  // what waits for the person comes first in the name; 「沒有活動」 beside it would contradict it
  const says = [waiting ? t("activity.needsYouCount", { n: waiting }) : "", waiting && ind.state === "idle" ? "" : t(ind.labelKey)].filter(Boolean).join("、");
  return (
    <button data-testid="activity-button" type="button" aria-expanded={expanded} onClick={onToggle} aria-label={`${t("activity.open")}：${says}`} className="ml-auto flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-sm hover:bg-[var(--surface-2)]">
      <span style={{ color: `var(${ind.token})` }} data-activity={ind.state}>
        <StudioIcon name={ind.state === "paused" ? "pause" : ind.state === "interrupted" || ind.state === "failed" ? "alert" : "heart"} title={t(ind.labelKey)} size={19} />
      </span>
      {/* the button's aria-label already says the count. Before the word: on a phone the word (the last span) is hidden and the count stays */}
      {waiting ? <span className="activity-badge tnum">{waiting}</span> : null}
      <span>{t("activity.open")}</span>
    </button>
  );
}

export function ActivityDrawer({ open, setOpen }: { open: boolean; setOpen: (v: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const nav = useNavigate();
  // The closed drawer still owns Ctrl+J. Bring in the full error messages on the first open.
  const language = i18n.language;
  const ready = Boolean(i18n.getResource(language, "translation", "errors"));
  const messages = useQuery({
    queryKey: ["activity-messages", language],
    queryFn: async () => { await loadLanguage(language); return true; },
    enabled: open && !ready,
    staleTime: Infinity,
  });
  const ops = useActivity().data ?? [];
  const [cancelling, setCancelling] = useState<Op | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["operations"] });
  const resume = useMutation({ mutationFn: (id: string) => api.resumeOp(id), onSuccess: refresh });
  const cancel = useMutation({ mutationFn: (id: string) => api.cancelOp(id), onSuccess: refresh });
  const DAY_MS = 24 * 3600 * 1000;
  const recent = useQuery({
    queryKey: ["operations", "recent"],
    queryFn: async () => {
      const done = (await api.operations("status=all&limit=40")).filter((o) => ["succeeded", "failed", "cancelled"].includes(String(o.status)) && worthListing(o));
      const today = done
        .filter((o) => {
          const f = (o as { finished_at?: string | null }).finished_at;
          return f && Date.now() - new Date(f).getTime() < DAY_MS;
        })
        .slice(0, 10);
      // a plan still waiting for approval stays, however long ago it was made (ACT-UI-027)
      return [...needsYou(done as unknown as Op[]).filter((o) => !today.includes(o as never)), ...today];
    },
    enabled: open,
  });
  // what has just started, stopped or ended changes that list too: with the drawer open it was read once, and a plan
  // already carried out stayed 「整理中」 (ACT-UI-037)
  const standing = ops.map((o) => `${o.id} ${o.status}`).join(",");
  useEffect(() => {
    if (open) void qc.invalidateQueries({ queryKey: ["operations", "recent"] });
  }, [open, qc, standing]);
  return (
    <>
      <ActivityCenter
        open={open && (ready || messages.isSuccess || messages.isError)}
        ops={ops}
        recent={(recent.data ?? []) as never}
        onClose={() => setOpen(false)}
        onToggle={() => setOpen(!open)}
        onOpenVideoDraft={(id) => {
          setOpen(false);
          void nav({ to: "/videos", search: { prepare: id } });
        }}
        onOpenPlan={(planId) => {
          setOpen(false);
          void nav({ to: "/plans/$planId", params: { planId } });
        }}
        actions={(op) => opModelId(op) ? (
          <Suspense fallback={null}>
            <DownloadControl bare op={op as unknown as Operation} />
          </Suspense>
        ) : (
          <span className="flex gap-2">
            {["paused", "interrupted"].includes(op.status) && (
              <button type="button" className="text-sm underline" onClick={() => resume.mutate(op.id)}>
                {t("activity.resume")}
              </button>
            )}
            {["running", "queued", "waiting"].includes(op.status) && (
              <button type="button" className="text-sm underline" onClick={() => (op.type === "job.label" ? setCancelling(op) : cancel.mutate(op.id))}>
                {t("activity.cancel")}
              </button>
            )}
          </span>
        )}
      />
      {cancelling && <CancelDialog op={cancelling} onDone={() => (setCancelling(null), refresh())} />}
    </>
  );
}

/** graceful waits for the current batch; immediate gives leases back, confirming when > 1 min of work is lost. */
function CancelDialog({ op, onDone }: { op: Op; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const [discard, setDiscard] = useState<{ n: number; discard_s: number } | null>(null);
  const go = useMutation({
    mutationFn: async ({ mode, confirm }: { mode: "graceful" | "immediate"; confirm?: boolean }) => {
      try {
        await api.cancelJobMode(op.id, mode, confirm);
        onDone();
      } catch (e) {
        const b = e instanceof ApiError ? (e.body as { code?: string; n?: number; discard_s?: number } | null) : null;
        if (b?.code === "CANCEL_DISCARDS_WORK") setDiscard({ n: b.n ?? 0, discard_s: b.discard_s ?? 0 });
        else throw e;
      }
    },
  });
  const busy = go.isPending ? { code: "BUSY", message: t("common.working") } : null;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="cancel-h" className="fixed inset-0 z-50 grid place-items-center bg-black/50" onKeyDown={(e) => e.key === "Escape" && onDone()}>
      <div className="max-w-md space-y-4 rounded-[var(--radius-lg)] bg-[var(--surface)] p-6">
        <h2 id="cancel-h" className="section-heading">{t("activity.cancelTitle")}</h2>
        {discard ? (
          <>
            <p>{t("activity.discard", { n: discard.n, time: formatDuration(discard.discard_s * 1000, i18n.language) })}</p>
            <div className="flex gap-2">
              <Button disabledReason={busy} onClick={() => go.mutate({ mode: "immediate", confirm: true })}>
                {t("activity.confirmImmediate")}
              </Button>
              <Button variant="ghost" onClick={onDone}>
                {t("activity.keep")}
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-2">
            <Button autoFocus disabledReason={busy} onClick={() => go.mutate({ mode: "graceful" })}>
              {t("activity.graceful")}
            </Button>
            <Button variant="ghost" disabledReason={busy} onClick={() => go.mutate({ mode: "immediate" })}>
              {t("activity.immediate")}
            </Button>
            <Button variant="ghost" onClick={onDone}>
              {t("activity.keep")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** After a restart: what was interrupted, resumed automatically or waits for the person (OP-006, ACT-004). */
export function RecoveryCard({ onReview }: { onReview: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [dismissed, setDismissed] = useState(false);
  const ops = (useActivity().data ?? []).filter((o) => o.status === "interrupted" || o.auto_resumed);
  const drop = useMutation({
    mutationFn: async () => {
      for (const o of ops.filter((x) => x.status === "interrupted")) await api.cancelOp(o.id);
    },
    onSuccess: () => {
      setDismissed(true);
      void qc.invalidateQueries({ queryKey: ["operations"] });
    },
  });
  const resumeAll = useMutation({
    mutationFn: async () => {
      for (const o of ops.filter((x) => x.status === "interrupted")) await api.resumeOp(o.id);
    },
    onSuccess: () => {
      setDismissed(true);
      void qc.invalidateQueries({ queryKey: ["operations"] });
    },
  });
  if (ops.length === 0) return null;
  return (
    // dismissed, it gives its height back in a short move instead of letting the page jump (MOTION-033)
    <Collapse open={!dismissed}>
    <section data-testid="recovery-card" aria-labelledby="recovery-h" className="m-4 space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <h2 id="recovery-h" className="font-semibold">{t("activity.recoveryTitle", { n: ops.length })}</h2>
      <ul className="text-sm">
        {ops.map((o) => {
          // what it was and where, and what 「全部繼續」 does to it (ACT-009)
          const key = opTypeKey(o);
          const folder = (o.subject as { folder?: string } | undefined)?.folder;
          const name = t(`activity.type.${key}`, { defaultValue: o.type });
          return (
            <li key={o.id}>
              {folder ? t("activity.inFolder", { name, folder }) : name} · {o.auto_resumed ? t("activity.autoResumed") : t(`activity.status.${o.status}`)}
              {o.status === "interrupted" ? (
                <span className="block text-xs text-[var(--text-muted)]">{t(`activity.resumeMeans.${key}`, { defaultValue: t("activity.resumeMeans.default") })}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="flex gap-2">
        <Button disabledReason={resumeAll.isPending ? { code: "BUSY", message: t("common.working") } : null} onClick={() => resumeAll.mutate()}>
          {t("activity.resumeAll")}
        </Button>
        <Button variant="ghost" onClick={onReview}>
          {t("activity.review")}
        </Button>
        <Button variant="ghost" onClick={() => drop.mutate()}>
          {t("activity.noThanks")}
        </Button>
      </div>
    </section>
    </Collapse>
  );
}
