import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { api, type VideoClip } from "../../lib/api";
import { formatDuration } from "../../lib/format";
import { readOnlyDemo } from "../../lib/demo";
import { endpoint } from "../../lib/platform";
import { fromApi } from "../activity/model";
import { OperationProgress } from "../activity/OperationProgress";
import { DecoderHelp } from "./DecoderHelp";
import { problemCode } from "./problem";
import { Frame, lengthCode, timeCode } from "./VideoFrame";

export type PlayerKeys = { key: (e: KeyboardEvent<HTMLElement>) => void };
const STEP_S = 5;
const WORTH_SAYING_S = 3; // a shorter wait needs no warning
const STARTLING_MS = 10_000; // after a longer one a sudden sound would be a surprise

/**
 * The sampled still is there at once. A copy the browser can play is made when it is asked for (ADR-0089) and takes
 * the still's place, at the moment that matched. The sampled frames are its chapters.
 */
export function VideoPlayer({ clip, match, keys, manage }: {
  clip: VideoClip; match: number | null; keys: Ref<PlayerKeys>; manage: () => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const frames = clip.frames_ms;
  const code = timeCode(clip);
  const first = match ?? clip.at_ms;
  const [index, setIndex] = useState(() => first === null ? Math.floor(frames.length / 2) : Math.max(0, frames.indexOf(first)));
  const at = frames[index];
  const stage = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const moment = useRef(at / 1000); // where the video is, or will start
  const wanted = useRef(false); // play was pressed: it starts by itself once it can
  const pointed = useRef(false); // the last chapter was pressed with a pointer: the next space is for the video
  const [shown, setShown] = useState(false);
  const [started, setStarted] = useState(false); // it has played: from here the native controls are enough
  const pressed = useRef(0);
  const [muted, setMuted] = useState(false);
  const [tall, setTall] = useState(false);
  const [source, setSource] = useState<string>();
  const again = useRef(false);
  const [broken, setBroken] = useState(false);

  const queryKey = ["video-playback", clip.id];
  const state = useQuery({
    queryKey, queryFn: () => api.videoPlayback(clip.id), retry: false, gcTime: 0, enabled: !readOnlyDemo(),
    refetchInterval: (q) => q.state.data?.status === "preparing" ? 500 : false,
  });
  const make = useMutation({
    // a question asked before the press may be answered after it: 「not there」 then hid the copy being made, nobody asked
    // again, and play did nothing (VID-PLAY-UI-015)
    onMutate: () => client.cancelQueries({ queryKey }),
    mutationFn: () => api.playVideo(clip.id),
    onSuccess: async (now) => {
      await client.cancelQueries({ queryKey }); // one asked meanwhile, too
      client.setQueryData(queryKey, now);
    },
  });
  const control = useMutation({
    mutationFn: (act: "cancel" | "resume") => act === "cancel" ? api.cancelOp(op!.id) : api.resumeOp(op!.id),
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  const now = state.data;
  const op = now?.operation;
  const url = now?.status === "ready" ? now.url : null;
  useEffect(() => {
    let current = true;
    setShown(false);
    if (!url) setSource(undefined);
    else void endpoint(url).then((r) => { if (current) setSource(r.url); });
    return () => { current = false; };
  }, [url]);
  // the list looks at what is running once a second: a copy that took less was never seen there (VID-UI-032)
  const listed = clip.play_ready === true;
  useEffect(() => {
    if (url && !listed) void client.invalidateQueries({ queryKey: ["videos"] });
  }, [client, listed, url]);

  const start = () => {
    wanted.current = true;
    pressed.current = performance.now();
    setMuted(false);
    again.current = false;
    setBroken(false);
    make.mutate();
  };
  const jump = (n: number) => {
    setIndex(n);
    moment.current = frames[n] / 1000;
    if (video.current) video.current.currentTime = moment.current;
  };
  // Pressing play asks for the sound as well. A browser may refuse it once the press is long ago: then it plays
  // without, and says so (VID-PLAY-UI-012).
  const begin = () => {
    const v = video.current;
    if (!v) return start();
    pressed.current = performance.now();
    run(v);
    v.focus({ preventScroll: true }); // the button goes away
  };
  const run = (v: HTMLVideoElement) => {
    const quietly = () => {
      v.muted = true;
      setMuted(true);
      void v.play().catch(() => undefined);
    };
    if (performance.now() - pressed.current > STARTLING_MS) quietly();
    else void v.play().catch((e: unknown) => { if (e instanceof DOMException && e.name === "NotAllowedError") quietly(); });
  };
  const toggle = () => {
    const v = video.current;
    if (!v) { if (now?.status !== "preparing" && !make.isPending && !readOnlyDemo()) start(); }
    else if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  };
  useImperativeHandle(keys, () => ({
    key: (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement;
      if (el === video.current) return; // the native controls have their own keys, the same ones
      const v = video.current;
      if (e.key === " ") {
        if (el.closest("button, a, summary, input, select") && !(pointed.current && el.closest("[data-chapter]"))) return;
        e.preventDefault();
        toggle();
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        const way = e.key === "ArrowLeft" ? -1 : 1;
        pointed.current = false;
        if (v && !el.closest("[data-chapter]")) {
          const end = Number.isFinite(v.duration) ? v.duration : (clip.duration_ms ?? 0) / 1000;
          v.currentTime = Math.max(0, Math.min(end, v.currentTime + way * Math.min(STEP_S, end / 4)));
          return;
        }
        const n = Math.max(0, Math.min(frames.length - 1, index + way));
        jump(n);
        const chapter = strip.current?.querySelectorAll<HTMLButtonElement>("button")[n];
        chapter?.focus({ preventScroll: true });
        chapter?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
      }
    },
  }));
  // what was pressed goes away (play, cancel): the keyboard stays inside the dialog, never on <body>
  useEffect(() => {
    if (document.activeElement === document.body) (video.current ?? stage.current)?.focus({ preventScroll: true });
  }, [now?.status, source, make.isPending]);

  const failure = broken ? "broken" : make.error ? problemCode(make.error) ?? "VIDEO_PLAY_FAILED" : now?.status === "failed" ? now.error ?? "VIDEO_PLAY_FAILED" : null;
  const preparing = !failure && (make.isPending || now?.status === "preparing");
  const estimate = now?.estimate_s;
  const { done: at_ms = 0, total = 0 } = op?.progress ?? {};
  const done = total ? Math.round((100 * at_ms) / total) : 0;
  return <>
    <div ref={stage} tabIndex={-1} className="film-stage" data-tall={tall} data-playing={shown}>
      <Frame key={shown ? "still" : at} id={clip.id} at={shown ? first ?? at : at} onSize={(w, h) => setTall(h > w)} />
      {source && !broken ? <video ref={video} key={source} src={source} controls playsInline preload="auto" data-shown={shown}
        aria-label={t("videoPlay.player", { name: clip.name })}
        onLoadedMetadata={(e) => {
          e.currentTarget.currentTime = moment.current;
          if (wanted.current) run(e.currentTarget);
        }}
        onLoadedData={() => setShown(true)}
        onPlay={() => setStarted(true)}
        onTimeUpdate={(e) => {
          moment.current = e.currentTarget.currentTime;
          const ms = moment.current * 1000 + 50;
          setIndex(Math.max(0, frames.findLastIndex((f) => f <= ms)));
        }}
        onVolumeChange={(e) => { if (!e.currentTarget.muted) setMuted(false); }}
        onError={() => {
          setShown(false);
          if (again.current) return setBroken(true);
          again.current = true; // the address had run out, or the copy was removed: ask once more
          setSource(undefined);
          void state.refetch().then((r) => { if (r.data?.url) return endpoint(r.data.url).then((x) => setSource(x.url)); });
        }} /> : null}
      {!shown && <span className="film-playhead" aria-live="polite">{code(at)}{clip.duration_ms !== null ? " / " + lengthCode(clip) : ""}</span>}
      {(source ? shown && !started : !preparing) && !failure && !readOnlyDemo() ? <div className="film-start" data-asked={state.isFetched}>
        <button type="button" data-first="" onClick={begin} aria-label={t("videoPlay.playFrom", { at: code(at) })}><StudioIcon name="play" size={30} /></button>
        {now?.status !== "none" || (now.mode && (estimate ?? 0) <= WORTH_SAYING_S) ? null :
          <small>{now.mode && estimate ? t("videoPlay.first", { time: formatDuration(estimate * 1000, i18n.language) }) : t("videoPlay.firstUnknown")}</small>}
      </div> : null}
      {muted && shown ? <button type="button" className="film-muted" onClick={() => {
        if (video.current) video.current.muted = false;
        setMuted(false);
        video.current?.focus({ preventScroll: true });
      }}>{t("videoPlay.unmute")}</button> : null}
      {preparing ? <div className="film-preparing">
        <p role="status">{t(op?.status === "cancelling" || control.isPending ? "videoPlay.stopping" : op?.status === "paused" ? "videoPlay.paused" : "videoPlay.preparing")}</p>
        {done ? <strong className="tnum">{t("common.percent", { n: done })}</strong> : null}
        {op ? <OperationProgress op={fromApi(op)} variant="inline" unknown={!done} sayElapsed={(elapsed) => t("dock.elapsed", { elapsed })} /> : null}
        {op?.status === "paused" ? <Button onClick={() => control.mutate("resume")}>{t("videoPlay.resume")}</Button> : null}
        {op && op.status !== "cancelling" ? <Button variant="ghost" onClick={() => { wanted.current = false; control.mutate("cancel"); }}>{t("videoPlay.cancel")}</Button> : null}
      </div> : null}
      {failure ? <div className="film-preparing" role="alert">
        <StudioIcon name="alert" />
        <p>{t([`videoPlay.${failure}`, "videoPlay.VIDEO_PLAY_FAILED"])}</p>
        <Button onClick={start}>{t("videoPlay.retry")}</Button>
        {failure === "VIDEO_NO_SPACE" ? <Link to="/system/doctor" className="touch-link">{t("videoPlay.storage")}</Link> : null}
        {failure === "VIDEO_SOURCE_CHANGED" ? <Button variant="ghost" onClick={manage}>{t("videoPlay.update")}</Button> : null}
        {["VIDEO_DECODER_MISSING", "VIDEO_DECODER_UNSUPPORTED", "VIDEO_ENCODER_MISSING"].includes(failure) ? <DecoderHelp /> : null}
      </div> : null}
    </div>
    {frames.length > 1 ? <div ref={strip} className="film-strip" role="group" onBlur={() => { pointed.current = false; }} aria-label={t("film.frames")}>
      {frames.map((ms, n) => (
        <button key={ms} type="button" data-chapter="" aria-pressed={n === index} onClick={(e) => {
          jump(n);
          pointed.current = e.detail > 0;
        }}>
          <Frame id={clip.id} at={ms} />
          <span>{code(ms)}</span>
          {match === ms ? <strong>{t(clip.match === "suggested" ? "visualReference.point" : "film.similar")}</strong> : null}
        </button>
      ))}
    </div> : null}
    <p className="film-keys">{t("film.help")}</p>
  </>;
}
