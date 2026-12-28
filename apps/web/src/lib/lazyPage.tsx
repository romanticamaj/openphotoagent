// A page whose code arrives on first visit (PERF-003), without the blank in between (round 155-4, MOTION-046…):
// the route's loader waits for the code, so the router keeps the page you are on until the next one can be drawn,
// and the page then renders at once instead of suspending into an empty fallback.
import { createElement, lazy, useState, type ComponentProps, type ComponentType, type ReactElement } from "react";

export type LazyPage<P> = ((props: P) => ReactElement) & { ready: () => Promise<void>; /** its code is here: it is drawn at once */ here: () => boolean };

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any component, its props kept
export function lazyPage<M, C extends ComponentType<any>>(load: () => Promise<M>, pick: (m: M) => C): LazyPage<ComponentProps<C>> {
  type P = ComponentProps<C>;
  let got: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const fetch = () =>
    (pending ??= load().then(
      (m) => (got = pick(m)),
      (e) => {
        pending = null; // the next visit tries again
        throw e;
      },
    ));
  // drawn before its code is in (the app's first page, or a loader that gave up): the nearest Suspense waits for it
  const Lazy = lazy(() => fetch().then((C) => ({ default: C })));
  function Page(props: P) {
    // chosen once per visit: a page must not remount because its code arrived while it was suspended
    const [C] = useState<ComponentType<P>>(() => got ?? (Lazy as unknown as ComponentType<P>));
    return createElement(C, props);
  }
  // a loader never rejects: drawn, the page raises the error where the app's boundary reports it
  return Object.assign(Page, { ready: () => fetch().then(() => undefined, () => undefined), here: () => got !== null });
}

/**
 * The page that is on screen. The router's location changes when a link is pressed; its matches change in the
 * commit that draws the new page, which is when the fade may run (MOTION-047).
 */
export function shownPath(st: { location: { pathname: string }; matches: ReadonlyArray<{ pathname: string }> }): string {
  return st.matches.length > 1 ? st.matches[st.matches.length - 1].pathname : st.location.pathname;
}

export type Idle = { after: (ms: number, fn: () => void) => void; idle: (fn: () => void) => void };

/** Not in the first-load budget (PERF-003, ADR-0006): nothing is fetched until the app has been up this long. */
export const WARM_AFTER_MS = 4000;

const browser: Idle = {
  after: (ms, fn) => void setTimeout(fn, ms),
  idle: (fn) => {
    const w = globalThis as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout: 2000 });
    else setTimeout(fn, 200);
  },
};

/** Once the app has been up for a while, fetch the other pages' code one idle moment at a time (MOTION-049). */
export function warmWhenIdle(loads: Array<() => Promise<unknown>>, env: Idle = browser): void {
  const rest = [...loads];
  const next = () => {
    const load = rest.shift();
    if (!load) return;
    const on = () => void (rest.length && env.idle(next));
    void load().then(on, on);
  };
  env.after(WARM_AFTER_MS, () => env.idle(next));
}
