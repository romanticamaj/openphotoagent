// 整理時的動畫 (04 §4.4, ADR-0081 補充): while a plan is applied, its destination folders fill. Each card's number is
// the run's own count shared out in the executor's order (flight.ts); a few thumbnails travel from the waiting pile
// to their folder when the count advances, and only then. Paused or waiting, the board holds and says why. Undo is
// the same board emptying. Decoration is aria-hidden: the progress bar above remains the one statement of progress.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { mediaUrl, type Plan } from "../../lib/api";
import { allowsMotion, later, useCountUp, type After } from "../../lib/motion";
import { FolderIcon } from "./Destination";
import { boardOf, catchUp, frameOf, MAX_FLIGHTS, RECAP_FLIGHTS, RECAP_MS, RECAP_TICKS, type Board, type Flight } from "./flight";
import { useApplyRun } from "./PlanOutcome";

/** A thumbnail's trip (--motion-fly, 520 ms) and the last one's start (5 × 45 ms), with a little room. */
export const FLIGHT_MS = 800;
const hide = (e: { currentTarget: HTMLImageElement }) => { e.currentTarget.style.visibility = "hidden"; };

function Count({ n }: { n: number }) {
  const { t } = useTranslation();
  return <span className="org-run-count tnum">{t("organize.doneFolderCount", { n: useCountUp(n) })}</span>;
}

