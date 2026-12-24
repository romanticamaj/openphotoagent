import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { api, type VideoClip, type VideoDraftRequest } from "../../lib/api";
import { readOnlyDemo } from "../../lib/demo";
import { formatBytes } from "../../lib/format";
import { folderProblem, useDestination } from "../organize/destinationRules";
import { problemCode } from "./problem";
import { useGlide } from "./useGlide";
import { VideoTile } from "./VideoPreview";
import "./video-copy.css";

const MAX = 20;
function moment(clip: VideoClip) {
  return clip.matched_at_ms ?? clip.at_ms ?? clip.frames_ms[Math.floor(clip.frames_ms.length / 2)];
}
function usable(clip: VideoClip) {
  const at = moment(clip);
  return clip.copy_ready === true && clip.worker_id && clip.generation && clip.match !== "suggested" &&
    Number.isSafeInteger(at) && at >= 0 && clip.frames_ms.includes(at) && clip.size_bytes > 0;
}

/** What was chosen stays while the person looks for more (VID-DRAFT-UI-001). A chosen clip that is among the results
 * under another version of its file has changed. One that is not among them is checked when the copy is prepared. */
const changed = (chosen: VideoClip[], clips: VideoClip[]) => {
  const seen = new Map(clips.map((v) => [v.id, v]));
  return chosen.some((v) => {
    const now = seen.get(v.id);
    return now !== undefined && (!usable(now) || now.generation !== v.generation || now.size_bytes !== v.size_bytes);
  });
};

function whyNot(clip: VideoClip) {
  if (clip.preview_issue === "decode_failed") return "broken";
  return clip.preview_issue === "decoder_missing" || clip.preview_issue === "decoder_unsupported" ? "noDecoder" : "missing";
}

