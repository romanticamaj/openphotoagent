// The photos and faces a search is made with (07 §2.5). A photo is shown from this device (an object URL, freed when it
// goes); the API keeps its faces in memory for 10 minutes and stores nothing. Each reference is searched once and keeps
// its own answer, so one can be taken away again; the page joins them.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type FindBody, type LeftOut, type LooksLike, type QueryFace, type QueryReason } from "../../lib/api";
import type { FindResult } from "./findMerge";

export type Problem = QueryReason | "WORKER_OFFLINE" | "QUERY_EXPIRED" | "FACES_DISABLED" | "OTHER";
/** a face, or a person, the library already has */
export type LibraryFace = { face?: string; photo?: string; person?: string };
export type Reference = {
  id: number;
  step: "reading" | "choose" | "finding" | "ready" | "failed";
  /** a photo from this device */
  file?: File;
  url?: string;
  handle?: string;
  faces: QueryFace[];
  index: number | null;
  library?: LibraryFace;
  result: FindResult | null;
  problem: Problem | null;
  /** too_small: how many faces there were */
  small?: number;
  /** who in the library this may be; empty: nobody comes to mind */
  looks?: LooksLike[];
  /** a person's: photos more like someone often beside them (FACE-UI-095) */
  leftOut?: LeftOut[];
  /** searched together with this person's faces, once someone agreed it is them (FACE-UI-059)… */
  person?: string;
  /** …and what it found by itself, to go back to */
  alone?: FindResult | null;
  /** that search is on its way; the answer before it stays on screen */
  joining?: boolean;
  /** probably not the person of the other references (FACE-UI-050), until the person keeps it */
  unlike?: boolean;
  /** it was said to belong: not asked again */
  kept?: boolean;
  /** being compared with the others: nothing is offered for all of them until that is known */
  comparing?: boolean;
};

/** under this two faces are not even 「可能」 the same person (find_low, 07 §2.5) */
const ALIKE = 0.42;
/** how many of the other references' surest faces a new photo is compared with */
const COMPARED = 3;

function problemOf(e: unknown): Problem {
  const body = e instanceof ApiError ? (e.body as { code?: string; detail?: { code?: string } } | null) : null;
  const code = body?.code ?? body?.detail?.code;
  return code === "WORKER_OFFLINE" || code === "QUERY_EXPIRED" || code === "FACES_DISABLED" ? code : "OTHER";
}

const blank = { faces: [], index: null, result: null, problem: null };

function bodyOf(r: Reference, index: number | null): FindBody {
  if (r.library?.person) return { person_id: r.library.person };
  const own = r.library ? { face_ids: [r.library.face!] } : { query: r.handle!, index: index ?? 0 };
  return r.person ? { ...own, person_id: r.person } : own;
}

