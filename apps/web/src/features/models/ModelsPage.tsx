// Models (06 §6.5). Hardware recommendations and installation use only local registry variants.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { CompatBadge } from "../../components/CompatBadge";
import { StudioIcon } from "../../components/StudioIcon";
import { api, type ModelView, type Recommendation, type VariantView } from "../../lib/api";
import { useServerEvents } from "../../lib/events";
import { formatBytes } from "../../lib/format";
import { CaptionIndex } from "./CaptionIndex";
import { HubCatalog } from "./HubCatalog";
import { AssignmentStatus, ModelAssignment } from "./ModelAssignment";
import { DownloadControl } from "./DownloadControl";
import { VariantDownload } from "./VariantDownload";
import "./models.css";
import { PageShell, PageTitle } from "../../components/PageShell";

function useWorker() {
  const cache = useQueryClient();
  const roots = useQuery({
    queryKey: ["roots"], queryFn: api.roots,
    refetchInterval: (q) => q.state.data?.length ? false : 5000,
  });
  useServerEvents(["model.installed", "model.removed", "model.assignment", "doctor.changed", "license.accepted", "license.revoked"], () => {
    for (const key of ["models", "model", "model-selection", "recommendation"]) void cache.invalidateQueries({ queryKey: [key] });
  });
  return { wid: roots.data?.[0]?.worker_id, roots };
}

function Unavailable({ waiting, retry }: { waiting: boolean; retry: () => void }) {
  const { t } = useTranslation();
  if (waiting) return <p role="status">{t("common.working")}</p>;
  return (
    <div className="model-fallback">
      <p role="status">{t("modelHub.localError")}</p>
      <Button variant="ghost" onClick={retry}>{t("modelHub.retry")}</Button>
      <Link className="model-action" to="/system/doctor">{t("nav.doctor")}</Link>
    </div>
  );
}

function needsConsent(m: ModelView, v: VariantView) {
  return v.compat.prep?.some((p) => p.code === "LICENSE_CONSENT_REQUIRED") ?? Boolean(m.license.requires_acceptance);
}

function verified(v: VariantView) {
  return v.pin_state === "pinned" && v.trust_remote_code === false;
}

type Setup = Recommendation["combo"];

function LocalStatus({ model, variant, setup }: { model: ModelView; variant?: VariantView; setup?: Setup }) {
  const { t } = useTranslation();
  if (variant?.verification === "corrupt" || variant?.verification === "checking") return <AssignmentStatus variant={variant} compact />;
  const denied = setup?.blocked?.find((b) => b.variant === variant?.key);
  const reason = !variant ? "unverified" : variant.trust_remote_code ? "codeBlocked"
    : !verified(variant) ? "unverified" : needsConsent(model, variant) ? "consent"
    : denied?.code === "DISK_INSUFFICIENT_MODELS" ? "noSpace" : denied ? "downloadBlocked" : null;
  if (reason) return (
    <span className="model-inline model-restricted"><StudioIcon name="lock" size={15} />{t("modelHub." + reason)}</span>
  );
  if (variant && setup?.in_progress?.includes(variant.key)) return (
    <span className="model-inline"><StudioIcon name="import" size={15} />{t("modelHub.downloading")}</span>
  );
  // 可用 says this computer can run it, not that it is here (MDL-PLAN-007): 「還需下載」 stood beside 「可用」
  const absent = variant?.compat.level === "ok" && variant.installation?.status !== "installed";
  return (
    <>
      <CompatBadge compat={variant?.compat} />
      {absent && <span data-testid="install-state" className="model-muted">{t("modelHub.notInstalled")}</span>}
    </>
  );
}

function localRow(m: ModelView, setup?: Setup) {
  const compatible = (v: VariantView) => verified(v) && v.compat.level === "ok" && !needsConsent(m, v)
    && !setup?.blocked?.some((b) => b.variant === v.key);
  const proposed = m.variants.find((v) => setup?.variants.includes(v.key));
  const recommended = m.variants.find((v) => compatible(v) && setup?.variants.includes(v.key));
  const installed = m.variants.find((v) => v.assignment) ?? m.variants.find((v) => v.installation?.status === "installed");
  const fit = installed && compatible(installed) ? installed : m.variants.find(compatible);
  const best = recommended ?? fit ?? proposed ?? m.variants.find((v) => v.id === m.best_variant);
  return { m, best, recommended, installed, compatible: fit, rank: recommended ? 0 : installed ? 1 : 2 };
}

const filters = ["all", "recommended", "installed", "compatible"] as const;

