// 「另外 616 張比較像 小華，沒有列出」 (FACE-UI-095, FACE-UI-104): why photos one may expect are not here. Pressed, it shows
// exactly those photos; one that is this person after all is said so right there.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { api, type LeftOut } from "../../lib/api";
import { useBackCloses } from "../../lib/backCloses";
import { Lightbox } from "../viewer/Lightbox";
import { FaceTile, lightboxList } from "./FoundPhotos";
import type { Found } from "./findMerge";
import { Listed } from "./Listed";
import { shortName } from "./names";
import { PersonLink } from "./PersonLink";

const SHOWN = 3;
const PAGE = 48;
const TILE = 132;

export function LeftOutLine({ people, person, name, onChange }: { people: LeftOut[]; person: string; name: string | null; /** something was said: the page's own photos may have changed */ onChange: () => void }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState<LeftOut | null>(null); // as it was when opened: an answer does not take it away
  const back = useRef<HTMLElement | null>(null);
  const n = (x: number) => x.toLocaleString(i18n.language);
  const some = people.filter((p) => p.photos > 0 && !p.filed);
  const filed = people.filter((p) => p.photos > 0 && p.filed);
  const rest = some.slice(SHOWN).reduce((sum, p) => sum + p.photos, 0);
  const me = name ? shortName(name) : t("faces.thisPerson");
  const other = (p: LeftOut) => (p.name ? shortName(p.name) : t("faces.leftOut.someone"));
  const show = (p: LeftOut, label: string) => (
    <button
      type="button"
      className="underline"
      aria-expanded={open?.person_id === p.person_id && open.filed === p.filed}
      onClick={(e) => {
        back.current = e.currentTarget;
        setOpen(p);
      }}
    >
      {label}
    </button>
  );
  return (
    <>
      {some.length || filed.length ? (
        <div data-testid="find-left-out" className="tnum text-sm text-[var(--text-muted)] left-out">
          {some.length ? (
            <p>
              <Trans
                i18nKey="faces.leftOut.line"
                components={{ list: <Listed items={[
                  ...some.slice(0, SHOWN).map((p) => show(p, t("faces.leftOut.open", { n: n(p.photos), name: other(p) }))),
                  ...(rest ? [t("faces.leftOut.rest", { n: n(rest) })] : []),
                ]} /> }}
              />
            </p>
          ) : null}
          {filed.map((p) => <p key={p.person_id}>{show(p, t("faces.leftOut.filed", { n: n(p.photos), name: other(p), me }))}</p>)}
        </div>
      ) : null}
      {open ? (
        <Photos
          key={`${open.person_id}${open.filed ?? ""}`}
          group={open}
          person={person}
          me={me}
          onChange={onChange}
          onClose={() => {
            setOpen(null);
            window.setTimeout(() => back.current?.isConnected && back.current.focus(), 0);
          }}
        />
      ) : null}
    </>
  );
}

function Photos({ group, person, me, onChange, onClose }: { group: LeftOut; person: string; me: string; onChange: () => void; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const [limit, setLimit] = useState(PAGE);
  const [said, setSaid] = useState<Map<string, string | undefined>>(new Map()); // photo → the change it was saved as
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  useBackCloses(viewing !== null, "viewer", () => setViewing(null));
  // where the faces are is the other person's to say; which face it is comes with the answer itself
  const other = useQuery({ queryKey: ["person", group.person_id], queryFn: () => api.person(group.person_id), staleTime: 60_000 });
  const list = useMemo(() => {
    const faces = new Map((other.data?.faces ?? []).map((f) => [f.asset_id, f]));
    return (group.asset_ids ?? []).map((id, i): Found => {
      const f = faces.get(id);
      return { asset_id: id, score: 0, ch: f?.ch ?? null, face_id: group.face_ids?.[i] ?? f?.id, bbox: f?.bbox };
    });
  }, [group, other.data]);
  const say = async (f: Found, undo: boolean) => {
    if (busy) return;
    setBusy(f.asset_id);
    setFailed(null);
    try {
      if (undo) {
        await api.undoReview(person, said.get(f.asset_id));
        setSaid((m) => new Map([...m].filter(([k]) => k !== f.asset_id)));
      } else {
        const r = await api.reviewPerson(person, { yes: [f.face_id!], no: [] });
        setSaid((m) => new Map(m).set(f.asset_id, r?.id));
      }
      for (const k of ["people", "person", "person-history", "asset"]) void qc.invalidateQueries({ queryKey: [k] });
      onChange();
    } catch {
      setFailed(f.asset_id);
    }
    setBusy(null);
  };
  return (
    <section data-testid="left-out-photos" className="left-photos" aria-labelledby="left-h">
      <div className="left-head">
        <h3 id="left-h" ref={title} tabIndex={-1} className="section-heading tnum">
          {t(group.filed ? "faces.leftOut.filed" : "faces.leftOut.open", { n: n(list.length), name: group.name ? shortName(group.name) : t("faces.leftOut.someone"), me })}
        </h3>
        <PersonLink id={group.person_id} name={group.name} />
        <button type="button" className="icon-button" aria-label={t("faces.split.close")} onClick={onClose}><StudioIcon name="x" size={18} /></button>
      </div>
      <ul>
        {list.slice(0, limit).map((f, i) => (
          <li key={f.asset_id} data-asset={f.asset_id}>
            <button type="button" className="tile" aria-label={t("faces.openPhoto")} onClick={() => setViewing(i)}><FaceTile photo={f} side={TILE} /></button>
            {said.has(f.asset_id) ? (
              <span className="left-said">
                {t("faces.leftOut.moved", { me })} <button type="button" className="underline" onClick={() => void say(f, true)}>{t("faces.undoReview")}</button>
              </span>
            ) : f.face_id ? (
              <Button size="sm" variant="ghost" aria-busy={busy === f.asset_id || undefined} onClick={() => void say(f, false)}>{t("faces.leftOut.actually", { me })}</Button>
            ) : null}
            {failed === f.asset_id ? <span role="alert">{t("faces.split.failed")}</span> : null}
          </li>
        ))}
      </ul>
      {list.length > limit ? <Button variant="ghost" onClick={() => setLimit((x) => x + PAGE)}>{t("faces.more", { n: n(Math.min(PAGE, list.length - limit)) })}</Button> : null}
      {viewing !== null ? <Lightbox start={viewing} grid={lightboxList(list)} onClose={() => setViewing(null)} /> : null}
    </section>
  );
}
