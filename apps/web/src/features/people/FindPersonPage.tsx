// 「找一個人」 (07 §2.5, §4.5): a photo or a face in, every photo of that person out. The photo is shown from this
// device (an object URL, freed when it goes); the API keeps its faces in memory for 10 minutes and stores nothing.
// Several photos of the same person may be given: each is searched once and the answers are joined here.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { FaceCrop, FaceCut } from "../../components/FaceCrop";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";
import { StudioIcon } from "../../components/StudioIcon";
import { api, ApiError, mediaUrl, type FindBody, type QueryFace } from "../../lib/api";
import { platform } from "../../lib/platform";
import { useFaceSettings } from "./FaceOptInCard";
import { mergeFinds, type FindResult } from "./findMerge";
import { FoundPhotos } from "./FoundPhotos";
import "./find-person.css";

type Problem = "NO_FACE" | "WORKER_OFFLINE" | "QUERY_EXPIRED" | "FACES_DISABLED" | "OTHER";
type Reference = {
  id: number;
  step: "reading" | "choose" | "finding" | "ready" | "failed";
  /** a photo from this device */
  file?: File;
  url?: string;
  handle?: string;
  faces: QueryFace[];
  index: number | null;
  /** or a face, or a person, the library already has */
  library?: { face?: string; photo?: string; person?: string };
  result: FindResult | null;
  problem: Problem | null;
};

function problemOf(e: unknown): Problem {
  const body = e instanceof ApiError ? (e.body as { code?: string; detail?: { code?: string } } | null) : null;
  const code = body?.code ?? body?.detail?.code;
  return code === "WORKER_OFFLINE" || code === "QUERY_EXPIRED" || code === "FACES_DISABLED" ? code : "OTHER";
}

/** Some systems give HEIC and RAW files no type: those go by their name. */
const PHOTO_NAME = /\.(jpe?g|png|webp|gif|bmp|tiff?|avif|hei[cf]|dng|cr[23]|nef|arw|orf|rw2|raf)$/i;
const isPhoto = (f: File) => f.type.startsWith("image/") || (!f.type && PHOTO_NAME.test(f.name));

const blank = { faces: [], index: null, result: null, problem: null };

