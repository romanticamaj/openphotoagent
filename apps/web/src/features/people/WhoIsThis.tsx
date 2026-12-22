// 「這是 小明 嗎？」 (FACE-UI-058): one photo finds only part of a person's photos, but it is enough to see who in the
// library it is. The question stands beside the results and holds nothing up; agreeing searches with all of that
// person's faces, and says nothing about any single face.
import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { FaceCrop } from "../../components/FaceCrop";
import { api, ApiError, type LooksLike } from "../../lib/api";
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
        <h2 id="who-h" className="section-heading">{guess.name ? t("faces.find.guess", { name: guess.name }) : t("faces.find.guessUnnamed")}</h2>
        <p className="tnum text-sm text-[var(--text-muted)]">{t("faces.find.guessHas", { n: guess.photos.toLocaleString(i18n.language) })}</p>
      </div>
      <div className="who-acts">
        <Button size="lg" data-first="" onClick={() => onAnswer(true)}>{t("faces.yes")}</Button>
        <Button size="lg" variant="ghost" onClick={() => onAnswer(false)}>{t("faces.no")}</Button>
      </div>
    </section>
  );
}

/** A person nobody has named: a name for them, not another person (FACE-UI-060). */
export function NamePerson({ person }: { person: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "failed" | "taken">("idle");
  const submit = async () => {
    if (!name.trim() || state === "busy") return;
    setState("busy");
    try {
      await api.namePerson(person, name.trim());
      for (const k of ["person", "people", "people-named", "asset"]) void qc.invalidateQueries({ queryKey: [k] });
      setState("idle");
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { code?: string; detail?: { code?: string } } | null) : null;
      setState((body?.code ?? body?.detail?.code) === "PERSON_NAME_TAKEN" ? "taken" : "failed");
    }
  };
  return (
    <form
      className="find-save"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label>
        {t("faces.whoIsThis")}
        <input
          value={name}
          maxLength={80}
          autoComplete="off"
          onChange={(e) => {
            setName(e.target.value);
            setState("idle");
          }}
          className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2"
        />
      </label>
      <Button type="submit" disabledReason={state === "busy" ? { code: "BUSY", message: t("common.working") } : name.trim() ? null : { code: "NAME_REQUIRED", message: t("faces.nameFirst") }}>
        {t("faces.saveName")}
      </Button>
      {state === "taken" || state === "failed" ? <p role="alert">{t(state === "taken" ? "faces.find.nameUsed" : "faces.find.saveFailed")}</p> : null}
    </form>
  );
}
