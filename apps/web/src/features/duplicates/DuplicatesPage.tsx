// Duplicate groups (05 §2.2, 10 §4.2): exact copies and near duplicates, the copy we keep, and a one-click
// clean-up plan that moves the others to their folder's trash — reviewed and approved like any plan (TRASH-005).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { ApiError, api, mediaUrl, type DuplicateGroup } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { memoryGrid, type MemoryPhoto } from "../memories/OnThisDay";
import { Lightbox } from "../viewer/Lightbox";
import { platform } from "../../lib/platform";
import { useLibraryReadOnly } from "../../components/TrashButton";
import { COMPARE_MAX, type CompareLabel, CompareView } from "../search/CompareView";
import { cardMembers } from "./cardMembers";
import { copyId, extras, goesElsewhere, type Kept, keptId, listText } from "./extras";
import { PageHeader, PageLede, PageShell, PageTitle } from "../../components/PageShell";

const CARD_MAX = 4; // thumbnails on a card; the rest are counted

const fileOf = (rel: string) => rel.split("/").pop()!;
const folderOf = (root: string | undefined, rel: string) => [root, ...rel.split("/").slice(0, -1)].filter(Boolean).join("/");

type Kind = "all" | DuplicateGroup["reason"];

export function DuplicatesPage() {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const desktop = platform();
  const [looking, setLooking] = useState<{ photos: MemoryPhoto[]; at: number } | null>(null);
  const num = (n: number) => n.toLocaleString(i18n.language);
  const q = useQuery({ queryKey: ["duplicates"], queryFn: api.duplicates });
  const { readOnly } = useLibraryReadOnly();
  const qc = useQueryClient();
  const every = useMemo(() => q.data?.groups ?? [], [q.data]);
  const [kind, setKind] = useState<Kind>("all");
  const kinds = { all: every.length, hash: every.filter((g) => g.reason === "hash").length, near: every.filter((g) => g.reason === "near").length };
  const groups = kind === "all" || !kinds[kind] ? every : every.filter((g) => g.reason === kind);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [kept, setKept] = useState<Kept>({}); // the groups where the person keeps another copy (SRCH-DUP-018)
  const chosen = groups.filter((g) => picked.has(g.group_id));
  const all = groups.length > 0 && chosen.length === groups.length;
  const going = new Set(extras(chosen, kept).map((f) => f.path));
  const count = going.size;
  const extra = extras(groups, kept);
  const make = useMutation({
    mutationFn: () => api.cleanupPlan(chosen.map((g) => g.group_id), Object.fromEntries(chosen.flatMap((g) => (kept[g.group_id] ? [[g.group_id, kept[g.group_id]]] : [])))),
    onSuccess: (r) => void nav({ to: "/plans/$planId", params: { planId: r.plan_id } }),
    onError: () => {
      setKept({}); // the copies may be others now
      setPicked(new Set());
      void qc.invalidateQueries({ queryKey: ["duplicates"] });
    },
  });
  // one read-only folder among writable ones: said as it is, not as a change of the photos (SRCH-DUP-018)
  const why = make.error instanceof ApiError ? (make.error.body as { code?: string; roots?: string[] } | null) : null;
  const locked = why?.code === "FS_NOT_WRITABLE" ? why.roots : undefined;
  // a read-only library is cleaned up by hand: the list says which file stays and which are extra (SRCH-DUP-020)
  const listed = chosen.length ? chosen : groups;
  const copy = useMutation({
    mutationFn: async () => {
      await navigator.clipboard.writeText(listText(listed, kept, t("duplicates.listKeep"), t("duplicates.listExtra")));
      return listed.length;
    },
  });
  const [comparing, setComparing] = useState<{ ids: string[]; labels: CompareLabel[] } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const sideBySide = (g: DuplicateGroup) => {
    const shown = cardMembers(g.members, g.representative.asset_id, COMPARE_MAX).shown;
    return {
      ids: shown.map((m) => m.asset_id),
      labels: shown.map((m) => ({
        kept: copyId(g, m) === keptId(g, kept) ? t("duplicates.listKeep") : undefined,
        name: m.rel_path ? fileOf(m.rel_path) : "",
        detail: [m.width && m.height ? `${num(m.width)} × ${num(m.height)}` : "", m.size_bytes ? formatBytes(m.size_bytes, i18n.language) : ""].filter(Boolean).join(" · "),
      })),
    };
  };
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
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p data-testid="dup-total" className="tnum">{t("duplicates.total", { n: num(extra.length), size: formatBytes(extra.reduce((n, f) => n + f.bytes, 0), i18n.language) })}</p>
            {kinds.hash && kinds.near ? (
              <div role="group" aria-label={t("duplicates.show")} className="flex flex-wrap gap-2">
                {([["all", "duplicates.all"], ["hash", "duplicates.exactN"], ["near", "duplicates.nearN"]] as const).map(([k, label]) => (
                  // what is ticked is what is seen: another view starts with nothing ticked (SRCH-DUP-019)
                  <button key={k} type="button" className="chip" aria-pressed={kind === k} onClick={() => { setKind(k); setPicked(new Set()); }}>{t(label, { n: num(kinds[k]) })}</button>
                ))}
              </div>
            ) : null}
          </div>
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
                    ? { code: "NOTHING_SELECTED", message: t("duplicates.pickFirst") }
                    : count === 0
                      ? { code: "NOTHING_TO_MOVE", message: t("duplicates.nothingExtra") }
                    : make.isPending
                      ? { code: "BUSY", message: t("common.working") }
                      : null
              }
              onClick={() => make.mutate()}
            >
              {t("duplicates.makePlan", { count })}
            </Button>
            <Button variant="ghost" onClick={() => copy.mutate()}>{t("duplicates.copyList")}</Button>
            {copy.isSuccess ? <span role="status" className="text-sm text-[var(--text-muted)]">{t("duplicates.copied", { n: num(copy.data) })}</span> : null}
          </div>
          {copy.isError ? <p role="alert">{t("duplicates.copyFailed")}</p> : null}
          {make.isError ? <p role="alert">{locked?.length ? t("duplicates.locked", { folders: locked.join(t("organize.outJoin")) }) : t("duplicates.refused")}</p> : null}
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
                    <span className="tnum text-[var(--text-muted)]">{t("duplicates.reclaimable", { size: formatBytes(extras([g], kept).reduce((n, f) => n + f.bytes, 0), i18n.language) })}</span>
                  )}
                </label>
                <div className="flex flex-wrap gap-2">
                  {(() => {
                    const c = cardMembers(g.members, g.representative.asset_id, CARD_MAX);
                    const stays = keptId(g, kept);
                    return (
                      <>
                        {c.shown.map((m, i) => (
                          <figure key={`${m.asset_id}-${i}`} data-kept={copyId(g, m) === stays} className="dup-copy w-28 min-w-0 space-y-1">
                            <button type="button" className="block w-full" aria-label={t("duplicates.enlarge", { file: m.rel_path ? fileOf(m.rel_path) : "" })} onClick={() => setLooking({ photos: c.shown.map((x) => ({ id: x.asset_id, ch: x.ch ?? undefined })), at: i })}>
                              <img src={mediaUrl(m.asset_id, "t256", m.ch)} alt="" className="aspect-square w-full rounded-[var(--radius-photo)] object-cover" />
                            </button>
                            {/* which file it is, in full: the kept one had no name and the others were cut (SRCH-DUP-012) */}
                            <figcaption className="space-y-0.5 break-all text-xs">
                              {copyId(g, m) === stays ? (
                                <span className="block font-medium">{t(kept[g.group_id] ? "duplicates.kept" : "duplicates.representative")}
                                  {picked.has(g.group_id) && goesElsewhere(g, m, going) ? <span className="block text-[var(--warn,var(--accent))]">{t("duplicates.goesElsewhere")}</span> : null}
                                </span>
                              ) : readOnly ? null : (
                                <button type="button" className="touch-row underline" aria-label={t("duplicates.keepFile", { file: m.rel_path ? fileOf(m.rel_path) : "" })} onClick={() => setKept({ ...kept, [g.group_id]: copyId(g, m) })}>
                                  {t("duplicates.keepThis")}
                                </button>
                              )}
                              {m.held && copyId(g, m) !== stays ? <span className="block text-[var(--text-muted)]">{t("duplicates.held")}</span> : null}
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
                {g.reason === "near" ? (
                  <button type="button" className="touch-row text-sm underline" onClick={(e) => { opener.current = e.currentTarget; setComparing(sideBySide(g)); }}>
                    {t("duplicates.compare")}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
      {comparing && <CompareView ids={comparing.ids} labels={comparing.labels} onClose={() => { setComparing(null); window.setTimeout(() => opener.current?.focus(), 0); }} />}
      {looking && <Lightbox start={looking.at} grid={memoryGrid(looking.photos)} onClose={() => setLooking(null)} />}
    </PageShell>
  );
}
