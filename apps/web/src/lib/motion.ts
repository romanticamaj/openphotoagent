// Motion's shared pieces (04 §4.4, ADR-0081 補充): one answer to "may this move?", the durations the CSS tokens name,
// an exit that keeps its element until the exit is over, and a counter that rolls to the real number.
// Nothing here waits for animationend: a timer ends every exit, so it works under fake timers and in jsdom.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** The same numbers as --motion-fast / --motion-base / --motion-slow in styles.css. */
export const MOTION = { fast: 120, base: 200, slow: 280 } as const;
/** --ease-out, for the few animations script starts itself. */
export const EASE_OUT = "cubic-bezier(0.2, 0, 0, 1)";

/** The person asked for less motion. Without matchMedia nobody asked (the Lightbox's zoom keeps running, VIEW-007). */
export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** May script-driven motion run? Only where the browser can say that nobody asked for less. */
export function allowsMotion(): boolean {
  return typeof matchMedia === "function" && !reducedMotion();
}

/** Run `fn` after `ms`; the returned function cancels it. Injectable, so a test can hold the clock in its hand. */
export type After = (ms: number, fn: () => void) => () => void;
export const later: After = (ms, fn) => {
  const h = setTimeout(fn, ms);
  return () => clearTimeout(h);
};

/**
 * Keep something mounted while it leaves. `mounted` stays true for `ms` after `open` turns false and `exiting` is
 * true meanwhile (the element takes data-exiting: its exit animation, and pointer-events none). With reduced motion
 * it is gone at once. Opening again during the exit cancels it; the element is never unmounted in between.
 */
export function usePresence(open: boolean, ms: number = MOTION.base, after: After = later): { mounted: boolean; exiting: boolean } {
  const [was, setWas] = useState(open);
  const [exiting, setExiting] = useState(false);
  if (was !== open) {
    // decided while rendering: an effect would unmount the element for one commit first
    setWas(open);
    setExiting(!open && ms > 0 && allowsMotion());
  }
  useEffect(() => {
    if (!exiting) return;
    return after(ms, () => setExiting(false));
  }, [exiting, ms, after]);
  const leaving = !open && exiting && was === open;
  return { mounted: open || leaving, exiting: leaving };
}

/** The number shown `progress` (0…1) of the way from one count to another: whole, never past either end. */
export function countAt(from: number, to: number, progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  if (p >= 1) return to;
  const eased = 1 - (1 - p) ** 3;
  return from + Math.trunc((to - from) * eased);
}

const FRAME_MS = 16;

/** A count that rolls to its new value instead of snapping. The first value shown, and the last, are the real ones. */
export function useCountUp(value: number, ms: number = MOTION.base): number {
  const [roll, setRoll] = useState({ from: value, to: value, shown: value });
  let now = roll;
  if (roll.to !== value) {
    now = { from: roll.shown, to: value, shown: ms > 0 && allowsMotion() ? roll.shown : value };
    setRoll(now);
  }
  const { from, to } = now;
  const rolling = now.shown !== to;
  useEffect(() => {
    if (!rolling) return;
    const start = Date.now();
    const h = setInterval(() => {
      const p = (Date.now() - start) / ms;
      setRoll((r) => (r.to !== to ? r : { ...r, shown: countAt(from, to, p) }));
      if (p >= 1) clearInterval(h);
    }, FRAME_MS);
    return () => clearInterval(h);
    // `rolling` turns false on the last frame: the interval is then already cleared
  }, [from, to, ms, rolling]);
  return now.shown;
}

/**
 * Another page arrives in a short fade of the main region: opacity only, no fill, nothing remounted. Not the View
 * Transitions API: that holds back the new page (and the focus that follows its h1) for a frame and takes pointer
 * input while it runs.
 */
export function useRouteFade(path: string, target: { current: HTMLElement | null }): void {
  const seen = useRef(path);
  // in the commit that draws the page, before it is painted: an effect let the new page show for a frame first
  useLayoutEffect(() => {
    if (seen.current === path) return;
    seen.current = path;
    const el = target.current;
    if (!el || typeof el.animate !== "function" || !allowsMotion()) return;
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION.fast, easing: EASE_OUT });
  }, [path, target]);
}
