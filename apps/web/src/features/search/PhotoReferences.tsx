
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StudioIcon } from "../../components/StudioIcon";
import { VisualReferences } from "../../components/VisualReferences";
import { api, mediaUrl, type Planner, type PossibleHit, type SearchBody, type VisualRequest } from "../../lib/api";
import { bodyFor, type Chip, tileLabel } from "./searchPlan";

type Props = {
  q: string;
  body: SearchBody;
  chips: Chip[];
  planned: Pick<Planner, "text"> | null;
  planner?: Planner;
  loaded: PossibleHit[];
};

// A raw query is allowed only when we can pass every current restriction to the local engine.
// The text left by the planner excludes the date. The visible, editable date chip carries that filter.
function requestFor({ q, body, chips, planned, planner }: Props): VisualRequest | null {
  if (!q || body.soft_only || chips.some((c) => c.kind === "person" || c.kind === "soft")) return null;
  if (planner && (!planned || planner.unapplied?.length ||
    Object.keys(planner.filters).some((key) => !["taken_at", "month_day", "tags_any"].includes(key)))) return null;
  const text = (planned?.text ?? q).trim();
  if (!text || Array.from(text).length > 128) return null;
  const filters = { ...bodyFor(q, chips, planned ?? { text }).filters, ...body.filters };
  if (planner?.filters.tags_any?.length) filters.tags_any = planner.filters.tags_any;
  if (filters.persons_all?.length || filters.persons_any?.length) return null;
  return { q: text, filters, collapse_duplicates: body.collapse_duplicates ?? true };
}

export function PhotoReferences(props: Props) {
  const body = requestFor(props);
  if (!body) return null;
  return (
    <VisualReferences<PossibleHit> key={JSON.stringify([props.q, body])}
      itemId={(row) => row.asset_id} exclude={new Set(props.loaded.map((row) => row.asset_id))}
      request={async () => {
        const reply = await api.visualSuggestions(body);
        return { items: reply.reason === "ok" ? reply.possible : [],
          status: reply.reason === "not_visual" ? "unused" : reply.reason === "unavailable" ? "unavailable" : "available" };
      }}>
      {(items) => <ReferenceWall items={items} />}
    </VisualReferences>
  );
}

// This viewer is deliberately read-only. No keyboard path can route a suggestion into a batch action.
function ReferenceWall({ items }: { items: PossibleHit[] }) {
  const { t } = useTranslation();
  const [active, setActive] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pos = items.findIndex((row) => row.asset_id === active);
  const photo = items[pos];
  const open = !!photo;
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const back = trigger.current;
    element.showModal();
    return () => { element.close(); back?.focus({ preventScroll: true }); };
  }, [open]);
  const step = (delta: number) => setActive(items[(pos + delta + items.length) % items.length].asset_id);
  const close = () => setActive(undefined);
  return (
    <div className="reference-wall">
      {items.map((item) => (
        <button type="button" key={item.asset_id} aria-label={tileLabel(t, item)} aria-haspopup="dialog"
          onClick={(e) => { trigger.current = e.currentTarget; setFailed(undefined); setActive(item.asset_id); }}>
          <img src={mediaUrl(item.asset_id, "t256", item.ch)} alt="" loading="lazy" />
        </button>
      ))}
      {photo ? (
        <dialog aria-label={t("visualReference.review")} className="reference-preview" ref={dialog}
          onCancel={(e) => { e.preventDefault(); close(); }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") { e.preventDefault(); close(); }
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); step(e.key === "ArrowRight" ? 1 : -1); }
          }}>
          <header>
            <h2>{t("visualReference.title")}</h2>
            <button type="button" onClick={close} aria-label={t("visualReference.close")}><StudioIcon name="x" /></button>
          </header>
          {failed === photo.asset_id ? <p role="alert">{t("visualReference.imageFailed")}</p> :
            <img key={photo.asset_id} src={mediaUrl(photo.asset_id, "p1024", photo.ch)} alt={tileLabel(t, photo)}
              onError={() => setFailed(photo.asset_id)} />}
          <footer>
            {items.length > 1 && <button type="button" onClick={() => step(-1)} aria-label={t("visualReference.previous")}><StudioIcon name="prev" /></button>}
            <span role="status">{pos + 1} / {items.length}</span>
            {items.length > 1 && <button type="button" onClick={() => step(1)} aria-label={t("visualReference.next")}><StudioIcon name="next" /></button>}
          </footer>
        </dialog>
      ) : null}
    </div>
  );
}
