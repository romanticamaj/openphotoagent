import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures";

test.use({ scenario: { photos: "library", library: true, organize: "by-content-12" } });

async function selectPhotos(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "選取照片", exact: true }).click();
  const photos = page.locator('[data-testid="photo-grid"] .tile');
  await photos.nth(0).click();
  await photos.nth(1).click();
  await expect(page.getByTestId("timeline-batch")).toContainText("已選 2 張");
}

test("[STUDIO-LOAD-002] 從樹狀導覽以外的快速鍵開啟功能也會載入進階翻譯", async ({ page }) => {
  const untranslated = /\b(?:ask|activity|batch|lightbox|onboarding|approval|firstLook|nav|viewer|photoDesk|errors|faces)\.[a-zA-Z_]+/;
  for (const panel of ["activity", "ask", "batch", "lightbox", "welcome"]) {
    await page.goto("/");
    await expect(page.locator(".tile").first()).toBeVisible();
    if (panel === "activity") {
      await page.keyboard.press("Control+j");
      await expect(page.locator(".activity-center")).toBeVisible();
    } else if (panel === "ask") {
      await page.keyboard.press("Control+i");
      await expect(page.getByRole("textbox", { name: "問點什麼" })).toBeFocused();
    } else if (panel === "batch") {
      await page.keyboard.press("Control+a");
      await expect(page.getByTestId("timeline-batch")).toContainText("已選");
    } else if (panel === "lightbox") {
      await page.locator(".tile").first().click();
      await expect(page.getByTestId("lightbox")).toBeVisible();
    } else {
      await page.goto("/welcome");
      await expect(page.getByRole("button", { name: /範例搜尋/ })).toBeVisible();
    }
    await expect(page.locator("body")).not.toContainText(untranslated);
    const attrs = await page.locator("[aria-label], [title]").evaluateAll((els) =>
      els.flatMap((el) => [el.getAttribute("aria-label"), el.getAttribute("title")]).join(" "));
    expect(attrs).not.toMatch(untranslated);
  }
});

test("[STUDIO-SETUP-001] 預設查詢可以用鍵盤切換，不發起線上搜尋或模型下載", async ({ page }) => {
  const unexpected: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.protocol.startsWith("http") && (url.hostname !== "127.0.0.1" || /\/(?:search|onboarding\/install|ask|jobs)$/.test(url.pathname))) unexpected.push(url.pathname);
  });
  await page.goto("/welcome");
  const button = page.getByRole("button", { name: /範例搜尋.*咖啡/ });
  await button.press("Enter");
  await expect(button).toBeFocused();
  await expect(page.locator(".sample [role=img]")).toHaveCount(1);
  await button.press("Space");
  await expect(page.locator(".sample [role=img]")).toHaveCount(12);
  expect(unexpected).toEqual([]);
});

test("[STUDIO-GRID-005] 窄視窗單一回憶保有縮圖與隱藏入口", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/v1/memories/on-this-day*", async (route) => route.fulfill({
    json: { scope: "day", today: "2026-01-04", groups: [
      { year: 2025, years_ago: 1, photos: [{ asset_id: "00000000-0000-0000-0000-000000000001" }], total: 1 },
    ] },
  }));
  await page.goto("/");
  // a memory that arrives after the photos are showing does not push them down: it waits behind a button;
  // one that is known before they show is in place. Either way the card is what is checked.
  const card = page.locator(".on-this-day");
  const pill = page.locator(".otd-pill");
  await expect(card.or(pill)).toBeVisible();
  if (await pill.isVisible()) await pill.click();
  await expect(card).toBeVisible();
  expect((await card.boundingBox())!.height).toBeLessThanOrEqual(96);
  await expect(card.locator(".on-this-day-tile")).toBeVisible();
  await card.locator("button").first().click();
  await expect(card).toHaveCount(0);
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`[VIEW-168] 回歸：晚到的「那年今日」按鈕不蓋住月份的張數（${viewport.width} px）`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.route("**/api/v1/memories/on-this-day*", async (route) => {
      await expect(page.locator(".desk-scroll img").first()).toBeVisible(); // the photos are here first
      await route.fulfill({ json: { scope: "month", today: "2026-01-04", groups: [{ year: 2025, years_ago: 1, photos: [{ asset_id: "00000000-0000-0000-0000-000000000001" }], total: 1 }] } });
    });
    await page.goto("/");
    const pill = page.locator(".otd-pill");
    await expect(pill).toBeVisible();
    await page.waitForTimeout(300); // it has settled
    const b = (await pill.boundingBox())!;
    const under = await page.locator(".desk-scroll").evaluate((box, r) => {
      const words = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      const hit: string[] = [];
      for (let n = words.nextNode(); n; n = words.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const q of range.getClientRects()) if (q.width && q.left < r.x + r.width && q.right > r.x && q.top < r.y + r.height && q.bottom > r.y) hit.push(n.textContent ?? "");
      }
      return hit;
    }, b);
    expect(under).toEqual([]);
  });
}

