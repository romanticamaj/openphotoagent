import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { ApiError, api, type Plan } from "../../lib/api";
import { actionDestination } from "../mcp/ProposalWarning";

const PAGE = 50;

export function UndoReport({ plan, checking }: { plan: Plan; checking: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [limit, setLimit] = useState(PAGE);
  const refresh = () => qc.invalidateQueries({ queryKey: ["plan", plan.id] });
  const retry = useMutation({
    mutationFn: () => api.retryUndo(plan.id),
    onSuccess: refresh,
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) return refresh();
    },
  });
  const progress = plan.undo_progress;
  if (!progress || progress.state !== "blocked") return null;
  const rows = (plan.actions ?? []).filter((a) => a.status === "conflict");
  const busy = retry.isPending || checking ? { code: "BUSY", message: t("common.working") } : null;
  const explain = (code?: string | null) => code && /^[A-Z_]+$/.test(code)
    ? t(`restore.reasons.${code}`, { defaultValue: t("restore.unknown") }) : t("restore.unknown");
  const distinctReason = progress.blocker && !rows.some((row) => row.error === progress.blocker);
  const count = (n: number) => n.toLocaleString(i18n.language);
  return (
    <section aria-labelledby="restore-title" className="space-y-4 rounded-[var(--radius-lg)] border border-[var(--border)] p-4">
      <div role="alert" className="space-y-2">
        <h2 id="restore-title" className="section-heading flex items-center gap-2">
          <StudioIcon name="alert" />{t("restore.title")}
        </h2>
        <p className="tnum">{t("restore.progress", {
          restored: count(progress.restored), total: count(progress.total),
          remaining: count(Math.max(progress.conflicts, progress.total - progress.restored)),
        })}</p>
        <p className="text-sm">{t("restore.advice")}</p>
        {(distinctReason || !rows.length) && <p>{explain(progress.blocker)}</p>}
      </div>
      {rows.length > 0 && (
        <ul className="grid gap-3 text-sm">
          {rows.slice(0, limit).map((row) => (
            <li key={row.id} className="grid gap-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] p-3 [overflow-wrap:anywhere]">
              <strong>{explain(row.error)}</strong>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                <dt className="text-[var(--text-muted)]">{t("restore.source")}</dt>
                <dd><bdi translate="no">{[row.src_alias, row.src_rel].filter(Boolean).join("/")}</bdi></dd>
                <dt className="text-[var(--text-muted)]">{t("restore.output")}</dt>
                <dd><bdi translate="no">{actionDestination(plan.id, row)}</bdi></dd>
              </dl>
            </li>
          ))}
        </ul>
      )}
      {limit < rows.length && (
        <Button variant="ghost" onClick={() => setLimit((v) => v + PAGE)}>
          {t("restore.more", { n: count(Math.min(PAGE, rows.length - limit)) })}
        </Button>
      )}
      {retry.isError && <p role="alert">{t("restore.failed")}</p>}
      <div className="flex flex-wrap gap-3">
        {progress.can_retry && <Button disabledReason={busy} onClick={() => retry.mutate()}>{t("restore.retry")}</Button>}
        <Button variant="ghost" disabledReason={busy} onClick={() => void refresh()}>{t("restore.recheck")}</Button>
      </div>
    </section>
  );
}
