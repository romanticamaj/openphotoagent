// Several reference photos of one person, one answer (07 §2.5): the best score per photo, and 「確定」 for any
// reference is 「確定」. The tier is the API's, never worked out again from the score: it keeps small faces out of
// 「確定」 whatever they score (ADR-0036).
export type Found = { asset_id: string; score: number; ch?: string | null; face_id?: string };
export type FindResult = { sure: Found[]; maybe: Found[] };

export function mergeFinds(results: FindResult[]): FindResult {
  const best = new Map<string, Found>();
  const certain = new Set<string>();
  for (const r of results) {
    for (const f of r.sure) certain.add(f.asset_id);
    for (const f of [...r.sure, ...r.maybe]) {
      const had = best.get(f.asset_id);
      if (!had || f.score > had.score) best.set(f.asset_id, f);
    }
  }
  const all = [...best.values()].sort((a, b) => b.score - a.score); // equal scores keep the API's order
  return { sure: all.filter((f) => certain.has(f.asset_id)), maybe: all.filter((f) => !certain.has(f.asset_id)) };
}
