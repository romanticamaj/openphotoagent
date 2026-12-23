// 「這裡看起來有兩個人」 (FACE-UI-096): people grouped as one, most often siblings, are hard to see among hundreds of
// photos. A few faces of each side by side; a wrong one is moved over by a tap, and each who leaves gets a name. The
// first group is who the name belongs to, until 「交換」 says otherwise. Every split is an entry in 最近的更動.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { FaceCrop } from "../../components/FaceCrop";
import { StudioIcon } from "../../components/StudioIcon";
import { api, mediaUrl, type FaceAt } from "../../lib/api";
import { codeOf } from "./codes";
import { Asked } from "./ConfirmNo";
import { Listed } from "./Listed";
import { fitName, NAME_MAX, shortName } from "./names";
import { JoinedFirst } from "./history";
import { PersonLink } from "./PersonLink";

const SOME = 4;
const MORE = 12;
type Known = FaceAt & { id: string };
export type Parted = {
  person: string;
  /** who was made by the split, whoever they were joined to since */
  first: string;
  name: string;
  photos: number;
  /** split, but the name could not be kept */
  unnamed: boolean;
  /** …because someone has it already */
  taken?: string;
  /** joined to them since: 最近的更動 takes it apart again, step by step */
  merged?: boolean;
};

/** A face large, with the photo it is in: too small to tell apart otherwise. */
function Large({ face, to, onMove, onClose }: { face: Known; to: string; onMove: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Asked label={t("faces.split.whole")} onClose={onClose}>
      <div className="split-large">
        <FaceCrop assetId={face.asset_id} ch={face.ch} bbox={face.bbox} />
        <img src={mediaUrl(face.asset_id, "p1024", face.ch)} alt={t("faces.find.photoAlt")} />
      </div>
      <div className="one-acts">
        <Button size="lg" variant="ghost" onClick={onClose}>{t("faces.split.close")}</Button>
        <Button size="lg" onClick={onMove}>{t("faces.split.moveTo", { name: to })}</Button>
      </div>
    </Asked>
  );
}

