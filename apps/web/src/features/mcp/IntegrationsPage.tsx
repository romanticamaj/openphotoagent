// 「連接 AI 助手」 (04 §3.10; 05 §3.2, §3.5, §3.10): the connected apps with their recent calls and images sent,
// revoke in one click, and a wizard that creates a read-only token by default, shows the client config change
// before writing it, and stores the token in the OS keyring (MCP-PAT-001/002/004, MCP-AUD-004).
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { ProblemCard, type Fix, type Problem } from "../../components/ProblemCard";
import { api, type McpSettings, type McpToken } from "../../lib/api";
import { StudioIcon } from "../../components/StudioIcon";
import { ConnectWizard } from "./ConnectWizard";
import { ProposalInbox } from "./ProposalInbox";
import "./connections.css";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";

const settingsKey = ["mcp-settings"] as const;

export function IntegrationsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const caps = useQuery({ queryKey: ["capabilities"], queryFn: () => api.capabilities(), enabled: false });
  const local = caps.data?.single_user !== false;
  const tokens = useQuery({ queryKey: ["mcp-tokens"], queryFn: api.mcpTokens });
  const settings = useQuery({ queryKey: settingsKey, queryFn: api.mcpSettings });
  const [draft, setDraft] = useState<Partial<McpSettings> | null>(null);
  const saving = useIsMutating({ mutationKey: settingsKey }) > 0 || draft !== null;
  const values = settings.data && { ...settings.data, ...draft };
  const [wizard, setWizard] = useState(false);
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeMcpToken(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mcp-tokens"] }),
  });
  const save = useMutation({
    mutationKey: settingsKey,
    mutationFn: (patch: Partial<McpSettings>) => api.putMcpSettings(patch),
    onMutate: () => qc.cancelQueries({ queryKey: settingsKey }),
    onSuccess: async (data) => {
      // A focus refresh may have started during the PUT. Only a confirmed response goes in the cache.
      await qc.cancelQueries({ queryKey: settingsKey });
      qc.setQueryData(settingsKey, data);
    },
    onError: () => qc.invalidateQueries({ queryKey: settingsKey }),
  });
  const submit = async (patch: Partial<McpSettings>) => {
    // Also covers a second connection fix before React paints, and a remount while the PUT is pending.
    if (saving || qc.isMutating({ mutationKey: settingsKey })) return false;
    setDraft(patch);
    try {
      const confirmed = await save.mutateAsync(patch);
      return confirmed.enabled;
    } catch {
      return false; // the alert and the last confirmed values stay available for a retry
    } finally {
      setDraft(null);
    }
  };
  const live = (tokens.data ?? []).filter((x) => !x.revoked);
  return (
    <PageShell width="narrow" className="connections" aria-labelledby="mcp-title">
      <PageHeader>
      <div className="connections-head flex items-center justify-between">
        <PageTitle id="mcp-title">{t("mcp.title")}</PageTitle>
        {!wizard ? <Button disabledReason={local ? null : { code: "LOCAL_ONLY", message: t("connect.localOnly") }}
          onClick={() => setWizard(true)}><StudioIcon name="connect" /> {t("mcp.connect")}</Button> : null}
      </div>
      <PageLede>{t("mcp.intro")}</PageLede>
      </PageHeader>
      {wizard && local && <ConnectWizard onDone={() => { setWizard(false); void qc.invalidateQueries({ queryKey: ["mcp-tokens"] }); }} />}
      {local ? <ProposalInbox /> : null}
      {tokens.isError || settings.isError ? <div role="alert">
        {t("connect.load")} <Button variant="ghost" onClick={() => { void tokens.refetch(); void settings.refetch(); }}>{t("connect.retryLoad")}</Button>
      </div> : null}
      {save.isError ? <p role="alert">{t("connect.save")}</p> : null}
      {revoke.isError ? <p role="alert">{t("connect.revocation")}</p> : null}
      <h2>{t("connect.connected")}</h2>
      <ul className="space-y-3" aria-label={t("mcp.apps")}>
        {/* the status is inside the item: a list holds only list items (MCP-UI-007) */}
        {tokens.isPending ? <li><span role="status">{t("common.loading")}</span></li> : null}
        {tokens.isSuccess && live.length === 0 ? <li className="connect-empty"><StudioIcon name="connect" /> {t("mcp.none")}</li> : null}
        {live.map((x) => (
          <AppRow
            key={x.id}
            token={x}
            onRevoke={() => revoke.mutate(x.id)}
            saving={saving}
            onEnable={() => submit({ enabled: true })}
            onRegenerate={() => setWizard(true)}
          />
        ))}
      </ul>
      {values && (
        <fieldset aria-busy={saving} aria-disabled={saving} aria-describedby={saving ? "mcp-saving" : undefined}
          className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] p-4">
          <legend className="text-sm">{t("mcp.workspace")}</legend>
          {saving && <p id="mcp-saving" className="text-sm" role="status">{t("connect.saving")}</p>}
          <div className="space-y-2" inert={saving || undefined}>
            <label className="flex items-center gap-2 text-sm font-medium">
              <input id="enable-mcp" type="checkbox" checked={values.enabled !== false}
                onChange={(e) => void submit({ enabled: e.target.checked })} />
              {t("mcp.enabled")}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={Boolean(values.allow_apply_requests)}
                onChange={(e) => void submit({ allow_apply_requests: e.target.checked })}
              />
              {t("mcp.allowApply")}
            </label>
            <label className="flex items-center gap-2 text-sm">
              {t("mcp.mediaPolicy")}
              <select
                value={String(values.media_policy)}
                onChange={(e) => void submit({ media_policy: e.target.value })}
                className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1"
              >
                {["none", "thumb_256", "thumb_512"].map((p) => (
                  <option key={p} value={p}>{t(`mcp.media.${p}`)}</option>
                ))}
                {values.media_policy === "thumb_1024" && <option value="thumb_1024">{t("mcp.media.thumb_1024")}</option>}
              </select>
            </label>
          </div>
        </fieldset>
      )}
      <p className="text-xs text-[var(--text-muted)]">{t("mcp.trifecta")}</p>
    </PageShell>
  );
}

