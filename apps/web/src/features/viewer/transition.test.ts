import { afterEach, describe, expect, it, vi } from "vitest";
import { closePath, takeEarlySteps, withCloseTransition, withTransition } from "./transition";

const doc = document as unknown as { startViewTransition?: (cb: () => void | Promise<void>) => void };
function stage() {
  const photo = document.createElement("div");
  photo.dataset.testid = "lightbox-stage";
  photo.animate = vi.fn();
  return photo;
}

afterEach(() => {
  document.documentElement.removeAttribute("data-photo-flight");
  delete doc.startViewTransition;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("[STUDIO-GRID-009] FLIP starts once when a lazy lightbox commits after the first frame", async () => {
  const target = stage();
  withTransition(() => setTimeout(() => document.body.append(target), 55), document.body);
  await vi.waitFor(() => expect(target.animate).toHaveBeenCalledTimes(1), { timeout: 800 });
  target.append(document.createElement("div"));
  expect(target.animate).toHaveBeenCalledTimes(1);
});

it("[STUDIO-GRID-009] native snapshots include the mounted stage", async () => {
  let done: Promise<void> | void = undefined;
  doc.startViewTransition = (fn) => { done = fn(); };
  const target = stage();
  withTransition(() => setTimeout(() => document.body.append(target), 35), document.body);
  await done;
  expect(target.isConnected).toBe(true);
  expect(target.animate).not.toHaveBeenCalled();
});

it("[STUDIO-GRID-009] reduced motion opens immediately without animation", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  doc.startViewTransition = vi.fn();
  const target = stage();
  withTransition(() => document.body.append(target), document.body);
  expect(target.isConnected).toBe(true);
  expect(doc.startViewTransition).not.toHaveBeenCalled();
  expect(target.animate).not.toHaveBeenCalled();
});

it("[VIEW-090] the thumbnail and the photo's stage share one transition name, so the photo grows out of its tile; the names go when it ends", async () => {
  let done: Promise<void> | void = undefined;
  let finish = () => {};
  const finished = new Promise<void>((r) => (finish = r));
  doc.startViewTransition = ((fn: () => Promise<void>) => {
    done = fn();
    return { finished };
  }) as never;
  const tile = document.createElement("button");
  document.body.append(tile);
  const target = stage();
  withTransition(() => {
    expect(tile.style.getPropertyValue("view-transition-name")).toBe("opa-photo"); // the old snapshot: the tile
    document.body.append(target);
  }, tile);
  await done;
  expect(tile.style.getPropertyValue("view-transition-name")).toBe(""); // one element a name
  expect(target.style.getPropertyValue("view-transition-name")).toBe("opa-photo");
  finish();
  await finished;
  await Promise.resolve();
  expect(target.style.getPropertyValue("view-transition-name")).toBe("");
});

it("[VIEW-090] the zoom is 220 ms on the brand curve and the photo-to-photo slide 150 ms, both only without reduced motion", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");
  const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference) { /* lightbox motion */"));
  expect(motion).toContain("::view-transition-group(opa-photo) { animation-duration: 220ms; animation-timing-function: cubic-bezier(0.2, 0.8, 0.2, 1); }");
  expect(motion).toContain('.lightbox:not(.story) .stage[data-dir="next"] img[data-variant="t512"] { animation: lb-slide-next 150ms');
  expect(motion).toContain('.lightbox:not(.story) .stage[data-dir="prev"] img[data-variant="t512"] { animation: lb-slide-prev 150ms');
  // nowhere outside that block
  expect(css.slice(0, css.indexOf("@media (prefers-reduced-motion: no-preference) { /* lightbox motion */"))).not.toContain("lb-slide-next");
});

