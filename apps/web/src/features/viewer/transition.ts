// Shared-element grid → Lightbox (04 §4.5, 10 §3.1). Fall back to FLIP for WebKitGTK (VIEW-007).
import { flushSync } from "react-dom";
import { reducedMotion } from "../../lib/motion";

type VT = { startViewTransition?: (cb: () => Promise<void>) => unknown };

export { reducedMotion };

// The viewer is a lazy chunk. A single animation frame can capture its loading placeholder.
// Bound the wait so a missing chunk or a cancelled navigation never leaves a frozen snapshot.
function stage(selector: string): Promise<HTMLElement | null> {
  const find = () => document.querySelector<HTMLElement>(selector);
  const mounted = find();
  if (mounted) return Promise.resolve(mounted);
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      const target = find();
      if (target) finish(target);
    });
    const timer = setTimeout(() => finish(null), 350);
    function finish(target: HTMLElement | null) {
      clearTimeout(timer);
      observer.disconnect();
      resolve(target);
    }
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

// ← → pressed after the photo was opened and before the Lightbox is there (its code may still be loading, the
// transition's snapshot still being taken) belong to the Lightbox: the grid moved its own focus and the press was
// lost (VIEW-106). Held here, taken once by the Lightbox as it mounts; given up after 600 ms.
let early = 0;
let release: (() => void) | null = null;
function holdArrows() {
  release?.();
  early = 0;
  const listening = new AbortController(); // the late clean-up asks nothing of the page: it may be gone by then (VIEW-165, 170)
  const on = (e: KeyboardEvent) => {
    if ((e.key !== "ArrowRight" && e.key !== "ArrowLeft") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector("[data-testid=lightbox]")) return; // it is there: the key is its own
    e.preventDefault();
    e.stopPropagation();
    early += e.key === "ArrowRight" ? 1 : -1;
  };
  const done = () => {
    clearTimeout(timer);
    listening.abort();
    if (release === done) release = null;
  };
  const timer = setTimeout(() => {
    early = 0;
    done();
  }, 600);
  window.addEventListener("keydown", on, { capture: true, signal: listening.signal });
  release = done;
}
/** How many photos forward (or back, negative) were asked for while the Lightbox was opening. */
export function takeEarlySteps(): number {
  const steps = early;
  early = 0;
  release?.();
  return steps;
}

const SHARED = "opa-photo";
// While a photo flies the page's root is not captured (styles.css: :root[data-photo-flight]): a captured element is
// not hit-tested until its snapshot has finished animating, and with the root captured that was the whole page —
// clicks landed on <html> for ~270 ms after the Lightbox closed (MOTION-056). Only the photo is a snapshot now.
const FLIGHT = "data-photo-flight";
let flight = 0;
function fly(): () => void {
  const mine = ++flight;
  const root = document.documentElement;
  root.setAttribute(FLIGHT, "");
  // a later flight keeps the mark: only the last one to land takes it off
  return () => {
    if (mine === flight) root.removeAttribute(FLIGHT);
  };
}

