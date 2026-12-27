// Plans left half-way (ORG-UI-107, fifth interface review): with 15 of 20 photos still unanswered, 「整理」 did not
// mention the plan and 「待確認」 ended without a way back to it; only the activity drawer knew.
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useActivity, useNeedsYou } from "../activity/ActivityHost";

type Sub = { id?: string; plan_id?: string; photos?: number; target?: string; reviews_pending?: number };
const SHOWN = 3; // the rest are in the activity drawer

export function WaitingPlans() {
  const { t, i18n } = useTranslation();
  const plans = (useNeedsYou().data ?? []).map((op) => op.subject as Sub);
  // stopped by hand between two files (ORG-UI-112): only the progress card knew, and not by name
  const held = (useActivity().data ?? []).flatMap((op) => {
    const plan = (op.subject as { run_of?: string } | undefined)?.run_of;
    return op.type === "output.apply" && op.status === "paused" && plan ? [{ plan, ...(op.progress as { done?: number; total?: number } | undefined) }] : [];
  });
  if (!plans.length && !held.length) return null;
  const n = (v: number) => v.toLocaleString(i18n.language);
  return (
    <section data-testid="waiting-plans" aria-labelledby="waiting-plans-h" className="org-waiting">
      <h2 id="waiting-plans-h">{t("organize.waitingPlans")}</h2>
      <ul>
        {held.map((p) => (
          <li key={p.plan}>
            <span className="tnum">{t("organize.heldAt", { done: n(p.done ?? 0), total: n(p.total ?? 0) })}</span>
            <Link to="/plans/$planId" params={{ planId: p.plan }} className="touch-row underline">{t("organize.seePlan")}</Link>
          </li>
        ))}
        {plans.slice(0, SHOWN).map((p) => (
          <li key={p.plan_id}>
            <span>
              {p.photos != null && <span className="tnum">{t(p.target ? "activity.planTo" : "activity.planN", { n: n(p.photos), target: p.target })}</span>}
              {p.reviews_pending ? <span className="tnum text-[var(--text-muted)]">{t("organize.stillToAnswer", { n: n(p.reviews_pending) })}</span> : null}
            </span>
            {p.reviews_pending ? <Link to="/review" search={{ job: p.id! }} className="touch-row underline">{t("organize.goOnReview")}</Link> : null}
            <Link to="/plans/$planId" params={{ planId: p.plan_id! }} className="touch-row underline">{t("organize.seePlan")}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
