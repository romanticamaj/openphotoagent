// Onboarding (04 §8.2, 06 §6.6): welcome → one-sentence hardware conclusion + one recommended combination →
// downloads in the background while the user picks a folder → scanning collage. No account, org or workspace.
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { FolderStep } from "./FolderStep";
import { CompatBadge } from "../../components/CompatBadge";
import { ProblemCard, type Fix } from "../../components/ProblemCard";
import { api, type Recommendation } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { FirstLook, ImportFirst, SetupProgress } from "./FirstLook";
import { modelName } from "../organize/modelName";

/** An estimate in whole minutes, and never 「約 0 分鐘」 (STUDIO-010). */
const minutes = (n: number) => Math.max(1, Math.round(n));

type Step = "welcome" | "plan" | "folder";

function runtimeOf(r: Recommendation, chosen: string | null): string {
  if (!chosen && r.combo.runtime) return r.combo.runtime; // what runs today, not the pack it could move to
  const p = chosen ?? r.combo.packs[0] ?? "";
  if (p.includes("vulkan")) return "vulkan";
  if (p.includes("cuda")) return "cuda";
  if (r.hardware.os === "macos") return "metal";
  return "cpu";
}

/** Only affirmative per-variant reports are proof of a completed download. */
function setupState(r: Recommendation) {
  const { variants, installed = [], in_progress: active = [], blocked = [], download_bytes: bytes } = r.combo;
  const available = r.mode !== "unsupported" && variants.length > 0;
  const ready = available && !blocked.length && !r.requires_acceptance && !bytes
    && variants.every((key) => installed.includes(key) || active.includes(key));
  const pending = active.length > 0;
  const canDownload = available && bytes > 0 && !r.requires_acceptance
    && variants.some((key) => !installed.includes(key) && !active.includes(key) && !blocked.some((b) => b.variant === key));
  return { available, ready, pending, canDownload };
}

