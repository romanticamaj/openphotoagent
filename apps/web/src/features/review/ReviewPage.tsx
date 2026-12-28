// Review queue (04 §3.7, 03 §3.3「其他／不確定」): one photo at a time; 1–9 pick a candidate, 0 = other, Enter accepts
// the suggestion, S skips; the next photo comes up automatically. New reviews from a running job join live (REV-005).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { ApiError, api, mediaUrl, type Review } from "../../lib/api";
import { waitForJob } from "../organize/OrganizeWizard";
import { WaitingPlans } from "../organize/WaitingPlans";
import { ReviewBatch } from "./ReviewBatch";
import { SkipRest } from "./SkipRest";
import { waitingOf } from "./pages";
import "./review.css";
import { PageShell, PageTitle } from "../../components/PageShell";

function candidateKeys(r: Review): string[] {
  const raw = r.suggested?.candidates ?? [];
  const keys = raw.map((c) => (typeof c === "string" ? c : (c.key ?? c.id ?? ""))).filter((k) => k && k !== "other");
  const first = r.suggested?.category;
  return [...new Set([...(first && first !== "other" ? [first] : []), ...keys])].slice(0, 9);
}

// why a photo is asking (decide.py): the model was unsure, the two models disagreed, or the category list was cut
const REASONS = new Set(["low_confidence", "conflict", "shortlist"]);

/** this many waiting: a category at a time is the way to begin (ADR-0087) */
const MANY = 50;
const HOW = "opa.review.how";
type How = "one" | "batch";
const recall = (): How | null => {
  try {
    const v = window.localStorage.getItem(HOW);
    return v === "one" || v === "batch" ? v : null;
  } catch {
    return null;
  }
};

