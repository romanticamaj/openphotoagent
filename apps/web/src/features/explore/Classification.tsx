import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { quickExamplesLimit, startExampleDraft } from "../organize/exampleDraft";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { AskSelection } from "../ask/AskSelection";
import { readOnlyDemo } from "../../lib/demo";
import { QuickSuggestions } from "./QuickSuggestions";
import { CopyToFolderButton } from "../../components/CopyToFolder";
import { api, mediaUrl, type SearchHit } from "../../lib/api";
import "./classification.css";

// The parent keys this component by the exact active filters. There is never a hidden selection
// from a previous category, and selecting loaded photos never silently includes a subsequent page.
export function Classification({
  hits, names, open, suggested,
}: {
  hits: SearchHit[];
  suggested: string;
  names: Map<string, string>;
  open: (index: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [savedTag, setSavedTag] = useState("");
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [category, setCategory] = useState("");
  const [tag, setTag] = useState("");
  const [notice, setNotice] = useState("");
  const ids = hits.map((h) => h.asset_id).filter((id) => marked.has(id));
  const select = () => api.createSelection({ asset_ids: ids });
  const clear = () => {
    setCategory("");
    setTag("");
    setMarked(new Set());
  };
  const correction = useMutation({
    mutationFn: async (change: { category?: string; tags?: string[] }) => {
      const selection = await select();
      return api.selectionLabels(selection.id, change);
    },
    onSuccess: async ({ updated }, change) => {
      if (change.tags?.length) {
        setSavedTag(change.tags[0]);
        setTag("");
      } else clear();
      setNotice(t("batch.updated", { n: updated.toLocaleString(i18n.language) }));
      await Promise.all(["explore", "search", "asset", "reviews"].map((key) => qc.invalidateQueries({ queryKey: [key] })));
    },
  });
  const busy = correction.isPending ? { code: "BUSY", message: t("common.working") } : null;
  function choose(next: Set<string>) {
    if (busy) return;
    correction.reset();
    setSavedTag("");
    setNotice("");
    if (!next.size) clear();
    else setMarked(next);
  }
  const count = hits.length.toLocaleString(i18n.language);
  const date = new Intl.DateTimeFormat(i18n.language, { year: "numeric", month: "short", day: "numeric" });

  return (
    <>
      <div className="classify-tools">
        <div className="classify-line">
          <strong className="tnum">
            {ids.length ? t("batch.selected", { n: ids.length.toLocaleString(i18n.language) }) : t("explore.loaded", { n: count })}
          </strong>
          {hits.length > ids.length && (
            <Button variant="ghost" disabledReason={busy} onClick={() => choose(new Set(hits.map((h) => h.asset_id)))}>
              {t("explore.selectLoaded", { n: count })}
            </Button>
          )}
          {ids.length > 0 && (
            <Button variant="ghost" disabledReason={busy} onClick={() => choose(new Set())}>{t("batch.clear")}</Button>
          )}
          <p className="text-xs text-[var(--text-muted)]">{t(readOnlyDemo() ? "studio.demoHint" : ids.length ? "explore.selectedOnly" : "explore.batchHelp")}</p>
        </div>
        {ids.length > 0 && (readOnlyDemo() ? <AskSelection ids={ids} /> :
          <div className="classify-actions">
            <div>
              <select aria-label={t("batch.category")} value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">{t("batch.categoryHint")}</option>
                {[...names].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
              <Button disabledReason={busy ?? (category ? null : { code: "MISSING_CATEGORY", message: t("batch.categoryHint") })}
                onClick={() => correction.mutate({ category })}>{t("batch.applyCategory")}</Button>
            </div>
            <div>
              <input aria-label={t("batch.tag")} placeholder={t("batch.tagHint")} value={tag} onChange={(e) => setTag(e.target.value)} />
              <Button variant="ghost" disabledReason={busy ?? (tag.trim() ? null : { code: "MISSING_TAG", message: t("batch.tagHint") })}
                onClick={() => correction.mutate({ tags: [tag.trim()] })}>{t("batch.addTag")}</Button>
            </div>
            {!busy && <CopyToFolderButton select={select} count={ids.length} />}
            {!busy && <AskSelection ids={ids} />}
            {!busy && <QuickSuggestions ids={ids} />}
            <Button variant="ghost"
              disabledReason={busy ?? (ids.length > quickExamplesLimit ? { code: "TOO_MANY_EXAMPLES", message: t("explore.exampleLimit", { n: quickExamplesLimit }) } : null)}
              onClick={() => {
                startExampleDraft(qc, savedTag || suggested, ids);
                void nav({ to: "/organize" });
              }}>
              {t("explore.useExamples")}
            </Button>
          </div>
        )}
        {correction.isError && <p role="alert">{t("explore.editError")}</p>}
        {notice && <p role="status">{notice}</p>}
      </div>
      <div className="explore-grid">
        {hits.map((h, i) => {
          const categoryName = h.category ? names.get(h.category) ?? h.category : null;
          const taken = h.taken_at ? Date.parse(h.taken_at) : NaN;
          const caption = h.caption || categoryName || t("explore.photo");
          return (
            <div className="classify-photo" key={h.asset_id} data-selected={marked.has(h.asset_id)}>
              <button type="button" className="explore-tile" onClick={() => open(i)}>
                <img src={mediaUrl(h.asset_id, "t256", h.ch)} alt="" loading="lazy" />
                <span className="classify-meta">
                  <strong>{categoryName ?? t("explore.photo")}</strong>
                  {h.taken_at && Number.isFinite(taken) && <time className="tnum" dateTime={h.taken_at}>{date.format(taken)}</time>}
                </span>
                {h.caption && <span className="explore-caption" title={h.caption}>{h.caption}</span>}
              </button>
              <label className="classify-check">
                <input type="checkbox" aria-label={t("explore.pickPhoto", { n: i + 1, caption })}
                  checked={marked.has(h.asset_id)} aria-disabled={Boolean(busy)}
                  onChange={(e) => {
                    const next = new Set(marked);
                    if (e.target.checked) next.add(h.asset_id);
                    else next.delete(h.asset_id);
                    choose(next);
                  }} />
              </label>
            </div>
          );
        })}
      </div>
    </>
  );
}
