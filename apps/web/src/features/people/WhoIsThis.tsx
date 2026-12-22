// 「這是 小明 嗎？」 (FACE-UI-058): one photo finds only part of a person's photos, but it is enough to see who in the
// library it is. The question stands beside the results and holds nothing up; agreeing searches with all of that
// person's faces, and says nothing about any single face.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { FaceCrop } from "../../components/FaceCrop";
import { api, ApiError, type FaceGroup, type LooksLike } from "../../lib/api";
import { fitName, NAME_MAX, shortName } from "./names";
import type { Reference } from "./useReferences";

const SHOWN = 4;
/** a second guess after 「不是」, then no more questions */
const GUESSES = 2;

/** One question about all the references: who most of them look like, then who the closest one does. */
export function whoIsIt(refs: Reference[], not: string[]): LooksLike | null {
  if (not.length >= GUESSES) return null;
  const score = (g: LooksLike) => g.score ?? 1; // theirs already
  const by = new Map<string, { guess: LooksLike; votes: number }>();
  for (const guess of refs.flatMap((r) => r.looks ?? [])) {
    const had = by.get(guess.person_id);
    by.set(guess.person_id, { guess: had && score(had.guess) > score(guess) ? had.guess : guess, votes: (had?.votes ?? 0) + 1 });
  }
  const best = [...by.values()].filter((x) => !not.includes(x.guess.person_id)).sort((a, b) => b.votes - a.votes || score(b.guess) - score(a.guess));
  return best[0]?.guess ?? null;
}

export function WhoIsThis({ guess, references, onAnswer }: { guess: LooksLike; references: ReactNode; onAnswer: (yes: boolean) => void }) {
  const { t, i18n } = useTranslation();
  const faces = guess.faces.length ? guess.faces : guess.cover ? [guess.cover] : [];
  return (
    <section data-testid="find-guess" className="who-card" aria-labelledby="who-h">
      <div className="who-faces" aria-hidden="true">
        {references}
        <span className="who-gap" />
        {faces.slice(0, SHOWN).map((f, i) => <span key={i} className="who-face"><FaceCrop assetId={f.asset_id} ch={f.ch} bbox={f.bbox} /></span>)}
      </div>
      <div className="who-words">
        <h2 id="who-h" className="section-heading" title={guess.name ?? undefined}>{guess.name ? t("faces.find.guess", { name: guess.name }) : t("faces.find.guessUnnamed")}</h2>
        <p className="tnum text-sm text-[var(--text-muted)]">{t("faces.find.guessHas", { n: guess.photos.toLocaleString(i18n.language) })} · {t("faces.find.onlySearches")}</p>
      </div>
      <div className="who-acts">
        {/* what it does, not 是: 是 elsewhere saves that a face is theirs (FACE-UI-068) */}
        <Button size="lg" data-first="" onClick={() => onAnswer(true)}>{guess.name ? t("faces.find.withName", { name: shortName(guess.name) }) : t("faces.find.withThem")}</Button>
        <Button size="lg" variant="ghost" onClick={() => onAnswer(false)}>{t("faces.find.apart")}</Button>
      </div>
    </section>
  );
}

/** The people the faces to save fall into, side by side (FACES_DIFFER, FACE-UI-065): two people saved as one is what
 * takes longest to put right. */