export function SplitPeople({ person, name, faces, forced, onParted, onSame }: {
  person: string;
  name: string | null;
  /** every face saved as theirs, to show more than the few the API picked */
  faces: Array<{ id: string; asset_id: string; ch: string | null; bbox: number[] }>;
  /** asked for by 「拆開這個人」, not offered */
  forced: boolean;
  onParted: (p: Parted[]) => void;
  onSame: () => void;
}) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const qc = useQueryClient();
  const key = ["split-suggestion", person, forced];
  const q = useQuery({ queryKey: key, queryFn: () => (forced ? api.splitSuggestion(person, true) : api.splitSuggestion(person)), staleTime: 60_000, retry: false });
  const [open, setOpen] = useState(() => forced || !window.matchMedia?.("(max-width: 720px)").matches);
  const [more, setMore] = useState(0);
  const [asking, setAsking] = useState(false);
  const [names, setNames] = useState<Record<number, string>>({});
  const [cut, setCut] = useState(false);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const [stale, setStale] = useState<number | null>(null); // changed elsewhere since this was asked
  const [keeper, setKeeper] = useState(0);
  const [moved, setMoved] = useState<Map<string, number>>(new Map());
  const [large, setLarge] = useState<string | null>(null);
  // another answer is about other faces: what was moved by hand was for the one before
  const data = q.data;
  const of = useRef(data);
  if (of.current !== data) {
    of.current = data;
    setMoved(new Map());
    setKeeper(0);
    setAsking(false);
    setLarge(null);
  }
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (asking) first.current?.focus();
  }, [asking]);

  const raw = data?.groups ?? [];
  const known = new Map<string, Known>();
  const byPhoto = new Map(faces.map((f) => [f.asset_id, f.id]));
  for (const f of faces) if (f.bbox) known.set(f.id, f);
  const shownFirst = raw.map((g) =>
    g.faces.flatMap((f) => {
      const id = f.face_id ?? byPhoto.get(f.asset_id) ?? `${f.asset_id}?`; // without an id it can be seen, not moved
      known.set(id, { ...f, id });
      return [id];
    }),
  );
  const cover = raw.map((g, i) => g.cover.face_id ?? shownFirst[i].find((id) => known.get(id)?.asset_id === g.cover.asset_id) ?? shownFirst[i][0]);
  const base = new Map(raw.flatMap((g, i) => g.face_ids.map((f) => [f, i] as const)));
  const groups = raw.map((g, i) => {
    const out = g.face_ids.filter((f) => moved.has(f) && moved.get(f) !== i);
    const came = [...moved].filter(([f, to]) => to === i && base.get(f) !== i).map(([f]) => f);
    const ids = [...g.face_ids.filter((f) => !out.includes(f)), ...came];
    const rest = [...new Set([cover[i], ...shownFirst[i], ...g.face_ids])].filter((f) => known.has(f) && !out.includes(f) && !came.includes(f));
    const limit = more === 0 ? 1 : more === 1 ? SOME : SOME + (more - 1) * MORE;
    return { i, ids, photos: (g.photos ?? g.face_ids.length) - out.length + came.length, faces: [...came.filter((f) => known.has(f)), ...rest.slice(0, limit)], left: Math.max(0, rest.length - limit) };
  });
  const unseen = groups.reduce((x, g) => x + g.left, 0);
  const order = [...groups.filter((g) => g.i === keeper), ...groups.filter((g) => g.i !== keeper)];
  const people = groups.length;
  const called = (i: number) => {
    if (i === keeper) return name ? shortName(name) : t("faces.thisPerson");
    return people === 2 ? t("faces.split.other") : t("faces.split.nth", { n: order.findIndex((g) => g.i === i) + 1 });
  };
  const next = (i: number) => {
    const at = order.findIndex((g) => g.i === i);
    return order[(at + 1) % order.length].i;
  };
  const move = (face: string, from: number) => {
    setMoved((m) => {
      const to = next(from);
      const now = new Map(m);
      if (base.get(face) === to) now.delete(face);
      else now.set(face, to);
      return now;
    });
  };
  const leaving = order.slice(1).filter((g) => g.ids.length);
  const empty = !leaving.length || !order[0]?.ids.length;

  const split = async () => {
    if (state === "busy" || empty) return;
    setState("busy");
    setStale(null);
    const done: Parted[] = [];
    try {
      for (const g of leaving) {
        // the API's own groups, taken as they are, stay a guess; what was moved or asked for by hand is the person's word
        const made = (await api.splitPerson(person, g.ids, !forced && !moved.size)).person_id;
        const typed = (names[g.i] ?? "").trim();
        const e = typed ? await api.namePerson(made, typed).then(() => null, (x: unknown) => codeOf(x)) : null;
        done.push({ person: made, first: made, name: typed, photos: g.photos, unnamed: Boolean(e), taken: e?.code === "PERSON_NAME_TAKEN" ? e.person_id : undefined });
      }
    } catch (e) {
      const c = codeOf(e);
      setState("idle");
      if (c.code === "FACES_MOVED") setStale(c.moved ?? 0);
      else setState("failed");
      if (done.length) onParted(done);
      if (c.code === "FACES_MOVED" || done.length) void qc.invalidateQueries({ queryKey: ["split-suggestion", person] });
      return;
    }
    setState("idle");
    qc.setQueryData(["split-suggestion", person, false], null);
    onParted(done);
  };
  const same = async () => {
    if (state === "busy") return;
    setState("busy");
    try {
      await api.dismissSplit(person);
      setState("idle");
      qc.setQueryData(["split-suggestion", person, false], null);
      onSame();
    } catch {
      setState("failed");
    }
  };
  const said = stale === null ? null : <p data-testid="split-moved" role="status" className="find-note">{t("faces.split.stale", { n: n(stale) })}</p>;
  if (people < 2) {
    if (!forced) return said;
    return (
      <>
        {said}
        <p role="status" className="find-note">{t(q.isPending ? "faces.split.looking" : q.isError ? "faces.split.failed" : "faces.split.none")}</p>
      </>
    );
  }
  const title = forced ? t("faces.split.menu") : people === 2 ? t("faces.split.title") : t("faces.split.titleN", { n: n(people) });
  const opened = large ? known.get(large) : undefined;
  const largeIn = large ? groups.find((g) => g.ids.includes(large)) : undefined;
  return (
    <>
      {said}
      <section data-testid="split-suggestion" data-open={open || undefined} className="who-card split-card" aria-labelledby="split-h">
        {open ? (
          <div className="who-words">
            <h2 id="split-h" className="section-heading">{title}</h2>
            <p className="text-sm text-[var(--text-muted)]">{t("faces.split.body")}</p>
          </div>
        ) : (
          // on a phone it is a line until it is asked for: the photos come first (FACE-UI-103)
          <button type="button" className="split-line" aria-expanded={false} onClick={() => setOpen(true)}>
            <span className="who-faces" aria-hidden="true">{order.slice(0, 2).map((g) => (known.get(cover[g.i]) ? <span key={g.i} className="who-face"><FaceCrop {...at(known.get(cover[g.i])!)} /></span> : null))}</span>
            <span id="split-h">{title}</span>
            <StudioIcon name="next" size={16} />
          </button>
        )}
        {open ? (
          <>
            <div className="split-groups">
              {order.map((g) => (
                <figure key={g.i}>
                  <div className="who-faces">
                    {g.faces.map((id) => {
                      const f = known.get(id)!;
                      const can = base.has(id);
                      return (
                        <span key={id} className="split-face">
                          {can ? (
                            <button type="button" className="who-face" aria-label={t("faces.split.moveTo", { name: called(next(g.i)) })} title={t("faces.split.moveTo", { name: called(next(g.i)) })} onClick={() => move(id, g.i)}>
                              <FaceCrop {...at(f)} />
                            </button>
                          ) : <span className="who-face"><FaceCrop {...at(f)} /></span>}
                          <button type="button" className="split-look" aria-label={t("faces.split.whole")} title={t("faces.split.whole")} onClick={() => setLarge(id)}><StudioIcon name="search" size={15} /></button>
                        </span>
                      );
                    })}
                  </div>
                  <figcaption className="tnum">{called(g.i)} · {t("faces.split.photos", { n: n(g.photos) })}</figcaption>
                  {name && g.i !== keeper && (people > 2 || g.i === order[1].i) ? (
                    <button type="button" className="split-link" onClick={() => setKeeper(g.i)}>{people === 2 ? t("faces.split.swap") : t("faces.split.keep", { name: shortName(name) })}</button>
                  ) : null}
                </figure>
              ))}
            </div>
            <p className="split-hint">
              <span>{t("faces.split.tap")}</span>
              {unseen ? <button type="button" className="split-link" onClick={() => setMore((x) => x + 1)}>{t("faces.split.more")}</button> : null}
              {unseen ? <span data-testid="split-left" className="tnum">{t("faces.split.left", { n: n(unseen) })}</span> : null}
            </p>
            {asking ? (
              <form
                className="find-save split-names"
                onSubmit={(e) => {
                  e.preventDefault();
                  void split();
                }}
              >
                {leaving.map((g, k) => (
                  <label key={g.i}>
                    {people === 2 ? t("faces.split.name") : t("faces.split.nameN", { n: order.findIndex((x) => x.i === g.i) + 1 })}
                    <input
                      ref={k === 0 ? first : undefined}
                      value={names[g.i] ?? ""}
                      autoComplete="off"
                      className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2"
                      onChange={(e) => {
                        const fit = fitName(e.target.value);
                        setNames((x) => ({ ...x, [g.i]: fit.name }));
                        setCut(fit.cut);
                      }}
                    />
                  </label>
                ))}
                <Button type="submit" size="lg" disabledReason={state === "busy" ? { code: "BUSY", message: t("common.working") } : empty ? { code: "ONE_SIDE", message: t("faces.split.oneSide") } : null}>{t("faces.split.go")}</Button>
                {cut ? <p role="status">{t("faces.find.nameCut", { n: NAME_MAX })}</p> : null}
              </form>
            ) : null}
            <div className="who-acts">
              {asking ? null : <Button size="lg" onClick={() => setAsking(true)}>{people === 2 ? t("faces.split.yes") : t("faces.split.yesN", { n: n(people) })}</Button>}
              {forced ? null : <Button size="lg" variant="ghost" onClick={() => void same()}>{t("faces.split.same")}</Button>}
            </div>
            {state === "failed" ? <p role="alert">{t("faces.split.failed")}</p> : null}
          </>
        ) : null}
      </section>
      {opened && largeIn ? (
        <Large
          face={opened}
          to={called(next(largeIn.i))}
          onClose={() => setLarge(null)}
          onMove={() => {
            move(opened.id, largeIn.i);
            setLarge(null);
          }}
        />
      ) : null}
    </>
  );
}
const at = (f: Known) => ({ assetId: f.asset_id, ch: f.ch, bbox: f.bbox });

