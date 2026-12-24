// 「找一個人」 (07 §2.5, §4.5): a photo or a face in, every photo of that person out, and the person kept: the results are
// saved as someone, answered one by one, chosen and put into albums or folders (independent review, round 160).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { FaceCrop, FaceCut } from "../../components/FaceCrop";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";
import { StudioIcon } from "../../components/StudioIcon";
import { api, ApiError, mediaUrl, type FaceGroup, type SkippedWhy } from "../../lib/api";
import { mergeFinds, type Found } from "./findMerge";
import { sameVisit, waiting } from "./findVisit";
import { AnswerNote } from "./AnswerNote";
import { ConfirmNo, ConfirmUndo } from "./ConfirmNo";
import { FaceModelHint, FaceModelNote } from "./FaceModel";
import { codeOf, unlessGone } from "./codes";
import { FoundPhotos } from "./FoundPhotos";
import { shortName } from "./names";
import { SaveAsPerson, type SaveTo } from "./SaveAsPerson";
import { useAnswers } from "./useAnswers";
import { RecentChanges, usePersonHistory } from "./history";
import { MixedFaces, NamePerson, WhoIsThis, whoIsIt } from "./WhoIsThis";
import { LeftOutLine } from "./LeftOut";
import { WhyNot } from "./WhyNot";
import { PartedNote, SplitPeople, type Parted } from "./SplitPerson";
import { useReferences, type Problem, type Reference } from "./useReferences";
import "./find-person.css";

/** Some systems give HEIC and RAW files no type: those go by their name. */
const PHOTO_NAME = /\.(jpe?g|png|webp|gif|bmp|tiff?|avif|hei[cf]|dng|cr[23]|nef|arw|orf|rw2|raf)$/i;
const isPhoto = (f: File) => f.type.startsWith("image/") || (!f.type && PHOTO_NAME.test(f.name));

/** Seconds a wait has taken, once it is long enough to wonder about; not read out every second. */
function Elapsed() {
  const { t } = useTranslation();
  const [s, setS] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setS((x) => x + 1), 1000);
    return () => window.clearInterval(id);
  }, []);
  return s >= 3 ? <span aria-hidden="true" className="tnum text-[var(--text-muted)]">{t("faces.find.elapsed", { n: s })}</span> : null;
}

