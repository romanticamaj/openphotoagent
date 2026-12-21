import { afterEach, expect, it, vi } from "vitest";
import { takeEarlySteps, withTransition } from "./transition";

const doc = document as unknown as { startViewTransition?: (cb: () => void | Promise<void>) => void };
function stage() {
  const photo = document.createElement("div");
  photo.dataset.testid = "lightbox-stage";
  photo.animate = vi.fn();
  return photo;
}

afterEach(() => {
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
