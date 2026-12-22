// 「最近的更動」 (FACE-UI-067): what was said or saved about a person is kept by the API, so it can still be taken back
// after a reload, on another day, or from another page.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FaceCrop } from "../../components/FaceCrop";
import { api, type PersonChange } from "../../lib/api";
import { formatDate } from "../../lib/dates";

export type History = {
  items: PersonChange[];
  /** `of`: the person whose change it is, when it is not this one's own entry */
  undo: (id: string, of?: string) => Promise<void>;
  failed: string | null;
};

/** `onUndone`: what is on screen is out of date: ask again */
export function usePersonHistory(person: string | null, onUndone: () => void): History {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["person-history", person], queryFn: () => api.personHistory(person!), enabled: Boolean(person) });
  const [failed, setFailed] = useState<string | null>(null);
  const undo = async (id: string, of = person) => {
    if (!of) return;
    setFailed(null);
    try {
      await api.undoPersonChange(of, id);
    } catch (e) {
      setFailed(id);
      if (of !== person) throw e; // said where it was pressed
      return;
    }
    for (const k of ["people", "people-named", "asset", "person", "person-history", "person-candidates", "split-suggestion"]) void qc.invalidateQueries({ queryKey: [k] });
    onUndone();
  };
  return { items: q.data?.items ?? [], undo, failed };
}

/** One change in words: 「已存「不是」：3 張」. */
export function useChangeText(): (c: PersonChange) => string {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  return (c) => {
    if (c.kind === "saved") return t("faces.history.saved", { n: n(c.assigned) });
    if (c.kind === "merged") return t("faces.history.merged", { n: n(c.assigned) });
    if (c.kind === "removed") return t("faces.history.removed", { n: n(c.no) });
    if (c.yes && c.no) return t("faces.history.both", { yes: n(c.yes), no: n(c.no) });
    return t(c.yes ? "faces.history.yes" : "faces.history.no", { n: n(c.yes || c.no) });
  };
}

const NEWEST = 3;
const FACES = 4;

/** The newest first, three of them until asked for all. */
export function RecentChanges({ history }: { history: History }) {
  const { t, i18n } = useTranslation();
  const text = useChangeText();
  const [all, setAll] = useState(false);
  const shown = all ? history.items : history.items.slice(0, NEWEST);
  return (
    <div data-testid="person-history" className="person-history">
      <ul>
        {shown.map((c) => (
          <li key={c.id} data-undone={c.undone || undefined}>
            <time dateTime={c.at} className="tnum">{formatDate(c.at, "dateTime", i18n.language)}</time>
            {c.faces?.length ? (
              <span className="history-faces" aria-hidden="true">
                {c.faces.slice(0, FACES).map((f, i) => <span key={i}><FaceCrop assetId={f.asset_id} ch={f.ch} bbox={f.bbox} /></span>)}
              </span>
            ) : null}
            <span>{text(c)}</span>
            {c.undone ? <span className="text-[var(--text-muted)]">{t("faces.history.undone")}</span> : null}
            {c.undoable ? <button type="button" className="underline" onClick={() => void history.undo(c.id)}>{t("faces.undoReview")}</button> : null}
            {history.failed === c.id ? <span role="alert">{t("faces.find.undoFailed")}</span> : null}
          </li>
        ))}
      </ul>
      {history.items.length > shown.length ? (
        <button type="button" className="underline" onClick={() => setAll(true)}>{t("faces.history.all", { n: history.items.length.toLocaleString(i18n.language) })}</button>
      ) : null}
    </div>
  );
}
