import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { ApiError, api, type ModelMode, type ModelView, type VariantView } from "../../lib/api";

export function AssignmentStatus({ variant: v, compact }: { variant: VariantView; compact?: boolean }) {
  const { t } = useTranslation();
  if (v.verification === "corrupt" || v.verification === "checking") {
    return <span className="model-restricted">{t(`modelSelection.${v.verification}`)}</span>;
  }
  if (v.assignment) {
    const labels = compact ? v.id : v.assignment.tasks.map((key) => t("modelSelection." + key)).join(" · ");
    return <span className="model-assigned">{t("modelSelection.active")} · {labels} · {v.assignment.device || t("modelSelection.auto")}</span>;
  }
  if (v.installation?.status !== "installed") return null;
  if (compact) return <span>{t("models.installedBadge")}</span>;
  return <span>{t(`modelSelection.${v.verification === "verified" ? "verified" : v.pin_state === "pinned" && v.trust_remote_code === false ? "unknown" : "noDigest"}`)}</span>;
}

const errorLabels: Record<string, string> = {
  MODEL_SELECTION_BUSY: "busy", MODEL_SELECTION_STALE: "stale", MODEL_VERIFICATION_FAILED: "invalid",
  RUNTIME_NOT_INSTALLED: "runtime", MODEL_PREFERENCE_FAILED: "save", MODEL_UNSUPPORTED: "unsupported",
};

function available(v: VariantView) {
  return v.installation?.status === "installed" && v.verification === "verified" && v.trust_remote_code === false
    && v.pin_state === "pinned" && v.runtime === "llama.cpp" && Boolean(v.selection_modes?.length);
}

export function ModelAssignment({ worker, model }: { worker: string; model: ModelView }) {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const [requestId, setRequestId] = useState<string>();
  const [choice, setChoice] = useState<{ key: string; mode: ModelMode }>();
  const candidates = model.variants.filter(available);
  const active = candidates.find((v) => v.assignment);
  const v = candidates.find((item) => item.key === choice?.key) ?? active ?? candidates[0];
  const mode = v && choice?.key === v.key ? choice.mode : v?.assignment?.mode ?? v?.selection_modes?.[0];
  const status = useQuery({
    queryKey: ["model-selection", worker, requestId],
    queryFn: () => api.modelSelection(worker, requestId),
    retry: false,
    enabled: model.kind === "vlm" && model.variants.some((item) => item.verification && item.verification !== "unknown"),
    refetchInterval: (q) => q.state.data?.request?.status === "pending" || q.state.data?.checking ? 650
      : q.state.data?.busy ? 3000 : false,
  });
  const change = useMutation({
    mutationFn: (body: { variant: string; mode: ModelMode; expected: string }) => api.selectModel(worker, body),
    onSuccess: (data) => setRequestId(data.request_id), retry: false, networkMode: "always",
  });
  const data = status.data;
  const request = data?.request;
  const stale = requestId && data && (request?.id !== requestId || (request.status === "selected" && data.revision !== requestId));
  const success = !stale && requestId && request?.status === "selected";
  const waiting = change.isPending || (requestId && status.isPending) || (!stale && request?.status === "pending");
  const failure = change.error ?? status.error;
  const reason = failure instanceof ApiError ? (failure.body as {code?: string} | null)?.code : null;
  const issue = stale ? "stale" : failure ? (failure instanceof ApiError && failure.status === 403 ? "permission"
    : errorLabels[reason ?? ""] ?? "error") : request?.status === "failed" ? errorLabels[request.code ?? ""] ?? "error" : null;
  const refresh = () => {
    setRequestId(undefined);
    change.reset();
    void cache.invalidateQueries({ queryKey: ["model-selection", worker] });
    void cache.invalidateQueries({ queryKey: ["model"] });
  };
  useEffect(() => {
    if (!success) return;
    for (const key of ["model", "models", "recommendation", "model-selection"]) {
      void cache.invalidateQueries({ queryKey: [key], refetchType: key === "model-selection" ? "none" : "active" });
    }
  }, [cache, success, requestId]);

  if (model.kind === "embedding" && model.variants.some((item) => item.installation?.status === "installed")) {
    return <p className="model-muted">{t("modelSelection.reindex")}</p>;
  }
  if (model.kind !== "vlm" || (!data && !failure && !waiting)) return null;
  const gate = data?.busy ? "busy" : !mode || v?.assignment?.mode === mode ? "same" : null;
  const unavailable = Boolean(waiting || issue || data?.checking);
  return (
    <section aria-label={t("modelSelection.title")} className="model-selection">
      <h2>{t("modelSelection.title")}</h2>
      {data?.issue && <p role="alert">{t("modelSelection." + (errorLabels[data.issue] ?? "error"))}</p>}
      {v && mode && data && !unavailable && (
        <>
          <div className="model-select-fields">
            <label>{t("modelSelection.variant")}
              <select value={v.key} onChange={(e) => {
                const target = candidates.find((item) => item.key === e.target.value)!;
                setChoice({key: target.key, mode: target.assignment?.mode ?? target.selection_modes![0]});
              }}>
                {candidates.map((item) => <option key={item.key} value={item.key}>{item.id}</option>)}
              </select>
            </label>
            <label>{t("modelSelection.device")}
              <select value={mode} onChange={(e) => setChoice({key:v.key, mode:e.target.value as ModelMode})}>
                {v.selection_modes?.map((key) => <option value={key} key={key}>{t(`modelSelection.${key}`)}</option>)}
              </select>
            </label>
            <Button disabledReason={gate ? {code:gate, message:t("modelSelection." + gate)} : null}
              onClick={() => change.mutate({variant:v.key, mode, expected:data.revision})}>
              {t("modelSelection.apply")}
            </Button>
          </div>
          <p className="model-muted">{t("modelSelection.timing")}</p>
        </>
      )}
      {waiting && <p role="status">{t("modelSelection.pending")}</p>}
      {data?.checking && <p role="status">{t("modelSelection.checking")}</p>}
      {success && <p role="status" className="model-assigned">{t("modelSelection.selected")}</p>}
      {issue && <div className="model-fallback">
        <p role="alert">{t(issue === "permission" ? "modelHub.permission" : "modelSelection." + issue)}</p>
        <Button variant="ghost" onClick={refresh}>{t("modelSelection.retry")}</Button>
      </div>}
    </section>
  );
}
