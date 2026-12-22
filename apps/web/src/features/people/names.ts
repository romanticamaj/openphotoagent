/** the longest name the app keeps (FACE-UI-083) */
export const NAME_MAX = 80;
const SHOWN = 14;

/** A name for the inside of a button: 60 characters of one pushed everything else off the screen. The whole name is in
 * the heading. */
export function shortName(name: string): string {
  const all = [...name];
  return all.length > SHOWN ? `${all.slice(0, SHOWN - 2).join("")}…` : name;
}

/** What is kept of a typed or pasted name, and whether some of it was left out. */
export function fitName(name: string): { name: string; cut: boolean } {
  const all = [...name];
  return all.length > NAME_MAX ? { name: all.slice(0, NAME_MAX).join(""), cut: true } : { name, cut: false };
}