export function VideoChoice({ clips, chosen, setChosen }: {
  clips: VideoClip[]; chosen: VideoClip[]; setChosen: (clips: VideoClip[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const [dialog, setDialog] = useState(false);
  const enabled = !readOnlyDemo() && (chosen.length > 0 || clips.some((v) => v.copy_ready !== undefined));
  const stale = changed(chosen, clips);
  const here = new Set(clips.map((v) => v.id));
  const elsewhere = chosen.filter((v) => !here.has(v.id)).length;
  const clear = () => { setDialog(false); setChosen([]); };
  return <>
    {enabled && <div className="video-choice" data-active={!!chosen.length}>
      {stale ? <span role="alert">{t("videoDraft.changed")}</span> : chosen.length ? <>
        <Button type="button" onClick={() => setDialog(true)}>{t("videoDraft.copy", { n: chosen.length })}</Button>
        <span className="tnum">{formatBytes(chosen.reduce((sum, c) => sum + c.size_bytes, 0), i18n.language)}</span>
        {elsewhere > 0 && <span className="tnum">{t("videoDraft.elsewhere", { n: elsewhere })}</span>}
        {chosen.length === MAX && <span role="status">{t("videoDraft.limit")}</span>}
      </> : <span>{t("videoDraft.pick")}</span>}
      {!!chosen.length && <button type="button" className="btn btn-md underline" onClick={clear}>{t("videoDraft.clear")}</button>}
    </div>}
    {enabled && dialog && !stale && chosen.length > 0 && <DraftDialog clips={chosen} close={() => setDialog(false)} clear={clear} />}
  </>;
}

export function VideoResultsGrid({ clips, total, open, chosen, setChosen }: {
  clips: VideoClip[]; total: number; open: (clip: VideoClip, trigger: HTMLButtonElement) => void;
  chosen: VideoClip[]; setChosen: (clips: VideoClip[]) => void;
}) {
  const { t } = useTranslation();
  const enabled = !readOnlyDemo() && clips.some((v) => v.copy_ready !== undefined);
  const ids = new Set(chosen.map((v) => v.id));
  const stale = changed(chosen, clips);
  const grid = useGlide(clips.map((c) => c.id));
  return (
    <div ref={grid} className="film-grid" data-count={total}>
      {clips.map((clip) => {
        const tile = <VideoTile key={clip.id} clip={clip} open={(trigger) => open(clip, trigger)} />;
        if (!enabled) return tile;
        const picked = ids.has(clip.id);
        const reason = stale ? "changed" : !usable(clip) ? whyNot(clip) :
          chosen.length && clip.worker_id !== chosen[0].worker_id ? "other" : !picked && chosen.length >= MAX ? "limit" : "";
        return <div className="video-pick" key={clip.id} data-selected={picked}>
          {tile}
          <label>
            <input type="checkbox" aria-label={t("videoDraft.choose", { name: clip.name })} checked={picked}
              aria-disabled={!!reason} aria-describedby={reason ? "copy-" + clip.id : undefined}
              onChange={() => {
                if (reason) return;
                setChosen(picked ? chosen.filter((v) => v.id !== clip.id) : [...chosen, clip]);
              }} />
          </label>
          {reason && <small id={"copy-" + clip.id}>{t("videoDraft." + reason)}</small>}
        </div>;
      })}
    </div>
  );
}

/** The month folder as the plan will name it: the clip's own calendar, whatever this computer's time zone. */
const monthOf = (v: VideoClip) => (v.created_at ?? v.modified_at).slice(0, 7).replace("-", "/");

const ARROW = " \u2192 ";

function DraftDialog({ clips, close, clear }: { clips: VideoClip[]; close: () => void; clear: () => void }) {
  const { t, i18n } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const roots = useQuery({ queryKey: ["roots"], queryFn: api.roots });
  const owned = roots.data?.filter((root) => root.worker_id === clips[0].worker_id);
  const { writable, alias, setChosen } = useDestination(owned);
  const [sub, setSub] = useState("");
  const [layout, setLayout] = useState<VideoDraftRequest["layout"]>("by-date");
  const create = useMutation({
    mutationFn: (body: VideoDraftRequest) => api.prepareVideoCopy(body),
    onError: () => { submitting.current = false; },
  });
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const folder = folderProblem(sub);
  const reason = create.isPending || roots.isPending ? { code: "BUSY", message: t("common.working") } :
    !alias || folder ? { code: "DESTINATION", message: t("organize." + (folder ?? (writable.length ? "chooseTarget" : "noWritableTarget"))) } : null;
  const submit = () => {
    if (reason || submitting.current) return;
    submitting.current = true;
    create.mutate({
      items: clips.map((v) => ({ video_id: v.id, generation: v.generation!, at_ms: moment(v) })),
      target: { root_alias: alias, sub_path: sub }, layout,
    });
  };
  const size = formatBytes(clips.reduce((sum, v) => sum + v.size_bytes, 0), i18n.language);
  return <dialog ref={dialog} className="video-copy-dialog" aria-labelledby="v-copy-title"
    onCancel={(e) => { e.preventDefault(); if (!submitting.current) close(); else if (create.data) clear(); }}
    onKeyDown={(e) => { if (e.repeat && e.key === "Enter") e.preventDefault(); e.stopPropagation(); }}>
    <h2 id="v-copy-title">{t("videoDraft.title")}</h2>
    <strong className="tnum">{t("videoDraft.size", { n: clips.length, size })}</strong>
    <p>{t("videoDraft.notice")}</p>
    {create.data ? <VideoPreparation id={create.data.operation_id} dismiss={clear} /> : <>
      <div className="video-copy-target">
        <label>{t("batch.root")}
          <select value={alias} aria-disabled={create.isPending} onChange={(e) => { if (!submitting.current) setChosen(e.target.value); }}>
            <option value="">{t("organize.chooseTarget")}</option>
            {writable.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <label>{t("batch.subPath")}
          <input type="text" value={sub} readOnly={create.isPending} aria-invalid={!!folder}
            aria-describedby="v-copy-hint" onChange={(e) => setSub(e.target.value)} />
        </label>
      </div>
      {roots.isError && <button type="button" className="underline" onClick={() => void roots.refetch()}>{t("studio.retry")}</button>}
      <small id="v-copy-hint">{t("organize.subHint")}</small>
      <fieldset>
        <legend>{t("videoDraft.layout")}</legend>
        {(["by-date", "flat"] as const).map((key) => <label key={key}>
          <input type="radio" name="video-layout" checked={layout === key} aria-disabled={create.isPending}
            onChange={() => { if (!submitting.current) setLayout(key); }} />
          {t(key === "by-date" ? "videoDraft.byDate" : "videoDraft.flat")}
        </label>)}
      </fieldset>
      {layout === "by-date" && <small>{t("videoDraft.dateHelp")}</small>}
      <ul aria-label={t("videoDraft.dest")}>
        {clips.map((v) => <li key={v.id}>
          <bdi>{v.root_alias}/{v.rel_path}</bdi>
          {alias && !folder && <><span aria-hidden="true">{ARROW}</span><bdi>{[alias, sub, layout === "by-date" && monthOf(v), v.name].filter(Boolean).join("/")}</bdi></>}
        </li>)}
      </ul>
      <p>{t("videoDraft.collision")}</p>
      {create.isError && <p role="alert">{t(["videoDraft." + problemCode(create.error), "videoDraft.failed"])}</p>}
      <footer>
        <Button type="button" disabledReason={reason} onClick={submit}>{t("videoDraft.submit")}</Button>
        <Button type="button" variant="ghost" disabledReason={create.isPending ? reason : null} onClick={close}>{t("videoDraft.close")}</Button>
      </footer>
    </>}
  </dialog>;
}

export function VideoPreparation({ id, dismiss }: { id: string; dismiss: () => void }) {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const routed = useRef(false);
  const check = useQuery({
    queryKey: ["video-copy-draft", id], queryFn: () => api.videoCopyStatus(id), retry: false, gcTime: 0,
    refetchInterval: (q) => !q.state.error && ["pending", "running", "paused"].includes(q.state.data?.status ?? "") ? 800 : false,
  });
  const control = useMutation({
    mutationFn: (action: "cancel" | "resume") => action === "cancel" ? api.cancelOp(id) : api.resumeOp(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["video-copy-draft", id] }),
  });
  const status = check.data;
  useEffect(() => {
    if (routed.current || status?.status !== "done" || !status.plan_id || check.isError) return;
    routed.current = true;
    void nav({ to: "/plans/$planId", params: { planId: status.plan_id } });
  }, [status, nav, check.isError]);
  const busy = control.isPending ? { code: "BUSY", message: t("common.working") } : null;
  const active = status && ["running", "pending", "paused"].includes(status.status);
  return <section className="video-prepare">
    {check.isError || control.isError ? <p role="alert">{t("videoDraft.pollFailed")}{" "}
      <button type="button" className="underline" onClick={() => { control.reset(); void check.refetch(); }}>{t("studio.retry")}</button>
    </p> : !status ? <p role="status">{t("common.working")}</p> : active ? <>
      <p role="status" className={status.status === "paused" ? "" : "search-progress"}>{t("videoDraft.preparing", { done: formatBytes(status.done, i18n.language), total: formatBytes(status.total, i18n.language) })}</p>
      {status.total > 0 && <progress value={status.done} max={status.total} aria-label={t("videoDraft.title")} />}
      <footer>
        {status.status === "paused" && <Button disabledReason={busy} onClick={() => control.mutate("resume")}>{t("videoDraft.resume")}</Button>}
        <Button disabledReason={busy} variant="ghost" onClick={() => control.mutate("cancel")}>{t("videoDraft.stop")}</Button>
      </footer>
    </> : status.status === "cancelled" ? <p role="status">{t("videoDraft.cancelled")}</p>
      : status.status !== "done" || !status.plan_id ? <p role="alert">{t(["videoDraft." + status.error, "videoDraft.failed"])}</p> : null}
    <button type="button" className="underline" onClick={dismiss}>{t(active ? "videoDraft.background" : "videoDraft.close")}</button>
  </section>;
}
