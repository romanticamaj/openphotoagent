// How search params are written into the address. The router writes each value as JSON, so a string of digits keeps
// its quotes to stay a string: a chosen year read `year=%222024%22` (UX round 156-7, SRCH-UI-091). The params named
// here are written as plain text while they have their expected shape, and read back as strings; everything else
// is the router's own. What is read is still untrusted: the route validates it (`searchParams`, SRCH-UI-084).
import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router";

/** a param written plainly, and the only shape it is written plainly in */
const PLAIN: Record<string, RegExp> = { year: /^\d{4}$/ };

export function stringifySearch(search: Record<string, unknown>): string {
  const rest: Record<string, unknown> = { ...search };
  const plain = new URLSearchParams();
  for (const [key, shape] of Object.entries(PLAIN)) {
    const v = rest[key];
    if (typeof v !== "string" || !shape.test(v)) continue;
    plain.set(key, v);
    delete rest[key];
  }
  const base = defaultStringifySearch(rest);
  const extra = plain.toString();
  return extra ? `${base ? `${base}&` : "?"}${extra}` : base;
}

export function parseSearch(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = defaultParseSearch(text);
  // `year=2024` parses as a number: it is the string it was written from
  for (const key of Object.keys(PLAIN)) if (typeof out[key] === "number") out[key] = String(out[key]);
  return out;
}
