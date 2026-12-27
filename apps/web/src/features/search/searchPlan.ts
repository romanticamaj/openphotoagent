// What a planned query becomes (05 §2.3): the planner's filters turn into removable chips, and the chips are the
// filters of the search that follows. A person the query named stays a person filter (SRCH-UI-012): dropping it
// showed the whole library for 「測試A」.
import type { Planner, SearchBody, SearchHit, TimelineAsset } from "../../lib/api";

export type Chip =
  | { kind: "tag"; value: string }
  | { kind: "year"; value: string }
  | { kind: "range"; value: string; from: string; to: string }
  /** that day in every year, 「11月10日」 with no year (SRCH-PLAN-026) */
  | { kind: "day"; value: string; monthDay: string }
  | { kind: "person"; value: string; id: string }
  /** where it was taken, by name (ADR-0095) */
  | { kind: "place"; value: string }
  /** 「只看開心」: the same query, only the photos that show the expression (SRCH-CNC-012) */
  | { kind: "soft"; value: string; word: string };

/** What /search reads from the address. */
export type SearchParams = { q: string; tag?: string; year?: string; name?: string; title?: string; /** more tags, comma-joined */ tags?: string; /** a place in the words is a word (ADR-0095) */ words?: string };

// a tag is a preset key (people.child) or a free word (地板): letters, digits and . _ - : and spaces inside
const TAG = /^[\p{L}\p{N}_.:-](?:[\p{L}\p{N}_.: -]{0,62}[\p{L}\p{N}_.:-])?$/u;
const MAX_TAGS = 12;

/** The address is untrusted input (SRCH-UI-084): what is not a filter this page knows, in a shape it knows, is dropped. */
export function searchParams(s: Record<string, unknown>): SearchParams {
  const tag = typeof s.tag === "string" && TAG.test(s.tag) ? s.tag : undefined;
  const year = (typeof s.year === "string" || typeof s.year === "number") && /^\d{4}$/.test(String(s.year)) ? String(s.year) : undefined;
  const more = typeof s.tags === "string" ? [...new Set(s.tags.split(","))].filter((x) => TAG.test(x) && x !== tag).slice(0, MAX_TAGS) : [];
  return {
    q: typeof s.q === "string" ? s.q : "",
    ...(tag ? { tag } : {}),
    ...(typeof s.title === "string" ? { title: s.title.slice(0, 80) } : {}),
    ...(typeof s.name === "string" ? { name: s.name } : {}),
    ...(year ? { year } : {}),
    ...(more.length ? { tags: more.join(",") } : {}),
    ...(String(s.words) === "1" ? { words: "1" } : {}),
  };
}

/** The address after a facet was chosen (SRCH-UI-085): a year replaces the year, a tag joins the tags. */
export function withFacet(at: SearchParams, kind: "tag" | "year", value: string, name?: string): SearchParams {
  if (kind === "year") return { ...at, year: value };
  if (!at.tag) return { ...at, tag: value, ...(name ? { name } : {}) };
  const more = at.tags ? at.tags.split(",") : [];
  if (at.tag === value || more.includes(value)) return at;
  return { ...at, tags: [...more, value].join(",") };
}

/** …and after a filter that came from the address was removed (SRCH-UI-040, SRCH-UI-087). */
export function withoutFacet(at: SearchParams, kind: "tag" | "year", value: string): SearchParams {
  const { tag, name, tags, year, ...rest } = at;
  const more = (tags ? tags.split(",") : []).filter((x) => !(kind === "tag" && x === value));
  const keepTag = tag && !(kind === "tag" && tag === value);
  // the first of the others takes the place of a removed `tag`; its display name went with it
  const first = keepTag ? tag : more.shift();
  return {
    ...rest,
    ...(first ? { tag: first, ...(keepTag && name ? { name } : {}) } : {}),
    ...(more.length ? { tags: more.join(",") } : {}),
    ...(year && !(kind === "year" && year === value) ? { year } : {}),
  };
}

const PERSON = /^「(.+)」→ 人物/;

/** The words of the query a date came from: 「去年」, 「11月10日」 (SRCH-UI-021). */
export function dateWords(explain: string[]): string[] {
  return explain
    .filter((e) => /→/.test(e) && !/→ (人物|標籤|國家|相機|地點)/.test(e) && /\d{4}|每年/.test(e.split("→")[1] ?? ""))
    .map((e) => /^「(.+?)」/.exec(e)?.[1])
    .filter((x): x is string => Boolean(x));
}