type RowProps = { token: McpToken; saving: boolean; onRevoke: () => void; onEnable: () => Promise<boolean>; onRegenerate: () => void };

// 「測試連線」 runs the `mcp.connect` preflight (06 §4.2): a blocker shows its card, and each fix does what it says
function AppRow({ token, saving, onRevoke, onEnable, onRegenerate }: RowProps) {
  const { t } = useTranslation();
  const [result, setResult] = useState<Problem[] | null>(null);
  const test = useMutation({
    mutationFn: () => api.preflightFull("mcp.connect", { token_id: token.id }),
    onSuccess: (pf) => setResult(pf.blockers as Problem[]),
  });
  const onFix = async (f: Fix) => {
    if (f.type === "open_settings" && f.target === "enable-mcp") {
      if (await onEnable()) test.mutate();
    } else if (f.target === "regenerate_token") {
      setResult(null);
      onRegenerate();
    }
  };
  return (
    <li data-testid="mcp-app" className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] p-3">
      <div className="flex flex-wrap gap-3 items-center justify-between">
      <div>
        <p className="font-medium">
          {token.name} <span className="text-xs text-[var(--text-muted)]">{`#${token.number}`}</span>
        </p>
        <p className="text-xs text-[var(--text-muted)]" data-testid="mcp-app-usage">
          {t("mcp.usage", { calls: token.calls, images: token.images_returned })} · {token.scopes.join(", ")}
        </p>
        <p className="connect-grants">
          <StudioIcon name="folder" size={15} /> {t("connect.input")} · {token.folders?.length ? token.folders.map((f) => [f.source, f.path].filter(Boolean).join("/")).join(" · ") : t("connect.grantAll")}
        </p>
        {token.scopes.includes("organize:propose") && (
          <p className="connect-grants">
            <StudioIcon name="folder" size={15} /> {t("connect.outputOnly")} · {token.outputs?.length
              ? token.outputs.map((f) => [f.source, f.path].filter(Boolean).join("/")).join(" · ")
              : token.folders?.length ? t("connect.same") : t("connect.anyWritable")}
          </p>
        )}
      </div>
      <div className="flex gap-2">
        <Button variant="ghost" disabledReason={test.isPending || saving ? { code: "BUSY", message: t("common.working") } : null} onClick={() => test.mutate()}>
          {t("mcp.test")}
        </Button>
        <Button variant="ghost" onClick={onRevoke}>{t("mcp.revoke")}</Button>
      </div>
      </div>
      {test.isError ? <p role="alert">{t("connect.testFailed")}</p> : null}
      {!test.isError && result && result.length === 0 && (
        <p role="status" data-testid="mcp-test-ok" className="text-sm">✓ {t("mcp.testOk")}</p>
      )}
      {result?.length ? <div inert={saving || undefined}>
        {result.map((p) => <ProblemCard key={p.code} problem={p} tone="danger" onFix={(f) => void onFix(f)} />)}
      </div> : null}
    </li>
  );
}
