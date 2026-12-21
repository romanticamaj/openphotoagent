import { Link } from "@tanstack/react-router";
import { StudioIcon, type IconName } from "../../components/StudioIcon";
// Settings (04 §3.12, single-user): language, appearance, and the local engine's photo folders (read-only here —
// adding a folder is done in the app's own folder picker, never through the API: invariant 2).
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { switchLanguage } from "../../lib/i18n";
import { api } from "../../lib/api";

import { applyTheme } from "../../lib/theme";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";
import "./settings.css";

function stored(): string {
  try {
    return localStorage.getItem("opa.theme") ?? "dark";
  } catch {
    return "system";
  }
}

const tools = [
  ["/settings/assistant", "spark", "studio.assistant", "assistantHint"],
  ["/models", "model", "nav.models", "modelHint"],
  ["/settings/integrations", "connect", "mcp.open", "mcpHint"],
  ["/settings/faces", "people", "settings.faces", "faceHint"],
  ["/system/doctor", "heart", "nav.doctor", "doctorHint"],
] as const satisfies readonly (readonly [string, IconName, string, string])[];

export function SettingsPage() {
  const { t, i18n } = useTranslation();
  const [theme, setTheme] = useState(stored);
  const roots = useQuery({ queryKey: ["roots"], queryFn: api.roots });
  return (
    <PageShell width="narrow" className="studio-settings" aria-labelledby="settings-h">
      <PageHeader>
        <PageTitle id="settings-h">{t("settings.title")}</PageTitle>
        <PageLede>{t("studio.settingsIntro")}</PageLede>
      </PageHeader>
      <section className="studio-pref" aria-label={t("studio.preferences")}>
      <label className="flex flex-col gap-1">
        {t("settings.language")}
        <select value={i18n.language} onChange={(e) => void switchLanguage(e.target.value)} className="w-60 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1">
          <option value="zh-TW">繁體中文</option>
          <option value="en">English</option>
        </select>
      </label>
      <label className="flex flex-col gap-1">
        {t("settings.theme")}
        <select
          value={theme}
          onChange={(e) => {
            setTheme(e.target.value);
            applyTheme(e.target.value);
            try {
              localStorage.setItem("opa.theme", e.target.value);
            } catch {
              /* private mode: the choice lasts for this session */
            }
          }}
          className="w-60 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
        >
          <option value="system">{t("settings.themeSystem")}</option>
          <option value="light">{t("settings.themeLight")}</option>
          <option value="dark">{t("settings.themeDark")}</option>
        </select>
      </label>
      </section>
      <section aria-labelledby="tools-h">
        <h2 id="tools-h">{t("studio.tools")}</h2>
        <div className="settings-links">
          {tools.map(([to, icon, label, hint]) => (
            <Link key={to} to={to} aria-label={t(label)} aria-describedby={hint}>
              <StudioIcon name={icon} size={21} />
              <span><strong>{t(label)}</strong><small id={hint}>{t(`studio.${hint}`)}</small></span>
              <StudioIcon name="next" size={16} />
            </Link>
          ))}
        </div>
      </section>
      <section aria-labelledby="engine-h" className="space-y-2">
        <h2 id="engine-h" className="font-semibold">{t("settings.engine")}</h2>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm text-[var(--text-muted)]">{t("settings.folders")}</h3>
          <Link to="/import" className="touch-row inline-flex items-center gap-1 text-sm underline">{t("studio.manage")}<StudioIcon name="arrow" size={15} /></Link>
        </div>
        {roots.isError && <p role="alert">{t("studio.foldersError")} <button type="button" className="underline" onClick={() => void roots.refetch()}>{t("studio.retryLoad")}</button></p>}
        {roots.isSuccess && !roots.data.length && <p>{t("studio.none")}</p>}
        <ul className="text-sm">
          {(roots.data ?? []).map((r) => (
            <li key={r.alias}>
              <StudioIcon name="folder" /><bdi>{r.alias}</bdi>
              <small>{r.mode === "rw" ? t("settings.writable") : t("settings.readOnly")}</small>
            </li>
          ))}
        </ul>
      </section>
    </PageShell>
  );
}
