// A person's photos copied to a folder (FACE-UI-107): the folder is named after them, and the plan's page leads back.
import { folderProblem } from "./destinationRules";

export type FromPerson = { id: string; name: string | null };
const KEY = "opa.plan.person.";

/** Their name as a folder, or "" where nothing usable is left of it. */
export function folderFor(name: string | null): string {
  const plain = (name ?? "").replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  return folderProblem(plain) ? "" : plain;
}

export function rememberPerson(plan: string, person: FromPerson): void {
  try {
    window.sessionStorage.setItem(KEY + plan, JSON.stringify(person));
  } catch {
    /* no way back is offered, and nothing else is lost */
  }
}

export function planPerson(plan: string): FromPerson | null {
  try {
    const p = JSON.parse(window.sessionStorage.getItem(KEY + plan) ?? "null") as FromPerson | null;
    return p && typeof p.id === "string" ? { id: p.id, name: typeof p.name === "string" ? p.name : null } : null;
  } catch {
    return null;
  }
}
