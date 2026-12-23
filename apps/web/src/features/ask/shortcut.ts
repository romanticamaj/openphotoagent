// ⌘I / Ctrl+I, the shell's shortcut for 問 AI (ADR-0013). Behind a modal dialog it does nothing: the panel opened
// under the Lightbox and took focus where no key reached it (ASK-UI-071). The Lightbox has its own ⌘I, 「問這張」.
import { useEffect, useRef } from "react";

/** A dialog that owns the keyboard is open: the shell's shortcuts must not open a panel behind it. */
export const modalOpen = (): boolean => Boolean(document.querySelector('[aria-modal="true"], dialog[open]'));

export function useAskShortcut(toggle: () => void): void {
  const ref = useRef(toggle);
  ref.current = toggle;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "i" || modalOpen()) return;
      e.preventDefault();
      ref.current();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}
