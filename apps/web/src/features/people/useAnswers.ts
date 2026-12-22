// 「是」 and 「不是」 about possible photos (FACE-UI-043): each is saved the moment it is given, one after another, and the
// photo moves at once. What could not be saved goes back where it was and says so. A while after a 「是」 the search runs
// again with what was confirmed, and its answer is joined to what was found, so nothing found before is lost.
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../../lib/api";
import { codeOf } from "./codes";
import { mergeFinds, type FindResult, type Found } from "./findMerge";

const AGAIN_MS = 1200;
type Last = { yes: Found[]; no: Found[]; /** the change it was saved as */ id?: string };
type State = { yes: Found[]; no: Found[]; more: FindResult | null; given: Last[]; failed: Last | null; undoFailed: boolean; fresh: number | null; searchFailed: boolean; restored: { at: number; ids: string[] }; already: number };
const NOTHING: State = { yes: [], no: [], more: null, given: [], failed: null, undoFailed: false, fresh: null, searchFailed: false, restored: { at: 0, ids: [] }, already: 0 };

export type Answers = {
  /** false: asked about first (many at once, or their last photo), so nothing is saved yet */
  answer: (yes: Found[], no: Found[], agreed?: boolean) => boolean;
  /** faces said to be them, or not, here */
  confirmed: Set<string | undefined>;
  rejected: Set<string | undefined>;
  /** photos the last 「復原」 brought back, for focus to go to */
  restored: { at: number; ids: string[] };
  /** something was taken back elsewhere: what was answered here no longer describes the page */
  forget: () => void;
  /** the changes made here that still stand, and one that does not any more: taken back in another tab */
  changes: string[];
  drop: (id: string) => void;
  /** how often 「復原」 found it taken back already (FACE-UI-075) */
  already: number;
  undo: () => void;
  retry: () => void;
  last: { yes: number; no: number } | null;
  /** photos said not to be them since the last 「是」 */
  noRun: number;
  failed: boolean;
  undoFailed: boolean;
  /** photos the search with the confirmed faces added since the last answer; null until it has run */
  fresh: number | null;
  /** the answers are saved, but the search with them did not come back */
  searchFailed: boolean;
  again: () => void;
};

const minus = (list: Found[], gone: Found[]) => list.filter((f) => !gone.some((g) => g.face_id === f.face_id));

/** one change off the list, and its photos as they were before it */
const without = (s: State, gone: Last | undefined): State => ({
  ...s,
  yes: minus(s.yes, gone?.yes ?? []),
  no: minus(s.no, gone?.no ?? []),
  more: gone?.yes.length ? null : s.more,
  given: s.given.filter((g) => g !== gone),
  fresh: null,
  searchFailed: false,
  undoFailed: false,
});

