import { useEffect, useState } from "react";
import type { Root } from "../../lib/api";

// UI feedback only. SafePath, preflight and the worker still validate every operation.
export function folderProblem(name: string, sourcePath?: string) {
  const key = name.normalize("NFKC");
  if (new TextEncoder().encode(name).length > 255) return "longFolder"; // about 85 Chinese characters
  if (name && (key.trim() !== key || key.endsWith(".") || /[<>:"/\\|?*\p{Cc}\p{Cf}]/u.test(key) ||
      /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$) *(?:\.|$)/i.test(key) ||
      /^\.opagent(?:-|$)/i.test(key))) {
    return "badFolder";
  }
  if (sourcePath !== undefined && (!sourcePath || sourcePath.normalize("NFKC").toLowerCase() === key.toLowerCase())) {
    return "overlap";
  }
  return null;
}


export function useDestination(roots: Root[] | undefined) {
  const writable = (roots ?? []).filter((r) => r.mode === "rw").map((r) => r.alias);
  const [chosen, setChosen] = useState<string | null>(null);
  const initialRoot = writable.length === 1 ? writable[0] : "";
  // Remember the first choice, including an ambiguous list. Never switch destinations on a refetch.
  useEffect(() => {
    if (roots && chosen === null) setChosen(initialRoot);
    else if (chosen && !writable.includes(chosen)) setChosen("");
  }, [roots, chosen, initialRoot]);
  const alias = writable.includes(chosen ?? initialRoot) ? chosen ?? initialRoot : "";
  return { writable, alias, setChosen };
}