test.describe("small months share a row", () => {
  test.use({ scenario: { photos: "trip", library: true } });
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
    test(`[VIEW-171] 回歸：幾個月份共用一列時，「那年這個月」也不蓋住任何文字，出現時照片不動（${viewport.width} px）`, async ({ page }) => {
      await page.setViewportSize(viewport);
      let tiles: unknown;
      const places = () => page.locator(".desk-scroll [role=gridcell]").evaluateAll((els) => els.slice(0, 4).map((e) => e.getBoundingClientRect().toJSON()));
      await page.route("**/api/v1/memories/on-this-day*", async (route) => {
        await expect(page.locator(".desk-scroll img").first()).toBeVisible(); // the photos are here first
        await page.locator('[data-testid="photo-grid"][data-settled="true"]').waitFor();
        tiles = await places();
        await route.fulfill({ json: { scope: "month", today: "2026-01-04", groups: [{ year: 2025, years_ago: 1, photos: [{ asset_id: "00000000-0000-0000-0000-000000000001" }], total: 1 }] } });
      });
      await page.goto("/");
      const pill = page.locator(".otd-pill");
      await expect(pill).toBeVisible();
      await page.waitForTimeout(300); // it has settled
      const b = (await pill.boundingBox())!;
      expect(b.x >= 0 && b.x + b.width <= viewport.width).toBe(true);
      const under = await page.locator(".photo-desk").evaluate((box, r) => {
        const words = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        const hit: string[] = [];
        for (let n = words.nextNode(); n; n = words.nextNode()) {
          if (n.parentElement?.closest(".otd-pill, .visually-hidden, .sr-only")) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          for (const q of range.getClientRects()) if (q.width && q.left < r.x + r.width && q.right > r.x && q.top < r.y + r.height && q.bottom > r.y) hit.push(n.textContent ?? "");
        }
        return hit;
      }, b);
      expect(under).toEqual([]);
      expect(await places()).toEqual(tiles);
      if (process.env.OPAGENT_E2E_SHOTS) await page.screenshot({ path: `${process.env.OPAGENT_E2E_SHOTS}/otd-${viewport.width}.png` });
    });
  }
  test("[VIEW-171] 標題列最擠的時候（英文、有「找一個人」）按鈕也不和其他按鈕重疊", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.route("**/api/v1/faces/settings", async (route) => {
      const r = await route.fetch();
      await route.fulfill({ json: { ...(await r.json()), enabled: true } });
    });
    await page.route("**/api/v1/memories/on-this-day*", async (route) => {
      await expect(page.locator(".desk-scroll img").first()).toBeVisible();
      await route.fulfill({ json: { scope: "month", today: "2026-01-04", groups: [{ year: 2025, years_ago: 1, photos: [{ asset_id: "00000000-0000-0000-0000-000000000001" }], total: 1 }] } });
    });
    await page.goto("/?lang=en");
    await expect(page.locator(".desk-find")).toBeVisible();
    const pill = page.locator(".otd-pill");
    await expect(pill).toBeVisible();
    await page.waitForTimeout(300);
    const b = (await pill.boundingBox())!;
    const hit = await page.locator(".desk-tools > *").evaluateAll((els, r) => els.filter((e) => {
      const q = e.getBoundingClientRect();
      return q.left < r.x + r.width + 8 && q.right + 8 > r.x && q.top < r.y + r.height && q.bottom > r.y;
    }).map((e) => `${e.className || e.tagName} ${e.getBoundingClientRect().left}-${e.getBoundingClientRect().right}`), b);
    expect(hit, `pill ${b.x}-${b.x + b.width}`).toEqual([]);
  });
});

