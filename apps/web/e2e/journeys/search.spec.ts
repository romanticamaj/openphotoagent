import type { Page, Request } from "@playwright/test";
import { expect, test } from "../fixtures";

// a scanned library organized by content: captions "a <category> photo", one tag per photo
test.use({ scenario: { photos: "library", library: true, organize: "by-content-12" } });

async function apiSearch(page: Page, body: Record<string, unknown>) {
  return (await (await page.request.post("/api/v1/search", { data: body })).json()) as { total: number; items: Array<{ matched_by: string[] }> };
}

test("[E2E-S-001] 關鍵字 + facet：結果數與 API 一致；chips 可移除", { tag: ["@critical"] }, async ({ page }) => {
  await page.goto("/");
  const box = page.getByRole("searchbox", { name: "搜尋照片" });
  await box.fill("photo");
  await box.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=photo/);
  const count = page.getByTestId("result-count");
  const all = await apiSearch(page, { q: "photo" });
  await expect(count).toHaveText(`${all.total} 張`);
  // add a tag chip from the facet list
  const tagFacet = page.getByRole("group", { name: "標籤" }).getByRole("button").first();
  const tag = (await tagFacet.getAttribute("data-value"))!;
  await tagFacet.click();
  const withTag = await apiSearch(page, { q: "photo", filters: { tags_all: [tag] } });
  await expect(count).toHaveText(`${withTag.total} 張`);
  // and a year
  await page.getByRole("group", { name: "年份" }).getByRole("button", { name: /^2024/ }).click();
  const withYear = await apiSearch(page, { q: "photo", filters: { tags_all: [tag], taken_from: "2024-01-01", taken_to: "2024-12-31" } });
  await expect(count).toHaveText(`${withYear.total} 張`);
  const chips = page.getByRole("list", { name: "篩選條件" });
  await expect(chips.getByRole("listitem")).toHaveCount(2);
  await chips.getByRole("button", { name: `移除 ${tag}` }).click();
  await chips.getByRole("button", { name: "移除 2024" }).click();
  await expect(chips.getByRole("listitem")).toHaveCount(0);
  await expect(count).toHaveText(`${all.total} 張`);
});

test("[E2E-S-002] 以文搜圖：英文描述的結果標示 matched_by=image_vector", async ({ page }) => {
  await page.goto("/search?q=a%20cat%20sleeping%20on%20a%20sofa");
  const hits = page.getByTestId("search-result");
  await expect(hits.first()).toBeVisible({ timeout: 30_000 });
  const vec = hits.filter({ has: page.locator('[data-matched~="image_vector"]') });
  await expect(vec.first()).toBeVisible();
  // the reason is said once above the grid when every hit shares it, per tile otherwise (ADR-0081)
  await expect(page.getByTestId("matched-all").or(vec.first().getByText("以文搜圖")).first()).toContainText("以文搜圖");
});

test("[E2E-S-003] 建索引中：橫幅「已可搜尋 X / Y 張」", async ({ page, request }) => {
  const r = await (await request.post("/__e2e/drop-embeddings", { data: { keep: 0.41 } })).json();
  await page.goto("/search?q=photo");
  await expect(page.getByTestId("index-banner")).toHaveText(`已可搜尋 ${r.searchable} / ${r.total} 張（以文搜圖）`);
});

