import type { UseQueryResult } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { ApiError, type OutputSpaceRow, type Plan } from "../../lib/api";
import { formatBytes } from "../../lib/format";

// If the estimate changed after viewing the plan, the server's refusal takes precedence until a
// successful review refresh. Dismiss only that refusal, never a stale or revoked proposal error.
export function useOutputSpace(plan: UseQueryResult<Plan>, error: unknown, reset: () => void, active: boolean) {
  const { t, i18n } = useTranslation();
  const body = error instanceof ApiError ? error.body as {
    code?: string; blockers?: Array<{ code: string; details?: OutputSpaceRow }>;
  } | null : null;
  const denied = body?.code === "PREFLIGHT_BLOCKED"
    ? body.blockers?.flatMap((b) => b.code === "DISK_INSUFFICIENT_OUTPUT" && b.details?.insufficient ? [b.details] : []) ?? []
    : [];
  const rows = new Map((plan.data?.output_space ?? []).map((row) => [row.root, row]));
  for (const row of denied) rows.set(row.root, row);
  const all = active ? Array.from(rows.values()) : [];
  const reason = all.some((x) => x.insufficient)
    ? { code: "DISK_INSUFFICIENT_OUTPUT", message: t("outputSpace.insufficient") } : null;
  const bytes = (n: number) => formatBytes(n, i18n.language);
  const retry = async () => {
    const result = await plan.refetch();
    if (denied.length && result.isSuccess) reset();
  };
  const view = all.length > 0 && (
    <section aria-label={t("outputSpace.heading")} className="grid gap-2 rounded-[var(--radius-lg)] border border-[var(--border)] p-4 text-sm">
      <strong className="flex items-center gap-2"><StudioIcon name="folder" />{t("outputSpace.heading")}</strong>
      {all.map((row) => (
        <div key={row.root} className="tnum flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <bdi className="break-all font-medium" translate="no">{row.root}</bdi>
          <span>{t("outputSpace.estimate", { size: bytes(row.required_bytes) })}</span>
          {row.shared_required_bytes != null && (
            <span className="text-[var(--text-muted)]">{t("outputSpace.shared", { size: bytes(row.shared_required_bytes) })}</span>
          )}
          {row.queued_bytes > 0 && <span>{t("outputSpace.reserved", { size: bytes(row.queued_bytes) })}</span>}
          <span data-volatile className={row.insufficient ? "font-semibold" : undefined}>
            {row.insufficient && <StudioIcon name="alert" size={16} />}
            {row.free_bytes == null ? t("outputSpace.unknown") : t("outputSpace.free", { size: bytes(row.free_bytes) })}
          </span>
        </div>
      ))}
      {reason && <p role="alert" className="org-conflicts">{reason.message}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[var(--text-muted)]">{t("outputSpace.report")}</p>
        <Button variant="ghost" onClick={() => void retry()} disabledReason={plan.isFetching ? { code: "BUSY", message: t("common.working") } : null}>
          {t("outputSpace.retry")}
        </Button>
      </div>
    </section>
  );
  return { view, reason, refused: denied.length > 0 };
}
