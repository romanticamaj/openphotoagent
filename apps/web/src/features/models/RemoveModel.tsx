// Take an installed model off this computer (MDL-UI-024): asked first, with what it frees and what it means.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { ApiError, api, type Preflight, type VariantView } from "../../lib/api";
import { formatBytes } from "../../lib/format";

export function RemoveModel({ worker, variant: v }: { worker: string; variant: VariantView }) {
  const { t, i18n } = useTranslation();
  const cache = useQueryClient();
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.removeInstallation(worker, v.installation!.id),
    retry: false,
    onSuccess: () => setAsking(false),
    onSettled: () => Promise.all(["operations", "recommendation", "models", "model"].map((key) => cache.invalidateQueries({ queryKey: [key] }))),
  });
  if (v.installation?.status !== "installed") return null;
  if (remove.isSuccess) return <p role="status">{t("modelHub.removing")}</p>;
  const blocker = remove.error instanceof ApiError ? (remove.error.body as Partial<Preflight> | null)?.blockers?.[0] : undefined;
  if (!asking) return <Button variant="ghost" aria-label={t("modelHub.removeOf", { name: v.id })} onClick={() => { remove.reset(); setAsking(true); }}>{t("modelHub.remove")}</Button>;
  return (
    <div role="group" aria-label={t("modelHub.removeAsk", { name: v.id })} className="download-ask">
      <p>{t(v.assignment ? "modelHub.removeActive" : "modelHub.removeMeans", { size: formatBytes(v.size_bytes, i18n.language) })}</p>
      {remove.isError ? (
        <p role="alert">{blocker ? t(`errors.${blocker.code}.title`, { ...blocker.params, defaultValue: t("modelHub.actionFailed") }) : t("modelHub.actionFailed")}</p>
      ) : null}
      <Button disabledReason={remove.isPending ? { code: "BUSY", message: t("common.working") } : null} onClick={() => remove.mutate()}>{t("modelHub.removeYes")}</Button>
      <Button variant="ghost" autoFocus onClick={() => setAsking(false)}>{t("modelHub.cancel")}</Button>
    </div>
  );
}
