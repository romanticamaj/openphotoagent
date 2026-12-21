import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { FolderPicker } from "../../components/FolderPicker";
import { ProblemCard } from "../../components/ProblemCard";
import { StudioIcon } from "../../components/StudioIcon";
import { api, mediaUrl, type Operation } from "../../lib/api";
import { OperationProgress } from "../activity/OperationProgress";
import { fromApi } from "../activity/model";
import { SetupProgress } from "./FirstLook";

type Downloads = { operationIds: string[]; activeModels: string[] };
const terminal = new Set(["succeeded", "failed", "cancelled"]);

function DownloadList({ operationIds, activeModels }: Downloads) {
  const { t } = useTranslation();
  const relevant = (op: Operation) => operationIds.includes(op.id) ||
    (!operationIds.length && activeModels.includes(op.subject?.id ?? "") && !terminal.has(op.status));
  const ops = useQuery({
    queryKey: ["operations", "setup", operationIds, activeModels],
    queryFn: () => api.operations("status=all&type=model.download"),
    retry: false,
    refetchInterval: (q) => {
      if (q.state.error) return false;
      const tracked = q.state.data?.filter(relevant);
      return !tracked || tracked.some((o) => !terminal.has(o.status)) || tracked.length < operationIds.length ? 1000 : false;
    },
  });
  const downloads = ops.data?.filter(relevant) ?? [];
  const failed = downloads.some((o) => o.error || o.status === "failed" || o.status === "interrupted");
  return (
    <section className="setup-downloads" data-testid="download-list" aria-label={t("onboarding.downloads")}>
      <h2 className="text-sm font-semibold">{t("onboarding.downloads")}</h2>
      {ops.isError && <p role="alert">{t("scanPreview.downloadError")} <button className="underline" onClick={() => void ops.refetch()}>{t("scanPreview.downloadRetry")}</button></p>}
      {ops.isPending && <p role="status">{t("common.loading")}</p>}
      {downloads.map((o) => (
        <div key={o.id} className="space-y-2 text-sm">
          <p className="break-all">{o.subject?.id?.startsWith("siglip") ? "SigLIP2" : o.subject?.id?.split("@")[0]}</p>
          <OperationProgress op={fromApi(o)} variant="inline" />
          {/* with its fixes: a reason alone leaves nothing to do (invariant 8, STUDIO-SETUP-011) */}
          {o.error && <ProblemCard problem={o.error} tone="danger" onFix={(f) => {
            if (f.type === "retry") void ops.refetch(); // retries are automatic (06 §2.9); look again now
          }} />}
        </div>
      ))}
      {(failed || !downloads.length) && <Link className="underline" to="/models">{t("firstLook.manage")}</Link>}
    </section>
  );
}

type Folder = { root: string; path: string };

export function FolderStep({ operationIds, activeModels }: Downloads) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [source, setSource] = useState<string | null>(null);
  const caps = useQuery({ queryKey: ["capabilities"], queryFn: () => api.capabilities(), enabled: false });
  const scan = useMutation({
    mutationFn: async ({ root, path }: Folder) => {
      const id = source ?? (await api.createSource(root, path)).id;
      setSource(id);
      const result = await api.scanSource(id);
      return { source: id, task: result.task_id };
    },
  });
  const request = scan.data;
  const wall = useQuery({
    queryKey: ["collage", request?.source, request?.task, scan.submittedAt],
    enabled: Boolean(request),
    queryFn: () => api.scanPreview(request!.source, request!.task),
    retry: false,
    refetchInterval: (q) => !q.state.error && q.state.data?.status === "running" ? 1000 : false,
  });
  const preview = wall.data;
  const done = preview?.status === "done";
  useEffect(() => {
    if (!request || !done) return;
    void qc.invalidateQueries({ queryKey: ["timeline"] });
    void qc.invalidateQueries({ queryKey: ["sources"] });
  }, [done, request, qc]);

  const downloading = operationIds.length + activeModels.length > 0;
  const failed = scan.isError || preview?.status === "error";
  const photos = preview?.photo_count ?? 0;
  const videos = caps.data?.single_user === false ? 0 : preview?.video_count ?? 0;
  const choose = (
    <Button variant="ghost" onClick={() => {
      scan.reset();
      setSource(null);
    }}>{t("scanPreview.choose")}</Button>
  );
  return (
    <section className="first-setup">
      <SetupProgress step={source ? 2 : 1} />
      {downloading && <DownloadList operationIds={operationIds} activeModels={activeModels} />}
      {scan.isPending ? (
        <p role="status" className="search-progress">{t(source ? "onboarding.scanning" : "scanPreview.add")}</p>
      ) : failed ? (
        <div className="space-y-3" role="alert">
          <p>{t(source ? "scanPreview.failed" : "scanPreview.registerError")}</p>
          <div className="first-setup-actions">
            <Button onClick={() => scan.mutate(scan.variables!)}>{t(source ? "scanPreview.retry" : "scanPreview.restart")}</Button>
            {choose}
          </div>
        </div>
      ) : !request ? (
        <>
          <p className="text-[var(--text-muted)]">{t(downloading ? "onboarding.pickHint" : "firstLook.noDownload")}</p>
          <FolderPicker title={t("onboarding.pickTitle")} onPick={(root, path) => scan.mutate({ root, path })} />
        </>
      ) : wall.isError ? (
        <div className="space-y-3" role="alert">
          <p>{t("scanPreview.progressError")}</p>
          <div className="first-setup-actions">
            <Button onClick={() => void wall.refetch()}>{t("scanPreview.progressRetry")}</Button>
            {choose}
          </div>
        </div>
      ) : (
        <section aria-labelledby="collage-h" className="space-y-3">
          <h2 id="collage-h" className="text-lg font-semibold">{t(photos ? "onboarding.collage" : "scanPreview.result")}</h2>
          <p dir="auto" className="flex items-center gap-2 break-all text-sm"><StudioIcon name="folder" />
            <bdi translate="no">{[scan.variables?.root, scan.variables?.path].filter(Boolean).join(" / ")}</bdi>
          </p>
          <div data-testid="scan-collage" className="scan-grid">
            {preview?.assets.map((a) => (
              <img key={a.id} src={mediaUrl(a.id, "t256", a.ch)} alt="" loading="lazy" decoding="async" />
            ))}
          </div>
          <div role="status" className="tnum flex flex-wrap items-center gap-3">
            {!done && <span className="search-progress">{t("onboarding.scanning")}</span>}
            {photos > 0 && <strong>{t("scanPreview.count", { n: photos.toLocaleString(i18n.language) })}</strong>}
            {videos > 0 && <strong>{t("scanPreview.videos", { n: videos.toLocaleString(i18n.language) })}</strong>}
            {done && !photos && !videos && <span>{t("scanPreview.empty")}</span>}
          </div>
          {!!photos && <p className="text-sm text-[var(--text-muted)]">{t("scanPreview.scope")}</p>}
          {done && !!videos && <p className="text-sm">{t("scanPreview.filmHint")}</p>}
          <div className="first-setup-actions">
            {done && !!photos && <Link to="/organize" className="first-start">{t("onboarding.organizeThese")}</Link>}
            {done && !!videos && <Link to="/videos" search={{ source: request.source }} className={photos ? "first-import" : "first-start"}>
              <StudioIcon name="video" />{t("scanPreview.film")}
            </Link>}
            {!!photos && <Link to="/" className="first-import">{t("onboarding.browse")}</Link>}
            {done && choose}
          </div>
        </section>
      )}
    </section>
  );
}
