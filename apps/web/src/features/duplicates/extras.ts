// Which files of the duplicate groups are the extra ones, given the copy that stays in each (SRCH-DUP-015/017). The
// server decides again when it makes the plan; this is what the page says before.
import type { DuplicateGroup, DuplicateMember } from "../../lib/api";

export type Kept = Record<string, string>; // group → the copy that stays, where it is not the representative

/** An exact group's members are one photo in several places; a near group's are several photos. */
export const copyId = (g: DuplicateGroup, m: DuplicateMember): string => (g.reason === "hash" ? `${m.source_id}/${m.rel_path}` : m.asset_id);

export function keptId(g: DuplicateGroup, kept: Kept): string {
  if (kept[g.group_id]) return kept[g.group_id];
  return g.reason === "hash" ? copyId(g, g.members[0]) : g.representative.asset_id;
}

const pathOf = (f: { root_alias?: string; rel_path?: string | null }) => [f.root_alias, f.rel_path].filter(Boolean).join("/");
function filesOf(g: DuplicateGroup, m: DuplicateMember): string[] {
  return (g.reason === "near" && m.locations ? m.locations : m.rel_path ? [m] : []).map(pathOf);
}

/** Every extra file once: a photo can be in an exact and in a near group. */
export function extras(groups: DuplicateGroup[], kept: Kept): { path: string; bytes: number }[] {
  const out = new Map<string, number>();
  for (const g of groups) {
    const stays = keptId(g, kept);
    for (const m of g.members) if (copyId(g, m) !== stays) for (const p of filesOf(g, m)) out.set(p, m.size_bytes ?? 0);
  }
  return [...out].map(([path, bytes]) => ({ path, bytes }));
}

/** The list to work through elsewhere, a blank line between groups: a read-only library is cleaned up by hand. */
export function listText(groups: DuplicateGroup[], kept: Kept, keep: string, extra: string): string {
  return groups.map((g) => {
    const stays = keptId(g, kept);
    const lines = (which: boolean, word: string) => g.members.filter((m) => (copyId(g, m) === stays) === which).flatMap((m) => filesOf(g, m)).map((p) => `${word}\t${p}`);
    return [...lines(true, keep), ...lines(false, extra)].join("\n");
  }).join("\n\n");
}
