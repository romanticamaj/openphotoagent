import { ApiError } from "../../lib/api";

/** What the API says was wrong, wherever in the body it is. */
export function codeOf(e: unknown): { code?: string; person_id?: string; moved?: number } {
  const raw = e instanceof ApiError ? (e.body as { detail?: object } | null) : null;
  return raw?.detail ?? raw ?? {};
}

/** Someone who is not there will not be there on the third try either. */
export const unlessGone = (tries: number, e: unknown) => tries < 3 && !(e instanceof ApiError && e.status === 404);