export function Welcome() {
  const { t, i18n } = useTranslation();
  const [step, setStep] = useState<Step>("welcome");
  const [pack, setPack] = useState<string | null>(null);
  // the page can open before the worker has registered: keep asking until it has
  const roots = useQuery({ queryKey: ["roots"], queryFn: api.roots, refetchInterval: (q) => (q.state.data?.length ? false : 1000) });
  const workerId = roots.data?.[0]?.worker_id;
  const reco = useQuery({
    queryKey: ["recommendation", workerId],
    queryFn: () => api.recommendation(workerId!),
    enabled: Boolean(workerId) && step !== "welcome",
    retry: false,
  });
  const vlmKey = reco.data?.combo.variants.find((k) => !k.startsWith("siglip"));
  const vlm = useQuery({
    queryKey: ["model", vlmKey?.split("@")[0], workerId],
    queryFn: () => api.model(vlmKey!.split("@")[0], workerId!),
    enabled: Boolean(vlmKey && workerId) && step === "plan" && reco.data?.mode !== "unsupported",
    retry: false,
  });
  const vlmCompat = vlm.data?.variants.find((v) => v.key === vlmKey)?.compat;
  const install = useMutation({
    mutationFn: () => api.installCombo(workerId!, reco.data!.combo.variants),
    onSuccess: (result) => {
      if (!result.blocked?.length && (result.operations?.length || reco.data?.combo.variants.every((v) => result.installed?.includes(v)))) {
        setStep("folder");
      }
    },
  });

  if (step === "welcome") return <FirstLook start={() => setStep("plan")} />;
  if (step === "plan") {
    const back = <button type="button" className="first-back" onClick={() => setStep("welcome")}>{t("firstLook.back")}</button>;
    const r = reco.data;
    if (!r) {
      const failed = roots.isError || reco.isError;
      return (
        <section className="first-setup">
          <SetupProgress step={0} />
          <header>
            <h1>{t("onboarding.hwTitle")}</h1>
            {failed ? (
              <p role="alert">{t("firstLook.error")}</p>
            ) : (
              <p role="status">{t(workerId ? "onboarding.checking" : "firstLook.worker")}</p>
            )}
          </header>
          <div className="first-setup-actions">
            {failed && <Button onClick={() => void (workerId ? reco.refetch() : roots.refetch())}>{t("firstLook.retry")}</Button>}
            {back}
            <Link className="first-import" to="/system/doctor">{t("firstLook.diagnostics")}</Link>
            <ImportFirst />
          </div>
        </section>
      );
    }
    const warnings = r.warnings.filter((w) => !(pack && w.code === "GPU_DRIVER_TOO_OLD"));
    const onFix = (f: Fix) => {
      if (f.type === "choose_alternative" && f.pack) setPack(String(f.pack));
    };
    const { available, ready, pending, canDownload } = setupState(r);
    const blocked = install.data?.blocked ?? r.combo.blocked ?? [];
    const queued = install.data?.operations?.length ?? 0;
    const uncertain = !available || Boolean(install.data) || (!ready && !canDownload);
    const recheck = async () => {
      const check = await reco.refetch();
      if (!check.error) install.reset();
    };
    return (
      <section className="first-setup" aria-labelledby="hw-title">
        <SetupProgress step={0} />
        <h1 id="hw-title" className="text-2xl font-semibold">{t("onboarding.hwTitle")}</h1>
        <p data-testid="hw-conclusion" className="text-lg">
          {t(`onboarding.conclusion.${r.mode}`, { gpu: r.hardware.gpu ?? "", vram: Math.round(r.hardware.vram_gb ?? 0) })}
        </p>
        {warnings.map((w) => (
          <ProblemCard key={w.code} problem={w} onFix={onFix} />
        ))}
        {pack && <p role="status">{t("problem.chosen", { what: t(`onboarding.plan.${runtimeOf(r, pack)}`) })}</p>}
        <article data-testid="plan-card" className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="section-heading">{t(available ? `onboarding.plan.${r.mode}` : "firstLook.emptyPlan")}</h2>
          {available && r.combo.variants.filter((v) => v.startsWith("siglip")).map((key) => (
            <p key={key} title={key} className="text-sm">{modelName(t, key)}</p>
          ))}
          {available && vlmKey && (
            <p className="flex items-center gap-2 text-sm">
              {vlm.data?.display_name ?? vlmKey}{" "}
              {vlm.data ? (
                <CompatBadge compat={vlmCompat} />
              ) : vlm.isError ? (
                <button type="button" className="underline" onClick={() => void vlm.refetch()}>{t("firstLook.recompat")}</button>
              ) : (
                // not "unchecked": the check result is on its way (MDL-013)
                <span data-testid="compat-loading" role="status" className="text-sm text-[var(--text-muted)]">
                  {t("common.loading")}
                </span>
              )}
            </p>
          )}
          {available && !install.data && (
            <p className="tnum">
              {ready ? t(pending ? "firstLook.queued" : "onboarding.plan.allInstalled")
                : canDownload ? t("onboarding.plan.download", { size: formatBytes(r.combo.download_bytes, i18n.language), min: minutes(r.combo.download_minutes) })
                : null}
            </p>
          )}
          {available && r.per_1000_minutes && (
            <p className="tnum" data-testid="per-1000">
              {t("onboarding.plan.per1000", { lo: minutes(r.per_1000_minutes[0]), hi: minutes(r.per_1000_minutes[1]) })}
            </p>
          )}
          {available && <p>{t("onboarding.plan.runtime", { runtime: t(`onboarding.plan.${runtimeOf(r, pack)}`) })}</p>}
          {Boolean(r.licenses.length) && (
            <p data-testid="license-line" className="text-sm text-[var(--text-muted)]">
              {t("onboarding.plan.license", { licenses: r.licenses.join("、") })}
            </p>
          )}
          {blocked.length > 0 || uncertain ? (
            <div role="alert" className="space-y-2">
              <p>{t(blocked.length ? "firstLook.issue" : r.requires_acceptance ? "firstLook.contract" : "firstLook.readyCheck")}</p>
              {blocked.map(({ variant, code }) => {
                const reason = t(`errors.${code}.title`, { defaultValue: t("firstLook.reason") });
                return <p key={variant} className="break-all">{variant} · {reason.includes("{") ? t("firstLook.reason") : reason}</p>;
              })}
              {queued > 0 && <p>{t("firstLook.remaining", { n: queued })}</p>}
              <Link className="underline" to="/models">{t("firstLook.manage")}</Link>
            </div>
          ) : null}
        </article>
        {install.isError && <p role="alert">{t("firstLook.installFailed")}</p>}
        {reco.isRefetchError && <p role="alert">{t("firstLook.error")}</p>}
        <div className="first-setup-actions">
          {uncertain ? (
            <Button disabledReason={reco.isFetching ? { code: "BUSY", message: t("common.working") } : null} onClick={() => void recheck()}>
              {t("firstLook.recheck")}
            </Button>
          ) : ready ? (
            <Button onClick={() => setStep("folder")}>{t("firstLook.continue")}</Button>
          ) : (
            <Button disabledReason={install.isPending ? { code: "BUSY", message: t("common.working") } : null} onClick={() => install.mutate()}>
              {t(install.isError ? "firstLook.retry" : blocked.length ? "firstLook.installPart" : "onboarding.download")}
            </Button>
          )}
          {!install.isPending && <>{back}<ImportFirst /></>}
        </div>
      </section>
    );
  }
  return <FolderStep operationIds={install.data?.operations ?? []} activeModels={reco.data?.combo.in_progress ?? []} />;
}