export function RunBoard({ board, at, held, reason, after = later, cap = MAX_FLIGHTS, ghost, truth }: { board: Board; at: number; held: boolean; reason?: string | null; after?: After; /** where the run really stands when the board is replaying it: the cards' numbers say this, at once (MOTION-061) */ truth?: number; /** thumbnails per step */ cap?: number; /** a picture of the board while it fades out under the summary (MOTION-060): not the board itself */ ghost?: boolean }) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const seen = useRef(at);
  const [flights, setFlights] = useState<Flight[]>([]);
  const frame = useMemo(() => frameOf(board, at, at, true), [board, at]);
  // a replay moves thumbnails; the numbers are the finished run's from its first frame, never a count-up under
  // 「整理完成」 as if work were still going on
  const real = useMemo(() => (truth === undefined ? null : frameOf(board, truth, truth, true).landed), [board, truth]);
  useEffect(() => {
    const from = seen.current;
    seen.current = at;
    // only a step the run really took flies, and never while it is held
    const next = held || from === at || !allowsMotion() ? [] : frameOf(board, from, at, false, cap).flights;
    setFlights((now) => (next.length || now.length ? next : now));
    if (!next.length) return;
    return after(FLIGHT_MS, () => setFlights([]));
  }, [board, at, held, after, cap]);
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
    <div ref={box} data-testid={ghost ? undefined : "run-board"} data-held={held || undefined} className="org-run">
      {/* empty: its place is kept (the thumbnails still fly from it on an undo), a lone 「0」 is not drawn (ORG-UI-092) */}
      <div className="org-run-pile" aria-hidden="true" data-empty={frame.pile === 0 || undefined}>
        <span>
          {frame.pileIds.map((id) => <img key={id} src={mediaUrl(id, "t256")} alt="" width={36} height={36} decoding="async" onError={hide} />)}
        </span>
        {/* a replay of a finished run states no count of what is left: nothing is (ORG-UI-097) */}
        {frame.pile > 0 && truth === undefined && <span className="tnum">{frame.pile.toLocaleString(i18n.language)}</span>}
      </div>
      <ul aria-label={t("organize.doneFolders")} className="org-run-cards">
        {cards.map((card, i) => {
          const landed = frame.landed[i] ?? 0;
          return (
            <li key={card.dir} data-done={(card.total > 0 && landed >= card.total) || undefined} style={{ "--fill": card.total ? landed / card.total : 0 } as CSSProperties}>
              <FolderIcon /><bdi>{card.dir || t("organize.moreFolders", { n: board.more })}</bdi>{real ? <span className="org-run-count tnum">{t("organize.doneFolderCount", { n: real[i] ?? 0 })}</span> : <Count n={landed} />}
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
export function ApplyBoard({ plan, shown }: { plan: Plan; /** what the board last drew, for the recap if the run ends ahead of it */ shown?: { current: number | null } }) {
  const { t } = useTranslation();
  const { done, op, leftN, left } = useApplyRun(plan);
  // a skipped file lands in no folder (ORG-UI-121)
  const named = (left ?? []).join(" ");
  const board = useMemo(() => {
    const out = new Set(named ? named.split(" ").map(Number) : []);
    return boardOf((plan.actions ?? []).filter((_, i) => !out.has(i)));
  }, [plan.actions, named]);
  const at = Math.max(0, done - leftN);
  const unnamed = leftN > 0 && !left;
  useEffect(() => {
    if (shown && board.cards.length && !unnamed) shown.current = at;
  }, [shown, at, board, unnamed]);
  if (!board.cards.length || unnamed) return null;
  const held = Boolean(op && op.status !== "running");
  const why = op?.waiting_reason;
  // paused by the person: the page says so above, with 「繼續」 under it (ORG-UI-108)
  const reason = held && op && !(op.status === "paused" && why === "PAUSED_BY_USER")
    ? [t(`activity.status.${op.status}`, { defaultValue: op.status }), why && (why === "SOURCE_OFFLINE" ? t("organize.waitingSource") : t(`waiting.${why}.text`, { defaultValue: why }))].filter(Boolean).join(t("organize.outJoin"))
    : null;
  return <RunBoard board={board} at={at} held={held} reason={reason} />;
}

/** The rows an undo empties: what was written, and what the undo has already taken back. */
const writtenOf = (plan: Plan) => (plan.actions ?? []).filter((a) => a.status === "done" || (a.status === "undone" && !a.error));

/** While undoing: what was written, emptied by the server's own restored count, last in first out. */
export function UndoBoard({ plan, shown }: { plan: Plan; shown?: { current: number | null } }) {
  const written = useMemo(() => writtenOf(plan), [plan]);
  const board = useMemo(() => boardOf(written), [written]);
  const p = plan.undo_progress;
  const at = p ? written.length - p.restored : null;
  const drawn = at !== null && board.cards.length > 0;
  useEffect(() => {
    if (shown && drawn) shown.current = at;
  }, [shown, at, drawn]);
  if (!p || !board.cards.length) return null;
  return <RunBoard board={board} at={written.length - p.restored} held={p.state !== "running"} />;
}

const recapRows = (plan: Plan, kind: "apply" | "undo") => (kind === "undo" ? writtenOf(plan) : (plan.actions ?? []).filter((a) => a.status === "done" || a.status === "planned"));

/** The board as the run left it, for the 200 ms it fades out under the summary that replaces it (MOTION-060). */
export function BoardGhost({ plan, kind }: { plan: Plan; kind: "apply" | "undo" }) {
  const rows = useMemo(() => recapRows(plan, kind), [plan, kind]);
  const board = useMemo(() => boardOf(rows), [rows]);
  if (!board.cards.length) return null;
  return <RunBoard board={board} at={recapEnd(plan, kind)} held={false} ghost />;
}

/** Where the board stands once the run is over: every row dealt with, or what an undo left in the folders. */
export function recapEnd(plan: Plan, kind: "apply" | "undo"): number {
  const rows = recapRows(plan, kind);
  return kind === "undo" ? rows.length - (plan.undo_progress?.restored ?? rows.length) : rows.filter((a) => a.status !== "planned").length;
}

/**
 * The run ended while the board still showed less (a fast run reports its progress in one tick, round 155-4): the
 * steps it took are played out as a record, in at most RECAP_MS, then `onOver`. The count beside it already says
 * the run is finished; nothing here says otherwise (MOTION-051/053).
 */
export function RunRecap({ plan, kind, from, onOver, after = later }: { plan: Plan; kind: "apply" | "undo"; from: number; onOver: () => void; after?: After }) {
  const rows = useMemo(() => recapRows(plan, kind), [plan, kind]);
  const board = useMemo(() => boardOf(rows), [rows]);
  const to = recapEnd(plan, kind);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const cancels = [...RECAP_TICKS, RECAP_MS].map((ms) => after(ms, () => setElapsed(ms)));
    return () => cancels.forEach((cancel) => cancel());
  }, [after]);
  const frame = catchUp(from, to, rows.length, elapsed, allowsMotion() && board.cards.length > 0);
  const over = useRef(onOver);
  over.current = onOver;
  useEffect(() => {
    if (frame.over) over.current();
  }, [frame.over]);
  if (frame.over) return null;
  return <RunBoard board={board} at={frame.at} truth={to} held={false} cap={RECAP_FLIGHTS} after={after} />;
}
