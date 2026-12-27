// What a plan did not organise (ORG-UI-114, 115): the files by reason, what to do about each, and trying them again as
// a new plan to approve. Never a code, never only a number.
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { api, type Plan, type PlanAction } from "../../lib/api";

const REASONS = ["PLAN_STALE", "PATH_VIOLATION", "FS_FILE_LOCKED", "FS_NOT_WRITABLE", "COPY_FAILED", "TRASH_FAILED", "APPLY_INTERRUPTED", "MOVE_NOT_CONFIRMED"];
// kept on purpose, and said in the summary's own words
const KEPT = ["KEPT_COPY_MISSING", "KEPT_COPY_SAME_FILE", "KEPT_FOR_ANOTHER"];
const SHOWN = 5;

function byReason(actions: PlanAction[]): Array<[string, PlanAction[]]> {
  const groups = new Map<string, PlanAction[]>();
  for (const a of actions) {
    const left = a.status === "failed" || (a.status === "skipped" && a.conflict !== "exists_same");
    if (!left || KEPT.includes(a.error ?? "")) continue;
    const why = REASONS.includes(a.error ?? "") ? a.error! : "other";
    groups.set(why, [...(groups.get(why) ?? []), a]);
  }
  return [...groups];
}

function Group({ why, files }: { why: string; files: PlanAction[] }) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  return (
    <li data-testid="problem-group" className="org-problem">
      <p className="font-medium">{t(`organize.why.${why}.title`, { n: files.length.toLocaleString(i18n.language) })}</p>
      <p className="text-sm text-[var(--text-muted)]">{t(`organize.why.${why}.fix`)}</p>
      <ul className="text-sm">
        {files.slice(0, all ? undefined : SHOWN).map((a) => <li key={a.id}><bdi>{a.src_alias ? `${a.src_alias}/` : ""}{a.src_rel}</bdi></li>)}
      </ul>
      {!all && files.length > SHOWN ? <button type="button" className="touch-row text-sm underline" onClick={() => setAll(true)}>{t("organize.showFiles", { n: files.length - SHOWN })}</button> : null}
    </li>
  );
}

export function PlanProblems({ plan }: { plan: Plan }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const id = useId();
  const retry = useMutation({
    mutationFn: () => api.retryPlan(plan.id),
    onSuccess: (r) => void nav({ to: "/plans/$planId", params: { planId: r.plan_id } }),
  });
  const groups = byReason(plan.actions ?? []);
  const again = plan.retryable ?? 0;
  if (!groups.length && !again && !plan.retried) return null;
  return (
    <section aria-labelledby={id} className="org-problems">
      <h3 id={id} className="font-semibold">{t("organize.problemsTitle")}</h3>
      {groups.length ? <ul className="space-y-3">{groups.map(([why, files]) => <Group key={why} why={why} files={files} />)}</ul> : null}
      {plan.retried ? <Link to="/plans/$planId" params={{ planId: plan.retried.plan_id }} className="touch-row underline">{t("organize.retriedBy")}</Link> : null}
      {again ? (
        <div className="space-y-1">
          <Button variant="ghost" disabledReason={retry.isPending ? { code: "BUSY", message: t("common.working") } : null} onClick={() => retry.mutate()}>{t("organize.retryFiles", { n: again })}</Button>
          <p className="text-sm text-[var(--text-muted)]">{t("organize.retryMeans")}</p>
          {retry.isError ? <p role="alert">{t("organize.retryFailed")}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
