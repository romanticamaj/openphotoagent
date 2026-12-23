import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { api } from "../../lib/api";
import { useState } from "react";
import { readOnlyDemo } from "../../lib/demo";

// Keep the visitor's choice across route changes, without changing their installed preferences.
let guideOpen = true;
function DemoGuide() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(guideOpen);
  return (
    <aside className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      <button type="button" aria-expanded={open} className="chip font-semibold" onClick={() => {
        guideOpen = !open;
        setOpen(guideOpen);
      }}>
        {t("studio.demo")} <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>
      {open && <>
        <p className="text-[var(--text-muted)]">{t("studio.demoHint")}</p>
        <div className="flex flex-wrap gap-3 text-[var(--accent-ink)] underline">
          <Link to="/search" search={{ q: "" }}>{t("studio.searchImages")}</Link>
          <Link to="/videos">{t("nav.videos")}</Link>
          <Link to="/explore" search={{ category: undefined, tag: undefined }}>{t("nav.explore")}</Link>
        </div>
      </>}
    </aside>
  );
}

export function useFaceSettings() {
  return useQuery({ queryKey: ["face-settings"], queryFn: api.faceSettings, staleTime: 30_000 });
}

/** Photos page card (FACE-GATE-004): one tap to skip, never shown again; Settings keeps the switch. */
export function FaceOptInCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const loc = useLocation();
  const s = useFaceSettings();
  const later = useMutation({ mutationFn: api.dismissFacePrompt, onSuccess: (d) => qc.setQueryData(["face-settings"], d) });
  if (readOnlyDemo()) return loc.pathname === "/" ? <DemoGuide /> : null;
  if (loc.pathname !== "/" || !s.data || s.data.enabled || s.data.prompt_dismissed) return null;
  return (
    // one line under the page's header (VIEW-085): it pushed the photos down; cut short, the words are in its title
    <aside data-testid="faces-optin-card" data-compact="true" className="mb-3 flex items-center justify-between rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-3 text-sm">
      <span title={t("faces.card")}>{t("faces.card")}</span>
      <span className="flex items-center gap-2">
        <Link to="/settings/faces" className="underline touch-row">{t("faces.learnMore")}</Link>
        <Button variant="ghost" onClick={() => later.mutate()}>{t("faces.later")}</Button>
      </span>
    </aside>
  );
}