export function useAnswers(person: string | null, first: FindResult): { found: FindResult; answers: Answers | null } {
  const qc = useQueryClient();
  const [state, setState] = useState<State>(NOTHING);
  // what was on screen when the first 「是」 since the last search was given: 「又找到 N 張」 counts from there. The page's
  // own searches may bring the new photos before this one does, and it then said nothing (FACE-UI-064)
  const before = useRef<Set<string> | null>(null);
  const who = useRef(person);
  if (who.current !== person) {
    who.current = person;
    before.current = null;
    setState(NOTHING);
  }
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const given = useRef(state.given);
  given.current = state.given;
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const found = useMemo(() => {
    const all = mergeFinds([first, ...(state.more ? [state.more] : []), { sure: state.yes, maybe: [] }]);
    if (!state.no.length) return all;
    const not = new Set(state.no.map((f) => f.face_id));
    const keep = (f: Found) => !f.face_id || !not.has(f.face_id);
    return { sure: all.sure.filter(keep), maybe: all.maybe.filter(keep) };
  }, [first, state.more, state.yes, state.no]);
  const shown = useRef(found);
  shown.current = found;

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["people"] });
    for (const k of ["person", "person-history", "person-candidates"]) void qc.invalidateQueries({ queryKey: [k, who.current] });
  }, [qc]);

  const again = useCallback(() => {
    window.clearTimeout(timer.current);
    const pid = who.current;
    timer.current = window.setTimeout(() => {
      void api.findFaces({ person_id: pid! }).then(
        (more) => {
          if (who.current !== pid) return;
          const had = before.current ?? new Set();
          before.current = null;
          setState((s) => {
            const not = new Set(s.no.map((f) => f.face_id));
            const fresh = [...more.sure, ...more.maybe].filter((f) => !had.has(f.asset_id) && !not.has(f.face_id)).length;
            return { ...s, more: mergeFinds([...(s.more ? [s.more] : []), more]), fresh, searchFailed: false };
          });
        },
        () => who.current === pid && setState((s) => ({ ...s, searchFailed: true })), // the answers are saved: said, with a way to ask again
      );
    }, AGAIN_MS);
  }, []);

  const answer = useCallback((yes: Found[], no: Found[]) => {
    const pid = who.current;
    if (!pid || !(yes.length + no.length)) return true;
    if (yes.length) before.current ??= new Set([...shown.current.sure, ...shown.current.maybe].map((f) => f.asset_id));
    setState((s) => ({ ...s, searchFailed: false, yes: [...minus(s.yes, no), ...yes], no: [...minus(s.no, yes), ...no], failed: null, undoFailed: false }));
    const id = (f: Found) => f.face_id!;
    line.current = line.current.then(() =>
      api.reviewPerson(pid, { yes: yes.map(id), no: no.map(id) }).then(
        (r) => {
          if (who.current !== pid) return;
          setState((s) => ({ ...s, given: [...s.given, { yes, no, id: r?.id }], fresh: null }));
          refresh();
          if (yes.length) again();
        },
        () => {
          if (who.current !== pid) return;
          // back where they were, and said beside them
          setState((s) => ({ ...s, yes: minus(s.yes, yes), no: minus(s.no, no), failed: { yes: [...(s.failed?.yes ?? []), ...yes], no: [...(s.failed?.no ?? []), ...no] } }));
        },
      ),
    );
    return true;
  }, [again, refresh]);

  const undo = useCallback(() => {
    const pid = who.current;
    if (!pid) return;
    window.clearTimeout(timer.current);
    before.current = null;
    line.current = line.current.then(() => {
      const last = given.current.at(-1);
      const id = last?.id;
      const back = (already: boolean) => {
        if (who.current !== pid) return;
        setState((s) => ({
          ...without(s, s.given.at(-1)),
          already: s.already + (already ? 1 : 0),
          restored: { at: s.restored.at + 1, ids: [...(last?.yes ?? []), ...(last?.no ?? [])].map((f) => f.asset_id) },
        }));
        refresh();
      };
      return (id ? api.undoReview(pid, id) : api.undoReview(pid)).then(
        () => back(false),
        (e: unknown) => {
          if (e instanceof ApiError && (e.status === 404 || codeOf(e).code === "NOTHING_TO_UNDO")) return back(true); // done elsewhere: the page is what is out of date
          if (who.current === pid) setState((s) => ({ ...s, undoFailed: true }));
        },
      );
    });
  }, [refresh]);

  const forget = useCallback(() => {
    window.clearTimeout(timer.current);
    before.current = null;
    setState(NOTHING);
  }, []);

  const drop = useCallback((id: string) => setState((s) => without(s, s.given.find((g) => g.id === id))), []);

  const last = state.given.at(-1);
  const answers: Answers | null = person
    ? {
        answer,
        confirmed: new Set(state.yes.map((f) => f.face_id)),
        rejected: new Set(state.no.map((f) => f.face_id)),
        restored: state.restored,
        forget,
        changes: state.given.flatMap((g) => g.id ?? []),
        drop,
        already: state.already,
        undo,
        retry: () => state.failed && answer(state.failed.yes, state.failed.no),
        last: last ? { yes: last.yes.length, no: last.no.length } : null,
        noRun: state.given.slice(state.given.findLastIndex((g) => g.yes.length > 0) + 1).reduce((n, g) => n + g.no.length, 0),
        failed: Boolean(state.failed),
        undoFailed: state.undoFailed,
        fresh: state.fresh,
        searchFailed: state.searchFailed,
        again,
      }
    : null;
  return { found, answers };
}
