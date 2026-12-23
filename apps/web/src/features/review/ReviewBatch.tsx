// 「一類一類看」 (REV-097, REV-098, ADR-0087): photos suggested as one category side by side. A wrong one is tapped away and
// waits to be looked at by itself; the ones left on screen are confirmed together, and no others.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { api, mediaUrl } from "../../lib/api";

/** what fits a screen or two: everything that is confirmed was there to be seen */
const SHOWN = 48;
const MOST = 200;

export function ReviewBatch({ jobId, names, onOne, onConfirmed }: { jobId: string; names: Map<string, string>; onOne: () => void; onConfirmed: () => void }) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const qc = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set()); // tapped away in this batch
  const [later, setLater] = useState<Set<string>>(new Set()); // tapped away before: for 「一張一張看」
  const [done, setDone] = useState<{ ids: string[]; category: string } | null>(null);
  const groups = useQuery({ queryKey: ["review-groups", jobId], queryFn: () => api.reviewGroups(jobId), refetchInterval: 3000 });
  const all = groups.data?.groups ?? [];
  const category = picked && all.some((g) => g.category === picked) ? picked : (all[0]?.category ?? null);
  // asked again only after an answer: a batch does not change under the finger
  const batch = useQuery({
    queryKey: ["review-batch", jobId, category, later.size],
    queryFn: () => api.reviewBatch(jobId, category!, Math.min(MOST, SHOWN + later.size)),
    enabled: Boolean(category),
    staleTime: Infinity,
    placeholderData: (was, q) => (q?.queryKey[2] === category ? was : undefined),
  });
  const items = (batch.data?.items ?? []).filter((r) => !later.has(r.id) && !done?.ids.includes(r.id)).slice(0, SHOWN);
  const kept = items.filter((r) => !off.has(r.id));
  const called = (key: string) => names.get(key) ?? key;
  const again = () =>
    Promise.all(["review-groups", "review-batch", "reviews", "job"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const confirm = useMutation({
    mutationFn: () => api.confirmReviews(category!, kept.map((r) => r.id)),
    onSuccess: async (r) => {
      setLater((x) => new Set([...x, ...off]));
      setOff(new Set());
      setDone({ ids: r.confirmed, category: category! });
      onConfirmed();
      await again();
    },
  });
  const undo = useMutation({
    mutationFn: () => api.reopenReviews(done!.ids),
    onSuccess: async () => {
      setDone(null);
      await again();
    },
  });
  const busy = confirm.isPending || undo.isPending || batch.isPlaceholderData;
  const toggle = (id: string) =>
    setOff((x) => {
      const next = new Set(x);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <div className="review-batch">
      <div role="group" aria-label={t("review.batch.categories")} className="flex flex-wrap gap-2">
        {all.map((g) => (
          <button key={g.category} type="button" className="facet-chip tnum" aria-pressed={g.category === category} onClick={() => (setPicked(g.category), setOff(new Set()))}>
            {called(g.category)} {n(g.count)}
          </button>
        ))}
      </div>
      <div role="status" className="empty:hidden">
        {done ? (
          <p data-testid="batch-done" className="batch-done">
            <span className="tnum">{t("review.batch.done", { n: n(done.ids.length), name: called(done.category) })}</span>{" "}
            <button type="button" className="underline" onClick={() => !busy && undo.mutate()}>{t("review.batch.undo")}</button>
          </p>
        ) : null}
      </div>
      {confirm.isError || undo.isError || batch.isError ? <p role="alert" className="review-error">{t(batch.isError ? "review.loadError" : "review.saveError")}</p> : null}
      {category ? (
        <>
          {items.length ? <p className="text-sm text-[var(--text-muted)]">{t("review.batch.hint", { name: called(category) })}</p> : null}
          <div role="group" aria-label={t("review.batch.photos", { name: called(category) })} aria-busy={busy || undefined} className="review-tiles">
            {items.map((r) => (
              <button key={r.id} type="button" aria-pressed={!off.has(r.id)} aria-label={t("review.batch.photo", { name: called(category) })} onClick={() => toggle(r.id)}>
                <img src={mediaUrl(r.asset_id, "t512", r.ch)} alt="" loading="lazy" />
                {off.has(r.id) ? <span aria-hidden="true"><StudioIcon name="x" /></span> : null}
              </button>
            ))}
          </div>
        </>
      ) : null}
      {later.size ? (
        <p className="tnum text-sm text-[var(--text-muted)]">
          {t("review.batch.later", { n: n(later.size) })} <button type="button" className="underline" onClick={onOne}>{t("review.batch.one")}</button>
        </p>
      ) : null}
      {items.length ? (
        <div className="review-go">
          <Button size="lg" disabledReason={busy ? { code: "BUSY", message: t("common.working") } : kept.length ? null : { code: "NONE_LEFT", message: t("review.batch.keepOne") }} onClick={() => confirm.mutate()}>
            {t("review.batch.confirm", { n: n(kept.length), name: called(category!) })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
