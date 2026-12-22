// 「最近的更動」 (FACE-UI-067): what was said or saved about a person is kept by the API, so it can still be taken back
// after a reload, on another day, or from another page.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, type PersonChange } from "../../lib/api";
import { formatDate } from "../../lib/dates";

export type History = {
  items: PersonChange[];
  undo: (id: string) => Promise<void>;
  failed: string | null;
};

/** `onUndone`: what is on screen is out of date: ask again */
export function usePersonHistory(person: string | null, onUndone: () => void): History {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["person-history", person], queryFn: () => api.personHistory(person!), enabled: Boolean(person) });
  const [failed, setFailed] = useState<string | null>(null);
  const undo = async (id: string) => {
    if (!person) return;
    setFailed(null);
    try {
      await api.undoPersonChange(person, id);
    } catch {
      return setFailed(id);
    }
    for (const k of ["people", "people-named", "asset", "person", "person-history", "person-candidates"]) void qc.invalidateQueries({ queryKey: [k] });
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

export function RecentChanges({ history }: { history: History }) {
  const { t, i18n } = useTranslation();
  const text = useChangeText();
  if (!history.items.length) return null;
  return (
    <details data-testid="person-history" className="person-history">
      <summary>{t("faces.history.title")}</summary>
      <ul>
        {history.items.map((c) => (
          <li key={c.id}>
            <time dateTime={c.at} className="tnum">{formatDate(c.at, "dateTime", i18n.language)}</time>
            <span>{text(c)}</span>
            {c.undoable ? <button type="button" className="underline" onClick={() => void history.undo(c.id)}>{t("faces.undoReview")}</button> : null}
            {history.failed === c.id ? <span role="alert">{t("faces.find.undoFailed")}</span> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}
