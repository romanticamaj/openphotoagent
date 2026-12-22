// People (07 §4): off until the person opts in (never blocking), a wall of named and unnamed people, a keyboard
// review loop 「這是不是 X？」 (least certain first) and Settings › 人臉 with consent and disable-with-delete.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { FaceCrop } from "../../components/FaceCrop";
import { api, mediaUrl, type PersonRow, type PurgeReport } from "../../lib/api";

import { FaceModelCard, FaceModelNote } from "./FaceModel";
import { useFaceSettings } from "./FaceOptInCard";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";
export { FaceOptInCard, useFaceSettings } from "./FaceOptInCard";

const LAST_PERSON = "opa.people.last";

/** 「可能是同一人？」 one pair at a time, the likeliest first: the same child is often split into several groups. */
function MergeSuggestion({ people, pair, onSkip }: { people: PersonRow[]; pair: { a: string; b: string; score: number }; onSkip: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const a = people.find((p) => p.id === pair.a);
  const b = people.find((p) => p.id === pair.b);
  const done = () => void qc.invalidateQueries({ queryKey: ["people"] });
  // the smaller group joins the larger one, so a name already given stays
  const [from, into] = (a?.asset_count ?? 0) >= (b?.asset_count ?? 0) ? [pair.b, pair.a] : [pair.a, pair.b];
  const merge = useMutation({ mutationFn: () => api.mergePeople(from, into), onSuccess: done });
  const no = useMutation({ mutationFn: () => api.dismissMerge(pair.a, pair.b), onSuccess: done });
  if (!a || !b) return null;
  const face = (p: PersonRow) => (p.cover?.bbox ? <FaceCrop assetId={p.cover.asset_id} ch={p.cover.ch} bbox={p.cover.bbox} /> : null);
  return (
    <section data-testid="merge-suggestion" aria-label={t("faces.sameQuestion")} className="merge-card">
      <div className="merge-faces">
        {face(a)}
        {face(b)}
      </div>
      <div className="space-y-2">
        <p className="font-semibold">{t("faces.sameQuestion")}</p>
        <p className="text-xs text-[var(--text-muted)]">
          {t("faces.sameCounts", { a: a.asset_count, b: b.asset_count })}
        </p>
        <div data-testid="merge-more" className="merge-more">
          <MoreFaces person={a} skip={a.cover?.asset_id} />
          <MoreFaces person={b} skip={b.cover?.asset_id} />
        </div>
        <div className="flex gap-2">
          <Button onClick={() => merge.mutate()}>{t("faces.sameYes")}</Button>
          <Button variant="ghost" onClick={() => no.mutate()}>{t("faces.sameNo")}</Button>
          <button type="button" className="text-sm underline" onClick={onSkip}>{t("faces.sameLater")}</button>
        </div>
      </div>
    </section>
  );
}

const MORE = 5;

/** A few more faces of one group, from different photos and clearest first: one cover is too little to decide on
 * (FACE-MGT-013). */
function MoreFaces({ person, skip }: { person: PersonRow; skip?: string }) {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["person", person.id], queryFn: () => api.person(person.id), staleTime: 60_000 });
  const seen = new Set(skip ? [skip] : []);
  const picks = [...(q.data?.faces ?? [])]
    .sort((x, y) => y.tier - x.tier)
    .filter((f) => !seen.has(f.asset_id) && Boolean(seen.add(f.asset_id)))
    .slice(0, MORE);
  if (!picks.length) return null;
  const name = person.name ?? t("faces.unnamed");
  return (
    <div className="merge-more-group">
      <p data-testid="merge-row-label" className="text-xs text-[var(--text-muted)]">
        {t("faces.groupLabel", { name, n: person.asset_count })}
      </p>
      <ul className="merge-more-row" aria-label={t("faces.moreOf", { name })}>
        {picks.map((f) => (
          <li key={f.id}>
            <FaceCrop assetId={f.asset_id} ch={f.ch} bbox={f.bbox} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PeoplePage() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["people"], queryFn: api.people, refetchInterval: 5000 });
  const settings = useFaceSettings();
  // a person is a page of their own (FACE-UI-023), the one 「找一個人」 leads to as well (FACE-UI-070)
  const openPerson = (id: string) => {
    try {
      window.sessionStorage.setItem(LAST_PERSON, id); // where to come back to, by 「← 人物」 or the browser's back
    } catch {
      /* not remembered: the wall opens at its top */
    }
    void nav({ to: "/people/$personId", params: { personId: id } });
  };
  // the first pair whose two groups are on the wall (small groups are folded away)
  const onWall = new Set((q.data?.people ?? []).map((p) => p.id));
  const [later, setLater] = useState<Set<string>>(() => new Set()); // 「稍後再說」: this visit only, nothing written
  const pair = (q.data?.merge_suggestions ?? []).find((x) => onWall.has(x.a) && onWall.has(x.b) && !later.has(`${x.a}|${x.b}`));
  // back on the wall: the person you came from, in view and focused (FACE-UI-024: it jumped to the top)
  const wallReady = q.isSuccess;
  useEffect(() => {
    if (!wallReady) return;
    let id: string | null = null;
    try {
      id = window.sessionStorage.getItem(LAST_PERSON);
    } catch {
      return;
    }
    // kept a moment: 「← 人物」 shows the wall here and then the route remounts the page, which must find it too
    // (audit round 63: the browser's back focused the card, 「← 人物」 left focus on the page)
    const forget = window.setTimeout(() => {
      try {
        window.sessionStorage.removeItem(LAST_PERSON);
      } catch {
        /* nothing to forget */
      }
    }, 1500);
    const card = id ? document.querySelector<HTMLElement>(`[data-person-id="${CSS.escape(id)}"] button`) : null;
    card?.scrollIntoView?.({ block: "center" });
    card?.focus();
    // a ring you can see however you came back: after a mouse click the browser draws none (audit round 64)
    card?.classList.add("just-returned");
    const unmark = window.setTimeout(() => card?.classList.remove("just-returned"), 2500);
    return () => {
      window.clearTimeout(forget);
      window.clearTimeout(unmark);
    };
  }, [wallReady]);
  return (
    <PageShell width="wide" className="space-y-4" aria-labelledby="people-h">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <PageTitle id="people-h">{t("faces.people")}</PageTitle>
        <Link to="/people/review" className="ml-auto underline">{t("faces.review")}</Link>
        {settings.data?.enabled ? (
          <Link to="/people/find" className="btn btn-md rounded-[var(--radius-md)] bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-fg)]">
            {t("faces.find.title")}
          </Link>
        ) : null}
      </header>
      <FaceModelNote />
      {settings.data?.enabled === false ? (
        // nothing is being grouped while faces are off (FACE-UI-049)
        <EmptyState
          icon="people"
          title={t("faces.find.problem.FACES_DISABLED.title")}
          body={t("faces.find.problem.FACES_DISABLED.body")}
          action={{ label: t("faces.find.problem.FACES_DISABLED.action"), onClick: () => void nav({ to: "/settings/faces" }) }}
        />
      ) : q.isSuccess && q.data.people.length === 0 ? <p className="text-[var(--text-muted)]">{t("faces.grouping")}</p> : null}
      {pair ? (
        <MergeSuggestion
          key={`${pair.a}-${pair.b}`}
          people={q.data!.people}
          pair={pair}
          onSkip={() => setLater((x) => new Set(x).add(`${pair.a}|${pair.b}`))}
        />
      ) : null}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3">
        {(q.data?.people ?? []).map((p) => (
          <li key={p.id} data-testid="person" data-person-id={p.id}>
            <button type="button" onClick={() => openPerson(p.id)} className="person-card">
              {p.cover?.bbox ? (
                <FaceCrop assetId={p.cover.asset_id} ch={p.cover.ch} bbox={p.cover.bbox} />
              ) : p.cover ? (
                <img src={mediaUrl(p.cover.asset_id, "t256", p.cover.ch)} alt="" loading="lazy" />
              ) : null}
              <span className="person-name font-medium" translate="no" title={p.name ?? undefined}>{p.name ?? t("faces.unnamed")}</span>
              <span className="text-xs text-[var(--text-muted)]">{t("faces.count", { n: p.asset_count })}</span>
            </button>
          </li>
        ))}
      </ul>
      {(q.data?.others ?? 0) > 0 && <p className="text-sm text-[var(--text-muted)]">{t("faces.others", { n: q.data!.others })}</p>}
      <p className="text-xs text-[var(--text-muted)]">{t("faces.transparency")}</p>
    </PageShell>
  );
}

/** 「這是不是 X？」: Y confirm · N not this person · S skip (FACE-REV-001). */
export function FaceReview() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["face-review"], queryFn: api.faceReview });
  const [i, setI] = useState(0);
  const items = q.data ?? [];
  const cur = items[i];
  const next = () => setI((x) => x + 1);
  const yes = useMutation({ mutationFn: () => api.confirmFace(cur.face_id, cur.person_id), onSuccess: next });
  const no = useMutation({ mutationFn: () => api.rejectFace(cur.face_id, cur.person_id), onSuccess: next });
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!cur || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "y") yes.mutate();
      else if (k === "n") no.mutate();
      else if (k === "s") next();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [cur, yes, no]);
  if (q.isLoading) return <PageShell width="narrow"><p role="status">{t("common.loading")}</p></PageShell>;
  if (!cur)
    return (
      <PageShell width="narrow">
        <p data-testid="face-review-done">
          {t("faces.reviewDone")}
        </p>
      </PageShell>
    );
  return (
    <PageShell width="narrow" className="space-y-3" aria-live="polite">
      <PageHeader>
        <PageTitle data-testid="face-question">
          {t("faces.isThis", { name: cur.person ?? t("faces.unnamed") })}
        </PageTitle>
        <PageLede>
          {t("faces.score")} <span data-testid="face-score" className="tnum">{(cur.score ?? 0).toFixed(2)}</span>
        </PageLede>
      </PageHeader>
      <p className="text-sm">{t("faces.keys")}</p>
      <div className="flex gap-2">
        <Button onClick={() => yes.mutate()}>{t("faces.yes")}</Button>
        <Button variant="ghost" onClick={() => no.mutate()}>{t("faces.no")}</Button>
        <Button variant="ghost" onClick={next}>{t("faces.skip")}</Button>
      </div>
    </PageShell>
  );
}

