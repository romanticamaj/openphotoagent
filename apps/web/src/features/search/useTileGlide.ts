import { type RefObject, useLayoutEffect, useMemo, useRef } from "react";
import { allowsMotion, EASE_OUT, MOTION } from "../../lib/motion";

/** 20 ms between two that come in (SRCH-UI-069): never more than this many, so the last is there within 150 ms. */
const LAST_STEP = 7;
/** How bright the last answer's photos stand while the next one is on its way (`ghost-out` in studio.css), where the
 * caller does not know better. */
const DIMMED = 0.35;

type Stood = { width: number; at: Map<string, [number, number]> };

/**
 * Another answer to a search, photo by photo (MOTION-068): one that was in the last answer too is not brought in
 * again. It slides from where it stood; to another row and another column it would cross the others, so it brightens
 * where it is (as MOTION-065). Returned: the new ones, and which comes in when. `lit`: how bright they were a moment
 * ago, so that they go on from there (MOTION-075).
 */
export function useTileGlide(box: RefObject<HTMLElement | null>, ids: string[], lit?: () => number): Map<string, number> {
  const bright = useRef(lit);
  bright.current = lit;
  const stood = useRef<Stood>({ width: 0, at: new Map() });
  const key = ids.join(" ");
  const entering = useMemo(() => {
    const fresh = key ? key.split(" ").filter((id) => !stood.current.at.has(id)) : [];
    return new Map(fresh.map((id, i) => [id, Math.min(i, LAST_STEP)]));
  }, [key]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !key) return; // the wait between two answers: where they stood is still true
    // every read before the first write; from the grid's own corner, so rows above it change nothing
    const tiles = [...el.querySelectorAll<HTMLElement>('[role="gridcell"]')];
    const width = el.offsetWidth;
    const [left, top] = [el.offsetLeft, el.offsetTop];
    const now = tiles.map((c): [number, number] => [c.offsetLeft - left, c.offsetTop - top]);
    const before = stood.current;
    const list = key.split(" ");
    stood.current = { width, at: new Map(list.flatMap((id, i) => (now[i] ? [[id, now[i]] as const] : []))) };
    const opacity = bright.current?.() ?? DIMMED;
    if (width !== before.width || !allowsMotion()) return;
    list.forEach((id, i) => {
      const from = before.at.get(id);
      const tile = tiles[i];
      if (!from || !tile || !now[i]) return;
      const [dx, dy] = [from[0] - now[i][0], from[1] - now[i][1]];
      const slides = Boolean(dx) !== Boolean(dy);
      if (!slides && !dx && opacity === 1) return; // it stands where it stood, as bright as it was
      tile.animate(
        slides ? [{ opacity, transform: `translate(${dx}px, ${dy}px)`, zIndex: 1 }, { opacity: 1, transform: "none", zIndex: 1 }] : [{ opacity: Math.min(opacity, dx ? DIMMED : 1) }, { opacity: 1 }],
        { duration: slides ? MOTION.slow : MOTION.base, easing: EASE_OUT },
      );
    });
  }, [key, box]);
  return entering;
}
