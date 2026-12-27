import { type RefObject, useLayoutEffect, useRef } from "react";
import { allowsMotion, EASE_OUT, MOTION } from "../../lib/motion";

/** From the top of the page, through every positioned box between: the placeholders stand in one of their own. */
function topOf(el: HTMLElement): number {
  let top = 0;
  for (let at: Element | null = el; at instanceof HTMLElement; at = at.offsetParent) top += at.offsetTop;
  return top;
}

/**
 * The rows above the photos differ from answer to answer (its filters, 「試試」, how they were found), so the photos
 * begin higher or lower than the placeholders did. They slide there from where the placeholders stood instead of
 * jumping (MOTION-066); the first answer on the page has nothing to leave, and comes in where it is. `answered`: here, but the filters the words asked for are not on the page yet.
 */
export function useSettle(state: "asking" | "answered" | "settled"): { waiting: RefObject<HTMLDivElement | null>; grid: RefObject<HTMLDivElement | null> } {
  const waiting = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const held = useRef<number | null>(null);
  const before = useRef(false);
  useLayoutEffect(() => {
    if (state === "asking") held.current = waiting.current && topOf(waiting.current);
    if (state !== "settled" || !grid.current) return;
    const first = !before.current;
    before.current = true;
    if (held.current === null) return;
    const dy = held.current - topOf(grid.current);
    held.current = null; // once an answer
    if (first || !dy || !allowsMotion()) return;
    grid.current.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: MOTION.slow, easing: EASE_OUT });
  });
  return { waiting, grid };
}