export function MixedFaces({ groups, into, onAnswer }: { groups: FaceGroup[]; /** saving to someone already here: the first group is theirs (FACE-UI-078) */ into: string | null; onAnswer: (same: boolean) => void }) {
  const { t, i18n } = useTranslation();
  return (
    <section data-testid="find-mixed" role="alert" className="who-card">
      <div className="who-faces">
        {groups.map((g, i) => (
          <figure key={i}>
            <span className="who-face"><FaceCrop assetId={g.cover.asset_id} ch={g.cover.ch} bbox={g.cover.bbox} /></span>
            <figcaption className="tnum">
              {into === null ? null : `${i === 0 ? shortName(into) : t("faces.find.foundNow")} · `}
              {t("faces.find.mixedCount", { n: g.faces.toLocaleString(i18n.language) })}
            </figcaption>
          </figure>
        ))}
      </div>
      <div className="who-words">
        <h2 className="section-heading">{t(into === null ? "faces.find.mixed" : "faces.find.mixedSame")}</h2>
        <p className="text-sm text-[var(--text-muted)]">{t("faces.find.mixedBody")}</p>
      </div>
      <div className="who-acts">
        <Button size="lg" data-first="" onClick={() => onAnswer(false)}>{t("faces.find.mixedNo")}</Button>
        <Button size="lg" variant="ghost" onClick={() => onAnswer(true)}>{t("faces.find.mixedYes")}</Button>
      </div>
    </section>
  );
}

/** A name for a person nobody has named, or another one (FACE-UI-060, FACE-UI-022). A name someone here already has is
 * most often the same person in two groups: both faces, and a way to join them (FACE-UI-069). */
export function NamePerson({ person, face, now = "", onDone, onMerged }: { person: string; face: ReactNode; now?: string; onDone?: () => void; onMerged: (into: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState(now);
  const [cut, setCut] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []); // opened to be typed in
  const [taken, setTaken] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const other = useQuery({ queryKey: ["person", taken], queryFn: () => api.person(taken!), enabled: Boolean(taken) });
  const typed = name.trim();
  const refresh = () => {
    for (const k of ["person", "people", "people-named", "person-history", "asset"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const submit = async () => {
    if (!typed || state === "busy") return;
    setState("busy");
    try {
      await api.namePerson(person, typed);
      refresh();
      setState("idle");
      onDone?.();
    } catch (e) {
      const raw = e instanceof ApiError ? (e.body as { code?: string; person_id?: string; detail?: { code?: string; person_id?: string } } | null) : null;
      const body = raw?.detail ?? raw;
      if (body?.code === "PERSON_NAME_TAKEN" && body.person_id) {
        setTaken(body.person_id);
        setState("idle");
      } else setState("failed");
    }
  };
  const merge = async () => {
    setState("busy");
    try {
      await api.mergePeople(person, taken!);
      refresh();
      onMerged(taken!);
    } catch {
      setState("failed");
    }
  };
  const cover = other.data?.cover;
  return (
    <form
      className="find-save"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label>
        {t(now ? "lightbox.faceName" : "faces.whoIsThis")}
        <input
          ref={input}
          value={name}
          autoComplete="off"
          onChange={(e) => {
            const fit = fitName(e.target.value);
            setName(fit.name);
            setCut(fit.cut);
            setTaken(null);
            setState("idle");
          }}
          className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2"
        />
      </label>
      <Button type="submit" disabledReason={state === "busy" ? { code: "BUSY", message: t("common.working") } : typed ? null : { code: "NAME_REQUIRED", message: t("faces.nameFirst") }}>
        {t("faces.saveName")}
      </Button>
      {onDone ? <Button variant="ghost" onClick={onDone}>{t("batch.cancel")}</Button> : null}
      {taken ? (
        <div data-testid="find-same" className="find-same">
          <div className="who-faces">
            <span className="who-face">{face}</span>
            <span className="who-face">{cover?.bbox ? <FaceCrop assetId={cover.asset_id} ch={cover.ch} bbox={cover.bbox} /> : null}</span>
          </div>
          <p role="alert">{t("faces.find.nameUsed", { name: shortName(typed) })}</p>
          <Button onClick={() => void merge()}>{t("faces.find.mergeYes")}</Button>
        </div>
      ) : null}
      {cut ? <p role="status">{t("faces.find.nameCut", { n: NAME_MAX })}</p> : null}
      {state === "failed" ? <p role="alert">{t("faces.find.saveFailed")}</p> : null}
    </form>
  );
}
