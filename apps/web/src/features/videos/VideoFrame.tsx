import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StudioIcon } from "../../components/StudioIcon";
import { videoFrame, type VideoClip } from "../../lib/api";

export function clock(ms: number, tenths = false) {
  const secs = Math.floor(ms / 1000);
  const digits = (n: number) => n.toString().padStart(2, "0");
  const h = secs >= 3600 ? digits(Math.floor(secs / 3600)) + ":" : "";
  const tenth = Math.floor((ms % 1000) / 100);
  const fraction = tenths && tenth ? "." + tenth : "";
  return h + digits(Math.floor(secs / 60) % 60) + ":" + digits(secs % 60) + fraction;
}

/** Whole seconds, unless the clip is so short, or its frames so close, that they would not tell them apart. */
export function timeCode(clip: Pick<VideoClip, "duration_ms" | "frames_ms">) {
  const whole = clip.frames_ms.map((ms) => clock(ms));
  const fine = (clip.duration_ms !== null && clip.duration_ms < 10_000) || new Set(whole).size < whole.length;
  return (ms: number) => clock(ms, fine);
}
export const lengthCode = (clip: Pick<VideoClip, "duration_ms">) =>
  clip.duration_ms === null ? "" : clock(clip.duration_ms, clip.duration_ms < 1000);

/** Only fetch Worker-generated previews close to the viewport. Drop URLs, including when a request completes late. */
export function Frame({ id, at, issue, lazy = false, onSize }: {
  id: string; at: number | null; issue?: VideoClip["preview_issue"]; lazy?: boolean; onSize?: (width: number, height: number) => void;
}) {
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
      {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)}
        onLoad={(e) => onSize?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} /> :
        <span className="film-fallback"><StudioIcon name="video" size={28} />
          {failed ? t("film.frameError") : at === null ? t(issue ? [`frameIssue.card_${issue}`, "film.noFrame"] : "film.noFrame") : null}
        </span>}
    </span>
  );
}
