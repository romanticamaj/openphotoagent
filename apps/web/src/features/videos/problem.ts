import { ApiError } from "../../lib/api";

export function problemCode(error: unknown) {
  const body = error instanceof ApiError ? error.body as { code?: string; detail?: { code?: string } } | null : null;
  return body?.detail?.code ?? body?.code;
}