export function chipsFrom(p: Planner): Chip[] {
  const out: Chip[] = [];
  const at = p.filters.taken_at;
  if (at) {
    const label = p.explain.find((e) => /→/.test(e) && /\d{4}/.test(e)) ?? `${at.from} – ${at.to}`;
    out.push({ kind: "range", value: label, from: at.from, to: at.to });
  }
  const md = p.filters.month_day as string | undefined;
  if (md) {
    const label = p.explain.find((e) => e.includes(md))?.split("→ ")[1] ?? md;
    out.push({ kind: "day", value: label, monthDay: md });
  }
  const ids = (p.filters.persons_all as string[] | undefined) ?? [];
  const names = p.explain.map((e) => PERSON.exec(e)?.[1]).filter((x): x is string => Boolean(x));
  ids.forEach((id, i) => out.push({ kind: "person", value: names[i] ?? id, id }));
  const place = (p.filters.place as { name?: string } | undefined)?.name;
  if (place) out.push({ kind: "place", value: place });
  return out;
}

/** The query without the place, and without the words that only tied it to the rest: 「在台南拍的貓」 is 「貓」. */
export function withoutPlace(q: string, name: string): string {
  const at = q.toLowerCase().replaceAll("臺", "台").indexOf(name);
  if (at < 0) return q;
  const before = q.slice(0, at).replace(/(?:[在去到於從]|\b(?:in|from|at|near)\s+)$/i, "");
  const after = q.slice(at + name.length).replace(/^(?:拍(?:攝|到)?)?的?/, "");
  const rest = `${before} ${after}`.replace(/\s+/g, " ").trim();
  return /^(?:的?(?:照片|相片|圖片)|photos?|pictures?)$/i.test(rest) ? "" : rest; // 「照片」 alone asks for nothing
}

/** A place's name to read: they come in lower case, as they are looked up. */
export function placeName(name: string): string {
  return /^[\x20-\x7e]+$/.test(name) ? name.replace(/(^|[\s-])[a-z]/g, (c) => c.toUpperCase()) : name;
}

/** The query a doubtful place becomes once the person says it is one: 「淡水夕陽」 → 「在淡水拍的 夕陽」. Of two places
 * the other one goes, it would be a word no photo has; the rest stays (SRCH-UI-105, SRCH-UI-107). */
export function takenIn(q: string, name: string, offers: string[] = []): string {
  const rest = [name, ...offers].reduce((s, x) => withoutPlace(s, x), q)
    .replace(/(^|\s)(?:(?:and|or|to|in|from|trip|the)(?=\s|$)|[和與跟到或從,，](?=\s|$|的))/gi, "$1")
    .replace(/^\s*的?\s*|\s+/g, " ").trim();
  if (/^[\x20-\x7e]+$/.test(name)) return `${rest || "photos"} from ${placeName(name)}`;
  return rest ? `在${name}拍的 ${rest}` : `在${name}拍的照片`;
}

/** The words that ask the search page for what 「問 AI」 searched: its planner reads them back into the same conditions
 * (ASK-UI-085). "" when nothing was asked. */
export function askedAs(query: string, filters: Record<string, unknown>, names: Record<string, string> = {}): string {
  const at = filters.taken_at as { from?: string; to?: string } | undefined;
  const name = (ids: unknown) => ((ids as string[] | undefined) ?? []).map((x) => names[x]).filter((x): x is string => Boolean(x));
  const day = /^(\d\d)-(\d\d)$/.exec(String(filters.month_day ?? ""));
  const tags = [...name(filters.tags_any), ...name(filters.tags_all)];
  const words = [...name(filters.persons_all), ...(query ? [query] : tags)].join(" ");
  const place = (filters.place as { city?: string } | undefined)?.city;
  return [
    at?.from && at.to ? spanWords(at.from, at.to) : "",
    day ? `${Number(day[1])}月${Number(day[2])}日` : "",
    place ? takenIn(words, place) : words,
  ].filter(Boolean).join(" ");
}