it("[VIEW-097] only the tile's image is the shared element: its select circle and frame stay with the page, which fades out quickly", async () => {
  let done: Promise<void> | void = undefined;
  let finish = () => {};
  const finished = new Promise<void>((r) => (finish = r));
  doc.startViewTransition = ((fn: () => Promise<void>) => {
    done = fn();
    return { finished };
  }) as never;
  const tile = document.createElement("button");
  const img = document.createElement("img");
  const check = document.createElement("span");
  check.className = "tile-check";
  tile.append(img, check);
  document.body.append(tile);
  const target = stage();
  withTransition(() => {
    // the old snapshot: the image alone (the circle was scaled up to ~80 px with it, audit round 153)
    expect(img.style.getPropertyValue("view-transition-name")).toBe("opa-photo");
    expect(tile.style.getPropertyValue("view-transition-name")).toBe("");
    document.body.append(target);
  }, tile);
  await done;
  expect(img.style.getPropertyValue("view-transition-name")).toBe("");
  expect(target.style.getPropertyValue("view-transition-name")).toBe("opa-photo");
  finish();
  await finished;
  await Promise.resolve();
  expect(target.style.getPropertyValue("view-transition-name")).toBe("");

  const { readFileSync } = await import("node:fs");
  const css = readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");
  const at = css.indexOf("@media (prefers-reduced-motion: no-preference) { /* lightbox motion */");
  // the grid behind does not linger as a ghost under the growing photo
  expect(css.slice(at)).toContain("::view-transition-old(root) { animation-duration: 90ms; }");
  expect(css.slice(0, at)).not.toContain("::view-transition-old(root)");
});

it("[VIEW-106] 回歸：開啟燈箱後、燈箱還沒出現前按的 ← →，不交給格線，留給燈箱；燈箱出現後的按鍵不攔（UX 稽核 155：開啟後 60 ms 內的 → 被丟掉）", () => {
  doc.startViewTransition = vi.fn(); // the update has not run yet: the Lightbox is not there
  const tile = document.createElement("button");
  const heard = vi.fn();
  tile.addEventListener("keydown", heard);
  document.body.append(tile);
  withTransition(() => {}, tile);
  const press = (key: string) => {
    const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    tile.dispatchEvent(e);
    return e;
  };
  expect(press("ArrowRight").defaultPrevented).toBe(true);
  press("ArrowRight");
  press("ArrowLeft");
  expect(heard).not.toHaveBeenCalled();
  press("Enter"); // any other key is the page's own
  expect(heard).toHaveBeenCalledTimes(1);
  expect(takeEarlySteps()).toBe(1);
  expect(takeEarlySteps()).toBe(0); // taken once
  press("ArrowRight"); // taken: nothing is held any more
  expect(heard).toHaveBeenCalledTimes(2);
  // with the Lightbox there, its own handler has the key
  withTransition(() => {}, tile);
  const lightbox = document.createElement("div");
  lightbox.dataset.testid = "lightbox";
  document.body.append(lightbox);
  expect(press("ArrowRight").defaultPrevented).toBe(false);
  expect(takeEarlySteps()).toBe(0);
});