for (const [where, viewport] of [["桌機", { width: 1280, height: 800 }], ["手機", { width: 390, height: 844 }]] as const) {
  test(`[SRCH-UI-096] 回歸：換一個查詢時，佔位格就在結果會出現的高度，格線不跳（${where}）`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/search?q=photo");
    await expect(page.getByTestId("search-result").first()).toBeVisible();
    await page.route("**/api/v1/search", async (r) => {
      await new Promise((done) => setTimeout(done, 400)); // long enough for the placeholders to show
      await r.continue();
    });
    // where the first row begins, on every frame that is painted
    await page.evaluate(() => {
      const seen: Array<[string, number]> = [];
      (window as unknown as { seen: typeof seen }).seen = seen;
      const look = () => {
        const wait = document.querySelector('[data-testid="search-skeleton"]');
        const grid = document.querySelector('.studio-results [role="grid"]');
        const at = wait ?? (grid?.querySelector('[role="gridcell"]') ? grid : null);
        if (at) seen.push([wait ? "waiting" : "photos", Math.round(at.getBoundingClientRect().top)]);
        requestAnimationFrame(look);
      };
      look();
    });
    const box = page.getByRole("searchbox", { name: "搜尋照片" });
    await box.fill("beach");
    await box.press("Enter");
    await expect(page.getByTestId("search-skeleton")).toBeVisible();
    await expect(page.getByTestId("search-skeleton")).toHaveCount(0);
    await expect(page.getByTestId("search-result").first()).toBeVisible();
    await page.waitForTimeout(300);
    const seen = await page.evaluate(() => (window as unknown as { seen: Array<[string, number]> }).seen);
    expect(new Set(seen.map(([what]) => what))).toEqual(new Set(["waiting", "photos"]));
    const tops = seen.map(([, top]) => top);
    expect(Math.max(...tops) - Math.min(...tops), JSON.stringify([...new Set(seen.map(String))])).toBeLessThanOrEqual(2);
  });
}

test("[MOTION-067] 真的瀏覽器：這次的結果上方多一列時，照片從佔位格的位置滑下去；減少動態時直接到位", async ({ page }) => {
  await page.goto("/search?q=photo");
  await expect(page.getByTestId("search-result").first()).toBeVisible();
  await page.route("**/api/v1/search", async (r) => {
    const answer = await r.fetch();
    await new Promise((done) => setTimeout(done, 400)); // long enough for the placeholders to show
    await r.fulfill({ response: answer, json: { ...(await answer.json()), suggest: [{ q: "sea", n: 3 }] } }); // one row more than the last answer had
  });
  const search = async (words: string) => {
    await page.evaluate(() => {
      const seen = { waiting: 0, from: [] as string[] };
      (window as unknown as { seen: typeof seen }).seen = seen;
      const known = new Set<Animation>();
      const look = () => {
        const wait = document.querySelector('[data-testid="search-skeleton"]');
        if (wait) seen.waiting = Math.round(wait.getBoundingClientRect().top);
        const grid = document.querySelector('.studio-results [role="grid"]');
        for (const a of grid?.getAnimations() ?? []) {
          if (known.has(a) || a instanceof CSSTransition || a instanceof CSSAnimation) continue; // only the slide script starts
          known.add(a);
          seen.from.push(String((a.effect as KeyframeEffect).getKeyframes()[0].transform));
        }
        requestAnimationFrame(look);
      };
      look();
    });
    const box = page.getByRole("searchbox", { name: "搜尋照片" });
    await box.fill(words);
    await box.press("Enter");
    await expect(page.getByTestId("search-skeleton")).toBeVisible();
    await expect(page.getByTestId("suggest-more")).toBeVisible();
    await page.waitForFunction(() => document.querySelector('.studio-results [role="grid"]')!.getAnimations().every((a) => a.playState !== "running"));
    const top = await page.locator('.studio-results [role="grid"]').evaluate((el) => Math.round(el.getBoundingClientRect().top));
    return { ...(await page.evaluate(() => (window as unknown as { seen: { waiting: number; from: string[] } }).seen)), top };
  };
  const moved = await search("beach");
  expect(moved.top - moved.waiting).toBeGreaterThan(20); // the row that is new
  expect(moved.from).toHaveLength(1);
  expect(Math.abs(Number.parseFloat(moved.from[0].slice("translateY(".length)) - (moved.waiting - moved.top)), JSON.stringify(moved)).toBeLessThanOrEqual(2);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/search?q=photo");
  await expect(page.getByTestId("search-result").first()).toBeVisible();
  expect((await search("beach")).from).toEqual([]);
});

