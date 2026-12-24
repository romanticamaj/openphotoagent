import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { StudioIcon } from "../../components/StudioIcon";
import { api, ApiError, type McpToken } from "../../lib/api";

const clients = ["codex", "claude-desktop", "claude-code", "cursor"] as const;
type Client = (typeof clients)[number];
const fmt = (source: string, path: string) => [source, path].filter(Boolean).join("/");

export function ConnectWizard({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const [client, setClient] = useState<Client>("codex");
  const [photos, setPhotos] = useState(true);
  const [videos, setVideos] = useState(false);
  const [media, setMedia] = useState(false);
  const [labels, setLabels] = useState(false);
  const [organize, setOrganize] = useState(false);
  const [limited, setLimited] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const focus = useRef<HTMLHeadingElement>(null);
  const sources = useQuery({ queryKey: ["sources"], queryFn: api.sources, enabled: limited, retry: false });
  const roots = useQuery({ queryKey: ["roots"], queryFn: api.roots, enabled: limited && organize, retry: false });
  const writable = (roots.data ?? []).filter((r) => r.mode === "rw");
  const folders: McpToken["folders"] = limited ? (sources.data ?? []).filter((s) => selected.includes(s.id))
    .map((s) => ({ source: s.root_alias, path: s.sub_path })) : [];
  const reason = !photos && !videos ? "access"
    : limited && (sources.isError || (organize && roots.isError)) ? "loadFail"
    : limited && !folders.length ? "none"
    : limited && organize && !writable.some((root) => root.alias === target) ? "outputHelp" : null;
  const outputs = limited && organize && target ? [{ source: target, path: "" }] : null;
  const create = useMutation({
    mutationFn: () => {
      const scopes = [
        ...(photos ? ["photos:read"] : []), ...(videos ? ["videos:read"] : []),
        ...(photos && media ? ["photos:media"] : []), ...(photos && labels ? ["labels:write"] : []),
        ...(photos && organize ? ["organize:propose"] : []),
      ];
      return outputs ? api.connectMcpClient(client, scopes, folders, outputs)
        : api.connectMcpClient(client, scopes, folders);
    },
  });
  const grant = create.data;
  const problem = create.error instanceof ApiError ? create.error.body as { code?: string } | null : null;
  const config = useQuery({
    queryKey: ["mcp-config", client, grant?.id], enabled: !!grant,
    queryFn: () => api.mcpClientProposal(client, grant!.id), retry: false, refetchOnWindowFocus: false,
  });
  const proposal = config.data;
  const write = useMutation({ mutationFn: () => api.installMcpClient(client, grant!.id) });
  const copy = useMutation({ mutationFn: async (text: string) => navigator.clipboard.writeText(text) });
  const clientName = (c: Client) => c === "codex" ? "Codex" : t(`mcp.client.${c}`);
  const name = clientName(client);
  const busy = { code: "BUSY", message: t("common.working") };
  useEffect(() => { focus.current?.focus(); }, [grant]);
  return (
    <section data-testid="mcp-wizard" aria-label={t("mcp.wizard")} className="connect-wizard">
      <h2 ref={focus} tabIndex={-1}>{grant ? name : t("mcp.wizard")}</h2>
      {!grant ? <>
        <div inert={create.isPending || undefined} className="connect-fields">
          <fieldset>
            <legend>{t("mcp.pickClient")}</legend>
            <div className="connect-clients">
              {clients.map((c) => (
                <label key={c}>
                  <input type="radio" name="client" checked={client === c} onChange={() => setClient(c)} />
                  {clientName(c)}
                </label>
              ))}
            </div>
            {client === "codex" && <small className="text-[var(--text-muted)]">{t("mcp.client.codex")}</small>}
          </fieldset>
          <fieldset className="connect-permissions">
            <legend>{t("mcp.permissions")}</legend>
            <label>
              <input type="checkbox" checked={photos} onChange={(e) => {
                setPhotos(e.target.checked);
                if (!e.target.checked) {
                  setMedia(false); setOrganize(false); setLabels(false); setTarget("");
                }
              }} />
              {t("mcp.scope.read")}
            </label>
            <label>
              <input type="checkbox" checked={videos} onChange={(e) => setVideos(e.target.checked)} />
              {t("connect.scopeVideo")}
            </label>
            {videos ? <p className="connect-explanation">{t("connect.videoHelp")}</p> : null}
            {photos ? <>
              <label>
                <input type="checkbox" checked={organize} onChange={(e) => {
                  setOrganize(e.target.checked);
                  if (!e.target.checked) setTarget("");
                }} />
                {t("mcp.scope.propose")}
              </label>
              <label>
                <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} />
                {t("connect.labels")}
              </label>
              {labels ? <p role="note" className="connect-warning">{t("connect.labelsHelp")}</p> : null}
              <label>
                <input type="checkbox" checked={media} onChange={(e) => setMedia(e.target.checked)} />
                {t("mcp.scope.media")}
              </label>
              {media ? <p role="note" data-testid="media-egress" className="connect-warning">{t("mcp.mediaEgress", { client: name })}</p> : null}
            </> : null}
          </fieldset>
          <fieldset>
            <legend>{t("connect.scopeTitle")}</legend>
            <div className="connect-clients">
              <label><input type="radio" name="scope" checked={!limited} onChange={() => setLimited(false)} />{t("connect.all")}</label>
              <label><input type="radio" name="scope" checked={limited} onChange={() => setLimited(true)} />{t("connect.some")}</label>
            </div>
            {limited ? <>
              <div className="connect-paths">
                {sources.isPending ? <p role="status">{t("common.loading")}</p> : null}
                {sources.data?.length === 0 ? <p>{t("connect.needsFolder")}</p> : null}
                {sources.data?.map((s) => (
                  <label key={s.id}>
                    <input type="checkbox" checked={selected.includes(s.id)} onChange={(e) => {
                      setSelected(e.target.checked ? [...selected, s.id] : selected.filter((id) => id !== s.id));
                    }} />
                    <bdi>{fmt(s.root_alias, s.sub_path)}</bdi>
                  </label>
                ))}
                {organize ? <fieldset>
                  <legend>{t("connect.output")}</legend>
                  {writable.map((r) => (
                    <label key={r.alias}>
                      <input type="radio" name="output" checked={r.alias === target} onChange={() => setTarget(r.alias)} />
                      <bdi>{r.alias}</bdi> · {t("connect.rw")}
                    </label>
                  ))}
                </fieldset> : null}
                {reason === "loadFail" ? <Button variant="ghost" onClick={() => {
                  void sources.refetch();
                  if (organize) void roots.refetch();
                }}>{t("connect.retryLoad")}</Button> : null}
              </div>
            </> : <p className="connect-explanation">{t("connect.allInfo")}</p>}
          </fieldset>
          {limited && folders.length > 0 && !reason && (
            <section aria-label={t("connect.check")} className="connect-summary grid gap-2 text-sm">
              <strong>{t("connect.check")}</strong>
              <p>{t("connect.input")} · {folders.map((f) => fmt(f.source, f.path)).join(" · ")}</p>
              <p className="text-[var(--text-muted)]">{[
                photos && t("mcp.scope.read"), videos && t("connect.scopeVideo"),
                media && t("mcp.scope.media"), labels && t("connect.labels"),
              ].filter(Boolean).join(" · ")}</p>
              {outputs && <>
                <p>{t("connect.outputOnly")} · <bdi>{target}</bdi></p>
                <p className="text-[var(--text-muted)]">{t("connect.noRead")}</p>
              </>}
            </section>
          )}
          <aside className="connect-safety">
            <StudioIcon name="lock" />
            <div><p>{t("connect.safety", { client: name })}</p><p>{t("connect.review")}</p></div>
          </aside>
        </div>
        {create.isError ? <p role="alert">{t(problem?.code === "MCP_ROOT_AMBIGUOUS" ? "connect.ambiguous" : "connect.failed")}</p> : null}
        <div className="connect-actions">
          <Button disabledReason={create.isPending ? busy : reason ? { code: reason, message: t(`connect.${reason}`) } : null}
            onClick={() => create.mutate()}>{t("mcp.create")}</Button>
          <Button variant="ghost" disabledReason={create.isPending ? busy : null} onClick={onDone}>{t("connect.cancel")}</Button>
        </div>
      </> : <>
        <p role="status" data-testid="mcp-credential">
          <StudioIcon name="check" /> {t(grant.credential.store === "keyring" ? "mcp.storedKeyring" : "mcp.storedFile")}
        </p>
        {config.isPending ? <p role="status">{t("connect.loading")}</p> : null}
        {config.isError ? <>
          <p role="alert">{t("connect.failedProposal")}</p>
          <div className="connect-actions">
            <Button onClick={() => void config.refetch()}>{t("connect.retry")}</Button>
            <Button onClick={onDone} variant="ghost">{t("common.done")}</Button>
          </div>
        </> : null}
        {proposal && !write.data && !config.isError ? <>
          {proposal.manual ? <>
            <p>{t("connect.manual", { path: proposal.path })}</p>
            <pre tabIndex={0} data-testid="mcp-diff" translate="no">{proposal.snippet}</pre>
            <p>{t("connect.manualAfter")}</p>
            <small>{t("connect.noAuto")}</small>
            {copy.isError ? <p role="alert">{t("connect.copyFail")}</p> : null}
            <div className="connect-actions">
              <Button onClick={() => copy.mutate(proposal.snippet ?? "")}>{t(copy.isSuccess ? "connect.copied" : "connect.copy")}</Button>
              <Button variant="ghost" onClick={onDone}>{t("common.done")}</Button>
            </div>
          </> : <>
            <p>{t("mcp.willWrite", { path: proposal.path })}</p>
            {proposal.before ? <p>{t("connect.existing")}</p> : null}
            <pre tabIndex={0} data-testid="mcp-diff" translate="no">{"+ " + JSON.stringify(proposal.after)}</pre>
            {proposal.command_line ? <pre tabIndex={0} translate="no">{proposal.command_line}</pre> : null}
            {write.isError ? <p role="alert">{t("connect.failedWrite")}</p> : null}
            <div className="connect-actions">
              <Button disabledReason={write.isPending ? busy : null} onClick={() => write.mutate()}>{t("mcp.write")}</Button>
              <Button variant="ghost" disabledReason={write.isPending ? busy : null} onClick={onDone}>{t("mcp.skipWrite")}</Button>
            </div>
          </>}
        </> : null}
        {write.data ? <div role="status" data-testid="mcp-written">
          <p>{t("mcp.written", { path: write.data.path })}</p>
          {write.data.backup ? <p>{t("mcp.backup", { path: write.data.backup })}</p> : null}
          <p>{t("mcp.restartClient", { client: name })}</p>
          <Button onClick={onDone}>{t("common.done")}</Button>
        </div> : null}
        <aside className="connect-prompts">
          <h3>{t("connect.example")}</h3>
          {photos ? <p>{t("connect.examplePhoto")}</p> : null}
          {videos ? <p>{t("connect.exampleVideo")}</p> : null}
          {organize ? <p>{t("connect.examplePlan")}</p> : null}
        </aside>
      </>}
    </section>
  );
}
