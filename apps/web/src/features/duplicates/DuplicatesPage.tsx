// Duplicate groups (05 §2.2, 10 §4.2): exact copies and near duplicates, the copy we keep, and a one-click
// clean-up plan that moves the others to their folder's trash — reviewed and approved like any plan (TRASH-005).
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { api, mediaUrl, type DuplicateGroup } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { memoryGrid, type MemoryPhoto } from "../memories/OnThisDay";
import { Lightbox } from "../viewer/Lightbox";
import { platform } from "../../lib/platform";
import { useLibraryReadOnly } from "../../components/TrashButton";
import { cardMembers } from "./cardMembers";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";

const CARD_MAX = 4; // thumbnails on a card; the rest are counted

const fileOf = (rel: string) => rel.split("/").pop()!;
const folderOf = (root: string | undefined, rel: string) => [root, ...rel.split("/").slice(0, -1)].filter(Boolean).join("/");

function dropCount(g: DuplicateGroup): number {
  return g.members.length - 1;
}

export function DuplicatesPage() {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const desktop = platform();
  const [looking, setLooking] = useState<{ photos: MemoryPhoto[]; at: number } | null>(null);
  const num = (n: number) => n.toLocaleString(i18n.language);
  const q = useQuery({ queryKey: ["duplicates"], queryFn: api.duplicates });
  const { readOnly } = useLibraryReadOnly();
  const groups = useMemo(() => q.data?.groups ?? [], [q.data]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const all = groups.length > 0 && picked.size === groups.length;
  const count = groups.filter((g) => picked.has(g.group_id)).reduce((n, g) => n + dropCount(g), 0);
  const make = useMutation({
    mutationFn: () => api.cleanupPlan([...picked]),
    onSuccess: (r) => void nav({ to: "/plans/$planId", params: { planId: r.plan_id } }),
  });
  if (q.isLoading) return <p role="status">{t("common.working")}</p>;
  return (
    <PageShell width="wide" className="space-y-4">
      <PageHeader>
        <PageTitle>{t("duplicates.title")}</PageTitle>
        {/* on a read-only library nothing can go to the trash: the intro says so too (audit round 65) */}
        <PageLede data-testid="dup-intro">{t(readOnly ? "duplicates.explainReadOnly" : "duplicates.explain")}</PageLede>
      </PageHeader>
      {groups.length === 0 ? (
        <EmptyState icon="copies" title={t("duplicates.empty")} body={t("duplicates.emptyBody")} />
      ) : (
        <>
          {/* on a phone the button takes the next row; 「全選」 and the count never break in two (VIEW-112) */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex shrink-0 items-center gap-2 whitespace-nowrap">
              <input type="checkbox" checked={all} onChange={(e) => setPicked(e.target.checked ? new Set(groups.map((g) => g.group_id)) : new Set())} />
              {t("duplicates.selectAll")}
            </label>
            <span className="shrink-0 whitespace-nowrap text-sm text-[var(--text-muted)]">{t("duplicates.groups", { count: groups.length })}</span>
            <Button
              disabledReason={
                // said before anything is sent: copies in read-only folders cannot go to the trash (SRCH-DUP-010)
                readOnly
                  ? { code: "FS_NOT_WRITABLE", message: t("trash.allReadOnly") }
                  : picked.size === 0
                    ? { code: "NOTHING_SELECTED", message: t("duplicates.selectAll") }
                    : make.isPending
                      ? { code: "BUSY", message: t("common.working") }
                      : null
              }
              onClick={() => make.mutate()}
            >
              {t("duplicates.makePlan", { count })}
            </Button>
          </div>
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {groups.map((g) => (
              <li key={g.group_id} data-testid="dup-group" className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-3">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={picked.has(g.group_id)}
                    onChange={(e) => {
                      const n = new Set(picked);
                      if (e.target.checked) n.add(g.group_id);
                      else n.delete(g.group_id);
                      setPicked(n);
                    }}
                  />
                  <span>{t(g.reason === "hash" ? "duplicates.exact" : "duplicates.near")}</span>
                  {readOnly ? null : (
                    <span className="tnum text-[var(--text-muted)]">{t("duplicates.reclaimable", { size: formatBytes(g.reclaimable_bytes, i18n.language) })}</span>
                  )}
                </label>
                <div className="flex flex-wrap gap-2">
                  {(() => {
                    const c = cardMembers(g.members, g.representative.asset_id, CARD_MAX);
                    return (
                      <>
                        {c.shown.map((m, i) => (
                          <figure key={`${m.asset_id}-${i}`} className="w-28 min-w-0 space-y-1">
                            <button type="button" className="block w-full" aria-label={t("duplicates.enlarge", { file: m.rel_path ? fileOf(m.rel_path) : "" })} onClick={() => setLooking({ photos: c.shown.map((x) => ({ id: x.asset_id, ch: x.ch ?? undefined })), at: i })}>
                              <img src={mediaUrl(m.asset_id, "t256", m.ch)} alt="" className="aspect-square w-full rounded-[var(--radius-photo)] object-cover" />
                            </button>
                            {/* which file it is, in full: the kept one had no name and the others were cut (SRCH-DUP-012) */}
                            <figcaption className="space-y-0.5 break-all text-xs">
                              {i === 0 && <span className="block font-medium">{t("duplicates.representative")}</span>}
                              {m.rel_path && <span className="block">{fileOf(m.rel_path)}</span>}
                              {m.rel_path && <span className="block text-[var(--text-muted)]">{folderOf(m.root_alias, m.rel_path)}</span>}
                              {/* the original and a smaller copy looked the same (SRCH-DUP-013) */}
                              {m.width && m.height ? <span className="tnum block text-[var(--text-muted)]">{num(m.width)} × {num(m.height)}</span> : null}
                              {m.size_bytes ? <span className="tnum block text-[var(--text-muted)]">{formatBytes(m.size_bytes, i18n.language)}</span> : null}
                              {m.rel_path && m.root_alias && desktop.kind === "desktop" && desktop.revealInFileManager && (
                                <button type="button" className="touch-row underline" aria-label={t("duplicates.reveal", { file: fileOf(m.rel_path) })} onClick={() => void desktop.revealInFileManager!(m.root_alias!, m.rel_path!)}>
                                  {t("duplicates.open")}
                                </button>
                              )}
                            </figcaption>
                          </figure>
                        ))}
                        {c.more ? (
                          <div className="grid aspect-square w-28 place-items-center rounded-[var(--radius-photo)] bg-[var(--surface-2)] text-sm text-[var(--text-muted)] tnum">
                            +{c.more.toLocaleString(i18n.language)}
                          </div>
                        ) : null}
                      </>
                    );
                  })()}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {looking && <Lightbox start={looking.at} grid={memoryGrid(looking.photos)} onClose={() => setLooking(null)} />}
    </PageShell>
  );
}
