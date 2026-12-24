import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "../fixtures";
import { snapshot, tree } from "../fsutil";

test.use({ scenario: { photos: "empty", videos: true } });

const UI = { "X-OPA-UI": "1" };

async function addClips(request: APIRequestContext) {
  const r = await request.post("/api/v1/sources", { data: { root_alias: "photos", sub_path: "clips" }, headers: UI });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()).id as string;
}

async function build(page: Page) {
  await page.goto("/videos");
  await page.getByRole("button", { name: "建立影片索引" }).click();
  await expect(page.getByRole("heading", { name: "4 部影片" })).toBeVisible({ timeout: 60_000 });
}

async function draft(page: Page) {
  await page.goto("/videos?q=" + encodeURIComponent("海邊"));
  await page.getByRole("checkbox", { name: /clip-01\.mp4/ }).check();
  await page.getByRole("button", { name: "複製 1 支影片…" }).click();
  await page.getByRole("radio", { name: "全部放在同一個資料夾" }).check();
  await page.getByRole("button", { name: "準備複製草稿" }).click();
  await expect(page).toHaveURL(/\/plans\//, { timeout: 30_000 });
}

test("[VID-E2E-001] 影片端到端：索引 → 用畫面搜尋 → 選取 → 準備 → 核准 → 檔案一致 → 復原", { tag: ["@critical"] }, async ({ page, request }) => {
  const t = tree();
  await addClips(request);
  const originals = snapshot(t.photos);
  const empty = snapshot(t.sorted);
  await build(page);

  // only the clip with a blue moment is a beach, and it is found by what is in the picture, not by its name
  await page.goto("/videos?q=" + encodeURIComponent("海邊"));
  await expect(page.getByRole("heading", { name: "1 部影片" })).toBeVisible();
  const tile = page.locator(".film-tile").first();
  await expect(tile).toContainText("clip-01.mp4");
  await expect(tile).toContainText(/相似畫面 · 00:03/);

  await draft(page);
  const plan = page.url();
  await expect(page.getByTestId("plan-summary")).toContainText("將複製 1 支影片到 1 個資料夾");
  expect(snapshot(t.sorted)).toEqual(empty); // a draft writes nothing

  await page.getByRole("button", { name: "核准並複製影片" }).click();
  await expect(page.getByTestId("done-title")).toHaveText("影片複製完成", { timeout: 30_000 });
  const copied = snapshot(t.sorted);
  const files = Object.keys(copied).filter((k) => copied[k] !== "dir");
  expect(files).toEqual(["clip-01.mp4"]);
  expect(copied["clip-01.mp4"].split(":")[0]).toBe(originals["clips/holiday/clip-01.mp4"].split(":")[0]);
  expect(snapshot(t.photos)).toEqual(originals); // content and modified time

  // the same again: said before anything is approved, and there is nothing to approve
  await draft(page);
  await expect(page.getByTestId("plan-summary")).toContainText("這 1 支影片都已經在目的地");
  await expect(page.getByRole("button", { name: "核准並複製影片" })).toHaveAttribute("aria-disabled", "true");

  await page.goto(plan);
  await page.getByRole("button", { name: "復原影片複製" }).click();
  await page.getByRole("button", { name: "確定復原" }).click();
  await expect(page.getByTestId("undone-title")).toBeVisible({ timeout: 30_000 });
  expect(snapshot(t.sorted)).toEqual(empty);
  expect(snapshot(t.photos)).toEqual(originals);
});

const at = (page: Page) => page.evaluate(() => document.querySelector("video")!.currentTime);
const size = (page: Page) => page.evaluate(() => { const v = document.querySelector("video")!; return [v.videoWidth, v.videoHeight]; });

test("[VID-E2E-002] 真的播放：從命中的時刻開始、章節、鍵盤，需要轉檔的也能播；原檔不變", async ({ page, request }) => {
  const t = tree();
  await addClips(request);
  const originals = snapshot(t.photos);
  await build(page);
  await page.goto("/videos?q=" + encodeURIComponent("海邊"));
  await page.locator(".film-tile").first().click();
  await expect(page.locator(".film-stage img")).toBeVisible(); // the still is there before anything is prepared
  await expect(page.locator(".film-start[data-asked=true]")).toBeVisible();
  await expect(page.locator(".film-start small")).toHaveCount(0); // a copy takes a moment: nothing to warn about
  const chapters = page.locator(".film-strip");
  const place = await chapters.boundingBox();
  await page.getByRole("button", { name: "從 00:03 播放" }).click();
  await page.waitForTimeout(150);
  expect(await chapters.boundingBox()).toEqual(place); // the progress lies over the picture
  const video = page.locator(".film-stage video[data-shown=true]");
  await expect(video).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => at(page)).toBeGreaterThan(3.2); // it plays, from the moment that matched
  expect(await at(page)).toBeLessThan(6);
  expect(await page.evaluate(() => document.querySelector("video")!.muted)).toBe(false); // the press on play allows it
  // the address carries no name, no id of the video and not the app's token
  const src = (await video.getAttribute("src"))!;
  expect(src).toMatch(/^\/api\/v1\/videos\/playback\/[\w-]{43}$/);
  const part = await request.get(src, { headers: { Range: "bytes=0-99" } });
  expect([part.status(), (await part.body()).length]).toEqual([206, 100]);

  await page.keyboard.press("Space");
  await expect.poll(() => page.evaluate(() => document.querySelector("video")!.paused)).toBe(true);
  await page.getByRole("group", { name: "跳到這個時間點" }).getByRole("button").first().click();
  expect(await at(page)).toBeCloseTo(0.6, 1);
  await page.keyboard.press("ArrowRight");
  expect(await at(page)).toBeCloseTo(3, 1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".film-tile").first()).toContainText("可以播放");

  // the copy is kept: opened again, the video is there without preparing
  await page.locator(".film-tile").first().click();
  await expect(video).toBeVisible();
  expect(await page.evaluate(() => document.querySelector("video")!.paused)).toBe(true);
  await page.keyboard.press("Escape");

  // MPEG-4 part 2 with MP3, which no browser plays, and an upright clip without sound
  for (const [name, w, h] of [["school clip-01", 640, 360], ["portrait", 360, 640]] as const) {
    await page.goto("/videos?q=" + encodeURIComponent(name));
    await page.locator(".film-tile").first().click();
    await page.getByRole("button", { name: /^從 .* 播放$/ }).click();
    await expect(video).toBeVisible({ timeout: 30_000 });
    expect(await size(page)).toEqual([w, h]);
    await page.keyboard.press("Escape");
  }
  expect(snapshot(t.photos)).toEqual(originals);
});