export function ReviewPage({ jobId }: { jobId: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [askSkip, setAskSkip] = useState(false);
  const [handled, setHandled] = useState<Set<string>>(() => new Set());
  // the ones tapped away in 「一類一類看」, one at a time: those and no others
  const [only, setOnly] = useState<{ category: string; ids: string[] } | null>(null);
  const list = useQuery({
    queryKey: ["reviews", jobId, only?.category, only?.ids],
    queryFn: async () => {
      if (!only) return api.reviews(jobId);
      const { waiting } = await api.waitingReviews(only.ids);
      return { count: waiting.length, items: waiting.length ? await waitingOf(jobId, only.category, (r) => waiting.includes(r.id), 50) : [] };
    },
    refetchInterval: 1000,
  });
  const [how, setHow] = useState<How | null>(recall);
  if (!how && list.data) setHow(list.data.count >= MANY ? "batch" : "one"); // once: it does not change as they are answered
  const look = (h: How) => {
    setHow(h);
    setOnly(null);
    try {
      window.localStorage.setItem(HOW, h);
    } catch {
      /* asked by the number again next time */
    }
  };
  const together = how === "batch" && !only;
  const [batched, setBatched] = useState(false); // the last batch still says what it did, with its 「復原」
  // Global reviews can cross jobs. Resolve each local category key against the current job.
  // The next photo and its count are the keyboard user's signal to act. Keep both on the
  // current item through the save and list refresh, including any intermediate polling result.
  const [pending, setPending] = useState<{ review: Review; count: number } | null>(null);
  const saving = pending !== null;
  const cur = pending?.review ?? list.data?.items.find((r) => !handled.has(r.id));
  const remaining = pending?.count ?? Math.max(0,
    (list.data?.count ?? 0) - (list.data?.items ?? []).filter((r) => handled.has(r.id)).length,
  );
  const currentJobId = jobId || cur?.job_id || "";
  const job = useQuery({ queryKey: ["job", currentJobId], queryFn: () => api.job(currentJobId), enabled: Boolean(currentJobId) });
  // 自訂類別 has its own list; an imported way of organizing has its own names (REV-114)
  const way = job.data?.params?.preset as string | undefined;
  const wayKey = way && way !== "custom" ? way : "by-content-12";
  const preset = useQuery({ queryKey: ["preset", wayKey, i18n.language], queryFn: () => api.preset(wayKey, i18n.language) });
  const names = new Map((preset.data?.categories ?? []).map((c) => [c.key, c.name]));
  const custom = (job.data?.params?.categories as Array<{ key: string; name: string }> | undefined) ?? [];
  for (const c of custom) names.set(c.key, c.name);
  const cands = cur ? candidateKeys(cur) : [];
  const loadingNames = Boolean(currentJobId && !job.data && cands.some((key) => !names.has(key)));
  const others = (way === "custom" ? custom : preset.data?.categories ?? []).filter((c) => c.key !== "other" && !cands.includes(c.key));
  const [moreFor, setMoreFor] = useState<string | null>(null); // the photo whose other categories are open
  // what was answered here, the latest last: each can be taken back, one at a time (REV-115)
  const [past, setPast] = useState<Array<{ review: Review; said: string | null }>>([]);
  const [tooLate, setTooLate] = useState<string | null>(null); // the job whose files are there already
  const opener = useRef<HTMLButtonElement>(null);
  const side = useRef<HTMLElement>(null);
  const answeredThere = useRef(false);
  useLayoutEffect(() => {
    // what was pressed may be gone with its photo: Tab goes on from here, not from the top of the page (REV-118)
    if (answeredThere.current && document.activeElement === document.body) side.current?.querySelector<HTMLElement>(".review-reason")?.focus({ preventScroll: true });
    answeredThere.current = false;
  }, [cur?.id]);

  const submitting = useRef(false);
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const act = useMutation({
    mutationFn: ({ r, action, category }: { r: Review; action: "accept" | "correct" | "skip"; category?: string }) =>
      api.actReview(r.id, action, category),
    onSuccess: (_, { r, action, category }) => {
      const key = action === "accept" ? r.suggested?.category ?? "other" : category ?? "other";
      const said = action === "skip" ? null : key === "other" ? t("review.other") : names.get(key) ?? key;
      setPast((p) => [...p, { review: r, said }]);
      setTooLate(null);
    },
    onMutate: ({ r }) => {
      setHandled((h) => new Set(h).add(r.id));
      setFailed((ids) => {
        const next = new Set(ids);
        next.delete(r.id);
        return next;
      });
    },
    onError: (_, { r }) => {
      setHandled((ids) => {
        const next = new Set(ids);
        next.delete(r.id);
        return next;
      });
      setFailed((ids) => new Set(ids).add(r.id));
    },
    onSettled: async () => {
      // Each review can supersede the draft. Never offer the preceding plan during a save.
      try {
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["reviews", jobId] }),
          qc.invalidateQueries({ queryKey: ["reviews", "count"] }), // the number in the sidebar goes along (REV-111)
          jobId && qc.invalidateQueries({ queryKey: ["job", jobId] }),
        ]);
      } finally {
        submitting.current = false;
        setPending(null);
      }
    },
  });
  const last = past[past.length - 1];
  const undo = useMutation({
    mutationFn: (r: Review) => api.actReview(r.id, "undo"),
    onSuccess: (_, r) => {
      setPast((p) => p.filter((x) => x.review.id !== r.id));
      setHandled((ids) => new Set([...ids].filter((id) => id !== r.id)));
    },
    onError: (e, r) => {
      if (e instanceof ApiError && e.status === 409) {
        setTooLate(r.job_id); // the files are there already: that plan's own undo is the way back
        setPast([]);
      }
    },
    onSettled: async () => {
      try {
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["reviews", jobId] }),
          qc.invalidateQueries({ queryKey: ["reviews", "count"] }),
          jobId && qc.invalidateQueries({ queryKey: ["job", jobId] }),
        ]);
      } finally {
        submitting.current = false;
      }
    },
  });
  const toPlan = async (id: string) => {
    const plan = (await api.job(id).catch(() => null))?.plan_id;
    if (plan) void nav({ to: "/plans/$planId", params: { planId: plan } });
  };
  const takeBack = () => {
    if (!last || submitting.current || saving || askSkip) return;
    submitting.current = true;
    answeredThere.current = Boolean(side.current?.contains(document.activeElement));
    undo.mutate(last.review);
  };
  const skipRest = useMutation({
    onSettled: () => { submitting.current = false; },
    mutationFn: async () => {
      await api.skipRest(jobId);
      const j = await waitForJob(jobId, (x) => x.status === "awaiting_approval" && Boolean(x.plan_id));
      void nav({ to: "/plans/$planId", params: { planId: j.plan_id! } });
    },
  });

  // Guard synchronously: two hotkeys can arrive before React renders the pending state.
  const submit = (decision: Parameters<typeof act.mutate>[0]) => {
    if (submitting.current || saving || askSkip || loadingNames) return;
    submitting.current = true;
    answeredThere.current = Boolean(side.current?.contains(document.activeElement));
    setPending({ review: decision.r, count: remaining });
    act.mutate(decision);
  };
  const busy = saving || undo.isPending || skipRest.isPending ? { code: "BUSY", message: t("common.working") } : null;

  useLayoutEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (together || askSkip || e.repeat || e.isComposing || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("input,select,textarea") ||
        (e.key === "Enter" && e.target.closest("button,a,summary,[role=button]")))) return;
      if (e.key.toLowerCase() === "u" && last) {
        e.preventDefault();
        return takeBack();
      }
      if (!cur) return;
      if (e.key === "Enter") submit({ r: cur, action: "accept" });
      else if (e.key === "0") submit({ r: cur, action: "correct", category: "other" });
      else if (/^[1-9]$/.test(e.key) && cands[Number(e.key) - 1]) submit({ r: cur, action: "correct", category: cands[Number(e.key) - 1] });
      else if (e.key.toLowerCase() === "s") submit({ r: cur, action: "skip" });
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  if (list.isError) {
    return <p role="alert">{t("review.loadError")} <Button onClick={() => void list.refetch()}>{t("organize.checkAgain")}</Button></p>;
  }
  if (loadingNames && job.isError) {
    return <p role="alert">{t("review.loadError")} <Button onClick={() => void job.refetch()}>{t("organize.checkAgain")}</Button></p>;
  }
  if (loadingNames || (!cur && (list.isPending || saving))) return <p role="status" className="org-busy">{t("common.working")}</p>;
  // said by hand once every photo has its answer: nothing has been copied yet (ADR-0087)
  const nothing = (
    <EmptyState
        icon="review"
        title={t("review.none")}
        body={t("review.noneBody")}
        action={job.isError
          ? { label: t("organize.checkAgain"), onClick: () => void job.refetch() }
          : !job.isFetching && job.data?.plan_id
            ? { label: t("review.backToPlan"), onClick: () => void nav({ to: "/plans/$planId", params: { planId: job.data!.plan_id! } }) }
            : undefined}
      />
  );
  const undoLine = (
    <>
      {last && (
        <p data-testid="review-last" className="review-last">
          <span role="status">{last.said === null ? t("review.lastSkipped") : t("review.last", { name: last.said })}</span>{" "}
          <Button variant="ghost" disabledReason={busy} onClick={takeBack}>{t("review.undoLast")} <kbd aria-hidden="true" className="review-key">U</kbd></Button>
        </p>
      )}
      {tooLate ? <p className="review-error" role="alert">{t("review.batch.applied")} <Button variant="ghost" onClick={() => void toPlan(tooLate)}>{t("review.batch.show")}</Button></p> : undo.isError && <p className="review-error" role="alert">{t("review.saveError")}</p>}
    </>
  );
  if (only && list.isSuccess && !cur && !saving) {
    setOnly(null); // all of them answered: back to where they came from
  }
  if (list.isSuccess && !cur && !only && !(together && batched)) {
    return (
      <PageShell width="narrow" className="review-page space-y-4">
        <PageTitle>{t("review.title")}</PageTitle>
        {undoLine}
        {nothing}
        {!jobId && <WaitingPlans />}
      </PageShell>
    );
  }
  return (
    <PageShell width="narrow" className="review-page" aria-labelledby="review-h" onKeyDownCapture={(e) => { if (e.repeat && e.key === "Enter") e.preventDefault(); }}>
      {/* the title is where every page's title is; the photo and the choices share the row under it (SHELL-001) */}
      <PageTitle id="review-h">
        {t("review.title")} <span data-testid="review-remaining" className="tnum text-[var(--text-muted)]">{t("review.remaining", { n: remaining })}</span>
      </PageTitle>
      {remaining > 1 || together || only ? (
        <div role="group" aria-label={t("review.batch.how")} className="review-how">
          {(["one", "batch"] as const).map((h) => (
            <button key={h} type="button" aria-pressed={h === (together ? "batch" : "one")} onClick={() => look(h)}>{t(h === "one" ? "review.batch.one" : "review.batch.title")}</button>
          ))}
        </div>
      ) : null}
      {together ? <ReviewBatch jobId={jobId} names={names} onOne={(category, ids) => (setHandled(new Set()), setOnly({ category, ids }))} onConfirmed={() => (setBatched(true), setPast([]))} /> : (
      <div className="review-studio">
      <div className="flex items-center justify-center bg-[var(--canvas)]">
        {cur && (
          <img
            key={cur.id}
            data-testid="review-photo"
            data-asset={cur.asset_id}
            src={mediaUrl(cur.asset_id, "p1024", cur.ch)}
            alt=""
            className="max-h-[80vh] max-w-full object-contain"
          />
        )}
      </div>
      <aside ref={side} className="space-y-4">
        {cur ? (
          <p data-testid="review-reason" className="review-reason" tabIndex={-1}>
            {t(`review.why.${REASONS.has(cur.reason ?? "") ? cur.reason : "low_confidence"}`)}
          </p>
        ) : null}
        {failed.size > 0 && <p className="review-error" role="alert">{t("review.saveError")}</p>}
        <p id="review-keys" className="text-xs text-[var(--text-muted)]" role="status">
          {saving ? t("common.working") : <span className="review-keys">{t("review.keys")}</span>}
        </p>
        {cur && (
          <ol className="space-y-1">
            {cands.map((k, i) => (
              <li key={k}>
                <button type="button" aria-disabled={busy ? true : undefined} aria-describedby="review-keys"
                  className="w-full rounded-[var(--radius-sm)] px-2 py-1 text-left hover:bg-[var(--surface-2)] aria-disabled:opacity-50" onClick={() => submit({ r: cur, action: "correct", category: k })}>
                  <kbd aria-hidden="true" className="review-key tnum">{i + 1}</kbd> {names.get(k) ?? k}
                  {i === 0 ? ` · ${t("review.suggestion")} ${Math.round((cur.suggested?.confidence ?? 0) * 100)}%` : ""}
                </button>
              </li>
            ))}
            <li>
              <button type="button" aria-disabled={busy ? true : undefined} aria-describedby="review-keys"
                  className="w-full rounded-[var(--radius-sm)] px-2 py-1 text-left hover:bg-[var(--surface-2)] aria-disabled:opacity-50" onClick={() => submit({ r: cur, action: "correct", category: "other" })}>
                <kbd aria-hidden="true" className="review-key">0</kbd> {t("review.other")}
              </button>
            </li>
          </ol>
        )}
        {cur && (
          <div className="flex flex-wrap gap-2">
            <Button disabledReason={busy} onClick={() => submit({ r: cur, action: "accept" })}>{t("review.accept")} <kbd aria-hidden="true" className="review-key">Enter</kbd></Button>
            <Button variant="ghost" disabledReason={busy} onClick={() => submit({ r: cur, action: "skip" })}>
              {t("review.skip")} <kbd aria-hidden="true" className="review-key">S</kbd>
            </Button>
          </div>
        )}
        {undoLine}
        {cur && others.length > 0 && (
          <div className="review-more" onKeyDown={(e) => {
            if (e.key !== "Escape" || moreFor !== cur.id) return;
            e.stopPropagation();
            setMoreFor(null);
            opener.current?.focus();
          }}>
            <button ref={opener} type="button" className="review-more-open" aria-expanded={moreFor === cur.id} onClick={() => setMoreFor(moreFor === cur.id ? null : cur.id)}>
              {t("review.more")}<span aria-hidden="true" className="review-caret" />
            </button>
            {moreFor === cur.id && (
              <div role="group" aria-label={t("review.moreList")}>
                {others.map((c) => (
                  <button key={c.key} type="button" aria-disabled={busy ? true : undefined} onClick={() => submit({ r: cur, action: "correct", category: c.key })}>{c.name}</button>
                ))}
              </div>
            )}
          </div>
        )}
        {jobId && !only && (
          <Button variant="ghost" disabledReason={busy} onClick={() => { if (!submitting.current) setAskSkip(true); }}>
            {t("review.skipRest", { n: remaining })}
          </Button>
        )}
      </aside>
      </div>
      )}
      {cur ? null : nothing}
      {askSkip && (
        <SkipRest n={remaining} busy={Boolean(busy)} failed={skipRest.isError} onClose={() => setAskSkip(false)} onSkip={() => {
          if (submitting.current) return;
          submitting.current = true;
          skipRest.mutate();
        }} />
      )}
    </PageShell>
  );
}
