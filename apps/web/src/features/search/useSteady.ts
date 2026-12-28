import { type RefObject, useLayoutEffect, useRef } from "react";
import { allowsMotion, EASE_OUT, MOTION } from "../../lib/motion";

function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let at = el.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/**
 * The photos stay under the pointer while the selection bar above them comes, grows and goes (MOTION-069): the first
 * click moved the photo that was clicked 140 px away. The page scrolls by as much as the bar takes; what it cannot
 * scroll (a short page), the photos slide.
 */
export function useSteady(grid: RefObject<HTMLElement | null>, selected: number): RefObject<HTMLDivElement | null> {
  const bar = useRef<HTMLDivElement>(null);
  const top = useRef<number | null>(null);
  const was = useRef(selected);
  const hold = useRef(() => {
    const el = grid.current;
    if (!el) return;
    const dy = top.current === null ? 0 : el.offsetTop - top.current;
    top.current = el.offsetTop;
    if (!dy) return;
    const page = scrollerOf(el);
    const from = page?.scrollTop ?? 0;
    if (page) page.scrollTop = from + dy;
    const rest = dy - ((page?.scrollTop ?? 0) - from);
    if (Math.abs(rest) > 1 && allowsMotion()) el.animate([{ transform: `translateY(${-rest}px)` }, { transform: "none" }], { duration: MOTION.base, easing: EASE_OUT });
  });
  useLayoutEffect(() => {
    if (was.current !== selected) hold.current();
    else top.current = grid.current?.offsetTop ?? null; // another row above them changed: not the bar's doing
    was.current = selected;
  });
  // a button of the bar that comes a moment later may make it a row higher
  const shown = selected > 0;
  useLayoutEffect(() => {
    if (!shown || !bar.current || typeof ResizeObserver !== "function") return;
    const seen = new ResizeObserver(() => hold.current());
    seen.observe(bar.current);
    return () => seen.disconnect();
  }, [shown]);
  return bar;
}
