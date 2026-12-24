// Invoked only by video_smoke.py --ui. A fresh browser, a temporary Vite cache, and loopback-only API traffic.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const web = new URL("../apps/web/", import.meta.url);
const require = createRequire(new URL("package.json", web));
const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
const { chromium, expect } = require("@playwright/test");
const { api, auth, cache, day, filename = "Synthetic.mp4" } = JSON.parse(readFileSync(0, "utf8"));
assert.match(api, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(auth);
assert.equal((await fetch(api + "/api/v1/videos")).status, 401);
const server = await createServer({
  root: fileURLToPath(web),
  cacheDir: cache,
  envFile: false,
  logLevel: "error",
  server: {
    host: "127.0.0.1", port: 0, hmr: false, open: false, strictPort: true,
    proxy: { "/api": { target: api, changeOrigin: false } },
  },
});
let browser;
try {
  // Refuse the web project's usual development proxy, which might be a person's running instance.
  assert.equal(server.config.server.proxy["/api"].target, api);
  await server.listen();
  const base = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch({ headless: true, args: ["--disable-background-networking"] });
  const ctx = await browser.newContext({ locale: "zh-TW", viewport: { width: 1365, height: 860 }, serviceWorkers: "block" });
  let outside = 0;
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== base) {
      outside++;
      return route.abort();
    }
    if (url.pathname.startsWith("/api/")) {
      return route.continue({ headers: { ...req.headers(), authorization: "Bearer " + auth } });
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  const shots = process.env.OPAGENT_VIDEO_CAPTURE === "1" ? mkdtempSync(join(tmpdir(), "opa-video-demo-")) : null;
  if (shots) console.log("VIDEO-UI-CAPTURE", shots);
  const capture = async (step) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, step + ".png"), animations: "disabled" });
  };
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message.slice(0, 100)));
  page.on("response", (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith("/api/v1/") && path.includes("/videos") && r.status() >= 400) {
      failures.push("HTTP " + r.status() + " at " + path);
    }
  });
  const tile = page.locator(".film-tile");
  const clip = tile.filter({ hasText: filename });
  const dialog = page.getByRole("dialog", { name: filename, exact: true });
  const search = page.getByRole("searchbox");
  const preview = async () => {
    await clip.click();
    await expect(dialog).toBeVisible();
    const frames = dialog.locator(".film-strip button");
    await expect(frames).toHaveCount(3);
    await expect(dialog.locator(".film-stage img")).toHaveJSProperty("naturalWidth", 512);
    await frames.first().click();
    await expect(dialog.locator(".film-playhead")).toContainText("00:00.3");
    await page.keyboard.press("ArrowRight");
    await expect(dialog.locator(".film-playhead")).toContainText("00:01.5");
    await expect(frames.nth(1)).toBeFocused();
    const focusVisible = await frames.nth(1).evaluate((button) => {
      const clip = button.parentElement.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      const extent = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return extent > 0 && box.top - extent >= clip.top && box.bottom + extent <= clip.bottom;
    });
    expect(focusVisible, "The scrolling strip must not clip the keyboard focus ring").toBeTruthy();
    await expect(dialog).toContainText("photos/旅行/" + filename);
    await capture("preview-" + page.viewportSize().width);
    await page.keyboard.press("Escape");
    await expect(clip).toBeFocused();
  };
  const query = async (q) => {
    const result = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return url.pathname === "/api/v1/videos" && url.searchParams.get("q") === q;
    });
    await search.fill(q);
    await search.press("Enter");
    const response = await result;
    assert.equal(response.status(), 200);
    return response.json();
  };
  await page.goto(base + "/videos", { waitUntil: "domcontentloaded" });
  await expect(page.getByText(/約 2 部影片/)).toBeVisible({ timeout: 30000 });
  await capture("setup");
  const started = page.waitForResponse((r) => r.url().endsWith("/videos/index"));
  await page.getByRole("button", { name: "建立影片索引", exact: true }).click();
  assert.equal((await started).status(), 202);
  await expect(tile).toHaveCount(2, { timeout: 30000 });
  await expect(clip.locator("img")).toHaveJSProperty("naturalWidth", 512);
  await capture("indexed");
  await preview();
  const broken = tile.filter({ hasText: "Playlist.mp4" });
  await broken.click();
  await expect(page.getByRole("dialog")).toContainText("無法解碼");
  const emptyHeight = (await page.getByRole("dialog").boundingBox()).height;
  await capture("decode-error");
  await page.keyboard.press("Escape");
  const visual = page.getByRole("checkbox", { name: "搜尋相似畫面" });
  await visual.uncheck();
  assert.equal((await query("Synthetic")).total, 1);
  await expect(tile).toHaveCount(1);
  await expect(clip).toContainText("檔名符合");
  assert.equal((await query("旅行")).total, 2);
  await expect(tile).toHaveCount(2);
  await expect(clip).toContainText("資料夾符合");
  const until = page.getByLabel("修改日期至");
  await until.focus();
  await until.fill("2000-01-01");
  await expect(page.getByText("沒有符合的影片")).toBeVisible();
  await expect(until).toBeFocused();
  await until.fill(day);
  await expect(tile).toHaveCount(2);
  await expect(until).toBeFocused();
  await expect(broken).toContainText("無法解碼影片");
  assert.ok(emptyHeight < 350, "A failed decode should not reserve space for a large player.");
  const dateBasis = page.getByRole("combobox", { name: "日期依據" });
  await dateBasis.focus();
  await dateBasis.selectOption("created");
  await expect(tile).toHaveCount(1);
  await expect(clip.locator("time")).toContainText("建立");
  await expect(dateBasis).toBeFocused();
  await query("Synthetic");
  await expect(dateBasis).toHaveValue("created");
  await expect(clip).toHaveCount(1);
  await capture("creation-date");
  await dateBasis.selectOption("best");
  await query("旅行");
  await expect(tile).toHaveCount(2);
  await expect(broken.locator("time")).toContainText("修改");
  await dateBasis.selectOption("modified");
  await visual.check();
  const negative = await query("海邊");
  assert.equal(negative.visual_status, "available");
  assert.equal(negative.current_embedded, 1);
  assert.equal(negative.total, 0);
  await expect(page.getByText("沒有符合的影片")).toBeVisible();
  const hits = {};
  for (const [colour, ms, label] of [
    ["blue", 2700, "相似畫面 · 00:02.7"], ["green", 1500, "相似畫面 · 00:01.5"], ["red", 300, "檔名符合 · 相似畫面 · 00:00.3"],
  ]) {
    const matched = await query(colour);
    assert.equal(matched.total, 1, colour);
    assert.equal(matched.items[0].matched_at_ms, ms, colour);
    assert.equal(matched.items[0].match, colour === "red" ? "name" : "visual");
    await expect(clip.locator(".film-match")).toHaveText(label);
    if (colour === "red") await capture("name-and-visual");
    await clip.click();
    await expect(dialog.locator(".film-playhead")).toContainText(label.slice(-7));
    await page.keyboard.press("Escape");
    hits[colour] = ms;
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/videos", { waitUntil: "domcontentloaded" });
  await expect(tile).toHaveCount(2, { timeout: 15000 });
  await expect(search).toBeVisible();
  await capture("mobile");
  await preview();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(failures, []);
  assert.equal(outside, 0);
  console.log("VIDEO-UI-SMOKE-OK", JSON.stringify({
    thumbnails: 3, indexed: 2, date: true, filename: true, folder: true, visual_candidates: negative.current_embedded,
    hits_ms: hits, negative_hits: negative.total, decode_error_shown: true, mobile_width: 390, unauthenticated: 401, outside,
  }));
} finally {
  await browser?.close();
  await server.close();
}
