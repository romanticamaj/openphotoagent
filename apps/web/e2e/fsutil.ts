import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export type Tree = { base: string; photos: string; sorted: string };
export const tree = (): Tree => JSON.parse(readFileSync(join(import.meta.dirname, ".run", "tree.json"), "utf8"));

/** path -> "dir" | sha256:mtimeMs, recursively (backend filesystem snapshot used by E2E assertions). */
export function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = statSync(p);
      const rel = relative(root, p).split("\\").join("/");
      if (st.isDirectory()) {
        out[rel] = "dir";
        walk(p);
      } else {
        out[rel] = createHash("sha256").update(readFileSync(p)).digest("hex") + ":" + Math.round(st.mtimeMs);
      }
    }
  };
  walk(root);
  return out;
}

/** How many files there are under root right now, while the app may be removing them: a folder that goes between
 * its parent's listing and its own holds none. `snapshot` stays strict; it is for a tree at rest. */
export function countFiles(root: string): number {
  const inside = (dir: string): number =>
    readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? below(join(dir, e.name)) : 1), 0);
  const below = (dir: string): number => {
    try {
      return inside(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw e;
    }
  };
  return inside(root);
}