function useReferences(start: Reference["library"] | null) {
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

  const find = useCallback(async (id: number, index: number | null) => {
    const ref = now.current.find((r) => r.id === id);
    if (!ref) return;
    const live = begin(id);
    patch(id, { step: "finding", index, result: null, problem: null });
    const lib = ref.library;
    const body: FindBody = !lib ? { query: ref.handle!, index: index ?? 0 } : lib.person ? { person_id: lib.person } : { face_ids: [lib.face!] };
    try {
      const result = await api.findFaces(body);
      if (live()) patch(id, { step: "ready", result });
    } catch (e) {
      if (live()) patch(id, { step: "failed", problem: problemOf(e) });
    }
  }, [begin, patch]);

  const read = useCallback((id: number) => {
    const live = begin(id);
    patch(id, { step: "reading", handle: undefined, result: null, problem: null });
    line.current = line.current.then(async () => {
      const ref = now.current.find((r) => r.id === id);
      if (!ref?.file || !live()) return;
      try {
        const { handle, faces } = await api.faceQueryImage(ref.file);
        if (!live()) return;
        patch(id, { handle, faces, step: faces.length ? "choose" : "failed", problem: faces.length ? null : "NO_FACE" });
        // read again after its 10 minutes: the face already chosen, else the only one there is
        const chosen = faces.some((f) => f.index === ref.index) ? ref.index : faces.length === 1 ? faces[0].index : null;
        if (chosen !== null) void find(id, chosen);
      } catch (e) {
        if (live()) patch(id, { step: "failed", problem: problemOf(e) });
      }
    });
  }, [begin, find, patch]);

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
    put((all) => [...all, { ...blank, id, step: "reading", file, url }]);
    read(id);
  }, [put, read]);

  useEffect(() => {
    if (start) void find(0, null);
    const mine = urls.current;
    return () => {
      for (const u of mine) URL.revokeObjectURL(u);
      mine.clear();
    };
    // once: another face or person is another page (the route's key)
  }, []);
  return { refs, add, remove, read, find };
}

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
function Trouble({ problem, onRetry, onReplace }: { problem: Problem; onRetry: () => void; onReplace: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const act = problem === "NO_FACE" ? onReplace : problem === "FACES_DISABLED" ? () => void nav({ to: "/settings/faces" }) : onRetry;
  return (
    <div role="alert" className="find-trouble">
      <StudioIcon name="alert" />
      <div>
        <p className="font-semibold">{t(`faces.find.problem.${problem}.title`)}</p>
        <p className="text-sm text-[var(--text-muted)]">{t(`faces.find.problem.${problem}.body`)}</p>
      </div>
      <Button onClick={act}>{t(`faces.find.problem.${problem}.action`)}</Button>
      {problem === "WORKER_OFFLINE" || problem === "OTHER" ? (
        <Link to="/system/doctor" className="touch-row text-sm underline">{t("faces.find.doctor")}</Link>
      ) : null}
    </div>
  );
}

/** One reference in the row above the results: its face, another face of the same photo, and ×. */
function ReferenceChip({ reference: r, n, open, onOpen, onRemove }: { reference: Reference; n: number; open: boolean; onOpen: () => void; onRemove: () => void }) {
  const { t, i18n } = useTranslation();
  const lib = r.library;
  const photo = useQuery({ queryKey: ["asset", lib?.photo, i18n.language], queryFn: () => api.asset(lib!.photo!, i18n.language), enabled: Boolean(lib?.photo) });
  const person = useQuery({ queryKey: ["person", lib?.person], queryFn: () => api.person(lib!.person!), enabled: Boolean(lib?.person) });
  const face = photo.data?.unknown_faces?.find((f) => f.id === lib?.face);
  const cover = person.data?.cover;
  const chosen = r.faces.find((f) => f.index === r.index);
  let picture: ReactNode = null;
  if (r.url) picture = chosen ? <FaceCut src={r.url} bbox={chosen.bbox} /> : <img src={r.url} alt="" />;
  else if (face) picture = <FaceCrop assetId={lib!.photo!} ch={face.ch ?? null} bbox={face.bbox} />;
  else if (lib?.photo && !photo.isPending) picture = <img src={mediaUrl(lib.photo, "t256")} alt="" />;
  else if (cover?.bbox) picture = <FaceCrop assetId={cover.asset_id} ch={cover.ch} bbox={cover.bbox} />;
  const name = person.data?.name;
  const body = (
    <>
      <span className="find-ref-face">{picture}</span>
      {name ? <span translate="no">{name}</span> : <span>{t("faces.find.reference", { n })}</span>}
    </>
  );
  return (
    <li data-testid="find-reference" className="find-ref">
      {r.url && r.faces.length > 1 ? (
        <button type="button" className="find-ref-main" aria-expanded={open} aria-label={t("faces.find.changeFace", { n })} onClick={onOpen}>
          {body}
        </button>
      ) : lib?.person ? (
        <Link to="/people/$personId" params={{ personId: lib.person }} className="find-ref-main">{body}</Link>
      ) : (
        <span className="find-ref-main">{body}</span>
      )}
      <button type="button" className="icon-button" aria-label={t("faces.find.remove", { n })} onClick={onRemove}>
        <StudioIcon name="x" size={16} />
      </button>
    </li>
  );
}

/** A face of the library can be named, so the person is kept; a photo from outside is not stored, so it cannot. */
function SaveAsPerson({ face, photo }: { face: string; photo?: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const save = useMutation({
    mutationFn: () => api.nameFace(face, name.trim()),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["people"] });
      if (photo) void qc.invalidateQueries({ queryKey: ["asset", photo] });
    },
  });
  if (save.data) {
    return (
      <p role="status" className="find-saved text-sm">
        {t("faces.find.saved")}{" "}
        <Link to="/people/$personId" params={{ personId: save.data.person_id }} className="touch-row underline">
          {t("faces.find.openPerson", { name: save.data.name })}
        </Link>
      </p>
    );
  }
  return (
    <form
      className="find-save"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && !save.isPending) save.mutate();
      }}
    >
      <label>
        {t("faces.whoIsThis")}
        <input value={name} onChange={(e) => setName(e.target.value)} className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2" />
      </label>
      <Button type="submit" variant="ghost" disabledReason={name.trim() ? null : { code: "NAME_REQUIRED", message: t("faces.nameFirst") }}>
        {t("faces.find.save")}
      </Button>
      {save.isError ? <p role="alert" className="text-sm">{t("faces.find.saveFailed")}</p> : null}
    </form>
  );
}