test.describe("big library", () => {
  test.use({ scenario: { photos: "library", library: true, organize: "by-content-12" } });

  test("[E2E-SEL-001] ⌘A 選全部結果：「已選 3,214 張」，送出的是 query handle", async ({ page, request }) => {
    await request.post("/__e2e/bulk-library", { data: { n: 3214, tag: "beach" } });
    await page.goto("/search?q=beach");
    // the 30 library photos join through the vector top-K (ADR-0005); the 2022 facet narrows to the bulk set
    await page.getByRole("group", { name: "年份" }).getByRole("button", { name: /^2022/ }).click();
    await expect(page.getByTestId("result-count")).toHaveText("3,214 張");
    expect(await page.getByTestId("search-result").count()).toBeLessThan(3214); // only part is rendered
    let body: Record<string, unknown> | null = null;
    page.on("request", (r: Request) => {
      if (r.url().endsWith("/api/v1/selections") && r.method() === "POST") body = r.postDataJSON();
    });
    await page.getByTestId("search-result").first().click({ modifiers: ["Shift"] }); // focus the results without opening
    await page.keyboard.press("ControlOrMeta+a");
    await expect(page.getByTestId("batch-bar")).toContainText("已選 3,214 張");
    await page.getByTestId("batch-bar").getByRole("button", { name: "標籤與類別…" }).click(); // ADR-0056 addendum 1
    await page.getByTestId("batch-bar").getByRole("combobox", { name: "類別" }).selectOption({ label: "旅行" });
    await page.getByTestId("batch-bar").getByRole("button", { name: "套用類別" }).click();
    await expect(page.getByRole("status").filter({ hasText: "已更新 3,214 張" })).toBeVisible({ timeout: 60_000 });
    expect(body).not.toBeNull();
    expect(body!).toHaveProperty("query");
    expect(body!).not.toHaveProperty("asset_ids");
  });
});