/** How the Lightbox leaves (MOTION-057): at once, shrinking into its tile, or the photo alone fading out. */
export function closePath(on: { reduced: boolean; native: boolean; tileOnScreen: boolean }): "cut" | "shrink" | "fade" {
  if (on.reduced || !on.native) return "cut";
  return on.tileOnScreen ? "shrink" : "fade";
}
let latest = 0;
/** Give up waiting for the viewer's code after this: its own placeholder says the rest. */
const CODE_WAIT_MS = 1500;
/** `code`: what the viewer still waits for. The photo flies when it is there; the page is not frozen for it (MOTION-074). */
export function withTransition(update: () => void, from?: Element | null, toSelector = "[data-testid=lightbox-stage]", code?: Promise<unknown> | null) {
  const current = ++latest;
  holdArrows();
  if (code) {
    const go = () => {
      if (current === latest) fliesTo(current, update, from, toSelector); // another photo was pressed meanwhile: that one
    };
    void Promise.race([code, new Promise((r) => setTimeout(r, CODE_WAIT_MS))]).then(go);
    return;
  }
  fliesTo(current, update, from, toSelector);
}
function fliesTo(current: number, update: () => void, from: Element | null | undefined, toSelector: string) {
  if (reducedMotion()) return update();
  const doc = document as unknown as VT;
  if (typeof doc.startViewTransition === "function") {
    // the tile and the photo's stage take the same name in turn: the browser grows one into the other (VIEW-090)
    // of a tile, its image only (VIEW-097): the select circle and the frame are not part of the photo
    const el = from instanceof HTMLElement && from !== document.body && from !== document.documentElement ? from : null;
    const tile = el?.querySelector<HTMLElement>("img") ?? el;
    let to: HTMLElement | null = null;
    const land = fly();
    const clear = () => {
      land();
      tile?.style.removeProperty("view-transition-name");
      to?.style.removeProperty("view-transition-name");
    };
    tile?.style.setProperty("view-transition-name", SHARED);
    const vt = doc.startViewTransition(async () => {
      update();
      tile?.style.removeProperty("view-transition-name"); // one element a name
      to = await stage(toSelector);
      to?.style.setProperty("view-transition-name", SHARED);
    }) as { finished?: Promise<unknown> } | undefined;
    if (vt?.finished) void vt.finished.then(clear, clear);
    else setTimeout(clear, 600);
    return;
  }
  const first = from?.getBoundingClientRect();
  update();
  if (!first) return;
  void stage(toSelector).then((to) => {
    if (!to?.isConnected || current !== latest || typeof to.animate !== "function" || reducedMotion()) return;
    const last = to.getBoundingClientRect();
    const sx = first.width / Math.max(1, last.width);
    const sy = first.height / Math.max(1, last.height);
    to.animate(
      [
        { transformOrigin: "top left", transform: `translate(${first.left - last.left}px, ${first.top - last.top}px) scale(${sx}, ${sy})` },
        { transformOrigin: "top left", transform: "none" },
      ],
      { duration: 280, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  });
}

/** The grid tile of a photo, timeline or search results alike. */
export function tileOf(assetId: string): string {
  return `[data-asset="${assetId.replace(/["\\]/g, "\\$&")}"]`;
}

function onScreen(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
}

/**
 * Closing is opening backwards (MOTION-035): the photo's stage and its tile take the same name in turn, so the photo
 * shrinks into the tile it came from. When that tile is not on screen only the stage is named: the photo fades out
 * alone (the page's root is never part of it, MOTION-056). The arrows are not held here: the grid has them the moment the viewer is gone. `update`
 * runs inside flushSync, so the snapshot after it is the page without the viewer.
 */
export function withCloseTransition(update: () => void, tileSelector: string | null) {
  const doc = document as unknown as VT;
  const stageEl = document.querySelector<HTMLElement>("[data-testid=lightbox-stage]");
  const tile = tileSelector ? document.querySelector<HTMLElement>(tileSelector) : null;
  const target = tile?.querySelector<HTMLElement>("img") ?? tile;
  const path = closePath({
    reduced: reducedMotion(),
    native: typeof doc.startViewTransition === "function",
    tileOnScreen: Boolean(stageEl && target && onScreen(target)),
  });
  if (path === "cut") return update();
  const to = path === "shrink" ? target : null;
  const land = fly();
  const clear = () => {
    land();
    stageEl?.style.removeProperty("view-transition-name");
    to?.style.removeProperty("view-transition-name");
  };
  // named either way: with no tile to take the name over, the photo is an old snapshot alone and fades out
  stageEl?.style.setProperty("view-transition-name", SHARED);
  const vt = doc.startViewTransition!(() => {
    flushSync(update);
    stageEl?.style.removeProperty("view-transition-name"); // one element a name
    if (to?.isConnected) to.style.setProperty("view-transition-name", SHARED);
    return Promise.resolve();
  }) as { finished?: Promise<unknown> } | undefined;
  if (vt?.finished) void vt.finished.then(clear, clear);
  else setTimeout(clear, 600);
}
