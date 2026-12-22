// One visit to 「找一個人」 may change its address: saving the results as a person makes the page that person's, and
// 「復原」 gives the search back. The page stays as it is through both (the dropped photo, the answers, where you were);
// any other face or person is a new visit. The route's key is what decides.
type Search = { face?: string; photo?: string; person?: string };
const sign = (s: Search) => `${s.face ?? ""}|${s.person ?? ""}`;
let joined: { from: string; to: string } | null = null;

/** From now on `to` is the same visit as `from`. */
export function sameVisit(from: Search, to: Search): void {
  joined = { from: sign(from), to: sign(to) };
}

export function visitKey(s: Search): string {
  const key = sign(s);
  if (joined?.to === key) return joined.from;
  if (joined && joined.from !== key) joined = null; // gone somewhere else: that visit is over
  return key;
}