export function useReferences(start: LibraryFace | null) {
  const [refs, setRefs] = useState<Reference[]>(() => (start ? [{ ...blank, id: 0, step: "finding", library: start }] : []));
  const now = useRef(refs);
  const next = useRef(1);
  const runs = useRef(new Map<number, number>()); // the newest request of each reference: an older answer is dropped
  const urls = useRef(new Set<string>());
  const line = useRef<Promise<unknown>>(Promise.resolve()); // photos are read one after another: there is one worker

  const put = useCallback((change: (all: Reference[]) => Reference[]) => {
    now.current = change(now.current);
    setRefs(now.current);
  }, []);
  const patch = useCallback((id: number, p: Partial<Reference>) => put((all) => all.map((r) => (r.id === id ? { ...r, ...p } : r))), [put]);
  const begin = useCallback((id: number) => {
    const run = (runs.current.get(id) ?? 0) + 1;
    runs.current.set(id, run);
    return () => runs.current.get(id) === run && now.current.some((r) => r.id === id);
  }, []);

  /** Are the references of one person? Asked when a photo is added, with the surest faces the others found: a dropped
   * photo itself is nowhere to compare with. The one that does not fit with most is the one asked about, which need not
   * be the newest (FACE-UI-072); of two, the newest. */
  const compare = useCallback(async (id: number, live: () => boolean) => {
    const me = now.current.find((r) => r.id === id);
    if (!me?.handle) return;
    const others = now.current.flatMap((r) => (r.id !== id && r.result?.sure.length ? [{ id: r.id, faces: r.result.sure.flatMap((f) => f.face_id ?? []) }] : []));
    if (!others.length) return;
    const each = Math.min(COMPARED, ...others.map((o) => o.faces.length)); // as many of each: no one outvotes the others
    const whose = new Map(others.flatMap((o) => o.faces.slice(0, each).map((f) => [f, o.id] as const)));
    if (!whose.size) return;
    patch(id, { comparing: true });
    const { references } = await api.findFaces({ query: me.handle, index: me.index ?? 0, face_ids: [...whose.keys()] }).catch(() => ({ references: undefined }));
    if (!live()) return;
    const odd = new Set((references ?? []).filter((x) => x.with_most === false).map((x) => (x.face_id === null ? id : whose.get(x.face_id))));
    const alike = references?.find((x) => x.face_id === null)?.alike;
    if (!odd.size && typeof alike === "number" && alike < ALIKE) odd.add(id);
    const settles = odd.size > 0;
    put((all) => all.map((r) => ({ ...r, ...(r.id === id ? { comparing: false } : {}), ...(settles && !r.kept ? { unlike: odd.has(r.id) } : {}) })));
  }, [patch, put]);

  const find = useCallback(async (id: number, index: number | null) => {
    const ref = now.current.find((r) => r.id === id);
    if (!ref) return;
    const live = begin(id);
    patch(id, { step: "finding", index, result: null, problem: null, unlike: undefined, comparing: false });
    try {
      const { sure, maybe, looks_like, left_out } = await api.findFaces(bodyOf(ref, index));
      if (!live()) return;
      patch(id, { step: "ready", result: { sure, maybe }, looks: looks_like ?? [], leftOut: left_out });
      void compare(id, live);
    } catch (e) {
      if (live()) patch(id, { step: "failed", problem: problemOf(e) });
    }
  }, [begin, compare, patch]);

  const read = useCallback((id: number) => {
    const live = begin(id);
    patch(id, { step: "reading", handle: undefined, result: null, problem: null });
    line.current = line.current.then(async () => {
      const ref = now.current.find((r) => r.id === id);
      if (!ref?.file || !live()) return;
      try {
        const { handle, faces, reason, found } = await api.faceQueryImage(ref.file);
        if (!live()) return;
        if (!faces.length) return patch(id, { faces, step: "failed", problem: reason ?? "no_face", small: found }); // no handle: nothing to search with
        patch(id, { handle, faces, step: "choose" });
        // read again after its 10 minutes: the face already chosen, else the only one there is
        const chosen = faces.some((f) => f.index === ref.index) ? ref.index : faces.length === 1 ? faces[0].index : null;
        if (chosen !== null) void find(id, chosen);
      } catch (e) {
        if (live()) patch(id, { step: "failed", problem: problemOf(e) });
      }
    });
  }, [begin, find, patch]);

  /** Not (or no longer) someone in the library: what each photo found by itself is back. */
  const leave = useCallback(() => {
    put((all) => all.filter((r) => !r.library?.person).map((r) => ({ ...r, person: undefined, joining: false, result: r.alone ?? r.result, alone: undefined })));
    for (const r of now.current) runs.current.set(r.id, (runs.current.get(r.id) ?? 0) + (r.step === "ready" ? 1 : 0)); // answers on their way were theirs
  }, [put]);

  const remove = useCallback((id: number) => {
    const url = now.current.find((r) => r.id === id)?.url;
    if (url) {
      URL.revokeObjectURL(url);
      urls.current.delete(url);
    }
    put((all) => all.filter((r) => r.id !== id));
  }, [put]);

  const add = useCallback((file: File) => {
    const id = next.current++;
    const url = URL.createObjectURL(file);
    urls.current.add(url);
    const person = now.current.find((r) => r.library?.person)?.library?.person;
    put((all) => [...all, { ...blank, id, step: "reading", file, url, person }]);
    read(id);
  }, [put, read]);

  /** The person the results were saved as, or agreed to be: theirs are the first reference, and every other is searched
   * again together with them. That answer replaces the photo's own, so what was said not to be them stays away. */
  const adopt = useCallback((person: string) => {
    const had = now.current.find((r) => r.library?.person === person);
    if (had) return void find(had.id, null);
    const id = next.current++;
    const others = now.current.filter((r) => !r.library?.person);
    put(() => [{ ...blank, id, step: "finding", library: { person } }, ...others.map((r) => ({ ...r, person, alone: r.result, joining: r.step === "ready" }))]);
    for (const r of others.filter((x) => x.step === "ready")) {
      const live = begin(r.id);
      void api.findFaces(bodyOf({ ...r, person }, r.index)).then(
        ({ sure, maybe }) => live() && patch(r.id, { joining: false, result: { sure, maybe } }),
        () => live() && patch(r.id, { joining: false, result: { sure: [], maybe: [] } }), // its 10 minutes are over: the person's own faces answer
      );
    }
    void find(id, null);
  }, [begin, find, patch, put]);

  const keep = useCallback((id: number) => patch(id, { unlike: false, kept: true }), [patch]);

  /** The library changed under the answers: ask again, and leave what is on screen until the new answer is here. */
  const refresh = useCallback(async () => {
    for (const ref of now.current.filter((r) => r.step === "ready")) {
      const run = runs.current.get(ref.id);
      const fresh = await api.findFaces(bodyOf(ref, ref.index)).catch(() => null); // expired: the first answer stands
      if (fresh && runs.current.get(ref.id) === run && now.current.some((r) => r.id === ref.id)) patch(ref.id, { result: { sure: fresh.sure, maybe: fresh.maybe }, leftOut: fresh.left_out });
    }
  }, [patch]);

  useEffect(() => {
    if (start) void find(0, null);
    const mine = urls.current;
    return () => {
      for (const u of mine) URL.revokeObjectURL(u);
      mine.clear();
    };
    // once: another face or person is another page (the route's key)
  }, []);
  return { refs, add, remove, read, find, adopt, leave, keep, refresh };
}
