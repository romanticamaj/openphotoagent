// What a plan did, in plain words (UX audit 152): a counted progress bar while it runs, a summary that states what
// was written where and whether the originals were touched, a question before undo and a report after it.
// Every number comes from the plan's own action rows; nothing is claimed that the rows do not show.
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import type { Plan, PlanAction } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { useActivity } from "../activity/ActivityHost";
import { FolderIcon } from "./Destination";
import { PlanThumbs, sampleIds } from "./PlanThumbs";

const FOLDERS_SHOWN = 8;
type T = (key: string, options?: Record<string, unknown>) => string;

function tally(actions: PlanAction[], status: string) {
  const by = { copy: 0, move: 0, trash: 0, other: 0 };
  for (const a of actions) {
    if (a.status !== status || (status === "undone" && a.error)) continue;
    by[a.action === "copy" || a.action === "move" || a.action === "trash" ? a.action : "other"]++;
  }
  return by;
}

/** The files written, by the first folder under the output root: `sorted/藝術 (20)`. */
function topFolders(actions: PlanAction[]) {
  const groups = new Map<string, PlanAction[]>();
  for (const a of actions) {
    if (a.status !== "done" || a.action === "trash") continue;
    const cut = a.dst_rel.indexOf("/");
    const top = cut < 0 ? a.dst_alias : `${a.dst_alias}/${a.dst_rel.slice(0, cut)}`;
    if (!groups.has(top)) groups.set(top, []);
    groups.get(top)!.push(a);
  }
  return [...groups].sort((a, b) => b[1].length - a[1].length);
}

function Meter({ done, total, label, text, testId, fraction = total ? done / total : 0 }: { done: number; total: number; label: string; text: string; testId: string; /** finer than the count: the bytes of large files */ fraction?: number }) {
  return (
    <div className="org-apply">
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={fraction * total === done ? total : 100} aria-valuenow={fraction * total === done ? done : Math.floor(100 * fraction)} aria-valuetext={text} className="org-bar">
        <div className="op-fill" style={{ transform: `scaleX(${fraction})`, transformOrigin: "left" }} />
      </div>
      <p data-testid={testId} className="tnum text-sm text-[var(--text-muted)]">{text}</p>
    </div>
  );
}

/** While applying: how many of the plan's files have been dealt with. The action rows get their status when the
 * Worker hands the whole run back, so the count comes from the run's own operation, the one the sidebar card shows
 * (ORG-UI-076, audit 153: 「0／20」 here beside 「18／20」 there). The rows are the floor and the fallback. */
export function useApplyRun(plan: Plan) {
  const ops = useActivity().data ?? [];
  const total = plan.actions?.length ?? 0;
  const rows = plan.actions?.filter((a) => a.status !== "planned").length ?? 0;
  // the operation names its task, not its plan: take it when it says it is this plan, or when it is the only apply
  // that does not name another plan and it counts exactly this plan's files
  const applies = ops.filter((o) => o.type === "output.apply" && (o.progress as { total?: number } | null)?.total === total);
  const named = (o: (typeof ops)[number]) => (o.subject as { plan_id?: string } | null)?.plan_id;
  const unnamed = applies.filter((o) => !named(o));
  const op = applies.find((o) => named(o) === plan.id) ?? (unnamed.length === 1 ? unnamed[0] : undefined);
  const live = (op?.progress as { done?: number } | null | undefined)?.done ?? 0;
  // looked at and not written, by their place in the plan; a long list is only counted (ORG-UI-121)
  const { left_n: leftN = 0, left } = (op?.progress ?? {}) as { left_n?: number; left?: number[] };
  return { done: Math.min(total, Math.max(rows, live)), total, op, leftN, left };
}

export function ApplyProgress({ plan }: { plan: Plan }) {
  const { t, i18n } = useTranslation();
  const { done, total, op, leftN } = useApplyRun(plan);
  const { bytes_done: there, bytes_total: all, fraction } = (op?.progress ?? {}) as { bytes_done?: number; bytes_total?: number; fraction?: number };
  if (plan.origin === "video") {
    const count = t("videoDraft.applyCount", { done, total });
    // every byte is there, but a copy counts only once it has been read back and compared (VID-DRAFT-UI-019)
    const checking = all && (there ?? 0) >= all && done < total;
    const size = checking ? t("videoDraft.applyCheck", { total: formatBytes(all, i18n.language) }) + " · " : all ? t("videoDraft.applyBytes", { done: formatBytes(there ?? 0, i18n.language), total: formatBytes(all, i18n.language) }) + " · " : "";
    return <Meter done={done} total={total} fraction={all ? fraction : undefined} testId="apply-count" label={t("videoDraft.progress")} text={size + count} />;
  }
  return <Meter done={done} total={total} testId="apply-count" label={t("organize.applyProgressLabel")} text={leftN ? t("organize.applyCountLeft", { done, total, n: leftN }) : t("organize.applyCount", { done, total })} />;
}

