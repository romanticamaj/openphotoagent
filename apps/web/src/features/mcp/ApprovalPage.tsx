// Agent request approval (05 §3.6; MCP-APPR-006): who asked and when, the full plan, and the same confirmations as
// approving from the organize page — a move needs a second confirmation, a very large move a typed text.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { ApiError, api, type Approval } from "../../lib/api";
import { useServerEvent } from "../../lib/events";
import { useOutputSpace } from "../organize/OutputSpace";
import { actionDestination, proposalError, ProposalWarning, unsupportedProposal } from "./ProposalWarning";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";
import { formatDate } from "../../lib/dates";
import { plain } from "../../lib/plain";

/** The name the person gave this connection; the program's own name for itself is never the one to go by. */
const askedBy = (a: Approval, t: (key: string) => string) => plain(a.grant?.name) || t("approval.unknownGrant");

export function ApprovalPage() {
  const { approvalId } = useParams({ strict: false }) as { approvalId: string };
  return <ApprovalRequest key={approvalId} approvalId={approvalId} />;
}

function ApprovalRequest({ approvalId }: { approvalId: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const a = useQuery({ queryKey: ["approval", approvalId], queryFn: () => api.approval(approvalId) });
  const plan = useQuery({ queryKey: ["plan", a.data?.plan_id], queryFn: () => api.plan(a.data!.plan_id), enabled: a.data?.status === "pending" });
  const [moveOk, setMoveOk] = useState(false);
  const [text, setText] = useState("");
  const [limit, setLimit] = useState(200);
  const decide = useMutation({
    mutationFn: (d: "approve" | "reject") => api.decideApproval(approvalId, { decision: d, move_confirmed: moveOk, confirm_text: text || null }),
    onSuccess: () => Promise.all([
      qc.invalidateQueries({ queryKey: ["approval", approvalId] }),
      qc.invalidateQueries({ queryKey: ["approvals"] }),
      qc.invalidateQueries({ queryKey: ["mcp-proposals"] }),
      qc.invalidateQueries({ queryKey: ["plan", a.data?.plan_id] }),
    ]),
  });
  const space = useOutputSpace(plan, decide.error, decide.reset, a.data?.kind === "apply");
  if (a.isError) return (
    <div role="alert" className="p-8">{t("organize.proposal.requestFailed")} <Button onClick={() => void a.refetch()}>{t("organize.checkAgain")}</Button></div>
  );
  if (!a.data) return <p role="status" className="p-8">{t("common.loading")}</p>;
  const ap = a.data;
  const status = decide.data?.status ?? ap.status;
  const moves = ap.kind === "apply" ? (ap.counts.move ?? 0) : 0;
  const err = decide.error instanceof ApiError ? (decide.error.body as { code?: string; expected?: string } | null) : null;
  const blocker = proposalError(decide.error);
  const unsupported = ap.kind === "apply" && plan.data ? unsupportedProposal(plan.data) : undefined;
  const actions = plan.data?.actions ?? [];
  const incomplete = plan.isError || !actions.length || actions.length !== Object.values(ap.counts).reduce((sum, n) => sum + n, 0);
  const expected = moves > 10_000 ? `MOVE ${moves}` : err?.code === "CONFIRM_TEXT_REQUIRED" ? err.expected : undefined;
  const busy = decide.isPending ? { code: "BUSY", message: t("common.working") } : null;
  const reason = busy ?? space.reason ?? (plan.isPending
    ? { code: "BUSY", message: t("organize.proposal.loading") }
    : unsupported ? { code: unsupported, message: t(`organize.proposal.${unsupported}`) }
    : incomplete ? { code: "INCOMPLETE", message: t("organize.proposal.missing") }
    : moves && !moveOk ? { code: "MOVE_NOT_CONFIRMED", message: t("approval.needMoveConfirm") }
    : expected && text !== expected ? { code: "CONFIRM_TEXT_REQUIRED", message: t("organize.proposal.typed") }
    : null);
  const when = formatDate(ap.requested_at, "time", i18n.language);
  return (
    <PageShell width="narrow" className="space-y-4" aria-labelledby="ap-title" data-testid="approval"
      onKeyDownCapture={(e) => { if (e.repeat && e.key === "Enter") e.preventDefault(); }}>
      <PageHeader>
        <PageTitle id="ap-title">{t(`approval.title.${ap.kind}`)}</PageTitle>
        <PageLede data-testid="approval-requester">
          {t("approval.requestedBy", { name: askedBy(ap, t), grant: ap.grant?.number ?? "?", time: when })}
        </PageLede>
        {/* anyone can call itself anything: said apart, as its own words (MCP-UI-008) */}
        {ap.client && plain(ap.client) !== plain(ap.grant?.name) && (
          <p data-testid="approval-self-declared" className="text-sm text-[var(--text-muted)]">
            {t("approval.selfDeclared", { client: plain(ap.client) })}
          </p>
        )}
      </PageHeader>
      <p className="tnum" data-testid="approval-counts">
        {ap.kind === "undo" ? t("approval.undoes") : null}{Object.entries(ap.counts).map(([k, n]) => t("approval.count", { action: t(`approval.action.${k}`, { defaultValue: k }), n })).join("、")}
      </p>
      {blocker ? <ProposalWarning reason={blocker} /> : status !== "pending" ? (
        <>
          <p role="status" data-testid="approval-status">{t(`approval.status.${status}`)}</p>
          <Link to="/settings/integrations" className="underline">{t("organize.proposal.inbox")}</Link>
        </>
      ) : (
        <>
          {!plan.isPending && incomplete && <Button variant="ghost" onClick={() => void plan.refetch()}>{t("organize.checkAgain")}</Button>}
          {plan.data && !plan.isError && (
            <table className="w-full table-fixed text-sm [overflow-wrap:anywhere]" data-testid="approval-actions">
              <tbody>
                {actions.slice(0, limit).map((x) => (
                  <tr key={x.id}>
                    <td>{t(`approval.action.${x.action}`, { defaultValue: x.action })}</td>
                    <td translate="no"><bdi>{plain(`${x.src_alias ?? ""}/${x.src_rel}`)}</bdi></td>
                    <td translate="no"><bdi>{plain(`→ ${actionDestination(ap.plan_id, x)}`)}</bdi></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {actions.length > limit && (
            <Button variant="ghost" onClick={() => setLimit((n) => n + 200)}>{t("organize.showFiles", { n: actions.length - limit })}</Button>
          )}
          {ap.note && (
            <p data-testid="approval-note" className="text-sm text-[var(--text-muted)]">
              {t("approval.note")}<span translate="no">{plain(ap.note)}</span>
            </p>
          )}
          {moves > 0 && plan.data?.read_only_moves ? (
            <p>{t("organize.proposal.readOnly", { n: plan.data.read_only_moves })}</p>
          ) : null}
          {moves > 0 && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={moveOk} onChange={(e) => setMoveOk(e.target.checked)} />
              {t("approval.confirmMove", { n: moves })}
            </label>
          )}
          {expected && (
            <label className="block text-sm">
              {t("approval.typeToConfirm", { text: expected })}
              <input className="ml-2 rounded border border-[var(--border)] px-2" value={text} onChange={(e) => setText(e.target.value)} />
            </label>
          )}
          {space.view}
          {!space.refused && decide.error && err?.code !== "CONFIRM_TEXT_REQUIRED" && <p role="alert">{t("organize.proposal.decisionFailed")}</p>}
          <div className="flex gap-2">
            <Button
              disabledReason={reason}
              onClick={() => decide.mutate("approve")}
            >
              {t(ap.kind === "undo" ? "approval.approveUndo" : "approval.approve")}
            </Button>
            <Button variant="ghost" disabledReason={busy} onClick={() => decide.mutate("reject")}>{t("approval.reject")}</Button>
          </div>
        </>
      )}
      {decide.data?.status === "approved" && <Link to="/plans/$planId" params={{ planId: ap.plan_id }}>{t("approval.follow")}</Link>}
    </PageShell>
  );
}

/** Agent request card (04 §3.10): pending requests from AI assistants, shown on every page until decided. */
export function ApprovalInbox() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ["approvals"], queryFn: () => api.approvals(), refetchInterval: 30_000 });
  useServerEvent("approval.requested", () => void q.refetch());
  const pending: Approval[] = q.data ?? [];
  if (!pending.length) return null;
  return (
    <aside role="status" data-testid="approval-card" className="mb-4 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-3 text-sm">
      {pending.slice(0, 3).map((x) => (
        <p key={x.id}>
          {t(x.kind === "undo" ? "approval.cardUndo" : "approval.card", { name: askedBy(x, t), n: Object.values(x.counts).reduce((s, n) => s + n, 0) })}{" "}
          <Link to="/approvals/$approvalId" params={{ approvalId: x.id }}>{t("approval.open")}</Link>
        </p>
      ))}
    </aside>
  );
}