const FACE_MODELS = ["yunet-2023mar@onnx-fp32", "auraface-v1@onnx-fp32"];

/** Settings › 人臉: opt-in with consent; disabling ticks 「同時刪除」 by default (FACE-PRG-004). */
export function FaceSettingsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const s = useFaceSettings();
  const [wizard, setWizard] = useState(false);
  const [agree, setAgree] = useState(false);
  const [off, setOff] = useState(false);
  const [del, setDel] = useState(true);
  const [name, setName] = useState("");
  const [report, setReport] = useState<PurgeReport | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["face-settings"] });
  const enable = useMutation({
    mutationFn: async () => {
      const on = await api.enableFaces();
      // AuraFace is 260 MB, too big for the installer: the models arrive with the person's consent (07 §1.4)
      const worker = (await api.roots())[0]?.worker_id;
      if (worker) await api.installCombo(worker, FACE_MODELS);
      return on;
    },
    onSuccess: () => (setWizard(false), refresh()),
  });
  const disable = useMutation({
    mutationFn: () => api.disableFaces(del, name),
    onSuccess: (r) => (setOff(false), setReport(r.purged), refresh(), void qc.invalidateQueries({ queryKey: ["people"] })),
  });
  return (
    <PageShell width="narrow" className="space-y-4" aria-labelledby="faces-h">
      <PageHeader>
        <PageTitle id="faces-h">{t("faces.settings")}</PageTitle>
        <PageLede>{t("faces.explain")}</PageLede>
      </PageHeader>
      {s.data?.enabled ? (
        <Button variant="ghost" onClick={() => setOff(true)}>{t("faces.disable")}</Button>
      ) : (
        <Button onClick={() => setWizard(true)}>{t("faces.enable")}</Button>
      )}
      <FaceModelCard />
      {report && (
        <p role="status" data-testid="purge-report">
          {t("faces.purged", { faces: report.faces, persons: report.persons })}
        </p>
      )}
      {wizard && (
        <div role="dialog" aria-label={t("faces.enable")} className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <p className="text-sm">{t("faces.consent")}</p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            {t("faces.agree")}
          </label>
          <Button disabledReason={agree ? null : { code: "FACE_CONSENT_REQUIRED", message: t("faces.needConsent") }} onClick={() => enable.mutate()}>
            {t("faces.agreeAndEnable")}
          </Button>
        </div>
      )}
      {off && (
        <div role="dialog" aria-label={t("faces.disable")} className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={del} onChange={(e) => setDel(e.target.checked)} />
            {t("faces.alsoDelete")}
          </label>
          {del && (
            <label className="block text-sm">
              {t("faces.typeName", { name: s.data?.workspace_name ?? "" })}
              <input className="ml-2 rounded border border-[var(--border)] px-2" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          <Button
            disabledReason={del && name !== s.data?.workspace_name ? { code: "CONFIRM_TEXT_MISMATCH", message: t("faces.typeNameFirst") } : null}
            onClick={() => disable.mutate()}
          >
            {del ? t("faces.disableAndDelete") : t("faces.disableOnly")}
          </Button>
        </div>
      )}
    </PageShell>
  );
}