/** While undoing: the server's own restored / total. */
export function UndoProgress({ plan }: { plan: Plan }) {
  const { t } = useTranslation();
  const p = plan.undo_progress;
  if (!p || !p.total) return null;
  return <Meter done={p.restored} total={p.total} testId="undo-count" label={t("organize.undoProgressLabel")} text={t(plan.origin === "video" ? "videoDraft.undoCount" : "organize.undoCount", { done: p.restored, total: p.total })} />;
}

/** How many videos, and the very folders they are in: the file rows are folded (VID-DRAFT-UI-015). */
function videoLine(t: T, actions: PlanAction[], n: number) {
  if (n === 0) return t("videoDraft.none");
  const dirs = [...new Set(actions.filter((a) => a.status === "done").map((a) => [a.dst_alias, ...a.dst_rel.split("/").slice(0, -1)].join("/")))];
  if (!dirs.length) return t("videoDraft.done", { n });
  const dest = dirs.slice(0, 3).join(t("organize.outJoin"));
  return t("videoDraft.doneTo", { n, dest }) + (dirs.length > 3 ? t("organize.outJoin") + t("organize.moreFolders", { n: dirs.length - 3 }) : "");
}

/** After applying (also partly, or cancelled midway): what was written, where, and what was left alone. */
export function DoneSummary({ plan, video, celebrate }: { plan: Plan; video: boolean; celebrate: boolean }) {
  const { t } = useTranslation();
  const actions = plan.actions ?? [];
  const done = tally(actions, "done");
  const folders = topFolders(actions);
  const dest = folders.length === 1 ? folders[0][0] : [...new Set(actions.filter((a) => a.status === "done").map((a) => a.dst_alias))].join(t("organize.outJoin"));
  const out = plan.outcome;
  const written = done.copy + done.move + done.trash + done.other;
  const left = actions.filter((a) => a.status === "planned").length;
  const held = actions.filter((a) => a.error === "KEPT_COPY_MISSING").length; // not a failure to look into: nothing was lost
  const same = actions.filter((a) => a.error === "KEPT_COPY_SAME_FILE").length;
  const forAnother = actions.filter((a) => a.error === "KEPT_FOR_ANOTHER").length;
  const failed = (out?.failed ?? 0) - held - same - forAnother;
  const exceptions = out
    ? [
        out.renamed > 0 && t("organize.outRenamed", { n: out.renamed }),
        out.same_skipped > 0 && t("organize.outSame", { n: out.same_skipped }),
        out.skipped > 0 && t("organize.outSkipped", { n: out.skipped }),
        held > 0 && t("organize.outKeptMissing", { n: held }),
        same > 0 && t("organize.outSameFile", { n: same }),
        forAnother > 0 && t("organize.outKeptForAnother", { n: forAnother }),
        failed > 0 && t("organize.outFailed", { n: failed }),
      ].filter(Boolean)
    : [];
  return (
    <div data-testid="outcome" data-celebrate={celebrate} className="org-summary">
      {video ? (
        <p>{videoLine(t, actions, out?.done ?? done.copy)}</p>
      ) : !actions.length && out ? (
        <p>{t("organize.outcomeDone", { n: out.done })}</p>
      ) : (
        <>
          {done.copy > 0 && <p>{t("organize.doneCopy", { n: done.copy, dest })}</p>}
          {done.move > 0 && <p>{t("organize.doneMove", { n: done.move, dest })}</p>}
          {done.trash > 0 && <p>{t("organize.doneTrash", { n: done.trash })}</p>}
          {done.other > 0 && <p>{t("organize.doneOther", { n: done.other })}</p>}
          {written === 0 && <p>{t("organize.doneNone")}</p>}
        </>
      )}
      {/* only when nothing but copies was ever planned: a move or a trash did touch the originals */}
      {actions.length > 0 && actions.every((a) => a.action === "copy") && (
        <p className="org-untouched">{t("organize.originalsUntouched")}</p>
      )}
      {!video && folders.length > 1 && (
        <ul data-testid="done-folders" aria-label={t("organize.doneFolders")} className="org-done-folders">
          {folders.slice(0, FOLDERS_SHOWN).map(([dir, list]) => (
            <li key={dir}>
              <FolderIcon /><bdi>{dir}</bdi><PlanThumbs ids={sampleIds([list])} /><span className="tnum">{t("organize.doneFolderCount", { n: list.length })}</span>
            </li>
          ))}
          {folders.length > FOLDERS_SHOWN && <li className="org-more">{t("organize.moreFolders", { n: folders.length - FOLDERS_SHOWN })}</li>}
        </ul>
      )}
      {/* one destination: it is named in the sentence above, its photos follow (ORG-UI-084) */}
      {!video && folders.length === 1 && <PlanThumbs ids={sampleIds([folders[0][1]])} />}
      {exceptions.length > 0 && <p className="org-exceptions tnum">{exceptions.join(t("organize.outJoin"))}</p>}
      {left > 0 && <p className="org-exceptions tnum">{t(video ? "videoDraft.left" : "organize.notDone", { n: left })}</p>}
    </div>
  );
}

