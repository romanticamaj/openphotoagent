import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { api, type Plan, type VideoSnapshot, videoFrame } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { problemCode } from "../videos/problem";
import { clock } from "../videos/VideoFrame";

function Preview({ video, name, report }: {
  video: VideoSnapshot; name: string; report: (ready: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const [src, setSrc] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let url = "";
    void videoFrame(video.video_id, video.at_ms, controller.signal, video).then((blob) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setSrc(url);
    }).catch(() => { if (!controller.signal.aborted) report(false); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [video, report]);
  return <figure className="min-w-0">
    {src && <img className="aspect-video w-full rounded-[var(--radius-md)] bg-black object-contain" src={src}
      alt={t("videoDraft.frame", { name })} onLoad={() => report(true)} onError={() => report(false)} />}
    <figcaption className="mt-1 break-all text-sm">
      <bdi>{name}</bdi>
      <small className="tnum block text-[var(--text-muted)]">{t("videoDraft.point", { at: clock(video.at_ms) })} · {formatBytes(video.size_bytes, i18n.language)}</small>
    </figcaption>
  </figure>;
}

export function VideoStale() {
  const { t } = useTranslation();
  return <p role="alert">{t("videoDraft.stale")} <Link to="/videos" className="underline">{t("videoDraft.back")}</Link></p>;
}

/** A copy that was cancelled: what was not copied can be asked for again, as a new draft to look at and approve. */
export function CopyTheRest({ plan }: { plan: Plan }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const left = (plan.actions ?? []).filter((a) => a.status === "planned" && a.video).map((a) => a.video!);
  const again = useMutation({
    mutationFn: () => api.prepareVideoCopy({
      items: left.map((v) => ({ video_id: v.video_id, generation: v.generation, at_ms: v.at_ms })), ...plan.video_copy!,
    }),
    onSuccess: (r) => nav({ to: "/videos", search: { prepare: r.operation_id } }),
  });
  if (!left.length || !plan.video_copy) return null;
  return <>
    <Button variant="ghost" disabledReason={again.isPending ? { code: "BUSY", message: t("common.working") } : null} onClick={() => again.mutate()}>
      {t("videoDraft.rest", { n: left.length })}
    </Button>
    {again.isError && <p role="alert">{t(["videoDraft." + problemCode(again.error), "videoDraft.failed"])}</p>}
  </>;
}

/** Cancelled halfway: some copied, the rest untouched, nothing went wrong. */
export const stoppedCopy = (plan: Plan) => plan.origin === "video" && plan.status === "partially_applied" &&
  !plan.outcome?.failed && Boolean(plan.actions?.some((a) => a.status === "planned"));

// A draft is approvable only when every exact snapshot has loaded and decoded in this browser.
export function useVideoFrames(plan: Plan | undefined) {
  const { t } = useTranslation();
  const video = plan?.origin === "video" || plan?.summary.kind === "video-copy" || Boolean(plan?.actions?.some((a) => a.video));
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const active = video && plan?.status === "draft" && !plan.discarded;
  const actions = active ? plan.actions ?? [] : [];
  const valid = plan?.origin === "video" && plan.summary.kind === "video-copy" &&
    actions.length >= 1 && actions.length <= 20 && actions.length === plan.summary.total && actions.length === plan.summary.copy + (plan.summary.same ?? 0) &&
    new Set(actions.map((a) => a.video?.video_id)).size === actions.length &&
    actions.every((a) => a.asset_id === null && a.action === "copy" && a.video?.generation && a.video.video_id &&
      a.video.frame_hash && Number.isSafeInteger(a.video.at_ms) && a.video.at_ms >= 0 && a.video.size_bytes > 0);
  const ids = actions.map((a) => JSON.stringify([a.id, a.src_rel, a.dst_rel, a.video]));
  const failed = !valid || ids.some((id) => checks[id] === false);
  const ready = !failed && ids.every((id) => checks[id]);
  const [reports] = useState(() => new Map<string, (ready: boolean) => void>());
  const handle = (id: string) => {
    if (!reports.has(id)) reports.set(id, (ok) => setChecks((old) => ({ ...old, [id]: ok })));
    return reports.get(id)!;
  };
  return {
    video,
    failed: active && failed,
    reason: active && valid && plan.summary.copy === 0 ? { code: "NOTHING_TO_COPY", message: t("videoDraft.nothing") } : active && !ready ? { code: "VIDEO_PREVIEW_UNAVAILABLE", message: t(failed ? "videoDraft.stale" : "videoDraft.loading") } : null,
    view: active && (failed ? <VideoStale /> :
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
        {actions.map((a, i) => <Preview key={ids[i]} video={a.video!}
          name={a.src_rel.split("/").at(-1) ?? a.src_rel} report={handle(ids[i])} />)}
      </div>),
  };
}