test("[ASK-COPY-005] 窄視窗保留工具列文字、草稿附件與原選取", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await selectPhotos(page);
  const batch = page.getByTestId("timeline-batch");
  const start = batch.getByRole("button", { name: "問 AI 整理" });
  const box = await batch.boundingBox();
  expect.soft(box!.width).toBeLessThanOrEqual(390);
  expect.soft(await batch.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect.soft(await start.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await start.click();
  await expect(page.getByRole("textbox", { name: "子資料夾名稱" })).toBeFocused();
  expect.soft(await page.locator(".ask-draft img").count()).toBe(2);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("ask-panel")).toHaveCount(0);
  await expect(start).toBeFocused();
  await expect(batch).toContainText("已選 2 張");
  await page.keyboard.press("Escape");
  await expect(batch).toHaveCount(0);
});

test("[ASK-COPY-006] 整理輔助從明確選取一路到待審閱，無核准請求", async ({ page }) => {
  const submissions: { context?: { scope: string; photo_ids: string[] } }[] = [];
  const writes: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path.endsWith("/ask") && r.method() === "POST") submissions.push(r.postDataJSON());
    if (r.method() === "POST" && /\/(?:approve|decide|apply|undo|decision)$/.test(path)) writes.push(path);
  });
  await selectPhotos(page);
  await page.getByTestId("timeline-batch").getByRole("button", { name: "問 AI 整理" }).click();
  await page.getByRole("textbox", { name: "子資料夾名稱" }).fill("京都");
  await page.getByRole("button", { name: "建立複製草稿" }).click();
  await expect(page.getByTestId("ask-plan-card")).toContainText("sorted/京都");
  expect(submissions).toHaveLength(1);
  expect(submissions[0].context?.scope).toBe("selection");
  expect(submissions[0].context?.photo_ids).toHaveLength(2);
  await page.getByRole("link", { name: "查看完整計畫" }).click();
  await expect(page.getByText(/內建.*複製草稿/)).toBeVisible();
  await expect(page.getByRole("button", { name: "核准並開始" })).toBeVisible();
  expect(writes).toEqual([]);
});

test("[ASK-VID-001] 影片問句只到本機索引，保留可調整的日期和關鍵字", async ({ page }) => {
  let sent = false;
  page.on("request", (r) => { if (r.url().endsWith("/api/v1/ask")) sent = true; });
  await page.goto("/");
  await expect(page.locator(".tile").first()).toBeVisible();
  await page.keyboard.press("Control+i");
  const input = page.getByRole("textbox", { name: "問點什麼" });
  await input.fill("找 2025 年的貓咪影片");
  await input.press("Enter");
  const panel = page.getByTestId("ask-panel");
  await expect(panel).toContainText("2025-12-31");
  await panel.getByRole("link", { name: /到影片頁/ }).click();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(/\/videos\?/);
  const query = new URL(page.url()).searchParams;
  expect([query.get("q"), query.get("from"), query.get("to")]).toEqual(["貓咪", "2025-01-01", "2025-12-31"]);
  expect(sent).toBe(false);
});

test("[SRCH-UI-094] 回歸：手機上點搜尋框會展開成整列，離開後回復；鍵盤仍到得了其他按鈕", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/search?q=mountain");
  const box = page.locator(".search-field input");
  await expect(box).toBeVisible();
  const width = async () => (await box.boundingBox())!.width;
  expect(await width()).toBeGreaterThanOrEqual(90); // 59 px showed two or three words
  await box.click();
  await expect.poll(width).toBeGreaterThanOrEqual(240);
  await expect(box).toBeFocused();
  await page.getByRole("button", { name: "清除搜尋" }).click(); // the box does not shrink under the press
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
  expect(await width()).toBeGreaterThanOrEqual(240);
  await page.keyboard.press("Shift+Tab"); // what made room is out of sight, not out of reach
  await expect(page.locator(".scope-toggle button").last()).toBeFocused();
  await expect.poll(width).toBeLessThan(200);
  await expect(page.locator(".topbar .nav-toggle")).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test.describe("手指", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("[SRCH-UI-095] 回歸：手機上送出搜尋後收起鍵盤與展開的搜尋框", async ({ page }) => {
    await page.goto("/");
    const box = page.locator(".search-field input");
    await box.tap();
    await box.fill("mountain");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/q=mountain/);
    await expect(box).not.toBeFocused();
    await expect(page.locator(".topbar .nav-toggle")).toBeInViewport();
    await expect.poll(async () => (await page.locator(".topbar .nav-toggle").boundingBox())!.width).toBeGreaterThanOrEqual(44);
  });
});