function undoLines(t: T, prefix: "undoAsk" | "undone", n: ReturnType<typeof tally>) {
  return [
    n.copy > 0 && t(`organize.${prefix}Copy`, { n: n.copy }),
    n.move > 0 && t(`organize.${prefix}Move`, { n: n.move }),
    n.trash > 0 && t(`organize.${prefix}Trash`, { n: n.trash }),
    n.other > 0 && t(`organize.${prefix}Other`, { n: n.other }),
  ].filter(Boolean) as string[];
}

/** Undo asks first and says exactly what it will do; the safe choice has the focus, Escape and 取消 change nothing. */
export function UndoDialog({ plan, video = false, onCancel, onConfirm, closing = false }: { plan: Plan; video?: boolean; onCancel: () => void; onConfirm: () => void; /** leaving: still drawn, out of reach (MOTION-039) */ closing?: boolean }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  const done = tally(plan.actions ?? [], "done");
  const lines = video ? [t("videoDraft.undoAsk", { n: done.copy })] : undoLines(t, "undoAsk", done);
  function keys(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      onCancel();
    }
    if (e.key !== "Tab") return;
    // two buttons: Tab and Shift+Tab stay between them
    const stops = [...(box.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    if (!stops.length) return;
    e.preventDefault();
    const at = stops.indexOf(document.activeElement as HTMLElement);
    stops[(at + (e.shiftKey ? stops.length - 1 : 1)) % stops.length].focus();
  }
  return (
    <div ref={box} role="dialog" aria-modal="true" aria-labelledby="undo-title" aria-describedby="undo-body" className="org-dialog fixed inset-0 z-40 grid place-items-center bg-black/50 p-4" onKeyDown={keys} data-exiting={closing || undefined} inert={closing || undefined}>
      <div className="max-w-md space-y-4 rounded-[var(--radius-lg)] bg-[var(--surface)] p-6">
        <h2 id="undo-title" className="section-heading">{t(video ? "videoDraft.undoAskTitle" : "organize.undoAskTitle")}</h2>
        <div id="undo-body" className="space-y-1">
          {lines.map((line) => <p key={line}>{line}</p>)}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button ref={keep} variant="ghost" onClick={onCancel}>{t("organize.undoKeep")}</Button>
          <Button onClick={onConfirm}>{t("organize.undoConfirm")}</Button>
        </div>
      </div>
    </div>
  );
}

/** After undo: what was removed or put back, and the way to a new run. */
export function UndoneSummary({ plan, video }: { plan: Plan; video: boolean }) {
  const { t } = useTranslation();
  const back = tally(plan.actions ?? [], "undone");
  const lines = video && back.copy ? [t("videoDraft.undone", { n: back.copy })] : undoLines(t, "undone", back);
  const restored = plan.undo_progress?.restored ?? 0;
  if (!lines.length && restored > 0) lines.push(t("organize.undoneOther", { n: restored }));
  return (
    <div data-testid="undo-summary" className="org-summary" data-celebrate="false">
      {lines.map((line) => <p key={line}>{line}</p>)}
      <p>
        <Link to={video ? "/videos" : "/organize"} className="underline">{t(video ? "videoDraft.back" : "organize.again")}</Link>
      </p>
    </div>
  );
}

/** A clean-up lists what goes; this is what stays (TRASH-027). */
export function KeptFiles({ plan }: { plan: Plan }) {
  const { t, i18n } = useTranslation();
  const kept = [...new Set((plan.actions ?? []).flatMap((a) => (a.payload?.keep ? [`${a.payload.keep.alias}/${a.payload.keep.rel}`] : [])))];
  if (!kept.length) return null;
  return (
    <details data-testid="plan-kept" className="text-sm">
      <summary className="touch-row">{t("organize.willKeep", { n: kept.length.toLocaleString(i18n.language) })}</summary>
      <ul className="max-h-64 overflow-y-auto break-all text-[var(--text-muted)]">{kept.map((k) => <li key={k}>{k}</li>)}</ul>
    </details>
  );
}