test("[SRCH-UI-011] 回歸：滑鼠點一下結果就打開照片；已經在選取時，點一下是加選（驗證第 2 輪）", async ({ page }) => {
  await page.goto("/search?q=photo");
  const hits = page.getByTestId("search-result");
  await expect(hits.nth(2)).toBeVisible();
  await hits.nth(1).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await hits.nth(0).click({ modifiers: ["Control"] });
  await hits.nth(2).click();
  await expect(page.getByTestId("batch-bar")).toContainText("已選 2 張");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("[E2E-SEL-002] Shift 範圍選取 → 標籤、類別寫 review；「移到資料夾」產生計畫並導到核准頁", async ({ page, request }) => {
  await page.goto("/search?q=photo");
  const hits = page.getByTestId("search-result");
  await expect(hits.nth(9)).toBeVisible();
  await hits.nth(0).click({ modifiers: ["Shift"] });
  await hits.nth(9).click({ modifiers: ["Shift"] });
  const bar = page.getByTestId("batch-bar");
  await expect(bar).toContainText("已選 10 張");
  const ids = await hits.evaluateAll((els) => els.slice(0, 10).map((e) => e.getAttribute("data-asset")!));
  // tag
  await bar.getByRole("button", { name: "標籤與類別…" }).click(); // the fields' popover (ADR-0056 addendum 1)
  await bar.getByRole("textbox", { name: "標籤" }).fill("家庭旅行");
  await bar.getByRole("button", { name: "加上標籤" }).click();
  await expect(page.getByRole("status").filter({ hasText: "已更新 10 張" })).toBeVisible();
  // category
  await bar.getByRole("combobox", { name: "類別" }).selectOption({ label: "動物" });
  await bar.getByRole("button", { name: "套用類別" }).click();
  await expect(page.getByRole("status").filter({ hasText: "已更新 10 張" })).toBeVisible();
  for (const id of ids) {
    await expect.poll(async () => (await (await request.get(`/api/v1/assets/${id}`)).json()).human_label?.category).toBe("pets");
  }
  // move to folder → a draft plan, then the approval page
  // it copies by default, and says so (audit round 57: 「移到」 contradicted 整理's 「複製，原檔不動」)
  await bar.getByRole("button", { name: "複製到資料夾…" }).click();
  const dlg = page.getByRole("dialog", { name: "複製到資料夾" });
  await dlg.getByLabel("子資料夾").fill("精選");
  await dlg.getByRole("button", { name: "建立計畫" }).click();
  await expect(page).toHaveURL(/\/plans\//);
  await expect(page.getByTestId("plan-summary")).toHaveText(/^將複製 10 張到 1 個資料夾/);
});

test.describe("planner chips", () => {
  test.use({ scenario: { photos: "library", library: true } });

  test("[SRCH-PLAN-018] 自然語言日期變成可移除的 chip：結果數與 API 一致，移除後重跑", async ({ page, request }) => {
    await request.post("/__e2e/bulk-library", { data: { n: 3214, tag: "beach" } }); // hourly from 2022-01-01
    await page.goto(`/search?q=${encodeURIComponent("2022 年 3 月")}`);
    const chips = page.getByRole("list", { name: "篩選條件" });
    const date = chips.getByRole("listitem").filter({ hasText: "2022-03" });
    await expect(date).toBeVisible();
    const api = await (
      await request.post("/api/v1/search", { data: { q: "", filters: { taken_from: "2022-03-01", taken_to: "2022-04-01" }, limit: 1 } })
    ).json();
    expect(api.total).toBe(31 * 24); // March 2022, one photo per hour
    await expect(page.getByTestId("result-count")).toContainText(api.total.toLocaleString("en-US"));
    await date.getByRole("button").click(); // remove the chip: the query runs again without it
    await expect(date).toHaveCount(0);
    await expect(page.getByTestId("result-count")).not.toContainText(api.total.toLocaleString("en-US"));
  });
});

test("[SRCH-UI-026] 回歸：批次 ★ 復原後焦點回到 ★，在頁面任何地方按 Esc 都會取消選取（驗證第 55 輪）", async ({ page }) => {
  await page.goto("/search?q=photo");
  const hits = page.getByTestId("search-result");
  await hits.nth(0).click({ modifiers: ["ControlOrMeta"] });
  await hits.nth(1).click({ modifiers: ["ControlOrMeta"] });
  const bar = page.getByTestId("batch-bar");
  await expect(bar).toContainText("已選 2 張");
  const star = bar.getByRole("button", { name: "加入收藏" });
  await star.click();
  await bar.getByRole("button", { name: "復原" }).click();
  await expect(bar.getByText("已復原 2 張")).toBeVisible();
  await expect(star).toBeFocused();
  await page.locator("body").click({ position: { x: 5, y: 5 } }); // somewhere that is not the results
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
});

test("[SRCH-UI-027] 回歸：「複製到資料夾」說原檔不動、打開時焦點在對話框裡、Esc 回到按鈕（驗證第 58 輪）", async ({ page }) => {
  await page.goto("/search?q=photo");
  await page.getByTestId("search-result").nth(0).click({ modifiers: ["ControlOrMeta"] });
  const trigger = page.getByTestId("batch-bar").getByRole("button", { name: "複製到資料夾…" });
  await trigger.click();
  const dlg = page.getByRole("dialog", { name: "複製到資料夾" });
  await expect(dlg).toContainText("原檔不動");
  await expect.poll(() => dlg.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test.describe("motion of the results", () => {
  test.use({ scenario: { photos: "library", library: true, organize: "by-content-12" } });

  /** Where the first photo is on the screen, frame by frame, while `act` happens. */
  async function track(page: import("@playwright/test").Page, act: () => Promise<void>) {
    await page.evaluate(() => {
      const w = window as unknown as { __y: number[]; __on: boolean };
      w.__y = [];
      w.__on = true;
      // what was painted: read in the task after the frame, when its resize observers have had their say
      const after = new MessageChannel();
      after.port1.onmessage = () => {
        const g = document.querySelector('[data-testid="search-result"]');
        if (g) w.__y.push(Math.round(g.getBoundingClientRect().y));
        if (w.__on) requestAnimationFrame(f);
      };
      const f = () => after.port2.postMessage(0);
      requestAnimationFrame(f);
    });
    await act();
    await page.waitForTimeout(600);
    return page.evaluate(() => { const w = window as unknown as { __y: number[]; __on: boolean }; w.__on = false; return w.__y; });
  }

  test("[MOTION-069] 選取照片時，照片留在原處：選取列出現、變高、消失都不推動格線", async ({ page }) => {
    await page.goto("/search?q=photo");
    const cells = page.getByTestId("search-result");
    await expect(cells).toHaveCount(30);
    await page.waitForTimeout(700); // the entrance is over
    const y = await track(page, async () => {
      await cells.nth(0).click({ modifiers: ["Control"] });
      await expect(page.getByTestId("batch-bar")).toBeVisible();
      await page.waitForTimeout(300);
      await cells.nth(1).click({ modifiers: ["Control"] });
      await page.waitForTimeout(300);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("batch-bar")).toHaveCount(0);
    });
    expect(Math.max(...y) - Math.min(...y)).toBeLessThanOrEqual(2);
  });

  test("[MOTION-070] 換查詢後兩次都有的照片不重新進場", async ({ page }) => {
    await page.goto("/search?q=photo");
    await expect(page.getByTestId("search-result")).toHaveCount(30);
    await page.waitForTimeout(700);
    const box = page.getByRole("search").getByRole("combobox").or(page.getByRole("search").getByRole("searchbox")).first();
    await box.fill("art");
    await box.press("Enter");
    await expect(page).toHaveURL(/q=art/);
    await expect(page.getByTestId("search-result").first()).toBeVisible();
    expect(await page.locator('[data-testid="search-result"][data-enter]').count()).toBeLessThanOrEqual(2);
  });
});

test("[MOTION-073] 回歸：第一次打開照片不停住：游標到照片上時，看圖器的程式就先載入", async ({ page }) => {
  await page.goto("/");
  const tile = page.locator('[role="gridcell"]').first();
  await expect(tile).toBeVisible();
  await page.waitForLoadState("networkidle");
  const code = page.waitForRequest(/\/assets\/Lightbox-.*\.js/, { timeout: 3_000 });
  await tile.hover();
  await code; // before any press: the transition waited for it with the page frozen
  await page.waitForTimeout(300);
  const longest = page.evaluate(() => new Promise<number>((done) => {
    let last = performance.now(), worst = 0;
    const end = last + 900;
    const f = (now: number) => { worst = Math.max(worst, now - last); last = now; if (now < end) requestAnimationFrame(f); else done(worst); };
    requestAnimationFrame((now) => { last = now; requestAnimationFrame(f); });
  }));
  await tile.click();
  await expect(page.getByTestId("lightbox")).toBeVisible();
  const ms = await longest;
  test.info().annotations.push({ type: "longest frame", description: `${Math.round(ms)} ms` });
  // it stood still for 317 ms: React shows a component that is loaded late no sooner than 300 ms after its placeholder
  expect(ms).toBeLessThan(290);
});

test("[MOTION-074] 回歸：一載入就點第一張照片，頁面也不停住（手機沒有「游標移到照片上」）", async ({ page }) => {
  await page.goto("/");
  const tile = page.locator('[role="gridcell"]').first();
  await expect(tile).toBeVisible();
  const ms = await tile.evaluate((el) => new Promise<number>((done) => {
    let last = 0, worst = 0, end = 0;
    const f = (now: number) => {
      worst = Math.max(worst, now - last);
      last = now;
      if (now < end) requestAnimationFrame(f);
      else done(worst);
    };
    requestAnimationFrame((now) => {
      last = now;
      end = now + 1200;
      requestAnimationFrame(f);
      (el as HTMLElement).focus({ preventScroll: true });
      (el as HTMLElement).click(); // in the same frame: nothing had the time to arrive
    });
  }));
  await expect(page.getByTestId("lightbox")).toBeVisible();
  test.info().annotations.push({ type: "longest frame", description: `${Math.round(ms)} ms` });
  expect(ms).toBeLessThan(290);
});

test.describe("choosing results on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("[SRCH-UI-109] 手機上搜尋結果可以選取：按「選取照片」後點選，再按一次結束", async ({ page }) => {
    await page.goto("/search?q=photo");
    const cells = page.getByTestId("search-result");
    await expect(cells.first()).toBeVisible();
    await page.getByRole("button", { name: "選取照片" }).tap();
    await cells.nth(0).tap();
    await cells.nth(1).tap();
    await expect(page.getByTestId("lightbox")).toHaveCount(0);
    await expect(page.getByTestId("batch-bar")).toContainText("2");
    // at hand wherever the page is: with the bar, not at the top of the results
    await cells.nth(20).scrollIntoViewIfNeeded();
    const done = page.getByTestId("batch-bar").getByRole("button", { name: "完成選取" });
    await expect(done).toBeInViewport();
    await done.tap();
    // Escape leaves choosing too, not only what was chosen
    await page.getByRole("button", { name: "選取照片" }).tap();
    await cells.nth(20).tap();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "選取照片" })).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("batch-bar")).toHaveCount(0);
    await cells.nth(20).tap();
    await expect(page.getByTestId("lightbox")).toBeVisible();
  });
});
