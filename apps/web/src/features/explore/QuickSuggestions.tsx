import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { api, mediaUrl, type QuickReply } from "../../lib/api";
import { readOnlyDemo } from "../../lib/demo";
import "./quick-suggestions.css";

export function QuickSuggestions({ ids }: { ids: string[] | null }) {
  const qc = useQueryClient();
  const local = qc.getQueryData<{ single_user: boolean }>(["capabilities"])?.single_user !== false;
  if (!local || readOnlyDemo() || !ids?.length) return null;
  return <PreviewButton key={JSON.stringify(ids)} ids={ids} />;
}

function PreviewButton({ ids }: { ids: string[] }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const availability = useQuery({
    queryKey: ["quick-available"], queryFn: api.quickAvailable ?? skipToken, retry: false, staleTime: 15_000,
  });
  const preview = useMutation({ mutationFn: () => api.quickSuggestions(ids, i18n.language), gcTime: 0 });
  const dialog = useRef<HTMLDialogElement>(null);
  const close = () => {
    setOpen(false);
    preview.reset();
  };
  useEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    el.showModal();
    return () => el.close();
  }, [open]);
  if (!open && !availability.data?.available) return null;
  return <>
    <Button variant="ghost" type="button" aria-haspopup="dialog"
      disabledReason={ids.length > 24 ? { code: "QUICK_LIMIT", message: t("explore.quick.limit") } : null}
      onClick={() => { setOpen(true); preview.mutate(); }}>
      {t("explore.quick.title")}
    </Button>
    {open && createPortal(
      <dialog ref={dialog} aria-labelledby="quick-title" className="quick-suggestions"
        onCancel={(e) => { e.preventDefault(); close(); }} onKeyDown={(e) => e.stopPropagation()}>
        <header>
          <h2 id="quick-title" className="text-lg font-semibold">{t("explore.quick.title")}</h2>
          <button type="button" className="min-h-10 underline" onClick={close}>{t("explore.quick.close")}</button>
        </header>
        <p className="text-sm text-[var(--text-muted)]">{t("explore.quick.intro")}</p>
        {preview.isPending && <p className="search-progress my-4" role="status">{t("explore.quick.waiting", { n: ids.length })}</p>}
        {preview.isError && <p role="alert">{t("explore.quick.failed")}</p>}
        {preview.data && <CategoryReview reply={preview.data} />}
      </dialog>, document.body,
    )}
  </>;
}

function CategoryReview({ reply }: { reply: QuickReply }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [choices, setChoices] = useState<Record<string, string>>(() =>
    Object.fromEntries(reply.items.map((row) => [row.asset_id, row.uncertain ? "" : row.category ?? ""])),
  );
  const [done, setDone] = useState(new Set<string>());
  const save = useMutation({
    mutationFn: async ({ ids, category }: { ids: string[]; category: string }) => {
      const s = await api.createSelection({ asset_ids: ids });
      if (s.count !== ids.length) throw new Error("QUICK_STALE");
      await api.selectionLabels(s.id, { category });
    },
    onSuccess: (_, { ids }) => {
      setDone((old) => new Set([...old, ...ids]));
      for (const key of ["explore", "search", "asset", "reviews"]) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
  const names = new Map(reply.categories.map(({ key, name }) => [key, name]));
  const pending = reply.items.filter((r) => !done.has(r.asset_id));
  return <>
    {[false, true].map((uncertain) => {
      const rows = pending.filter((r) => r.uncertain === uncertain);
      if (!rows.length) return null;
      return <section key={String(uncertain)} className="my-4">
        <h3 className="mb-2 font-semibold">{t(uncertain ? "explore.quick.unsure" : "explore.quick.certain", { n: rows.length })}</h3>
        <div className="quick-tiles">
          {rows.map((r) => (
            <div className="quick-tile" key={r.asset_id}>
              <img src={mediaUrl(r.asset_id, "t256")} alt="" />
              <select aria-disabled={save.isPending} aria-describedby={save.isPending ? "quick-saving" : undefined} value={choices[r.asset_id]}
                aria-label={t("explore.quick.choice", { n: reply.items.indexOf(r) + 1 })}
                onChange={(e) => { if (!save.isPending) setChoices({ ...choices, [r.asset_id]: e.target.value }); }}>
                <option value="">{t("explore.quick.skip")}</option>
                {reply.categories.map(({ key, name }) => <option value={key} key={key}>{name}</option>)}
              </select>
              {uncertain && !!r.candidates.length && <div className="quick-hints">
                {r.candidates.map((k) => <button type="button" key={k}
                  aria-label={t("explore.quick.hint", { n: reply.items.indexOf(r) + 1, name: names.get(k) })}
                  aria-pressed={choices[r.asset_id] === k}
                  aria-disabled={save.isPending} aria-describedby={save.isPending ? "quick-saving" : undefined}
                  onKeyDown={(e) => { if (e.repeat) e.preventDefault(); }}
                  onClick={() => {
                    if (!save.isPending) setChoices({ ...choices, [r.asset_id]: choices[r.asset_id] === k ? "" : k });
                  }}>
                  {names.get(k)}
                </button>)}
              </div>}
            </div>
          ))}
        </div>
      </section>;
    })}
    <footer>
      {done.size > 0 && <span role="status">{t("explore.quick.done", { n: done.size })}</span>}
      {save.isError && <span role="alert">{t("explore.quick.saveFailed")}</span>}
      {save.isPending && <span id="quick-saving" role="status">{t("explore.quick.busy")}</span>}
      {reply.categories.map(({ key, name }) => {
        const ids = pending.map((r) => r.asset_id).filter((id) => choices[id] === key);
        if (!ids.length) return null;
        return <Button type="button" key={key} variant="ghost"
          onKeyDown={(e) => { if (e.repeat) e.preventDefault(); }}
          disabledReason={save.isPending ? { code: "BUSY", message: t("explore.quick.busy") } : null}
          onClick={() => save.mutate({ category: key, ids })}>
          {t("explore.quick.apply", { name, n: ids.length })}
        </Button>;
      })}
    </footer>
  </>;
}