function useRecommendation(wid?: string) {
  return useQuery({
    queryKey: ["recommendation", wid], queryFn: () => api.recommendation(wid!), enabled: Boolean(wid),
    refetchInterval: (q) => q.state.data?.combo.in_progress?.length ? 5000 : false,
  });
}

function LocalModels() {
  const { t, i18n } = useTranslation();
  const { wid, roots } = useWorker();
  const [filter, setFilter] = useState<(typeof filters)[number]>("all");
  const models = useQuery({ queryKey: ["models", wid], queryFn: () => api.models(wid!), enabled: Boolean(wid),
    refetchInterval: (q) => q.state.data?.items.some((m) => m.variants.some((v) => v.verification === "checking")) ? 1500 : false,
  });
  const recommendation = useRecommendation(wid);
  const faces = useQuery({ queryKey: ["face-settings"], queryFn: api.faceSettings, staleTime: 30_000 });
  const hw = recommendation.data?.hardware;
  const combo = recommendation.data?.mode === "unsupported" ? undefined : recommendation.data?.combo;
  const rows = (models.data?.items ?? [])
    .filter((m) => faces.data?.enabled || !m.kind.startsWith("face_"))
    .map((m) => localRow(m, combo))
    .sort((a, b) => a.rank - b.rank);
  const matches = rows.filter((row) => filter === "all" || row[filter]);
  const count = rows.filter((row) => row.recommended).length;
  const complete = combo && combo.variants.length > 0
    && combo.variants.every((key) => combo.installed?.includes(key) ?? rows.some((row) => row.installed?.key === key));
  const memory = (amount: number) => amount.toLocaleString(i18n.language, { maximumFractionDigits: 1 });
  const qc = useQueryClient();
  const downloads = useQuery({
    queryKey: ["operations", "downloads", "active"], queryFn: () => api.operations("status=active&type=model.download"),
    enabled: Boolean(wid), refetchInterval: 1500,
  });
  const downloadOf = (keys: string[]) => downloads.data?.find((o) => keys.includes(String(o.subject?.id)) && (!o.worker_id || o.worker_id === wid));
  const mine = (downloads.data ?? []).filter((o) => combo?.variants.includes(String(o.subject?.id)));
  const halted = mine.length > 0 && mine.every((o) => ["paused", "interrupted"].includes(o.status));
  // what nobody is downloading: after one of the two was cancelled there was no way to get it (MDL-UI-023)
  const rest = (combo?.variants ?? []).filter((key) => !combo?.installed?.includes(key) && !combo?.in_progress?.includes(key));
  const install = useMutation({
    mutationFn: () => api.installCombo(wid!, rest),
    onSettled: () => Promise.all([
      qc.invalidateQueries({ queryKey: ["recommendation", wid] }),
      qc.invalidateQueries({ queryKey: ["models", wid] }),
    ]),
  });
  const refused = install.data?.blocked?.[0]?.code ?? (install.isError ? "failed" : null);
  return (
    <>
      {hw && (
        <div className="model-hardware">
          <StudioIcon name="model" size={26} />
          <div>
            <strong className="tnum">
              {hw.gpu || t("modelHub.cpu")}
              {/* a number stays with its unit: 「VRAM 15.9」 over 「GB」 at 390 px (VIEW-116) */}
              {hw.vram_gb != null && <>{" · "}<span className="whitespace-nowrap">{t("models.vram", { gb: memory(hw.vram_gb) })}</span></>}
              {/* 0: the size is not known, never 「RAM 0 GB」 */}
              {hw.ram_gb ? <>{" · "}<span className="whitespace-nowrap">{t("models.ram", { gb: memory(hw.ram_gb) })}</span></> : null}
            </strong>
            {models.data && (
              <p className="model-muted">
                {count ? t("modelHub.criteriaLocal", { n: count }) : t("modelHub.noPick")}
              </p>
            )}
          </div>
          {combo?.blocked?.length ? (
            <Link className="model-summary model-action" to="/system/doctor">{t("nav.doctor")}</Link>
          ) : combo && count === combo.variants.length && count > 0 && (
            <div className="model-summary tnum">
              {combo.download_bytes > 0 ? (
                <>
                  <strong>{t("modelHub.remaining", { size: formatBytes(combo.download_bytes, i18n.language) })}</strong>
                  <p className="model-muted">
                    {t("modelHub.duration", { min: Math.max(1, Math.ceil(combo.download_minutes)) })}
                  </p>
                  {rest.length > 0 && (
                    <Button variant="primary" aria-busy={install.isPending} onClick={() => { if (!install.isPending) install.mutate(); }}>
                      {rest.length === combo.variants.length ? t("modelHub.installAll", { n: rest.length }) : t("modelHub.installRest", { n: rest.length })}
                    </Button>
                  )}
                </>
              ) : complete ? <strong>{t("models.installedBadge")}</strong>
                : combo.in_progress?.length ? <strong>{t(halted ? "activity.status.paused" : "modelHub.downloading")}</strong> : null}
            </div>
          )}
        </div>
      )}
      {refused && (
        <p role="alert" className="model-refused">
          {refused === "DISK_INSUFFICIENT_MODELS" ? t("modelHub.noSpace") : t("modelHub.downloadBlocked")}
          <Link className="model-action" to="/system/doctor">{t("nav.doctor")}</Link>
        </p>
      )}
      {recommendation.isError && (
        <p className="model-muted" role="status">{t("modelHub.hardwareError")} <Link className="model-action" to="/system/doctor">{t("nav.doctor")}</Link></p>
      )}
      {!models.data ? (
        <Unavailable waiting={roots.isPending || Boolean(wid && models.isPending)} retry={() => wid ? void models.refetch() : void roots.refetch()} />
      ) : (
        <div>
          <div className="model-bar">
            <h2>{t("modelHub.localCount", { n: matches.length })}</h2>
            <select aria-label={t("modelHub.filter")} value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
              {filters.map((f) => <option key={f} value={f}>{t(`modelHub.filters.${f}`)}</option>)}
            </select>
          </div>
          {matches.length ? (
            <table className="model-table">
              <thead><tr>
                <th>{t("models.name")}</th>
                <th>{t("models.kind")}</th>
                <th>{t("models.status")}</th>
              </tr></thead>
              <tbody>
                {matches.map(({ m, best, recommended, installed }) => {
                  const download = downloadOf(m.variants.map((x) => x.key));
                  return (
                  <tr key={m.id} className={recommended ? "model-recommended" : undefined}>
                    <td>
                      <Link to="/models/$modelId" params={{ modelId: m.id }}>
                        {m.display_name}<StudioIcon name="next" size={14} />
                      </Link>
                      {best && (
                        <div className="model-muted tnum">
                          {recommended && <span className="model-picked">{t("modelHub.pick")}</span>}
                          {best.id} · {formatBytes(best.size_bytes, i18n.language)}{best.size_estimated && t("models.estimated")}
                        </div>
                      )}
                      {/* why this one, in numbers the person can check (MDL-UI-027) */}
                      {recommended?.compat.vram?.need_gb && hw?.vram_gb ? (
                        <div className="model-muted tnum">{t("modelHub.why", { need: memory(recommended.compat.vram.need_gb), have: memory(hw.vram_gb) })}</div>
                      ) : null}
                    </td>
                    <td>{t(`models.kinds.${m.kind}`, { defaultValue: m.kind })}</td>
                    <td>
                      <div className="model-notes">
                        {download ? <DownloadControl op={download} name={m.display_name} /> : <LocalStatus model={m} variant={best} setup={combo} />}
                        {installed && installed.verification !== "checking" && <AssignmentStatus variant={installed} compact />}
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="model-fallback">
              <p role="status">{t("modelHub.empty")}</p>
              {filter !== "all" && <button type="button" className="model-action" onClick={() => setFilter("all")}>{t("modelHub.reset")}</button>}
            </div>
          )}
        </div>
      )}
      <CaptionIndex />
    </>
  );
}

export function ModelsPage() {
  const { t } = useTranslation();
  const [explore, setExplore] = useState(false);
  return (
    <PageShell width="narrow" className="model-studio" aria-labelledby="model-heading">
      <PageTitle id="model-heading">{t("models.title")}</PageTitle>
      <div className="model-tabs" role="group" aria-label={t("models.title")}>
        <button type="button" aria-pressed={!explore} onClick={() => setExplore(false)}>
          <StudioIcon name="model" size={17} />{t("modelHub.local")}
        </button>
        <button type="button" aria-pressed={explore} onClick={() => setExplore(true)}>
          <StudioIcon name="connect" size={17} />{t("modelHub.explore")}
        </button>
      </div>
      {explore ? <HubCatalog back={() => setExplore(false)} /> : <LocalModels />}
    </PageShell>
  );
}

export function ModelCard({ modelId }: { modelId: string }) {
  const { t, i18n } = useTranslation();
  const { wid, roots } = useWorker();
  const setup = useRecommendation(wid).data?.combo;
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const q = useQuery({ queryKey: ["model", modelId, wid], queryFn: () => api.model(modelId, wid!), enabled: Boolean(wid),
    refetchInterval: (q) => q.state.data?.variants.some((v) => v.verification === "checking") ? 1500 : false,
  });
  const face = q.data?.kind.startsWith("face_");
  const faces = useQuery({ queryKey: ["face-settings"], queryFn: api.faceSettings, enabled: Boolean(face) });
  const ops = useQuery({
    queryKey: ["operations", "downloads"], queryFn: () => api.operations("status=all&type=model.download"),
    enabled: Boolean(q.data && (!face || faces.data?.enabled)), refetchInterval: 2000,
  });
  const m = q.data;
  const back = <Link to="/models" className="model-action"><StudioIcon name="prev" size={15} />{t("models.back")}</Link>;
  if (!wid || !m) return (
    <PageShell width="narrow" className="model-studio">
      {back}
      <Unavailable waiting={roots.isPending || Boolean(wid && q.isPending)} retry={() => wid ? void q.refetch() : void roots.refetch()} />
    </PageShell>
  );
  if (face && !faces.data?.enabled) return (
    <PageShell width="narrow" className="model-studio">
      {back}
      <p role="status">{t(faces.isPending ? "common.working" : "modelHub.faceOff")}</p>
      <Link className="model-action" to="/settings/faces">{t("faces.learnMore")}</Link>
    </PageShell>
  );
  return (
    <PageShell width="narrow" as="article" className="model-studio" aria-labelledby="model-h">
      {back}
      <header>
        <PageTitle id="model-h">{m.display_name}</PageTitle>
        <div className="model-notes">
          <p data-testid="license">{t("models.license", { spdx: m.license.spdx })}</p>
          <p data-testid="capabilities">{t("models.capabilities", { list: m.capabilities.join("、") })}</p>
        </div>
      </header>
      <ModelAssignment key={`${wid}/${modelId}`} worker={wid} model={m} />
      <div>
        <h2>{t("models.variants")}</h2>
        {!m.variants.length && <p className="model-muted">{t("modelHub.unverified")}</p>}
        <ul className="model-variants">
          {m.variants.map((v) => {
            const rates = Object.values(v.perf?.prior?.items_per_s ?? {})[0];
            const vram = (v.vram_gb.weights ?? 0) + (v.vram_gb.mmproj ?? 0) + (v.vram_gb.runtime_overhead ?? 0);
            const inst = v.installation?.status ?? "none";
            const code = setup?.blocked?.find((b) => b.variant === v.key)?.code;
            const running = setup?.in_progress?.includes(v.key);
            const checkKey = wid + "/" + v.key;
            const allowed = checks[checkKey] ?? !code;
            return (
              <li key={v.key} data-testid={`variant-${v.id}`}>
                <div className="model-bar">
                  <strong>{v.id} <span className="model-muted">{v.runtime}</span></strong>
                  {allowed && !running && verified(v) && !needsConsent(m, v) && v.verification !== "corrupt"
                    && v.verification !== "checking" && <CompatBadge compat={v.compat} />}
                </div>
                <div className="model-notes tnum">
                  <span data-testid="size">
                    {t("models.size", { size: formatBytes(v.size_bytes, i18n.language) })}
                    {v.size_estimated ? ` ${t("models.estimated")}` : ""}
                  </span>
                  <span data-testid="vram">{t("models.vram", { gb: vram.toFixed(1) })}</span>
                  <span data-testid="ram">{v.ram_gb != null ? t("models.ram", { gb: Number(v.ram_gb).toFixed(1) }) : ""}</span>
                  {rates && (
                    <span data-testid="speed">
                      {t("models.speed", { lo: rates[0], hi: rates[1] })} ·{" "}
                      {v.perf.basis === "observed" ? t("models.speedObserved") : t("models.speedEstimated")}
                    </span>
                  )}
                  {inst !== "corrupt" && <span data-testid="installed">{t(`models.installed.${inst}`, { defaultValue: inst })}</span>}
                  <AssignmentStatus variant={v} />
                </div>
                <VariantDownload key={wid} worker={wid} variant={v} needsConsent={needsConsent(m, v)}
                  name={m.display_name} removable={!face} blocked={code} running={running} checked={(ok) => setChecks((prev) => ({ ...prev, [checkKey]: ok }))}
                  operations={ops.data ?? []} refresh={() => void ops.refetch()} />
              </li>
            );
          })}
        </ul>
      </div>
    </PageShell>
  );
}