export function FindPersonPage({ face, photo, person }: { face?: string; photo?: string; person?: string }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const settings = useFaceSettings();
  const { refs, add, remove, read, find } = useReferences(person ? { person } : face ? { face, photo } : null);
  const [open, setOpen] = useState<number | null>(null); // the photo whose faces are shown again, to choose another
  const [notPhoto, setNotPhoto] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const replacing = useRef<number | null>(null);
  const results = useRef<HTMLDivElement>(null);
  const off = settings.data?.enabled === false;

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
  const taking = useRef(take);
  taking.current = take;
  useEffect(() => {
    if (off) return;
    const paste = (e: ClipboardEvent) => {
      if (!e.clipboardData?.files.length || document.querySelector("[data-testid=lightbox]")) return;
      e.preventDefault();
      replacing.current = null;
      taking.current(e.clipboardData.files);
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [off]);

  const found = useMemo(() => mergeFinds(refs.flatMap((r) => (r.result ? [r.result] : []))), [refs]);
  const answered = refs.some((r) => r.result);
  const busy = refs.find((r) => r.step === "reading" || r.step === "finding");
  const total = found.sure.length + found.maybe.length;
  // the photo on show: the one to choose a face on, the one opened again, or the one searched for before any answer
  const stage = refs.find((r) => r.step === "choose") ?? refs.find((r) => r.id === open && r.url) ?? (answered ? undefined : refs.filter((r) => r.url).at(-1));
  const named = refs.find((r) => r.library?.face)?.library;
  const stageId = stage?.id;
  // the button or face that was pressed is gone with the answer: focus goes to the results, not to the top of the page
  useEffect(() => {
    if (answered && document.activeElement === document.body) results.current?.focus({ preventScroll: true });
  }, [answered, stageId]);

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
      <Link to="/people" search={{ person: undefined }} className="touch-row text-sm text-[var(--text-muted)] underline">{t("faces.backToPeople")}</Link>
      <PageHeader>
        <PageTitle id="find-h">{t("faces.find.title")}</PageTitle>
        <PageLede>{t("faces.find.privacy")}</PageLede>
      </PageHeader>
      {off ? (
        <EmptyState
          icon="people"
          title={t("faces.find.problem.FACES_DISABLED.title")}
          body={t("faces.find.problem.FACES_DISABLED.body")}
          action={{ label: t("faces.find.problem.FACES_DISABLED.action"), onClick: () => void nav({ to: "/settings/faces" }) }}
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
          {notPhoto ? <p role="alert" className="text-sm">{t("faces.find.notPhoto")}</p> : null}
          {refs.length === 0 ? (
            <div className="find-drop">
              <StudioIcon name="people" size={48} />
              {/* the desktop window does not hand dropped files to the page, so it does not say to drop one */}
              <p>{t(platform().kind === "desktop" ? "faces.find.dropDesktop" : "faces.find.drop")}</p>
              <Button size="lg" onClick={() => browse()}>{t("faces.find.pick")}</Button>
            </div>
          ) : (
            <div className="space-y-2">
              <ul className="find-refs" aria-label={t("faces.find.references")}>
                {refs.map((r, i) => (
                  <ReferenceChip key={r.id} reference={r} n={i + 1} open={stageId === r.id} onOpen={() => setOpen(open === r.id ? null : r.id)} onRemove={() => remove(r.id)} />
                ))}
                <li>
                  <Button variant="ghost" size="lg" onClick={() => browse()}>{t("faces.find.addPhoto")}</Button>
                </li>
              </ul>
              <p className="text-sm text-[var(--text-muted)]">{t("faces.find.addHint")}</p>
            </div>
          )}
          {refs.map((r) =>
            r.problem ? (
              <Trouble
                key={r.id}
                problem={r.problem}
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
          <div role="status" className="empty:hidden">
            {busy ? (
              <p data-testid="find-working" className="find-working">
                {t(busy.step === "reading" ? "faces.find.reading" : "faces.find.finding")} <Elapsed key={`${busy.id}${busy.step}`} />
              </p>
            ) : answered ? (
              <span className="sr-only">{t("faces.find.done", { sure: found.sure.length, maybe: found.maybe.length })}</span>
            ) : null}
          </div>
          {answered && total ? (
            <div ref={results} tabIndex={-1} className="find-results">
              <FoundPhotos found={found}>{named?.face ? <SaveAsPerson face={named.face} photo={named.photo} /> : null}</FoundPhotos>
            </div>
          ) : answered && !busy ? (
            <EmptyState
              icon="people"
              title={t("faces.find.none")}
              body={t(settings.data?.space_id === null ? "faces.find.noneYet" : "faces.find.noneHint")}
              action={{ label: t("faces.find.addPhoto"), onClick: () => browse() }}
            />
          ) : null}
        </>
      )}
    </PageShell>
  );
}