/** The photo with a box on every face, and the faces themselves as the buttons to choose with. */
function PhotoFaces({ reference: r, onPick }: { reference: Reference; onPick: (index: number) => void }) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false); // a HEIC the browser cannot draw: its faces can still be chosen
  const list = useRef<HTMLUListElement>(null);
  const choosing = r.step === "choose";
  const several = r.faces.length > 1;
  useEffect(() => {
    // the button that opened the file dialog may be gone, and focus with it (or it never left the title): the choice
    // is what comes next. Anywhere else, someone is busy there
    const on = document.activeElement;
    if (choosing && (on === document.body || on?.tagName === "H1")) list.current?.querySelector("button")?.focus();
  }, [choosing]);
  if (broken && r.step === "failed") return null; // what went wrong is said already (FACE-UI-052)
  return (
    <div data-testid="find-photo" className="find-photo">
      {broken ? (
        <p className="find-photo-broken">{t("faces.find.cannotShow")}</p>
      ) : (
        <div className="find-stage">
          <img src={r.url} alt={t("faces.find.photoAlt")} onError={() => setBroken(true)} />
          {r.faces.map((f, i) => {
            const [x, y, w, h] = f.bbox;
            return (
              // for the eye and the mouse; the buttons beside it are the same choice with a name
              <span
                key={f.index}
                data-testid="find-box"
                aria-hidden="true"
                data-chosen={r.index === f.index || undefined}
                data-several={several || undefined}
                className="find-box"
                style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
                onClick={() => several && onPick(f.index)}
              >
                {several ? <span>{i + 1}</span> : null}
              </span>
            );
          })}
        </div>
      )}
      {several ? (
        <div className="find-choice">
          <h2 className="section-heading">{t("faces.find.which")}</h2>
          <ul ref={list}>
            {r.faces.map((f, i) => (
              <li key={f.index}>
                <button type="button" aria-label={t("faces.find.faceN", { n: i + 1 })} aria-pressed={r.index === f.index} className="find-face" onClick={() => onPick(f.index)}>
                  {broken || !r.url ? null : <FaceCut src={r.url} bbox={f.bbox} />}
                  <span aria-hidden="true">{i + 1}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** What went wrong with one reference, and the way on. */
function Trouble({ problem, small = 0, onRetry, onReplace }: { problem: Problem; small?: number; onRetry: () => void; onReplace: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const act = {
    no_face: onReplace,
    too_small: onReplace,
    unreadable: onReplace,
    no_model: () => void nav({ to: "/models" }),
    failed: onRetry,
    WORKER_OFFLINE: onRetry,
    QUERY_EXPIRED: onRetry,
    FACES_DISABLED: () => void nav({ to: "/settings/faces" }),
    OTHER: onRetry,
  }[problem];
  return (
    <div role="alert" className="find-trouble">
      <StudioIcon name="alert" />
      <div>
        <p className="font-semibold">{t(`faces.find.problem.${problem}.title`)}</p>
        <p className="text-sm text-[var(--text-muted)]">{t(`faces.find.problem.${problem}.body`, { n: small })}</p>
      </div>
      <Button onClick={act}>{t(`faces.find.problem.${problem}.action`)}</Button>
      {problem === "WORKER_OFFLINE" || problem === "OTHER" || problem === "failed" ? (
        <Link to="/system/doctor" className="touch-row text-sm underline">{t("faces.find.doctor")}</Link>
      ) : null}
    </div>
  );
}

const usePerson = (id: string | undefined) => useQuery({ queryKey: ["person", id], queryFn: () => api.person(id!), enabled: Boolean(id), retry: unlessGone });

/** The face a reference stands for, cut from wherever it is. */
function ReferenceFace({ reference: r }: { reference: Reference }) {
  const { i18n } = useTranslation();
  const lib = r.library;
  const photo = useQuery({ queryKey: ["asset", lib?.photo, i18n.language], queryFn: () => api.asset(lib!.photo!, i18n.language), enabled: Boolean(lib?.photo) });
  const person = usePerson(lib?.person);
  const face = photo.data?.unknown_faces?.find((f) => f.id === lib?.face);
  const cover = person.data?.cover;
  const chosen = r.faces.find((f) => f.index === r.index);
  if (r.url) return chosen ? <FaceCut src={r.url} bbox={chosen.bbox} /> : <img src={r.url} alt="" onError={(e) => (e.currentTarget.style.visibility = "hidden")} />;
  if (face) return <FaceCrop assetId={lib!.photo!} ch={face.ch ?? null} bbox={face.bbox} />;
  if (lib?.photo && !photo.isPending) return <img src={mediaUrl(lib.photo, "t256")} alt="" />;
  return cover?.bbox ? <FaceCrop assetId={cover.asset_id} ch={cover.ch} bbox={cover.bbox} /> : null;
}

/** One reference in the row above the results: its face, another face of the same photo, and ×. */
function ReferenceChip({ reference: r, n, open, onOpen, onRemove }: { reference: Reference; n: number; open: boolean; onOpen: () => void; onRemove: () => void }) {
  const { t } = useTranslation();
  const lib = r.library;
  const name = usePerson(lib?.person).data?.name;
  const body = (
    <>
      <span className="find-ref-face"><ReferenceFace reference={r} /></span>
      {name ? <span translate="no">{name}</span> : <span>{t("faces.find.reference", { n })}</span>}
    </>
  );
  return (
    <li data-testid="find-reference" className="find-ref">
      {r.url && r.faces.length > 1 ? (
        <button type="button" className="find-ref-main" aria-expanded={open} aria-label={t("faces.find.changeFace", { n })} onClick={onOpen}>
          {body}
        </button>
      ) : (
        <span className="find-ref-main">{body}</span>
      )}
      <button type="button" className="icon-button" data-remove="" aria-label={t("faces.find.remove", { n })} onClick={onRemove}>
        <StudioIcon name="x" size={16} />
      </button>
    </li>
  );
}

/** 「小明的所有照片」: the name as it was given, the words around it in the app's language. */
function PersonTitle({ name }: { name: string }) {
  const { t } = useTranslation();
  const [before, after] = t("faces.find.titleOf", { name: "\u0000" }).split("\u0000");
  return <>{before}<bdi translate="no">{name}</bdi>{after}</>;
}

/** 「不是」 for more than this many asks first */
const ASK_OVER = 20;
/** so many 「不是」 in a row, and the other face model is worth a word */
const NO_RUN = 3;

type Saved = { person: string; name: string; token: string; assigned: number; skipped: number; why?: SkippedWhy[]; /** this save made the page theirs */ first: boolean };

export function FindPersonPage({ face, photo, person }: { face?: string; photo?: string; person?: string }) {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: ["face-settings"],
    queryFn: api.faceSettings,
    staleTime: 30_000,
    // how far the analysis is, until it is done
    refetchInterval: (q) => ((q.state.data?.progress && q.state.data.progress.analysed < q.state.data.progress.total) || q.state.data?.model?.switching ? 3000 : false),
  });
  const { refs, add, remove, read, find, adopt, leave, keep, refresh } = useReferences(person ? { person } : face ? { face, photo } : null);
  const [origin] = useState(() => ({ face, photo, person })); // the search this visit began with, for 「復原」
  const [open, setOpen] = useState<number | null>(null); // the photo whose faces are shown again, to choose another
  const [notPhoto, setNotPhoto] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const replacing = useRef<number | null>(null);
  const results = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLUListElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const whoBox = useRef<HTMLDivElement>(null);
  const off = settings.data?.enabled === false;
  const n = (x: number) => x.toLocaleString(i18n.language);

  // photos analysed since: they are in the next answer, which comes by itself (FACE-UI-049)
  const analysed = settings.data?.progress?.analysed;
  const before = useRef(analysed);
  useEffect(() => {
    const had = before.current;
    before.current = analysed;
    if (had !== undefined && analysed !== undefined && analysed > had) void refresh();
  }, [analysed, refresh]);
  // another face model finds other photos (FACE-UI-090)
  const model = settings.data?.model?.id;
  const had = useRef(model);
  useEffect(() => {
    const old = had.current;
    had.current = model;
    if (!old || !model || old === model) return;
    void qc.invalidateQueries({ queryKey: ["person"] });
    void qc.invalidateQueries({ queryKey: ["person-candidates"] });
    void refresh();
  }, [model, qc, refresh]);
  const progress = settings.data?.progress;
  const partial = progress && progress.analysed < progress.total ? progress : null;

  const take = (files: Iterable<File>) => {
    const all = [...files];
    const photos = all.filter(isPhoto);
    setNotPhoto(all.length > 0 && photos.length === 0);
    if (!photos.length) return;
    if (replacing.current !== null) remove(replacing.current);
    replacing.current = null;
    setOpen(null);
    photos.forEach(add);
  };
  const browse = (replace: number | null = null) => {
    replacing.current = replace;
    input.current?.click();
  };
  const removeRef = (id: number, i: number) => {
    if (refs.length > 1 && refs.some((r) => r.id === id && r.library?.person)) toPhotos();
    else remove(id);
    // on to the next reference, or to the button that starts again (FACE-UI-052)
    window.setTimeout(() => {
      const left = row.current?.querySelectorAll<HTMLElement>("[data-remove]");
      (left?.[Math.min(i, left.length - 1)] ?? start.current)?.focus();
    }, 0);
  };
  const taking = useRef(take);
  taking.current = take;
  useEffect(() => {
    if (off) return;
    const paste = (e: ClipboardEvent) => {
      if (!e.clipboardData?.files.length || document.querySelector("[data-testid=lightbox], .one-by-one")) return;
      e.preventDefault();
      replacing.current = null;
      taking.current(e.clipboardData.files);
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [off]);

  // photos dropped somewhere else in the app, on their way here (FACE-UI-072)
  useEffect(() => {
    const id = window.setTimeout(() => {
      const files = waiting();
      if (files.length) taking.current(files);
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  // ---- who this is, and everything found of them
  const who = refs.find((r) => r.library?.person)?.library?.person ?? null;
  const them = usePerson(who ?? undefined);
  const first = useMemo(() => mergeFinds(refs.flatMap((r) => (r.result ? [r.result] : []))), [refs]);
  const { found, answers: open_ } = useAnswers(who, first);
  // 「不是」 for many at once, or for the last photo they have: asked first, wherever it was said (FACE-UI-076, 077)
  const [asking, setAsking] = useState<{ yes: Found[]; no: Found[]; last: boolean } | null>(null);
  // said before their photos were known: whether it is the last one cannot be told yet, so it waits (FACE-UI-117)
  const early = useRef<{ who: string | null; yes: Found[]; no: Found[]; agreed: boolean } | null>(null);
  const answers = open_ && {
    ...open_,
    answer: (yes: Found[], no: Found[], agreed = false) => {
      if (no.length && them.isPending) {
        const had = early.current?.who === who ? early.current : null;
        const join = (a: Found[], b: Found[]) => [...a, ...b.filter((f) => !a.some((x) => x.face_id === f.face_id))];
        early.current = { who, yes: join(had?.yes ?? [], yes), no: join(had?.no ?? [], no), agreed: agreed && (had?.agreed ?? true) };
        return false;
      }
      const gone = new Set([...open_.rejected, ...no.map((f) => f.face_id)]);
      const own = them.data?.faces ?? [];
      const last = no.length > 0 && own.length > 0 && own.every((f) => gone.has(f.id)) && no.some((f) => own.some((o) => o.id === f.face_id));
      if (!last && (agreed || no.length <= ASK_OVER)) return open_.answer(yes, no);
      setAsking({ yes, no, last });
      return false;
    },
  };
  const latest = useRef(answers);
  latest.current = answers;
  useEffect(() => {
    if (them.isPending || !early.current) return;
    const e = early.current;
    early.current = null;
    if (e.who === who) latest.current?.answer(e.yes, e.no, e.agreed);
  }, [them.isPending, who]);
  const [saved, setSaved] = useState<Saved | null>(null);
  // ---- 「這裡看起來有兩個人」
  const [parted, setParted] = useState<Parted[] | null>(null);
  const [oneAgain, setOneAgain] = useState(false); // said to be one person, a moment ago
  const [apart, setApart] = useState(false); // 「拆開這個人」
  const [noteFailed, setNoteFailed] = useState<string | null>(null);
  // merged into someone, deleted, or gone with an undo: nothing more is asked about them (FACE-UI-098)
  const gone = them.error instanceof ApiError && them.error.status === 404 && !open_?.last;
  const live = Boolean(who) && !gone;
  const history = usePersonHistory(
    who,
    !gone,
    () => {
      open_?.forget();
      setParted(null);
      setOneAgain(false);
      setSaved(null);
      if (who) adopt(who); // what was taken back is asked again
    },
    (to) => {
      for (const k of ["people", "people-named", "asset"]) void qc.invalidateQueries({ queryKey: [k] });
      if (to) {
        for (const k of ["person", "person-history", "person-candidates", "split-suggestion"]) void qc.invalidateQueries({ queryKey: [k, to] });
        void nav({ to: "/people/$personId", params: { personId: to }, replace: true });
      } else void nav({ to: "/people", search: { person: undefined }, replace: true });
    },
  );
  const onParted = (p: Parted[]) => {
    setApart(false);
    setNoteFailed(null);
    changed(p);
  };
  const changed = (p: Parted[]) => {
    setParted(p);
    open_?.forget(); // what was answered here may be about the other one now
    for (const k of ["people", "people-named", "asset", "person", "person-history", "person-candidates"]) void qc.invalidateQueries({ queryKey: [k] });
    void refresh();
  };
  const partedUndo = async () => {
    try {
      const list = await Promise.all(parted!.map(async (p) => ({ of: p.person, item: (await api.personHistory(p.person)).items.find((c) => c.undoable && (c.kind === "split" || c.kind === "saved")) })));
      const all = list.flatMap(({ of, item }) => (item ? [{ of, item }] : []));
      setNoteFailed(all.length ? null : t("faces.find.already"));
      await history.undoAll(all);
    } catch {
      setNoteFailed(t("faces.find.undoFailed"));
    }
  };
  const sameUndo = async () => {
    const item = (await api.personHistory(who!).catch(() => ({ items: [] }))).items.find((c) => c.undoable && c.kind === "same");
    if (item) void history.undo(item);
    else setNoteFailed(t("faces.find.undoFailed"));
  };
  const cands = useQuery({ queryKey: ["person-candidates", who], queryFn: () => api.personCandidates(who!), enabled: live, retry: unlessGone });
  const doubts = useMemo(
    () => new Map((cands.data?.items ?? []).flatMap((c) => (c.clear === false ? [[c.face_id, t("faces.hardToJudge")] as const] : c.faint ? [[c.face_id, t("faces.faint")] as const] : []))),
    [cands.data, t],
  );
  // another tab may have changed this person: ask again on the way back to this one, and let go of what was taken back
  // there (FACE-UI-075)
  useEffect(() => {
    if (!who || gone) return;
    const back = () => {
      for (const k of ["person", "person-history", "person-candidates", "split-suggestion"]) void qc.invalidateQueries({ queryKey: [k, who] });
      void refresh();
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [who, gone, qc, refresh]);
  useEffect(() => {
    for (const c of history.items) if (c.undone && open_?.changes.includes(c.id)) open_.drop(c.id);
  }, [history.items]);
  // after an undo the server says who is in: this tab knows only what it did itself
  const undone = open_?.restored.at;
  useEffect(() => {
    if (undone) void refresh();
  }, [undone, refresh]);
  const answered = refs.some((r) => r.result);
  const acted = useRef(false); // something was pressed here, so focus may be lost with it
  useEffect(() => {
    const on = () => void (acted.current = true);
    window.addEventListener("pointerdown", on, true);
    window.addEventListener("keydown", on, true);
    return () => {
      window.removeEventListener("pointerdown", on, true);
      window.removeEventListener("keydown", on, true);
    };
  }, []);
  const busy = refs.find((r) => r.step === "reading" || r.step === "finding");
  const total = found.sure.length + found.maybe.length;
  // the photo on show: the one to choose a face on, the one opened again, or the one searched for before any answer
  const stage = refs.find((r) => r.step === "choose") ?? refs.find((r) => r.id === open && r.url) ?? (answered ? undefined : refs.filter((r) => r.url).at(-1));
  const stageId = stage?.id;
  // the button or face that was pressed is gone with the answer: focus goes to the results, not to the top of the page
  useEffect(() => {
    if (!answered || document.activeElement !== document.body) return;
    if (!acted.current && (person || face)) return; // a page just opened starts at its top (FACE-UI-103)
    // the question about who it is comes before the photos (FACE-UI-068)
    (whoBox.current?.querySelector<HTMLElement>("[data-first]") ?? results.current)?.focus({ preventScroll: true });
  }, [answered, stageId]);

  // ---- 「這是 小明 嗎？」
  const [not, setNot] = useState<string[]>([]); // said not to be them, for this search only
  const [agreed, setAgreed] = useState<{ person: string; name: string | null; before: number } | null>(null);
  if (!refs.length && not.length) setNot([]);
  // two people may be in this search: nothing is offered for all of it until that is settled (FACE-UI-065)
  const doubtful = refs.some((r) => r.unlike);
  const comparing = refs.some((r) => r.comparing);
  const guess = who || busy || doubtful || comparing ? null : whoIsIt(refs, not);
  const guessed = guess && (guess.name ? t("faces.find.guess", { name: guess.name }) : t("faces.find.guessUnnamed"));
  const together = agreed && agreed.person === who ? agreed : null;
  const joining = refs.some((r) => r.joining || (r.library?.person && r.step === "finding"));
  const said = useRef(false); // an answer was pressed and its button is gone: focus goes on to what took its place
  useEffect(() => {
    if (!said.current) return;
    said.current = false;
    whoBox.current?.querySelector<HTMLElement>("[data-first], input")?.focus({ preventScroll: true });
  });
  const answerWho = (yes: boolean) => {
    if (!guess) return;
    said.current = true;
    if (!yes) return setNot((x) => [...x, guess.person_id]);
    setAgreed({ person: guess.person_id, name: guess.name, before: found.sure.length });
    sameVisit(origin, { person: guess.person_id });
    adopt(guess.person_id); // a wider search, nothing else: no face is confirmed by agreeing
    void nav({ to: "/people/find", search: { person: guess.person_id }, replace: true });
  };
  const removeOdd = (id: number) => {
    said.current = true; // on to the question this one was in the way of
    remove(id);
  };
  /** back to what the photos found by themselves */
  const toPhotos = () => {
    said.current = true;
    setAgreed(null);
    leave();
    void nav({ to: "/people/find", search: origin, replace: true });
  };

  // ---- 「存成人物」
  const [kept, setKept] = useState<string[]>([]); // faces saved here, before the person is read again
  const [undoFailed, setUndoFailed] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [mixed, setMixed] = useState<{ groups: FaceGroup[]; to: SaveTo; faces: Found[] } | null>(null);
  const referenced = refs.flatMap((x) => x.library?.face ?? []);
  const save = async (to: SaveTo, faces: Found[], same = false) => {
    const ids = faces.flatMap((f) => f.face_id ?? []);
    const theirs = "person_id" in to ? { person_id: to.person_id } : { name: to.name };
    let r;
    try {
      r = await api.saveFound({ ...theirs, face_ids: ids, reference_face_ids: referenced, ...(same ? { confirm_mixed: true } : {}) });
    } catch (e) {
      const raw = e instanceof ApiError ? (e.body as { code?: string; groups?: FaceGroup[]; detail?: { code?: string; groups?: FaceGroup[] } } | null) : null;
      const body = raw?.detail ?? raw;
      if (body?.code !== "FACES_DIFFER" || !body.groups?.length) throw e;
      said.current = true;
      return setMixed({ groups: body.groups, to, faces });
    }
    // `assigned` counts those that were theirs already
    const listed = new Set([...ids, ...referenced]);
    const had = "person_id" in to ? (qc.getQueryData<{ faces?: Array<{ id: string }> }>(["person", to.person_id])?.faces ?? []) : [];
    setSaved({ person: r.person_id, name: to.name, token: r.undo_token, assigned: Math.max(0, r.assigned - had.filter((f) => listed.has(f.id)).length), skipped: r.skipped, why: r.skipped_why, first: !who });
    setKept((x) => [...x, ...ids]);
    setUndoFailed(false);
    for (const k of ["people", "people-named", "asset", "person-history"]) void qc.invalidateQueries({ queryKey: [k] });
    void qc.invalidateQueries({ queryKey: ["person", r.person_id] });
    if (who) return;
    // the page is theirs now, and its address too: a reload, or Back to it, is this person
    sameVisit(origin, { person: r.person_id });
    adopt(r.person_id);
    void nav({ to: "/people/find", search: { person: r.person_id }, replace: true });
  };
  const undoSave = async () => {
    if (!saved) return;
    try {
      await api.undoSaveFound(saved.token);
    } catch (e) {
      if (codeOf(e).code !== "NOTHING_TO_UNDO") return setUndoFailed(true); // else there is nothing left of it
    }
    setSaved(null);
    setKept([]);
    for (const k of ["people", "people-named", "asset", "person", "person-history"]) void qc.invalidateQueries({ queryKey: [k] });
    if (!saved.first) return void adopt(saved.person);
    toPhotos();
  };
  const name = them.data?.name ?? (saved && saved.person === who ? saved.name : (together?.name ?? null));
  const theirs = useMemo(() => new Set([...(them.data?.faces ?? []).map((f) => f.id), ...kept]), [them.data, kept]);
  // certain, and not theirs yet: offered, never added by itself
  const others = who && them.data && answers && !busy ? found.sure.filter((f) => f.face_id && !theirs.has(f.face_id) && f.score < 1) : [];
  const confirmedHere = answers?.confirmed;
  const loose = doubtful || comparing ? [] : others.filter((f) => !confirmedHere?.has(f.face_id!));
  const looseIds = loose.flatMap((f) => f.face_id ?? []);
  // only the API knows which of them are someone else's (FACE-UI-105)
  const would = useQuery({ queryKey: ["find-preview", who, looseIds], queryFn: () => api.previewFound({ person_id: who!, face_ids: looseIds, reference_face_ids: referenced }), enabled: live && looseIds.length > 0, retry: false });
  const adds = would.data ? Math.max(0, would.data.assigned - referenced.filter((f) => theirs.has(f) && !looseIds.includes(f)).length) : loose.length;
  // wrong again and again, or two people in one: said once, and it stays where it is until it is closed (FACE-UI-092)
  const [often, setOften] = useState<string | null>(null);
  if (who && often !== who && ((answers?.noRun ?? 0) >= NO_RUN || mixed)) setOften(who);
  const [renaming, setRenaming] = useState(false);
  const [showRefs, setShowRefs] = useState(false);
  // a person with no photos: what happened to them is all there is to show
  const bare = Boolean(who) && answered && !busy && !total;
  const [showHistory, setShowHistory] = useState<boolean | null>(null);
  const listed = Boolean(history.items.length) && (showHistory ?? bare);
  const title = useRef<HTMLHeadingElement>(null);
  const toTitle = () => window.setTimeout(() => title.current?.focus({ preventScroll: true }), 0);
  const savedNote = useRef<HTMLParagraphElement>(null);
  const savedToken = saved?.token;
  useEffect(() => {
    if (savedToken) savedNote.current?.focus({ preventScroll: true }); // the form it was pressed in is gone (FACE-UI-084)
  }, [savedToken]);
  const days = who ? found.sure.flatMap((f) => f.taken_at?.slice(0, 10) ?? []).sort() : [];
  const span = days.length ? (days[0] === days[days.length - 1] ? days[0] : `${days[0]} – ${days[days.length - 1]}`) : null;
  const merged = (into: string) => void nav({ to: "/people/$personId", params: { personId: into }, replace: true });
  const personRef = refs.find((r) => r.library?.person);
  const personFace = personRef ? <ReferenceFace reference={personRef} /> : null;

  return (
    <PageShell width="wide"
      className="find-person"
      aria-labelledby="find-h"
      data-testid="find-page"
      data-over={over || undefined}
      onDragOver={(e) => {
        if (off || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault(); // or the browser opens the file
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (off || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(false);
        replacing.current = null;
        take(e.dataTransfer.files);
      }}
    >
      {who ? (
        // their own page: who it is in one line, everything else folded, so the photos come first (FACE-UI-082)
        <div data-testid="person-header" className="person-header">
          {them.data?.cover?.bbox ? <FaceCrop assetId={them.data.cover.asset_id} ch={them.data.cover.ch} bbox={them.data.cover.bbox} /> : null}
          <div className="person-who">
            <PageHeader>
              <PageTitle id="find-h" ref={title} tabIndex={-1} title={name ?? undefined}>
                {name ? <PersonTitle name={name} /> : t(them.data ? "faces.find.titleUnnamed" : "faces.find.title")}
              </PageTitle>
            </PageHeader>
            <div className="person-facts tnum">
              <Link to="/people" search={{ person: undefined }} className="underline">{t("faces.backToPeople")}</Link>
              {them.data ? <span>{t(name ? "faces.find.savedPhotos" : "faces.find.groupPhotos", { n: n(them.data.asset_count ?? theirs.size) })}</span> : null}
              {span ? <span>{span}</span> : null}
              {partial ? <span data-testid="find-progress" role="status">{t("faces.find.partial", { n: n(partial.analysed), total: n(partial.total) })}</span> : null}
            </div>
          </div>
          {them.data ? (
            <div className="person-acts">
              <button type="button" aria-expanded={renaming} onClick={() => setRenaming(!renaming)}>{t(name ? "faces.rename" : "faces.find.giveName")}</button>
              {history.items.length ? <button type="button" aria-expanded={listed} onClick={() => setShowHistory(!listed)}>{t("faces.history.title")}</button> : null}
              <button type="button" aria-expanded={showRefs} onClick={() => setShowRefs(!showRefs)}>{t("faces.find.referencesN", { n: refs.length })}</button>
              {(them.data.faces ?? []).length > 1 ? <button type="button" aria-expanded={apart} onClick={() => setApart(!apart)}>{t("faces.split.menu")}</button> : null}
              {loose.length && adds ? (
                // certain, and not theirs yet: how many it would add, never the count above it (FACE-UI-081)
                <button type="button" onClick={() => void save({ person_id: who, name: name ?? "" }, loose).then(() => setMoreFailed(false), () => setMoreFailed(true))}>
                  {t(would.isError ? "faces.find.saveMoreMost" : "faces.find.saveMore", { n: n(adds), name: name ? shortName(name) : t("faces.thisPerson") })}
                </button>
              ) : null}
              {moreFailed ? <span role="alert">{t("faces.find.saveFailed")}</span> : null}
            </div>
          ) : null}
        </div>
      ) : (
        <>
          <Link to="/people" search={{ person: undefined }} className="touch-row text-sm text-[var(--text-muted)] underline">{t("faces.backToPeople")}</Link>
          <PageHeader>
            <PageTitle id="find-h">{t("faces.find.title")}</PageTitle>
            <PageLede>{t("faces.find.privacy")}</PageLede>
          </PageHeader>
        </>
      )}
      {renaming && who && them.data ? (
        <NamePerson
          key={name}
          person={who}
          now={name ?? ""}
          face={personFace}
          onDone={() => {
            setRenaming(false);
            toTitle();
          }}
          onMerged={merged}
        />
      ) : null}
      {listed ? <RecentChanges history={history} /> : null}
      <FaceModelNote />
      {who && often === who ? <FaceModelHint /> : null}
      {off ? (
        <EmptyState
          icon="people"
          title={t("faces.find.problem.FACES_DISABLED.title")}
          body={t("faces.find.problem.FACES_DISABLED.body")}
          action={{ label: t("faces.find.problem.FACES_DISABLED.action"), onClick: () => void nav({ to: "/settings/faces" }) }}
        />
      ) : gone ? (
        // merged into someone, deleted, or an address with a mistake in it
        <EmptyState
          icon="people"
          title={t("faces.find.gone")}
          body={t("faces.find.goneBody")}
          action={{ label: t("faces.find.toPeople"), onClick: () => void nav({ to: "/people", search: { person: undefined } }) }}
        />
      ) : (
        <>
          <input
            ref={input}
            data-testid="find-file"
            type="file"
            accept="image/*,.heic,.heif"
            multiple
            hidden
            onChange={(e) => {
              take(e.target.files ?? []);
              e.target.value = ""; // the same photo can be chosen again
            }}
          />
          {partial && !who ? (
            <p data-testid="find-progress" role="status" className="find-partial">
              <StudioIcon name="clock" size={16} /> {t("faces.find.partial", { n: n(partial.analysed), total: n(partial.total) })}
            </p>
          ) : null}
          {notPhoto ? <p role="alert" className="text-sm">{t("faces.find.notPhoto")}</p> : null}
          {refs.length === 0 ? (
            <div className="find-drop">
              <StudioIcon name="people" size={48} />
              <p className="find-for-mouse">{t("faces.find.drop")}</p>
              <Button ref={start} size="lg" onClick={() => browse()}>{t("faces.find.pick")}</Button>
            </div>
          ) : who && !showRefs ? null : (
            <div className="space-y-2">
              <ul ref={row} className="find-refs" aria-label={t("faces.find.references")}>
                {refs.map((r, i) => (
                  <ReferenceChip key={r.id} reference={r} n={i + 1} open={stageId === r.id} onOpen={() => setOpen(open === r.id ? null : r.id)} onRemove={() => removeRef(r.id, i)} />
                ))}
                <li>
                  <Button variant="ghost" size="lg" onClick={() => browse()}>{t("faces.find.addPhoto")}</Button>
                  {/* nobody comes to mind: more photos of them are what finds more (FACE-UI-062) */}
                  {refs.length === 1 && answered && !who && !guess && !not.length ? <span className="find-more">{t("faces.find.addHint")}</span> : null}
                </li>
              </ul>
            </div>
          )}
          {refs.map((r, i) =>
            r.unlike ? (
              <div key={`u${r.id}`} data-testid="find-unlike" role="alert" className="find-trouble">
                <StudioIcon name="alert" />
                <div>
                  <p className="font-semibold">{t("faces.find.unlike")}</p>
                  {/* the file's own name: untrusted text, shown as it is */}
                  <p className="text-sm text-[var(--text-muted)]">{t("faces.find.reference", { n: i + 1 })} · <bdi translate="no">{r.file?.name}</bdi></p>
                </div>
                <Button onClick={() => removeOdd(r.id)}>{t("faces.find.removeThis")}</Button>
                <Button variant="ghost" onClick={() => {
                    said.current = true;
                    keep(r.id);
                  }}>{t("faces.find.keepThis")}</Button>
              </div>
            ) : null,
          )}
          {refs.map((r) =>
            r.problem ? (
              <Trouble
                key={r.id}
                problem={r.problem}
                small={r.small}
                onReplace={() => browse(r.id)}
                onRetry={() => (r.library || (r.handle && r.problem !== "QUERY_EXPIRED") ? void find(r.id, r.index) : read(r.id))}
              />
            ) : null,
          )}
          {stage ? (
            <PhotoFaces
              key={stage.id}
              reference={stage}
              onPick={(index) => {
                setOpen(null);
                void find(stage.id, index);
              }}
            />
          ) : null}
          <div role="status" data-testid="find-said" className="empty:hidden">
            {busy && !together ? (
              <p data-testid="find-working" className="find-working">
                {t(busy.step === "reading" ? "faces.find.reading" : "faces.find.finding")} <Elapsed key={`${busy.id}${busy.step}`} />
              </p>
            ) : answered ? (
              <span className="sr-only">{t("faces.find.done", { sure: found.sure.length, maybe: found.maybe.length })} {guessed}</span>
            ) : null}
          </div>
          {saved && !answers?.last && !listed ? (
            <p ref={savedNote} tabIndex={-1} data-testid="find-saved" role="status" className="find-note">
              <span>{saved.assigned ? t("faces.find.saved", { n: n(saved.assigned), name: saved.name ? shortName(saved.name) : t("faces.thisPerson") }) : t("faces.find.savedNone")}</span>
              <WhyNot why={saved.why} skipped={saved.skipped} me={saved.name ? shortName(saved.name) : t("faces.thisPerson")} />
              {saved.assigned ? <button type="button" className="underline" onClick={() => void undoSave()}>{t("faces.undoReview")}</button> : null}
              {undoFailed ? <span role="alert">{t("faces.find.undoFailed")}</span> : null}
            </p>
          ) : null}
          {who && them.data && !mixed ? <SplitPeople key={`${who}${apart}`} person={who} name={name} faces={them.data.faces ?? []} forced={apart} onParted={onParted} onSame={() => (setNoteFailed(null), setOneAgain(true))} /> : null}
          {parted ? <PartedNote key={parted.map((p) => p.first).join()} parted={parted} onMerged={changed} undo={listed || parted.some((p) => p.merged) ? null : () => void partedUndo()} failed={noteFailed ?? history.failed} /> : null}
          {oneAgain ? (
            <p data-testid="split-same" role="status" className="find-note">
              <span>{t("faces.split.sameSaid")}</span>
              <button type="button" className="underline" onClick={() => void sameUndo()}>{t("faces.undoReview")}</button>
              {noteFailed ? <span role="alert">{noteFailed}</span> : null}
            </p>
          ) : null}
          {/* one place for who this is, of one height: an answer here does not move the photos under it */}
          {answered && (guess || mixed || together || (!who && (doubtful || comparing)) || (total && !who && found.sure.length)) ? (
            <div ref={whoBox} className="find-who" data-tall={!who || (together && joining) ? "" : undefined}>
              {mixed ? (
                <MixedFaces
                  groups={mixed.groups}
                  into={"person_id" in mixed.to ? mixed.to.name : null}
                  onAnswer={(same) => {
                    const { to, faces } = mixed;
                    said.current = true;
                    setMixed(null);
                    if (same) void save(to, faces, true).then(() => setMoreFailed(false), () => setMoreFailed(true));
                  }}
                />
              ) : !who && (doubtful || comparing) ? (
                <p className="find-note">{t(doubtful ? "faces.find.settleFirst" : "faces.find.comparing")}</p>
              ) : guess ? (
                <WhoIsThis guess={guess} onAnswer={answerWho} references={refs.slice(0, 2).map((r) => <span key={r.id} className="who-face"><ReferenceFace reference={r} /></span>)} />
              ) : !who ? (
                <SaveAsPerson faces={found.sure.flatMap((f) => f.face_id ?? [])} would={(to) => api.previewFound({ ...(to ? { person_id: to } : {}), face_ids: found.sure.flatMap((f) => f.face_id ?? []), reference_face_ids: referenced })} save={(to) => save(to, found.sure)} />
              ) : together ? (
                <p data-testid="find-agreed" data-first="" tabIndex={-1} role="status" className="find-note">
                  <span className="tnum">{joining ? t("faces.find.joining") : first.sure.length > together.before ? t("faces.find.joined", { before: n(together.before), after: n(first.sure.length) }) : t("faces.find.joinedSame", { n: n(first.sure.length) })}</span>
                  <button type="button" className="underline" onClick={toPhotos}>{t("faces.find.onlyPhoto")}</button>
                </p>
              ) : null}
            </div>
          ) : null}
          {answered && total ? (
            <div ref={results} tabIndex={-1} className="find-results">
              <FoundPhotos found={found} answers={answers} history={history} quiet={Boolean((saved || parted || oneAgain) && !answers?.last)} onUndo={saved?.assigned ? () => void undoSave() : parted ? () => void partedUndo() : oneAgain ? () => void sameUndo() : undefined} person={who} listed={listed} doubts={doubts} name={name} reference={refs[0] ? <ReferenceFace reference={refs[0]} /> : null} />
              {who && personRef?.leftOut ? <LeftOutLine people={personRef.leftOut} person={who} name={name} onChange={() => void refresh()} /> : null}
            </div>
          ) : bare && them.data ? (
            // every photo was taken out: they are still here, and so is the way back (FACE-UI-077)
            <EmptyState icon="people" title={t("faces.find.nobody", { name: name ? shortName(name) : t("faces.thisPerson") })} body={t("faces.find.nobodyBody")}
              action={{ label: t("faces.find.addPhoto"), onClick: () => browse() }} />
          ) : answered && !busy ? (
            <EmptyState
              icon="people"
              title={t("faces.find.none")}
              body={t(settings.data?.space_id === null ? "faces.find.noneYet" : "faces.find.noneHint")}
              action={{ label: t("faces.find.addPhoto"), onClick: () => browse() }}
            />
          ) : null}
          {bare && answers ? <AnswerNote answers={answers} history={history} listed={listed} /> : null}
        </>
      )}
      {history.asking ? (
        <ConfirmUndo
          gone={history.asking.filter((x) => x.item.removes_person).map((x) => x.item.into?.name ?? (x.item.into ? null : name) ?? t("faces.leftOut.someone"))}
          into={history.asking[0].item.from?.name ?? null}
          onAnswer={history.answer}
        />
      ) : null}
      {asking && open_ ? (
        <ConfirmNo
          n={asking.no.length}
          last={asking.last}
          name={name}
          onAnswer={(yes) => {
            setAsking(null);
            if (yes) open_.answer(asking.yes, asking.no);
          }}
        />
      ) : null}
    </PageShell>
  );
}
