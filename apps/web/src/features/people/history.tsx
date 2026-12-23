// 「最近的更動」 (FACE-UI-067): what was said or saved about a person is kept by the API, so it can still be taken back
// after a reload, on another day, or from another page.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { FaceCrop } from "../../components/FaceCrop";
import { api, ApiError, type PersonChange } from "../../lib/api";
import { formatDate } from "../../lib/dates";
import { codeOf, unlessGone } from "./codes";
import { shortName } from "./names";
import { PersonLink } from "./PersonLink";

type Undo = { item: PersonChange; /** whose change it is, when it is not this one's own entry */ of: string };
export type History = {
  items: PersonChange[];
  /** true once it is taken back; false when it was not, or is asked about first */
  undo: (item: PersonChange) => Promise<boolean>;
  /** several at once, the newest last */
  undoAll: (list: Undo[]) => Promise<boolean>;
  /** why the last one was not taken back, in words */
  failed: string | null;
  /** what was just taken back, in words (FACE-UI-111) */
  done: string | null;
  /** an undo that takes a person away, waiting for a yes (FACE-UI-098) */
  asking: Undo[] | null;
  answer: (yes: boolean) => void;
};

/** `onUndone`: what is on screen is out of date: ask again. `onGone`: this page's person went with it; where to. */
export function usePersonHistory(person: string | null, on: boolean, onUndone: () => void, onGone: (to: string | null) => void): History {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["person-history", person], queryFn: () => api.personHistory(person!), enabled: Boolean(person) && on, retry: unlessGone });
  const [failed, setFailed] = useState<string | null>(null);
  const [asking, setAsking] = useState<Undo[] | null>(null);
  const text = useChangeText();
  const [done, setDone] = useState<{ person: string | null; what: string } | null>(null);
  const refresh = () => {
    for (const k of ["people", "people-named", "asset", "person", "person-history", "person-candidates", "split-suggestion"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const run = async (list: Undo[]) => {
    setFailed(null);
    setDone(null);
    try {
      for (const { item, of } of [...list].reverse()) await api.undoPersonChange(of, item.id);
    } catch (e) {
      const nothing = e instanceof ApiError && (e.status === 404 || codeOf(e).code === "NOTHING_TO_UNDO");
      setFailed(t(nothing ? "faces.find.already" : "faces.find.undoFailed"));
      if (nothing) refresh(); // done elsewhere: the page is what is out of date
      return false;
    }
    const mine = list.find(({ item, of }) => item.removes_person && (item.into ? item.into.id === person : of === person));
    if (mine) onGone(mine.item.from?.id ?? null);
    else {
      setDone({ person, what: list.map(({ item }) => text(item)).join(" · ") });
      refresh();
      onUndone();
    }
    return true;
  };
  const undoAll = async (list: Undo[]) => {
    if (!list.length) return false;
    if (!list.some(({ item }) => item.removes_person)) return run(list);
    setFailed(null);
    setAsking(list);
    return false;
  };
  return {
    items: q.data?.items ?? [],
    undo: (item) => (person ? undoAll([{ item, of: person }]) : Promise.resolve(false)),
    undoAll,
    failed,
    done: done?.person === person ? done.what : null,
    asking,
    answer: (yes) => {
      setAsking(null);
      if (yes && asking) void run(asking);
    },
  };
}

/** One change in words: 「已存「不是」：3 張」. */
export function useChangeText(): (c: PersonChange) => string {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  return (c) => {
    if (c.kind === "split") return t("faces.history.split", { n: n(c.assigned || c.no || c.yes), name: c.from?.name ? shortName(c.from.name) : t("faces.thisPerson") });
    if (c.kind === "same") return t("faces.history.same");
    if (c.kind === "saved") return t("faces.history.saved", { n: n(c.assigned) });
    if (c.kind === "merged") return t("faces.history.merged", { n: n(c.assigned) });
    if (c.kind === "removed") return t("faces.history.removed", { n: n(c.no) });
    if (c.yes && c.no) return t("faces.history.both", { yes: n(c.yes), no: n(c.no) });
    return t(c.yes ? "faces.history.yes" : "faces.history.no", { n: n(c.yes || c.no) });
  };
}

/** Who was split off is part of someone else since: that is taken back first, on their page (FACE-UI-112). */
export function JoinedFirst({ who, linked = false }: { who: { id: string; name: string | null }; /** the link to them is beside it already */ linked?: boolean }) {
  return <Trans i18nKey="faces.history.joined" components={{ who: linked ? <bdi translate="no">{who.name ? shortName(who.name) : null}</bdi> : <PersonLink id={who.id} name={who.name} /> }} />;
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
            {c.undoable ? <button type="button" className="underline" onClick={() => void history.undo(c)}>{t("faces.undoReview")}</button> : null}
            {c.joined && !c.undoable && !c.undone ? <span><JoinedFirst who={c.joined} /></span> : null}
          </li>
        ))}
      </ul>
      {history.failed ? <p role="alert">{history.failed}</p> : null}
      {history.items.length > shown.length ? (
        <button type="button" className="underline" onClick={() => setAll(true)}>{t("faces.history.all", { n: history.items.length.toLocaleString(i18n.language) })}</button>
      ) : null}
    </div>
  );
}
