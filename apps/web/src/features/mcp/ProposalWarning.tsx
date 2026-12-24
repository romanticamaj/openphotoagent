import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ApiError, type Plan, type PlanAction } from "../../lib/api";

type ProposalBlocker = NonNullable<Plan["approval_blocker"]> | "ACTION_UNSUPPORTED" | "NO_ACTIONS" | "APPROVAL_EXPIRED" | "APPROVAL_NOT_PENDING";

export function proposalError(error: unknown): ProposalBlocker | undefined {
  if (!(error instanceof ApiError) || error.status !== 409) return;
  const body = error.body as { code?: string; detail?: { code?: string } } | null;
  const code = body?.code ?? body?.detail?.code;
  if (code === "PLAN_STALE" || code === "APPROVAL_REQUIRED" || code === "TOKEN_REVOKED" ||
      code === "ACTION_UNSUPPORTED" || code === "APPROVAL_EXPIRED" || code === "APPROVAL_NOT_PENDING") return code;
}

export function unsupportedProposal(plan: Plan): ProposalBlocker | undefined {
  if (!plan.origin) return;
  const actions = plan.actions;
  if (!actions?.length) return "NO_ACTIONS";
  if (plan.origin === "assistant" && actions[0].action !== "copy") return "ACTION_UNSUPPORTED";
  if (!["copy", "move", "trash"].includes(actions[0].action) || actions.some((a) => a.action !== actions[0].action)) return "ACTION_UNSUPPORTED";
}

export function actionDestination(planId: string, a: PlanAction) {
  return a.action === "trash"
    ? `${a.src_alias ?? a.dst_alias}/.opagent-trash/${planId}/${a.src_rel}`
    : `${a.dst_alias}/${a.dst_rel}`;
}

export function ProposalWarning({ reason, assistant }: { reason: ProposalBlocker; assistant?: boolean }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] p-4 text-sm">
      <p>{t(`organize.proposal.${reason}`)}</p>
      {assistant ? (
        <Link to="/organize" className="inline-block font-medium underline">{t("askCopy.wizard")}</Link>
      ) : (
        <Link to="/settings/integrations" className="inline-block font-medium underline">{t("organize.proposal.inbox")}</Link>
      )}
    </div>
  );
}