/** [from, to) in words: a year, a month, a day, or its first and last day. */
function spanWords(from: string, to: string): string {
  const last = new Date(Date.parse(`${to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const [y, m, d] = from.split("-").map(Number) as [number, number, number];
  if (from === `${y}-01-01` && last === `${y}-12-31`) return `${y} 年`;
  if (d === 1 && to === new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)) return `${y} 年 ${m} 月`;
  return from === last ? `${y} 年 ${m} 月 ${d} 日` : `${from} 到 ${last}`;
}

/** The query without a person's name: removing the 「人物」 chip takes the name out of the box too (SRCH-UI-013). */
export function withoutPerson(q: string, name: string): string {
  const i = q.toLowerCase().indexOf(name.toLowerCase());
  const s = i < 0 ? q : q.slice(0, i) + " " + q.slice(i + name.length);
  return s.replace(/\s+/g, " ").trim();
}

export function bodyFor(q: string, chips: Chip[], planned: { text: string; place?: boolean } | null, asWords = false): SearchBody {
  if (!planned && q) return { q, plan: true, ...(asWords ? { place_as_words: true } : {}), filters: {} };
  // the words were a place, perhaps with a date, and the last of them is gone: asked as words, never as an empty query that lists
  // the whole library under the old title (SRCH-UI-104)
  if (planned?.place && !planned.text && q && !chips.length) return { q, filters: {} };
  const place = chips.find((c) => c.kind === "place")?.value;
  const tags = chips.filter((c) => c.kind === "tag").map((c) => c.value);
  const year = chips.find((c) => c.kind === "year")?.value;
  const range = chips.find((c): c is Extract<Chip, { kind: "range" }> => c.kind === "range");
  const people = chips.filter((c): c is Extract<Chip, { kind: "person" }> => c.kind === "person").map((c) => c.id);
  const day = chips.find((c): c is Extract<Chip, { kind: "day" }> => c.kind === "day");
  return {
    q: (planned ? planned.text : q) || null,
    ...(chips.some((c) => c.kind === "soft") ? { soft_only: true } : {}),
    filters: {
      ...(tags.length ? { tags_all: tags } : {}),
      ...(range ? { taken_from: range.from, taken_to: range.to } : year ? { taken_from: `${year}-01-01`, taken_to: `${year}-12-31` } : {}),
      ...(people.length ? { persons_all: people } : {}),
      ...(day ? { month_day: day.monthDay } : {}),
      ...(place ? { place } : {}),
    },
  };
}

type T = (k: string, o?: Record<string, unknown>) => string;

/** 「17 張」, or 「最相關的 250 張」 when the image route stopped at its limit and the count is a floor (SRCH-UI-014). */
export function countText(t: T, n: number, capped: boolean, lang: string): string {
  return t(capped ? "search.countCapped" : "search.count", { n: n.toLocaleString(lang) });
}

/** Found by what the photo shows, not by a word or tag it carries: the only case 「以文搜圖」 explains (SRCH-UI-015). */
export function onlyByMeaning(matched: string[]): boolean {
  return matched.includes("image_vector") && !matched.some((m) => m === "fulltext" || m === "tag" || m === "bigram");
}

export type Soft = { word: string; key: string; shown: number; implied_by?: string };

/** An expression ranks the results without filtering them (ADR-0032 addendum, SRCH-CNC-010): the photos that show it
 * come first, a divider says where they end, and one button turns it into a filter. */
export function softView(
  t: T,
  soft: Soft[] | undefined,
  total: number,
  chips: Chip[],
  weak = 0, // folded look-alikes: not under the divider until shown (SRCH-UI-019)
): { at: number | null; divider: string | null; note: string | null; only: string | null; chip: Chip } | null {
  const s = soft?.[0];
  const below = Math.max(0, total - weak - (s?.shown ?? 0));
  if (!s || s.shown >= total || chips.some((c) => c.kind === "soft")) return null;
  const chip: Chip = { kind: "soft", value: s.key, word: s.word };
  if (!s.shown) return { at: null, divider: null, note: t("search.softNone", { word: s.word }), only: null, chip };
  return {
    at: s.shown,
    divider: s.implied_by // kept because the activity implies it (ADR-0032 addendum, SRCH-CNC-013)
      ? t("search.softImpliedDivider", { n: below.toLocaleString(), word: s.word, by: s.implied_by })
      : t("search.softDivider", { n: below.toLocaleString(), word: s.word }),
    note: null,
    only: t("search.softOnly", { word: s.word, n: s.shown.toLocaleString() }),
    chip,
  };
}

/** At the end of a cut list: the rest exist but are less alike (SRCH-UI-016). None while more pages are coming. */
export function cappedNote(t: T, n: number, capped: boolean, more: boolean): string | null {
  return capped && !more ? t("search.cappedNote", { n: n.toLocaleString() }) : null;
}

/** How the photos of a place were found, and how many nobody can tell (ADR-0095). Nothing that is 0. */
export function placeText(t: T, p: { name: string; by_position: number; by_words: number; unknown: number; words_too?: boolean }, lang: string): string {
  const n = (x: number) => x.toLocaleString(lang);
  const found = p.by_position && p.by_words ? t("search.placeBoth", { a: n(p.by_position), b: n(p.by_words) }) : p.by_position ? t("search.placePosition", { a: n(p.by_position) }) : p.by_words ? t("search.placeWords", { b: n(p.by_words) }) : t("search.placeZero", { name: p.name });
  // with other words in the query, those photos were not asked whether they show them
  return found + (p.unknown ? t(p.words_too ? "search.placeLeftOut" : "search.placeUnknown", { n: n(p.unknown) }) : "");
}

/** What a chip says, and what its remove button names (SRCH-UI-017): never an internal key. */
export function chipLabel(t: T, c: Chip, tagNames: Record<string, string>, place?: string): string {
  if (c.kind === "place") return t("search.placeChip", { name: place ?? c.value });
  if (c.kind === "person") return t("search.personChip", { name: c.value });
  if (c.kind === "soft") return t("search.softChip", { word: c.word });
  return (c.kind === "tag" && tagNames[c.value]) || c.value;
}

/** Weak look-alikes come last and stay folded until asked for (ADR-0040, SRCH-SEM-007). Only once the photos
 * before them are loaded (SRCH-SEM-008): the fold sat after page one, over strong photos still to come. `fetch`: they
 * are the next page, so the button loads it. */
export function weakTail(
  t: T,
  from: number | null | undefined,
  n: number,
  shown: boolean,
  loaded: number,
): { from: number; more: string; fetch: boolean } | null {
  if (shown || !n || !from || loaded < from) return null;
  return { from, more: t("search.weakMore", { n: n.toLocaleString() }), fetch: loaded === from };
}

/** Once asked, the weak look-alikes all show: keep loading pages until they are in (SRCH-SEM-009). */
export function weakNeedsMore(shown: boolean, loaded: number, total: number, hasNext: boolean, fetching: boolean): boolean {
  return shown && hasNext && !fetching && loaded < total;
}

/** The header counts the photos shown; folded look-alikes are said apart (SRCH-UI-018): 175 here, 164 in 問 AI. */
export function headerCount(t: T, total: number, weak: number, capped: boolean, lang: string, relaxed?: string[]): string {
  const counted = countText(t, Math.max(0, total - weak), capped, lang);
  // a word was set aside: these match only the rest, said so (SRCH-UI-025: 「小孩在玩水」 said 「561 張以上」)
  // nothing left at all: no 「符合其他條件的有 0 張」 above 「找不到」 (SRCH-UI-032)
  const shown = relaxed?.length ? (total ? t("search.partialCount", { count: counted }) : t("search.partialNone")) : counted;
  return weak ? `${shown} · ${t("search.weakCount", { n: weak.toLocaleString(lang) })}` : shown;
}

/** 「載入更多」 says how many are left, when the count is exact (SRCH-UI-032). */
export function loadMoreText(t: T, total: number, shown: number, capped: boolean, lang: string): string {
  const left = total - shown;
  return !capped && left > 0 ? t("search.loadMoreLeft", { n: left.toLocaleString(lang) }) : t("search.loadMore");
}

/** Words set aside because no photo shows them (ADR-0032); when none was left, the phrase's meaning answered. */
export function relaxedText(t: T, relaxed: string[] | undefined, meaningOnly: boolean, total?: number): string | null {
  if (!relaxed?.length) return null;
  // nothing below: no 「下面是…」 over an empty page (SRCH-UI-028)
  if (total === 0) return t("search.relaxedNone", { words: relaxed.join("、") });
  return t(meaningOnly ? "search.relaxedMeaning" : "search.relaxed", { words: relaxed.join("、") });
}

/** A search hit as the Lightbox's photo, with its saved angle: it opened turned photos at 0° (ROT-005). */
export function gridAssetOf(h: SearchHit): TimelineAsset {
  return { id: h.asset_id, ch: h.ch, w: null, h: null, thumbhash: null, taken_at: h.taken_at, flags: [], rot: h.rot };
}

/** The query without the words a date came from: removing the date chip takes 「去年」 out of the box too (SRCH-UI-021). */
export function withoutWords(q: string, words: string[]): string {
  let s = q;
  for (const w of words) {
    const i = s.indexOf(w);
    if (i >= 0) s = s.slice(0, i) + " " + s.slice(i + w.length);
  }
  return s.replace(/\s+/g, " ").trim();
}

/** A result's name for a screen reader: its caption, or 「照片」, and the day (SRCH-UI-022). */
export function tileLabel(
  t: (k: string, o?: Record<string, unknown>) => string,
  h: { caption?: string | null; taken_at?: string | null; duplicates?: number },
): string {
  const date = h.taken_at?.slice(0, 10) ?? t("viewer.unknownDate");
  const caption = h.caption?.trim().replace(/[。．.！!？?]+$/u, ""); // 「。，」 read badly (SRCH-UI-023)
  const name = caption ? `${caption}，${date}` : t("viewer.photoAlt", { date });
  return h.duplicates ? `${name}，${t("search.copies", { n: h.duplicates })}` : name; // copies folded in (SRCH-UI-024)
}

