// The models this app has checked and can download, above whatever the online catalogue lists (MDL-HUB-012): of 30
// results for 「qwen」 none could be downloaded, and what to do next was a page on another site. Matched here, on this
// computer: by name or by what they do, in either language, with nothing sent.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { CompatBadge } from "../../components/CompatBadge";
import { StudioIcon } from "../../components/StudioIcon";
import { api, type HubSearch, type ModelView } from "../../lib/api";
import { formatBytes } from "../../lib/format";

const KINDS: Partial<Record<HubSearch["task"], string[]>> = { vision: ["vlm"], classify: ["vlm", "embedding"], retrieve: ["embedding"] };

export function BuiltinPicks({ query, task }: { query: string; task: HubSearch["task"] }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const roots = useQuery({ queryKey: ["roots"], queryFn: api.roots });
  const wid = roots.data?.[0]?.worker_id;
  const models = useQuery({ queryKey: ["models", wid], queryFn: () => api.models(wid!), enabled: Boolean(wid) });
  const kind = (m: ModelView) => t(`models.kinds.${m.kind}`, { defaultValue: m.kind });
  const words = query.toLowerCase().split(/[\s/_-]+/).filter(Boolean);
  const rows = (models.data?.items ?? []).flatMap((m) => {
    if (m.kind.startsWith("face_")) return [];
    if (task !== "all" && !KINDS[task]?.includes(m.kind)) return [];
    const usable = m.variants.filter((v) => v.pin_state === "pinned" && v.trust_remote_code === false && ["ok", "degraded"].includes(v.compat.level)
      && !v.compat.prep?.some((p) => p.code === "LICENSE_CONSENT_REQUIRED"));
    const v = usable.find((x) => x.installation?.status === "installed") ?? usable.find((x) => x.id === m.best_variant) ?? usable[0];
    if (!v) return [];
    const says = `${m.id} ${m.display_name} ${kind(m)} ${t(`models.names.${m.id}`, { defaultValue: "" })}`.toLowerCase();
    return words.every((w) => says.includes(w)) ? [{ m, v }] : [];
  });
  if (!rows.length) return null;
  return (
    <section aria-labelledby={id} className="model-picks">
      <h2 id={id}>{t("modelHub.picksTitle")}</h2>
      <p className="model-muted">{t("modelHub.picksNote")}</p>
      <ul>
        {rows.map(({ m, v }) => (
          <li key={m.id}>
            <Link to="/models/$modelId" params={{ modelId: m.id }}><strong>{m.display_name}</strong><StudioIcon name="next" size={14} /></Link>
            <span className="model-muted">{kind(m)}</span>
            <span className="model-notes tnum">
              <CompatBadge compat={v.compat} />
              <span>{formatBytes(v.size_bytes, i18n.language)}</span>
              <span>{t(v.installation?.status === "installed" ? "models.installedBadge" : "modelHub.notInstalled")}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