// Round 156: for ~270 ms after the Lightbox closed, document.elementFromPoint gave <html>. A captured element is not
// hit-tested while its snapshot animates, and the page's root was captured: pointer-events on the overlay (MOTION-054)
// could not give the page back. The root is no longer part of a photo's transition.
describe("the page stays live while a photo flies", () => {
  const FLIGHT = "data-photo-flight";
  function closing(tileOnScreen: boolean) {
    const photo = stage();
    const tile = document.createElement("button");
    tile.dataset.asset = "a1";
    const img = document.createElement("img");
    img.getBoundingClientRect = () => ({ top: tileOnScreen ? 100 : 5000, left: 100, bottom: tileOnScreen ? 240 : 5140, right: 240, width: 140, height: 140 }) as DOMRect;
    tile.append(img);
    document.body.append(tile, photo);
    return { photo, img };
  }
  const motionOk = () => vi.stubGlobal("matchMedia", (q: string) => ({ matches: !q.includes("reduce") }));

  it("[MOTION-056] 回歸：關閉燈箱的轉場不擷取整頁（root 不參與），頁面在照片縮回時就能點；結束後標記移除（UX 稽核 156：關閉後約 270 ms 點擊落在 <html>）", async () => {
    motionOk();
    let finish = () => {};
    const finished = new Promise<void>((r) => (finish = r));
    const seen: (string | null)[] = [];
    const root = document.documentElement;
    (doc as { startViewTransition?: unknown }).startViewTransition = (cb: () => void) => {
      seen.push(root.getAttribute(FLIGHT)); // the old snapshot is taken with the root already left out
      cb();
      seen.push(root.getAttribute(FLIGHT));
      return { finished };
    };
    const { photo } = closing(true);
    withCloseTransition(() => photo.remove(), '[data-asset="a1"]');
    expect(seen).toEqual(["", ""]);
    finish();
    await finished;
    await Promise.resolve();
    expect(root.hasAttribute(FLIGHT)).toBe(false);

    const { readFileSync } = await import("node:fs");
    const css = readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");
    const at = css.indexOf("@media (prefers-reduced-motion: no-preference) { /* lightbox motion */");
    expect(css.slice(at)).toContain(":root[data-photo-flight] { view-transition-name: none; }");
    expect(css.slice(0, at)).not.toContain("data-photo-flight");
  });

  it("[MOTION-057] 關閉走哪一條路：減少動態或沒有 View Transitions → 直接關閉；縮圖在畫面上 → 縮回縮圖；否則只有照片淡出（舞台有名字、沒有接手的元素）", async () => {
    expect(closePath({ reduced: true, native: true, tileOnScreen: true })).toBe("cut");
    expect(closePath({ reduced: false, native: false, tileOnScreen: true })).toBe("cut");
    expect(closePath({ reduced: false, native: true, tileOnScreen: true })).toBe("shrink");
    expect(closePath({ reduced: false, native: true, tileOnScreen: false })).toBe("fade");

    motionOk();
    const names: string[] = [];
    const { photo, img } = closing(false);
    (doc as { startViewTransition?: unknown }).startViewTransition = (cb: () => void) => {
      names.push(photo.style.getPropertyValue("view-transition-name"));
      cb();
      names.push(photo.style.getPropertyValue("view-transition-name"), img.style.getPropertyValue("view-transition-name"));
      return { finished: Promise.resolve() };
    };
    withCloseTransition(() => {}, '[data-asset="a1"]');
    expect(names).toEqual(["opa-photo", "", ""]);
    await Promise.resolve();
    await Promise.resolve();

    // reduced motion: no transition at all, nothing marked
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const start = vi.fn();
    (doc as { startViewTransition?: unknown }).startViewTransition = start;
    const update = vi.fn();
    withCloseTransition(update, '[data-asset="a1"]');
    expect(start).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(document.documentElement.hasAttribute(FLIGHT)).toBe(false);
  });

  it("[MOTION-058] 開啟也一樣：root 不參與（燈箱本來就自己淡入）；轉場結束後標記移除", async () => {
    motionOk();
    let done: Promise<void> | void = undefined;
    let finish = () => {};
    const finished = new Promise<void>((r) => (finish = r));
    const root = document.documentElement;
    let during: string | null = null;
    (doc as { startViewTransition?: unknown }).startViewTransition = (fn: () => Promise<void>) => {
      during = root.getAttribute(FLIGHT);
      done = fn();
      return { finished };
    };
    const tile = document.createElement("button");
    document.body.append(tile);
    const target = stage();
    withTransition(() => document.body.append(target), tile);
    await done;
    expect(during).toBe("");
    expect(root.hasAttribute(FLIGHT)).toBe(true);
    finish();
    await finished;
    await Promise.resolve();
    expect(root.hasAttribute(FLIGHT)).toBe(false);
  });
});

it("[VIEW-165] 回歸：開啟後 600 ms 的收尾只碰它開始時的頁面，頁面已經拆掉也不出錯", () => {
  vi.useFakeTimers();
  try {
    doc.startViewTransition = vi.fn(); // no `finished`: the mark is taken off by the timer
    withTransition(() => undefined, document.body);
    const page = document.documentElement;
    expect(page.hasAttribute("data-photo-flight")).toBe(true);
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);
    expect(() => vi.advanceTimersByTime(700)).not.toThrow();
    expect(page.hasAttribute("data-photo-flight")).toBe(false);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("[VIEW-170] 回歸：頁面拆掉時連方法也沒了，600 ms 的收尾仍不出錯；之後的按鍵不再被攔下", () => {
  vi.useFakeTimers();
  const remove = window.removeEventListener;
  try {
    withTransition(() => undefined, document.body);
    // what the test environment does at the end of a file: the window object stays, its methods do not
    Object.defineProperty(window, "removeEventListener", { value: undefined, configurable: true, writable: true });
    expect(() => vi.advanceTimersByTime(700)).not.toThrow();
    const press = new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true });
    window.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(false); // nobody listens any more
    expect(takeEarlySteps()).toBe(0);
  } finally {
    Object.defineProperty(window, "removeEventListener", { value: remove, configurable: true, writable: true });
    vi.useRealTimers();
  }
});
