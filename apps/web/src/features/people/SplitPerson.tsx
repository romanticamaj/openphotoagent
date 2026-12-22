// 「這裡看起來有兩個人」 (FACE-UI-096): two people grouped as one, most often siblings, is hard to see among hundreds of
// photos. Both faces side by side; the first group is who the name belongs to, and stays. Splitting is one entry in 最近的更動.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { FaceCrop } from "../../components/FaceCrop";
import { api, type FaceAt } from "../../lib/api";
import { fitName, NAME_MAX, shortName } from "./names";

const SOME = 6;
export type Parted = { person: string; name: string; faces: number; /** split, but the name could not be kept */ unnamed: boolean };

export function SplitSuggestion({ person, name, onParted }: { person: string; name: string | null; onParted: (p: Parted) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["split-suggestion", person], queryFn: () => api.splitSuggestion(person), staleTime: 60_000, retry: false });
  const [more, setMore] = useState(false);
  const [asking, setAsking] = useState(false);
  const [other, setOther] = useState("");
  const [cut, setCut] = useState(false);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const groups = (q.data?.groups ?? []).slice(0, 2);
  if (groups.length < 2) return null;
  const leaving = groups[1];
  const gone = () => qc.setQueryData(["split-suggestion", person], null);
  const split = async () => {
    if (state === "busy") return;
    setState("busy");
    let made;
    try {
      made = (await api.splitPerson(person, leaving.face_ids)).person_id;
    } catch {
      return setState("failed");
    }
    const called = other.trim();
    // they are apart whatever becomes of the name: it can be given on the other one's page
    const kept = called ? await api.namePerson(made, called).then(() => true, () => false) : true;
    gone();
    onParted({ person: made, name: kept ? called : "", faces: leaving.face_ids.length, unnamed: !kept });
  };
  const same = async () => {
    if (state === "busy") return;
    setState("busy");
    try {
      await api.dismissSplit(person);
      gone();
    } catch {
      setState("failed");
    }
  };
  const row = (faces: FaceAt[]) => faces.map((f, i) => <span key={i} className="who-face"><FaceCrop assetId={f.asset_id} ch={f.ch} bbox={f.bbox} /></span>);
  return (
    <section data-testid="split-suggestion" className="who-card split-card" aria-labelledby="split-h">
      <div className="who-words">
        <h2 id="split-h" className="section-heading">{t("faces.split.title")}</h2>
        <p className="text-sm text-[var(--text-muted)]">{t("faces.split.body")}</p>
      </div>
      <div className="split-groups">
        {groups.map((g, i) => (
          <figure key={i}>
            <div className="who-faces">{row(more ? g.faces.slice(0, SOME) : [g.cover])}</div>
            <figcaption className="tnum">
              {i === 0 ? (name ? shortName(name) : t("faces.thisPerson")) : t("faces.split.other")} · {t("faces.find.mixedCount", { n: g.face_ids.length.toLocaleString(i18n.language) })}
            </figcaption>
          </figure>
        ))}
        {!more && groups.some((g) => g.faces.length > 1) ? <button type="button" className="touch-row text-sm underline" onClick={() => setMore(true)}>{t("faces.split.more")}</button> : null}
      </div>
      {asking ? (
        <form
          className="find-save"
          onSubmit={(e) => {
            e.preventDefault();
            void split();
          }}
        >
          <label>
            {t("faces.split.name")}
            <input
              autoFocus
              value={other}
              autoComplete="off"
              className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2"
              onChange={(e) => {
                const fit = fitName(e.target.value);
                setOther(fit.name);
                setCut(fit.cut);
              }}
            />
          </label>
          <Button type="submit" disabledReason={state === "busy" ? { code: "BUSY", message: t("common.working") } : null}>{t("faces.split.go")}</Button>
          {cut ? <p role="status">{t("faces.find.nameCut", { n: NAME_MAX })}</p> : null}
        </form>
      ) : null}
      <div className="who-acts">
        {asking ? null : <Button size="lg" onClick={() => setAsking(true)}>{t("faces.split.yes")}</Button>}
        <Button size="lg" variant="ghost" onClick={() => void same()}>{t("faces.split.same")}</Button>
      </div>
      {state === "failed" ? <p role="alert">{t("faces.split.failed")}</p> : null}
    </section>
  );
}
