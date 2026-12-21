import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { videoFrame, type VideoClip } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { platform } from "../../lib/platform";
import { DecoderHelp } from "./DecoderHelp";

function clock(ms: number, exact = false) {
  const secs = Math.floor(ms / 1000);
  const digits = (n: number) => n.toString().padStart(2, "0");
  const h = secs >= 3600 ? digits(Math.floor(secs / 3600)) + ":" : "";
  const fraction = exact && ms % 1000 ? "." + String(ms % 1000).padStart(3, "0").replace(/0+$/, "") : "";
  return h + digits(Math.floor(secs / 60) % 60) + ":" + digits(secs % 60) + fraction;
}
// These are dates in the source calendar. A different browser timezone must not move a hit across midnight.
const when = (s: string, locale: string) => new Date(s.slice(0, 10)).toLocaleDateString(locale, {
  year: "numeric", month: "short", day: "numeric", timeZone: "UTC",
});
const location = (v: VideoClip) => v.root_alias + "/" + v.rel_path;

/** Only fetch Worker-generated previews close to the viewport. Drop URLs, including when a request completes late. */
function Frame({ id, at, issue, lazy = false }: { id: string; at: number | null; issue?: VideoClip["preview_issue"]; lazy?: boolean }) {
  const { t } = useTranslation();
  const container = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (at === null) return;
    let url: string | undefined;
    const controller = new AbortController();
    const load = async () => {
      try {
        const image = await videoFrame(id, at, controller.signal);
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(image);
        setSrc(url);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    };
    let observer: IntersectionObserver | undefined;
    if (lazy && typeof IntersectionObserver !== "undefined" && container.current) {
      observer = new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting) {
          observer?.disconnect();
          void load();
        }
      }, { rootMargin: "300px" });
      observer.observe(container.current);
    } else void load();
    return () => {
      observer?.disconnect();
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, at, lazy]);
  return (
    <span ref={container} className="film-frame" aria-busy={at !== null && !src && !failed}>
      {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} /> :
        <span className="film-fallback"><StudioIcon name="video" size={28} />
          {failed ? t("film.frameError") : at === null ? t(issue ? [`frameIssue.card_${issue}`, "film.noFrame"] : "film.noFrame") : null}
        </span>}
    </span>
  );
}

export function VideoTile({ clip, open }: { clip: VideoClip; open: (button: HTMLButtonElement) => void }) {
  const { t, i18n } = useTranslation();
  const match = clip.matched_at_ms ?? (clip.match === "visual" ? clip.at_ms : null);
  const at = match ?? clip.at_ms ?? clip.frames_ms[Math.floor(clip.frames_ms.length / 2)] ?? null;
  const direct = clip.match !== "visual" && clip.match !== "suggested" && clip.match !== "all";
  const time = match !== null ? clock(match, true) : "";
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
        {clip.duration_ms !== null ? <span className="film-duration">{clock(clip.duration_ms)}</span> : null}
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

export function VideoPreview({ clip, trigger, onDismiss }: { clip: VideoClip; trigger: HTMLButtonElement; onDismiss: () => void }) {
  const { t, i18n } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const thumbs = useRef<HTMLDivElement>(null);
  const match = clip.matched_at_ms ?? (clip.match === "visual" ? clip.at_ms : null);
  const initial = match ?? clip.at_ms;
  const [index, setIndex] = useState(() => initial === null ? Math.floor(clip.frames_ms.length / 2) : Math.max(0, clip.frames_ms.indexOf(initial)));
  const at = clip.frames_ms[index] ?? null;
  const [failed, setFailed] = useState(false);
  const reveal = platform().revealInFileManager;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      el.close();
      trigger.focus({ preventScroll: true });
    };
  }, [trigger]);
  return (
    <dialog ref={dialog} aria-labelledby="film-title" className="film-dialog" data-empty={at === null} onCancel={(e) => { e.preventDefault(); onDismiss(); }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onDismiss();
        } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && clip.frames_ms.length) {
          e.preventDefault();
          const i = Math.max(0, Math.min(clip.frames_ms.length - 1, index + (e.key === "ArrowLeft" ? -1 : 1)));
          setIndex(i);
          const thumbnail = thumbs.current?.querySelectorAll<HTMLButtonElement>("button")[i];
          thumbnail?.focus({ preventScroll: true });
          thumbnail?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
        }
      }}>
      <header>
        <StudioIcon name="video" />
        <h2 id="film-title" dir="auto">{clip.name}</h2>
        <button type="button" onClick={onDismiss} aria-label={t("film.close")}><StudioIcon name="x" size={21} /></button>
      </header>
      {at !== null ? <>
        <div className="film-stage">
          <Frame key={at} id={clip.id} at={at} />
          <span className="film-playhead" aria-live="polite">{clock(at, true)}{clip.duration_ms !== null ? " / " + clock(clip.duration_ms) : ""}</span>
        </div>
        <div ref={thumbs} className="film-strip" role="group" aria-label={t("film.frames")}>
          {clip.frames_ms.map((ms, n) => (
            <button key={ms} type="button" aria-pressed={n === index} onClick={() => setIndex(n)}>
              <Frame id={clip.id} at={ms} />
              <span>{clock(ms, true)}</span>
              {match === ms ? <strong>{t(clip.match === "suggested" ? "visualReference.point" : "film.similar")}</strong> : null}
            </button>
          ))}
        </div>
        <p className="film-keys">{t("film.help")}</p>
      </> : null}
      {at === null || clip.sample_target || clip.preview_issue || clip.visual_issue ?
        <div className="film-coverage">
          {at === null ? <StudioIcon name="alert" size={18} /> : null}
          <div>
            {clip.sample_target ? <span>{t("frameIssue.coverage", { n: clip.frames_ms.length, total: clip.sample_target })}</span> : null}
            {clip.preview_issue ? <p>{t([`frameIssue.${clip.preview_issue}`, "film.noFrame"])}</p> : at === null ? <p>{t("film.noFrame")}</p> : null}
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