/** What became of it, with the way back; a name someone has already can be joined to them, as elsewhere. */
export function PartedNote({ parted, onMerged, undo, failed }: { parted: Parted[]; onMerged: (p: Parted[]) => void; undo: (() => void) | null; failed: string | null }) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const note = useRef<HTMLDivElement>(null);
  const [mergeFailed, setMergeFailed] = useState(false);
  useEffect(() => note.current?.focus({ preventScroll: true }), []);
  const merge = async (p: Parted) => {
    try {
      await api.mergePeople(p.person, p.taken!);
      setMergeFailed(false);
      onMerged(parted.map((x) => (x === p ? { ...x, person: p.taken!, taken: undefined, unnamed: false, merged: true } : x)));
    } catch {
      setMergeFailed(true);
    }
  };
  return (
    <div ref={note} tabIndex={-1} data-testid="split-done" role="status" className="find-note">
      <span className="tnum">
        <Trans
          i18nKey={parted.length === 1 ? "faces.split.done" : "faces.split.doneN"}
          values={{ n: n(parted.length + 1) }}
          components={{ list: <Listed items={parted.map((p) => (
            <Trans i18nKey="faces.split.went" values={{ n: n(p.photos) }} components={{ who: <PersonLink id={p.person} name={p.unnamed ? null : p.name} /> }} />
          ))} /> }}
        />
      </span>
      {parted.map((p) =>
        !p.unnamed ? null : p.taken ? (
          <span key={p.person}>
            {t("faces.split.taken", { name: shortName(p.name) })} <button type="button" className="underline" onClick={() => void merge(p)}>{t("faces.split.merge")}</button>
          </span>
        ) : <span key={p.person}>{t("faces.split.unnamed")}</span>,
      )}
      {parted.map((p) => (p.merged ? <span key={p.person}><JoinedFirst who={{ id: p.person, name: p.name }} linked /></span> : null))}
      {undo ? <button type="button" className="underline" onClick={undo}>{t("faces.undoReview")}</button> : null}
      {failed || mergeFailed ? <span role="alert">{mergeFailed ? t("faces.find.saveFailed") : failed}</span> : null}
    </div>
  );
}
