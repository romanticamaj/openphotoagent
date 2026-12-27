import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { ApiError, api, type Operation, type Preflight, type VariantView } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { DownloadControl } from "./DownloadControl";
import { RemoveModel } from "./RemoveModel";

type Props = {
  worker: string; variant: VariantView; needsConsent: boolean; operations: Operation[]; refresh: () => void;
  blocked?: string; running?: boolean; /** what people call the model */ name?: string; /** false: another page looks after it (faces) */ removable?: boolean; checked: (ready: boolean) => void;
};

export function VariantDownload({ worker, variant: v, needsConsent, operations, refresh, blocked, running, checked, name, removable = true }: Props) {
  const { t, i18n } = useTranslation();
  const [preparing, setPreparing] = useState(false);
  const check = useMutation({
    mutationFn: () => api.preflightFull("model.download", { worker_id: worker, variant: v.key }),
    retry: false, networkMode: "always",
    onSuccess: (result) => checked(result.ready),
    onError: () => checked(false),
  });
  const install = useMutation({
    mutationFn: () => api.installVariant(worker, v.key),
    retry: false, networkMode: "always", onSuccess: refresh,
    onError: () => checked(false),
  });
  const op = operations.find((o) => o.id === install.data?.operation_id) ?? operations.find((o) =>
    o.type === "model.download" && o.subject?.id === v.key && (!o.worker_id || o.worker_id === worker)
    && !["failed", "cancelled", "succeeded"].includes(o.status));
  const reset = () => { setPreparing(false); check.reset(); install.reset(); };
  const prepare = () => { setPreparing(true); check.mutate(); };
  const doctor = <Link className="model-action" to="/system/doctor">{t("nav.doctor")}</Link>;
  const problem = (issue?: { code: string; params?: Record<string, unknown> } | null) =>
    issue && t(`errors.${issue.code}.title`, { ...issue.params, defaultValue: t("modelHub.checkError") });

  if (v.installation?.status === "installed") return removable ? <RemoveModel worker={worker} variant={v} /> : null;
  if (op && !["failed", "cancelled"].includes(op.status)) {
    return <DownloadControl op={op} name={name ?? v.id} />;
  }
  if (install.isSuccess && !op) return <p role="status">{t("modelHub.queued")}</p>;
  if (running && !op) return <p role="status">{t("modelHub.downloading")}</p>;
  if (v.trust_remote_code) return <p className="model-muted">{t("modelHub.codeBlocked")}</p>;
  if (v.pin_state !== "pinned" || v.trust_remote_code !== false) return <p className="model-muted">{t("modelHub.unverified")}</p>;
  if (!["ok", "degraded"].includes(v.compat.level)) return (
    <p className="model-muted">
      {t(v.compat.level === "blocked" ? "modelHub.blocked" : "modelHub.unknownCompat")} {problem(v.compat.reasons[0])} {doctor}
    </p>
  );
  if (needsConsent) return <p className="model-muted">{t("modelHub.consentHint")}</p>;
  const error = install.error ?? check.error;
  const listed = !preparing && blocked;
  if (error || op || listed || (check.data && !check.data.ready)) {
    const denied = error instanceof ApiError && error.status === 403;
    const latest = error instanceof ApiError && error.status === 409
      ? (error.body as Partial<Preflight> | null)?.blockers?.[0] : undefined;
    const reason = listed === "DISK_INSUFFICIENT_MODELS" ? t("modelHub.noSpace")
      : listed ? t("modelHub.downloadBlocked") : problem(latest ?? check.data?.blockers[0] ?? op?.error);
    return (
      <div className="model-fallback">
        <p role="alert">{denied ? t("modelHub.permission") : reason || t("modelHub.checkError")}</p>
        {doctor}
        {!denied && <Button variant="ghost" onClick={() => { reset(); prepare(); }}>{t("modelHub.retry")}</Button>}
      </div>
    );
  }
  if (!preparing || !check.data?.ready) return (
    <Button variant="ghost" disabledReason={check.isPending ? { code: "BUSY", message: t("common.working") } : null}
      onClick={prepare}>
      {t("modelHub.prepare")}
    </Button>
  );
  return (
    <div className="model-fallback">
      <p role="status" className="tnum">
        {t("modelHub.estimate", {
          size: formatBytes(v.size_bytes, i18n.language),
          min: Math.max(1, Math.ceil(v.size_bytes / 20_000_000 / 60)),
        })}
        {v.compat.level === "degraded" && ` · ${problem(v.compat.reasons[0]) ?? t("compat.degraded")}`}
      </p>
      <Button disabledReason={install.isPending ? { code: "BUSY", message: t("common.working") } : null}
        onClick={() => install.mutate()}>{t("modelHub.confirm")}</Button>
      {!install.isPending && <Button variant="ghost" onClick={reset}>{t("modelHub.cancel")}</Button>}
    </div>
  );
}
