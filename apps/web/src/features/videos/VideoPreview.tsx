import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import type { VideoClip } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { platform } from "../../lib/platform";
import { DecoderHelp } from "./DecoderHelp";
import { formatDate, isoDay } from "../../lib/dates";
import { useActivity } from "../activity/ActivityHost";
import { Frame, lengthCode, timeCode } from "./VideoFrame";
import { type PlayerKeys, VideoPlayer } from "./VideoPlayer";

// These are dates in the source calendar. A different browser timezone must not move a hit across midnight.
const when = (s: string, locale: string) => formatDate(isoDay(s), "day", locale, "UTC");
const location = (v: VideoClip) => v.root_alias + "/" + v.rel_path;

/** Closed while it was being prepared, a video says on its tile how that goes (VID-UI-032). */
function PlayState({ clip }: { clip: VideoClip }) {
  const { t } = useTranslation();
  const op = useActivity().data?.find((o) => o.type === "video.play" && (o.subject as { video_id?: string } | null)?.video_id === clip.id);
  if (!op && !clip.play_ready) return null;
  const pct = Math.round((op?.fraction ?? 0) * 100);
  return <span className="film-play-state" data-ready={!op}>{op ? (pct ? t("videoPlay.tilePreparingPct", { n: pct }) : t("videoPlay.tilePreparing")) : t("videoPlay.tileReady")}</span>;
}

export function VideoTile({ clip, open }: { clip: VideoClip; open: (button: HTMLButtonElement) => void }) {
  const { t, i18n } = useTranslation();
  const match = clip.matched_at_ms ?? (clip.match === "visual" ? clip.at_ms : null);
  const at = match ?? clip.at_ms ?? clip.frames_ms[Math.floor(clip.frames_ms.length / 2)] ?? null;
  const direct = clip.match !== "visual" && clip.match !== "suggested" && clip.match !== "all";
  const time = match !== null ? timeCode(clip)(match) : "";
  const created = clip.date_source === "created" ? clip.created_at : null;
  const date = created || clip.modified_at;
  const matchKey = created && clip.match === "date" ? "film.createdMatch" : `film.match.${clip.match}`;
  const badge = clip.match === "suggested" ? t("visualReference.marked", { at: time })
    : direct && match !== null ? t("visualReference.both", { match: t(matchKey), at: time })
    : t(matchKey, { at: time });
  return (
    <button type="button" className="film-tile" aria-haspopup="dialog" onClick={(e) => open(e.currentTarget)}>
      <span className="film-image">
        <Frame key={at} id={clip.id} at={at} issue={clip.preview_issue} lazy />
        {clip.duration_ms !== null ? <span className="film-duration">{lengthCode(clip)}</span> : null}
        <PlayState clip={clip} />
        {clip.match !== "all" ? <span className="film-match" data-match={clip.match}>
          {badge}
        </span> : null}
      </span>
      <span className="film-filename" title={clip.name} dir="auto">{clip.name}</span>
      <span className="film-caption" title={location(clip)}>
        <span dir="auto">{location(clip).split("/").slice(0, -1).join("/")}</span>
        <time dateTime={date}>{t(created ? "film.createdDay" : "film.modifiedDay", { date: when(date, i18n.language) })}</time>
      </span>
    </button>
  );
}

export function VideoPreview({ clip, trigger, onDismiss, onManage }: {
  clip: VideoClip; trigger: HTMLButtonElement; onDismiss: () => void; onManage?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const player = useRef<PlayerKeys>(null);
  const match = clip.matched_at_ms ?? (clip.match === "visual" ? clip.at_ms : null);
  const empty = !clip.frames_ms.length;
  const [failed, setFailed] = useState(false);
  const reveal = platform().revealInFileManager;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector<HTMLElement>("[data-first]")?.focus({ preventScroll: true });
    return () => {
      el.close();
      trigger.focus({ preventScroll: true });
    };
  }, [trigger]);
  return (
    <dialog ref={dialog} aria-labelledby="film-title" className="film-dialog" data-empty={empty} onCancel={(e) => { e.preventDefault(); onDismiss(); }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          if (document.fullscreenElement) return; // it leaves the full screen first
          e.preventDefault();
          onDismiss();
        } else player.current?.key(e);
      }}>
      <header>
        <StudioIcon name="video" />
        <h2 id="film-title" dir="auto">{clip.name}</h2>
        <button type="button" onClick={onDismiss} aria-label={t("film.close")}><StudioIcon name="x" size={21} /></button>
      </header>
      {empty ? null : <VideoPlayer clip={clip} match={match} keys={player} manage={() => { onDismiss(); onManage?.(); }} />}
      {empty || clip.sample_target || clip.preview_issue || clip.visual_issue ?
        <div className="film-coverage">
          {empty ? <StudioIcon name="alert" size={18} /> : null}
          <div>
            {clip.sample_target ? <span>{t("frameIssue.coverage", { n: clip.frames_ms.length, total: clip.sample_target })}</span> : null}
            {clip.preview_issue ? <p>{t([`frameIssue.${clip.preview_issue}`, "film.noFrame"])}</p> : empty ? <p>{t("film.noFrame")}</p> : null}
            {clip.visual_issue ? <p>{t(`frameIssue.${clip.visual_issue}`)}</p> : null}
            {clip.preview_issue === "decoder_missing" || clip.preview_issue === "decoder_unsupported" ? <DecoderHelp /> : null}
          </div>
        </div> : null}
      <footer>
        <dl>
          <dt>{t("film.location")}</dt><dd dir="auto">{location(clip)}</dd>
          {clip.created_at ? <>
            <dt>{t("film.created")}</dt>
            <dd>{t(clip.created_source === "stream" ? "film.streamDate" : "film.containerDate", { date: when(clip.created_at, i18n.language) })}
              <p>{t("film.createdNotice")}</p>
            </dd>
          </> : null}
          <dt>{t("film.modified")}</dt><dd>{when(clip.modified_at, i18n.language)}</dd>
          <dt>{t("film.bytes")}</dt><dd>{formatBytes(clip.size_bytes, i18n.language)}</dd>
        </dl>
        {reveal ? <Button variant="ghost" onClick={() => void reveal(clip.root_alias, clip.rel_path).then(() => setFailed(false), () => setFailed(true))}>
          <StudioIcon name="folder" /> {t("film.reveal")}
        </Button> : null}
        {failed ? <p role="alert">{t("film.revealFail")}</p> : null}
      </footer>
    </dialog>
  );
}
