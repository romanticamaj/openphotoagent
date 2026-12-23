// What leaves the screen leaves in a short move (ADR-0081 補充, motion pass). Both pieces end on a timer, never on
// animationend, and both are out of the way while they leave: inert, and [data-exiting] takes no pointer events.
import { useEffect, useState, type ReactNode } from "react";
import { allowsMotion, MOTION, usePresence } from "../lib/motion";

/** A banner that gives its height back as it goes (studio.css .fold-away; "collapse" is a Tailwind utility that hides the box) instead of letting the page jump. */
export function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const { mounted, exiting } = usePresence(open, MOTION.base);
  if (!mounted) return null;
  return (
    <div className="fold-away" data-exiting={exiting || undefined} inert={exiting || undefined}>
      <div>{children}</div>
    </div>
  );
}

/** A passing note: gone after `ms`, as before; its last moments are its exit. */
export function Toast({ text, onDone, ms = 3000 }: { text: string; onDone: () => void; ms?: number }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const exit = allowsMotion() ? setTimeout(() => setLeaving(true), ms - MOTION.base) : undefined;
    const done = setTimeout(onDone, ms);
    return () => {
      clearTimeout(exit);
      clearTimeout(done);
    };
  }, [onDone, ms]);
  return (
    <div role="status" className="toast" data-timed="true" data-exiting={leaving || undefined}>
      {text}
    </div>
  );
}
