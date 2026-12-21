import { useTranslation } from "react-i18next";
import type { PreviewItem } from "../../lib/api";
import { StudioIcon } from "../../components/StudioIcon";

export function Destination({
  roots, alias, choose, name, rename, problem, refresh,
}: {
  roots: string[]; alias: string; choose: (alias: string) => void;
  name: string; rename: (name: string) => void; problem: string | null; refresh: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="org-destination">
      <label>
        {t("organize.output")}
        <select value={alias} onChange={(e) => choose(e.target.value)}>
          <option value="">{t("organize.chooseTarget")}</option>
          {roots.map((root) => <option key={root} value={root}>{root}</option>)}
        </select>
      </label>
      <label>
        {t("organize.subfolder")}
        <input value={name} aria-invalid={Boolean(problem)} aria-describedby="org-sub-hint" onChange={(e) => rename(e.target.value)} />
      </label>
      <p id="org-sub-hint" className="text-xs text-[var(--text-muted)]">
        {problem ? <span role="alert" className="text-[var(--text)]">{t("organize." + problem)}</span> : t("organize.subHint")}
      </p>
      {!roots.length && (
        <p role="status">
          {t("organize.chooseOtherRoot")} <button className="underline" onClick={refresh}>{t("organize.checkAgain")}</button>
        </p>
      )}
    </div>
  );
}

export function FolderIcon() {
  return <span className="org-folder-icon"><StudioIcon name="folder" /></span>;
}

// Use the server's rendered paths, not a client-side copy of the planner's template.
export function SampleTree({ source, target, items }: { source: string; target: string; items: PreviewItem[] }) {
  const { t } = useTranslation();
  const groups = new Map<string, PreviewItem[]>();
  for (const item of items) {
    const dir = item.dst_rel.substring(0, item.dst_rel.lastIndexOf("/"));
    const key = dir ? target + "/" + dir : target;
    const rows = groups.get(key) ?? [];
    rows.push(item);
    groups.set(key, rows);
  }
  return (
    <section data-testid="sample-tree" className="org-tree">
      <h3>{t("organize.sampleTree")}</h3>
      <p className="text-xs text-[var(--text-muted)]">{t("organize.sampleNote")}</p>
      {[...groups].map(([dir, rows]) => (
        <details key={dir}>
          <summary><FolderIcon /><bdi>{dir}</bdi> <span className="tnum">{rows.length}</span></summary>
          <ul>{rows.map((item) => (
            <li key={item.asset_id}>
              <bdi>{item.rel.includes("/") ? source.split("/")[0] : source}/{item.rel}</bdi>
              <StudioIcon name="arrow" size={16} />
              <bdi>{item.dst_rel.slice(item.dst_rel.lastIndexOf("/") + 1)}</bdi>
            </li>
          ))}</ul>
        </details>
      ))}
    </section>
  );
}
