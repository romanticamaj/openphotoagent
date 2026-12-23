// One way to write a date (UX round 156-7, I18N-012): four screens wrote the same day four ways, each from its own
// toLocale…String call. A page names what it is showing; how that reads in each language is decided here.
//
//   month     a month's heading in the library            2024 年 12 月 · December 2024
//   day       a day                                        2024年12月19日 · Dec 19, 2024
//   weekday   a day inside its month's section             12月19日週四 · Thu, December 19 (no year)
//   dateTime  a moment: the day and the time to the minute 2024年12月19日 上午04:30
//   time      a moment of today                            上午04:30
//
// `isoDay` is the machine's form (2024-12-19): for technical detail lists, file names and values a program reads.

export type DateStyle = "month" | "day" | "weekday" | "dateTime" | "time";

const DAY: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" };
const TIME: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
const WEEKDAY: Intl.DateTimeFormatOptions = { month: "long", day: "numeric", weekday: "short" };

const fmt = (locale: string, o: Intl.DateTimeFormatOptions, zone?: "UTC") => new Intl.DateTimeFormat(locale, zone ? { ...o, timeZone: zone } : o);

/** A month's heading. Chinese is written with spaces around the numbers, as the library's headings always were. */
export function formatMonth(year: number, month: number, locale: string): string {
  if (locale.startsWith("zh")) return `${year} 年 ${month} 月`;
  return fmt(locale, { month: "long", year: "numeric" }, "UTC").format(new Date(Date.UTC(year, month - 1, 1)));
}

/**
 * A date in one of the named styles. `zone` is "UTC" for a date that is a calendar day, not a moment (a file's day in
 * its source calendar must not move across midnight with the browser's time zone). Not a date: an empty string.
 */
export function formatDate(value: string | number | Date, style: DateStyle, locale: string, zone?: "UTC"): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  switch (style) {
    case "month":
      return formatMonth(zone ? d.getUTCFullYear() : d.getFullYear(), (zone ? d.getUTCMonth() : d.getMonth()) + 1, locale);
    case "day":
      return fmt(locale, DAY, zone).format(d);
    case "weekday":
      return fmt(locale, WEEKDAY, zone).format(d);
    case "time":
      return fmt(locale, TIME, zone).format(d);
    case "dateTime":
      return `${fmt(locale, DAY, zone).format(d)} ${fmt(locale, TIME, zone).format(d)}`;
  }
}

/** 2024-12-19, from an ISO timestamp: the machine's form. */
export const isoDay = (iso: string): string => iso.slice(0, 10);

/** Two months (YYYY-MM, either order) as one heading: 「2024 年 10–12 月」, or both ends when the year turns. */
export function formatMonthRange(a: string, b: string, locale: string): string | null {
  const ma = /^(\d{4})-(\d{2})$/.exec(a);
  const mb = /^(\d{4})-(\d{2})$/.exec(b);
  if (!ma || !mb) return null;
  const [from, to] = a <= b ? [ma, mb] : [mb, ma];
  const [y1, m1, y2, m2] = [Number(from[1]), Number(from[2]), Number(to[1]), Number(to[2])];
  if (y1 === y2 && m1 === m2) return formatMonth(y1, m1, locale);
  if (y1 !== y2) return `${formatMonth(y1, m1, locale)} – ${formatMonth(y2, m2, locale)}`;
  if (locale.startsWith("zh")) return `${y1} 年 ${m1}–${m2} 月`;
  const name = (m: number) => new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(y1, m - 1, 1)));
  return `${name(m1)} – ${name(m2)} ${y1}`;
}
