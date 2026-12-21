// Shared-element grid → Lightbox (04 §4.5, 10 §3.1). Fall back to FLIP for WebKitGTK (VIEW-007).
type VT = { startViewTransition?: (cb: () => Promise<void>) => unknown };

export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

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

const SHARED = "opa-photo";
let latest = 0;
export function withTransition(update: () => void, from?: Element | null, toSelector = "[data-testid=lightbox-stage]") {
  const current = ++latest;
  if (reducedMotion()) return update();
  const doc = document as unknown as VT;
  if (typeof doc.startViewTransition === "function") {
    // the tile and the photo's stage take the same name in turn: the browser grows one into the other (VIEW-090)
    // of a tile, its image only (VIEW-097): the select circle and the frame are not part of the photo
    const el = from instanceof HTMLElement && from !== document.body && from !== document.documentElement ? from : null;
    const tile = el?.querySelector<HTMLElement>("img") ?? el;
    let to: HTMLElement | null = null;
    const clear = () => {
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
