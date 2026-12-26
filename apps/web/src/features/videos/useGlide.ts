import { useLayoutEffect, useRef, type RefObject } from "react";
import { allowsMotion, EASE_OUT, MOTION } from "../../lib/motion";

/**
 * Another answer to a search (MOTION-062): a card that is in both slides from where it stood to where it stands now,
 * so one sees that it stayed; the new ones come in one after the other (`--enter`, videos.css). The children of the
 * element stand in the order of `ids`. Positions are the layout's, not the window's: scrolling changes nothing.
 */
export function useGlide(ids: string[]): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  const stood = useRef({ width: 0, at: new Map<string, [number, number]>() });
  const key = JSON.stringify(ids);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // every read before the first write
    const cards = [...el.children] as HTMLElement[];
    const width = el.offsetWidth;
    const now = cards.map((c): [number, number] => [c.offsetLeft, c.offsetTop]);
    const before = stood.current;
    const list = JSON.parse(key) as string[];
    stood.current = { width, at: new Map(list.map((id, i) => [id, now[i]])) };
    let fresh = 0;
    list.forEach((id, i) => {
      const from = before.at.get(id);
      if (!from) return cards[i]?.style.setProperty("--enter", String(fresh++));
      const [dx, dy] = [from[0] - now[i][0], from[1] - now[i][1]];
      if ((!dx && !dy) || width !== before.width || !allowsMotion()) return;
      // to another row and another column: it would cross the cards between, so it fades in where it is (MOTION-065)
      if (dx && dy) return void cards[i].animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: MOTION.base, easing: EASE_OUT });
      // over the others and not see-through: two captions on top of each other cannot be read
      const over = { zIndex: 1, backgroundColor: "var(--bg)" };
      cards[i].animate([{ ...over, transform: `translate(${dx}px, ${dy}px)` }, { ...over, transform: "none" }], { duration: MOTION.slow, easing: EASE_OUT });
    });
  }, [key]);
  return box;
}