test.describe("手機", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("[VID-E2E-003] 手機上直式短片播放，畫面夠大、沒有鍵盤提示、不需橫向捲動", async ({ page, request }) => {
    await addClips(request);
    await build(page);
    await page.goto("/videos?q=portrait");
    await page.locator(".film-tile").first().tap();
    await page.getByRole("button", { name: /^從 .* 播放$/ }).tap();
    const video = page.locator(".film-stage video[data-shown=true]");
    await expect(video).toBeVisible({ timeout: 30_000 });
    const box = (await video.boundingBox())!;
    expect(box.height).toBeGreaterThan(400);
    await expect(page.locator(".film-keys")).toBeHidden();
    expect((await page.getByRole("button", { name: "關閉影片預覽" }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.getByRole("button", { name: "關閉影片預覽" }).tap();
    expect((await page.getByRole("button", { name: "管理索引" }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

test("[VID-E2E-004] 索引說得出已完成、略過與壞檔；日期、連續搜尋與選取", async ({ page, request }) => {
  await addClips(request);
  await build(page);
  // the broken file is there, last, and says what is wrong with it
  const names = page.locator(".film-filename");
  await expect(names).toHaveCount(4);
  await expect(names.last()).toHaveText("broken.mp4");
  await expect(page.locator(".video-pick").last()).toContainText("無法解碼，不能複製");
  await expect(page.getByText("1 個影片檔沒有收進來")).toBeVisible();

  const box = page.getByRole("searchbox");
  await box.click();
  await box.fill("2023年11月");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "3 部影片" })).toBeVisible(); // the broken one was made today
  await expect(box).toBeFocused();
  await page.getByRole("checkbox", { name: /portrait/ }).check();
  await box.fill("海邊");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "1 部影片" })).toBeVisible();
  await expect(page.getByText("其中 1 支不在目前的結果裡")).toBeVisible();
  await page.getByRole("checkbox", { name: /clip-01/ }).check();
  await expect(page.getByRole("button", { name: "複製 2 支影片…" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "複製 2 支影片…" })).toBeVisible();

  // everything is indexed: said before starting again
  await page.goto("/videos");
  await page.getByRole("button", { name: "管理索引" }).click();
  await expect(page.getByText(/4 部影片，3 部已有索引/)).toBeVisible();
});

test("[MOTION-063] 真的瀏覽器：換查詢時留下的影片滑過去，新出現的一張接一張；減少動態時直接到位", async ({ page, request }) => {
  await addClips(request);
  await build(page);
  // every animation of the results as it starts: which card, a slide or an entrance, and how long it waits
  const watch = () => page.evaluate(() => {
    const seen: { name: string; kind: string; delay: number }[] = [];
    (window as unknown as { seen: typeof seen }).seen = seen;
    const known = new Set<Animation>();
    const look = () => {
      for (const a of document.getAnimations()) {
        const e = a.effect as KeyframeEffect;
        const card = (e.target as Element | null)?.closest?.(".film-grid > *");
        if (known.has(a) || a instanceof CSSTransition || !card || card !== e.target) continue;
        known.add(a);
        seen.push({ name: card.querySelector(".film-filename")!.textContent!, kind: a instanceof CSSAnimation ? "enter" : "slide", delay: Number(e.getTiming().delay) });
      }
      requestAnimationFrame(look);
    };
    look();
  });
  const seen = () => page.evaluate(() => (window as unknown as { seen: { name: string; kind: string; delay: number }[] }).seen);
  const search = async (words: string, count: string) => {
    await page.getByRole("searchbox").fill(words);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: count })).toBeVisible();
  };
  await search("portrait", "1 部影片");
  await watch();
  await search("2023年11月", "3 部影片"); // portrait stays, two come in
  await expect.poll(async () => (await seen()).length).toBeGreaterThanOrEqual(2);
  const first = await seen();
  expect(first.filter((a) => a.name === "portrait.mov").every((a) => a.kind === "slide")).toBe(true);
  expect(first.filter((a) => a.kind === "enter").map((a) => a.delay).sort((a, b) => a - b)).toEqual([0, 24]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== "running")); // the slides above
  await page.emulateMedia({ reducedMotion: "reduce" });
  await watch();
  await search("portrait", "1 部影片");
  await search("2023年11月", "3 部影片");
  expect((await seen()).filter((a) => a.kind === "slide")).toEqual([]);
});
