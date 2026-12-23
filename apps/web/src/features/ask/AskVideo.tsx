import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, type VideoClip } from "../../lib/api";
import { VideoPreview, VideoTile } from "../videos/VideoPreview";
import { nextDay } from "../videos/videoDates";
import "../videos/videos.css";
import type { VideoIntent } from "./videoIntent";

export function AskVideo({ intent, onOpen }: { intent: VideoIntent; onOpen?: () => void }) {
  const { t } = useTranslation();
  const query = "query" in intent ? intent.query : undefined;
  const [selected, select] = useState<{ clip: VideoClip; trigger: HTMLButtonElement } | null>(null);
  const result = useQuery({
    queryKey: ["videos", "ask", query],
    queryFn: () => api.videos({ ...query, to: query?.to ? nextDay(query.to) : undefined, visual: true, offset: 0, limit: 2 }),
    enabled: Boolean(query), retry: false, refetchOnWindowFocus: false,
  });
  if ("warning" in intent) {
    return <p className="text-sm">{t(intent.warning === "local" ? "frameIssue.local" :
      intent.warning === "long" ? "film.badQ" : "askVideo.readOnly")}</p>;
  }
  const { data } = result;
  return (
    <section className="ask-videos grid min-w-0 gap-2 text-sm" aria-label={t("askVideo.local")}>
      <p>{t("askVideo.local")} · <strong>{query?.q || t("film.match.all")}</strong></p>
      {query?.from && <p className="text-xs text-[var(--text-muted)]">{t("askVideo.dates", query)}</p>}
      {result.isPending && <p role="status">{t("common.working")}</p>}
      {result.isError && (
        <p role="alert">{t("askVideo.error")} <button type="button" onClick={() => void result.refetch()} className="underline">{t("common.retry")}</button></p>
      )}
      {data && (
        <>
          <p>{!data.indexed ? t("askVideo.empty") : data.total
            ? t("askVideo.found", { n: data.total.toLocaleString() }) : t("askVideo.none")}</p>
          {data.indexed > 0 && data.visual_status === "unavailable" && (
            <p className="text-xs text-[var(--text-muted)]">{t("askVideo.metadata")}</p>
          )}
          {data.items.map((clip) => <VideoTile key={clip.id} clip={clip} open={(trigger) => select({ clip, trigger })} />)}
        </>
      )}
      <Link className="text-[var(--accent-ink)] underline" to="/videos" search={intent.query} onClick={onOpen}>{t("askVideo.open")}</Link>
      {selected && <VideoPreview {...selected} onDismiss={() => select(null)} />}
    </section>
  );
}
