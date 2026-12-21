// 整理時的動畫 (04 §4.4, ADR-0081 補充): while a plan is applied, its destination folders fill. Each card's number is
// the run's own count shared out in the executor's order (flight.ts); a few thumbnails travel from the waiting pile
// to their folder when the count advances, and only then. Paused or waiting, the board holds and says why. Undo is
// the same board emptying. Decoration is aria-hidden: the progress bar above remains the one statement of progress.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { mediaUrl, type Plan } from "../../lib/api";
import { allowsMotion, later, useCountUp, type After } from "../../lib/motion";
import { FolderIcon } from "./Destination";
import { boardOf, frameOf, type Board, type Flight } from "./flight";
import { useApplyRun } from "./PlanOutcome";

/** A thumbnail's trip (--motion-fly, 520 ms) and the last one's start (5 × 45 ms), with a little room. */
export const FLIGHT_MS = 800;
const hide = (e: { currentTarget: HTMLImageElement }) => { e.currentTarget.style.visibility = "hidden"; };

function Count({ n }: { n: number }) {
  const { t } = useTranslation();
  return <span className="org-run-count tnum">{t("organize.doneFolderCount", { n: useCountUp(n) })}</span>;
}

export function RunBoard({ board, at, held, reason, after = later }: { board: Board; at: number; held: boolean; reason?: string | null; after?: After }) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const seen = useRef(at);
  const [flights, setFlights] = useState<Flight[]>([]);
  const frame = useMemo(() => frameOf(board, at, at, true), [board, at]);
  useEffect(() => {
    const from = seen.current;
    seen.current = at;
    // only a step the run really took flies, and never while it is held
    const next = held || from === at || !allowsMotion() ? [] : frameOf(board, from, at, false).flights;
    setFlights((now) => (next.length || now.length ? next : now));
    if (!next.length) return;
    return after(FLIGHT_MS, () => setFlights([]));
  }, [board, at, held, after]);
  // where each thumbnail starts: the pile, measured once per batch (every read before any write)
  useLayoutEffect(() => {
    const root = box.current;
    if (!root || !flights.length) return;
    const pile = root.querySelector(".org-run-pile")?.getBoundingClientRect();
    const els = [...root.querySelectorAll<HTMLElement>(".org-fly")];
    const rects = els.map((el) => el.getBoundingClientRect());
    if (!pile) return;
    els.forEach((el, i) => {
      el.style.setProperty("--fx", `${Math.round(pile.left + pile.width / 2 - rects[i].left - rects[i].width / 2)}px`);
      el.style.setProperty("--fy", `${Math.round(pile.top + pile.height / 2 - rects[i].top - rects[i].height / 2)}px`);
    });
  }, [flights]);
  const cards = [...board.cards, ...(board.more ? [{ dir: "", total: board.steps.reduce((n, s) => n + (s === board.cards.length ? 1 : 0), 0), ids: [] as string[] }] : [])];
  return (
    <div ref={box} data-testid="run-board" data-held={held || undefined} className="org-run">
      <div className="org-run-pile" aria-hidden="true">
        <span>
          {frame.pileIds.map((id) => <img key={id} src={mediaUrl(id, "t256")} alt="" width={36} height={36} decoding="async" onError={hide} />)}
        </span>
        <span className="tnum">{frame.pile.toLocaleString(i18n.language)}</span>
      </div>
      <ul aria-label={t("organize.doneFolders")} className="org-run-cards">
        {cards.map((card, i) => {
          const landed = frame.landed[i] ?? 0;
          return (
            <li key={card.dir} data-done={(card.total > 0 && landed >= card.total) || undefined} style={{ "--fill": card.total ? landed / card.total : 0 } as CSSProperties}>
              <FolderIcon /><bdi>{card.dir || t("organize.moreFolders", { n: board.more })}</bdi><Count n={landed} />
              {card.ids.length > 0 && (
                <span className="org-run-thumbs" aria-hidden="true">
                  {card.ids.slice(0, landed).map((id) => <img key={id} src={mediaUrl(id, "t256")} alt="" width={36} height={36} decoding="async" onError={hide} />)}
                </span>
              )}
              {flights.map((f, k) => f.card !== i ? null : f.id
                ? <img key={f.key} className="org-fly" data-way={f.way} aria-hidden="true" src={mediaUrl(f.id, "t256")} alt="" width={36} height={36} style={{ "--k": k } as CSSProperties} onError={hide} />
                : <span key={f.key} className="org-fly" data-way={f.way} aria-hidden="true" style={{ "--k": k } as CSSProperties} />)}
            </li>
          );
        })}
      </ul>
      {held && reason ? <p role="status" className="org-run-held">{reason}</p> : null}
    </div>
  );
}

/** While applying: the run's own count (the operation the sidebar card shows), held unless that run is running. */
export function ApplyBoard({ plan }: { plan: Plan }) {
  const { t } = useTranslation();
  const { done, op } = useApplyRun(plan);
  const board = useMemo(() => boardOf(plan.actions ?? []), [plan.actions]);
  if (!board.cards.length) return null;
  const held = Boolean(op && op.status !== "running");
  const why = op?.waiting_reason;
  const reason = held && op
    ? [t(`activity.status.${op.status}`, { defaultValue: op.status }), why && (why === "SOURCE_OFFLINE" ? t("organize.waitingSource") : t(`waiting.${why}.text`, { defaultValue: why }))].filter(Boolean).join(t("organize.outJoin"))
    : null;
  return <RunBoard board={board} at={done} held={held} reason={reason} />;
}

/** While undoing: what was written, emptied by the server's own restored count, last in first out. */
export function UndoBoard({ plan }: { plan: Plan }) {
  const written = useMemo(() => (plan.actions ?? []).filter((a) => a.status === "done" || (a.status === "undone" && !a.error)), [plan.actions]);
  const board = useMemo(() => boardOf(written), [written]);
  const p = plan.undo_progress;
  if (!p || !board.cards.length) return null;
  return <RunBoard board={board} at={written.length - p.restored} held={p.state !== "running"} />;
}
