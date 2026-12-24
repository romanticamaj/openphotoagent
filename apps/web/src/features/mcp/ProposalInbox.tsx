import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { api } from "../../lib/api";
import { formatDate } from "../../lib/dates";

export function ProposalInbox() {
  const { t, i18n } = useTranslation();
  const q = useQuery({
    queryKey: ["mcp-proposals"], queryFn: api.mcpProposals, refetchInterval: 15_000, retry: 1,
  });
  if (q.isError) return <div role="alert">{t("connect.proposalsError")}{" "}
    <Button variant="ghost" onClick={() => void q.refetch()}>{t("connect.retryLoad")}</Button></div>;
  if (!q.data?.length) return null;
  return (
    <section className="mcp-inbox" aria-labelledby="proposal-h">
      <h2 id="proposal-h">{t("connect.proposals")}</h2>
      <p>{t("connect.proposalHint")}</p>
      <ul>{q.data.map((plan) => (
        <li key={plan.id}>
          <div>
            <strong><bdi>{plan.name}</bdi> {plan.grant != null && t("connect.grantNumber", { n: plan.grant })} · {t(`connect.action.${plan.action}`, { defaultValue: plan.action })}</strong>
            <p>{t("connect.proposalCount", { n: plan.total.toLocaleString(i18n.language) })}
              {plan.target && (plan.action !== "trash" || plan.target.endsWith("/.opagent-trash")) ?
                <> <StudioIcon name="arrow" size={15} /> <bdi>{plan.target}</bdi></> : null}
            </p>
            {plan.created_at ? <time dateTime={plan.created_at}>{formatDate(plan.created_at, "dateTime", i18n.language)}</time> : null}
          </div>
          {plan.state === "pending" && plan.approval_id ?
            <Link to="/approvals/$approvalId" params={{ approvalId: plan.approval_id }}>{t("connect.decide")}</Link> :
            plan.state === "draft" && !plan.approval_id ?
              <Link to="/plans/$planId" params={{ planId: plan.id }}>{t("connect.view")}</Link> :
              <span>{t(`connect.state.${plan.state}`, { defaultValue: plan.state })}</span>}
        </li>
      ))}</ul>
    </section>
  );
}
