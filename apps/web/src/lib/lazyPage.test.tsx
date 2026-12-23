// Round 155-4: the first visit to a lazily loaded page faded the main region to nothing, stayed blank ~300 ms while
// the code arrived, then cut to the new page. The old page now stays until the new one can be drawn.
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter, useRouterState } from "@tanstack/react-router";
import { act, render, screen } from "@testing-library/react";
import { Suspense, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lazyPage, shownPath, warmWhenIdle } from "./lazyPage";
import { useRouteFade } from "./motion";

const prefers = (reduce: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: reduce && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
afterEach(() => vi.unstubAllGlobals());

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

describe("a page whose code arrives later", () => {
  it("[MOTION-046] 程式到了以後，頁面直接畫出來，不經過空白的 Suspense fallback；程式只抓一次，失敗後下次再試", async () => {
    const load = vi.fn(async () => ({ Page: ({ name }: { name: string }) => <h1>{name}</h1> }));
    const Page = lazyPage(load, (m) => m.Page);
    await Page.ready();
    await Page.ready();
    expect(load).toHaveBeenCalledTimes(1);
    const fallback = vi.fn(() => <p>blank</p>);
    const Fallback = () => fallback();
    render(<Suspense fallback={<Fallback />}><Page name="整理" /></Suspense>);
    expect(screen.getByRole("heading").textContent).toBe("整理"); // in the first commit
    expect(fallback).not.toHaveBeenCalled();

    let fail = true;
    const flaky = vi.fn(async () => {
      if (fail) throw new Error("offline");
      return { Page: () => <h1>ok</h1> };
    });
    const Again = lazyPage(flaky, (m) => m.Page);
    await Again.ready(); // a loader never rejects: the page's own error boundary speaks when it is drawn
    fail = false;
    await Again.ready();
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  it("[MOTION-047] 回歸：換到還沒載入的頁面時，原本的頁面留著，新頁面畫出來的那一刻才淡入一次（UX 稽核 155 第 4 輪：55 ms 起空白約 300 ms）", async () => {
    prefers(false);
    const code = deferred<{ Page: () => React.ReactElement }>();
    const Next = lazyPage(() => code.promise, (m) => m.Page);
    const seen: Array<{ heading: string | null; busy: boolean }> = [];
    function Shell() {
      const main = useRef<HTMLElement>(null);
      const path = useRouterState({ select: shownPath });
      useRouteFade(path, main);
      return (
        <main ref={(el) => {
          main.current = el;
          if (el) el.animate = vi.fn(() => (seen.push({ heading: el.querySelector("h1")?.textContent ?? null, busy: Boolean(el.querySelector("[aria-busy]")) }), {} as Animation));
        }}>
          <Suspense fallback={<div aria-busy="true" />}><Outlet /></Suspense>
        </main>
      );
    }
    const root = createRootRoute({ component: Shell });
    const home = createRoute({ getParentRoute: () => root, path: "/", component: () => <h1>照片</h1> });
    const next = createRoute({ getParentRoute: () => root, path: "/organize", component: Next, loader: () => Next.ready() });
    const router = createRouter({ routeTree: root.addChildren([home, next]), history: createMemoryHistory({ initialEntries: ["/"] }) });
    render(<RouterProvider router={router} />);
    expect((await screen.findByRole("heading")).textContent).toBe("照片");
    let arrived = false;
    await act(async () => {
      void router.navigate({ to: "/organize" }).then(() => (arrived = true));
      await new Promise((r) => setTimeout(r, 30));
    });
    // the code is still on its way: the old page is whole, nothing faded, nothing blank
    expect(arrived).toBe(false);
    expect(screen.getByRole("heading").textContent).toBe("照片");
    expect(document.querySelector("[aria-busy]")).toBeNull();
    expect(seen).toEqual([]);
    await act(async () => {
      code.resolve({ Page: () => <h1>整理</h1> });
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.getByRole("heading").textContent).toBe("整理");
    expect(seen).toEqual([{ heading: "整理", busy: false }]); // one fade, over the new page
  });

  it("[MOTION-048] 每個延後載入的路由都由 loader 等程式（搜尋頁除外：它有自己的佔位畫面，SRCH-UI-079）", async () => {
    const { router } = await import("../router");
    const eager = new Set(["__root__", "/", "/search"]);
    const missing = Object.values(router.routesById as Record<string, { id: string; options: { loader?: unknown } }>)
      .filter((r) => !eager.has(r.id) && typeof r.options.loader !== "function")
      .map((r) => r.id);
    expect(missing).toEqual([]);
  }, 30_000);

  it("[MOTION-049] 閒置後才預取其他頁面的程式：4 秒內不抓，之後每次閒置抓一頁，失敗不影響下一頁（PERF-003 的首次載入不變）", async () => {
    const timers: Array<{ ms: number; fn: () => void }> = [];
    const idles: Array<() => void> = [];
    const a = vi.fn(async () => undefined);
    const b = vi.fn(async () => { throw new Error("offline"); });
    const c = vi.fn(async () => undefined);
    warmWhenIdle([a, b, c], { after: (ms, fn) => void timers.push({ ms, fn }), idle: (fn) => void idles.push(fn) });
    expect(timers.map((t) => t.ms)).toEqual([4000]);
    expect(idles).toHaveLength(0);
    expect(a).not.toHaveBeenCalled();
    timers[0].fn();
    expect(a).not.toHaveBeenCalled(); // waits for an idle moment
    for (const fn of [a, b, c]) {
      expect(idles).toHaveLength(1);
      idles.shift()!();
      expect(fn).toHaveBeenCalledTimes(1);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(idles).toHaveLength(0);
  });
});
