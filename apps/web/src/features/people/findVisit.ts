// One visit to 「找一個人」 may change its address: saving the results as a person makes the page that person's, and
// 「復原」 gives the search back. The page stays as it is through both (the dropped photo, the answers, where you were);
// any other face or person is a new visit. The route's key is what decides.
import { useNavigate } from "@tanstack/react-router";
import { useState, type DragEvent } from "react";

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

// ---- a photo given somewhere else in the app, on its way to 「找一個人」 (FACE-UI-072)
let handed: File[] = [];

/** The photos handed over, once. */
export function waiting(): File[] {
  const files = handed;
  handed = [];
  return files;
}

/** Files dropped on a page that is not about files go to 「找一個人」; what the app itself drags is left alone. */
export function useDropToFind(on: boolean) {
  const nav = useNavigate();
  const [over, setOver] = useState(false);
  const files = (e: DragEvent) => on && [...e.dataTransfer.types].includes("Files");
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => {
        if (!files(e)) return;
        e.preventDefault(); // or the browser opens the file
        setOver(true);
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (e: DragEvent) => {
        if (!files(e)) return;
        e.preventDefault();
        setOver(false);
        handed = [...e.dataTransfer.files];
        void nav({ to: "/people/find" });
      },
    },
  };
}
