import { expect, test } from "../fixtures";

const shots = process.env.OPAGENT_E2E_SHOTS;

test("[IMP-014] 匯入：先看資料夾內容，加入後自動分析，完成後知道下一步，原檔不動", async ({ page }) => {
  await page.goto("/import");
  await page.getByRole("button", { name: "photos" }).click();
  await page.getByRole("button", { name: "trip", exact: true }).click();
  const pane = page.getByTestId("folder-preview");
  await expect(pane.getByText("張照片")).toBeVisible();
  await expect(pane.getByRole("img").first()).toBeVisible();
  await expect(pane).toContainText("不會修改");
  if (shots) await page.screenshot({ path: `${shots}/import.png` });
  await page.getByRole("button", { name: "加入圖庫並開始分析" }).click();
  await expect(page).toHaveURL(/\/$/);
  const dock = page.getByTestId("progress-dock");
  await expect(dock).toBeVisible();
  if (shots) {
    await page.waitForTimeout(1800);
    await page.screenshot({ path: `${shots}/analyzing.png` });
  }
  await expect(dock).toContainText("分析完成", { timeout: 30_000 });
  await expect(page.getByRole("gridcell").first()).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/done.png` });
  await dock.getByRole("link", { name: "整理到資料夾" }).click();
  await expect(page).toHaveURL(/\/organize$/);
  const files = await (await page.request.get("/__e2e/tree")).json();
  expect(Object.keys(files).some((f) => f.startsWith("sorted/"))).toBe(false);
  await page.getByRole("link", { name: "分類", exact: true }).click();
  await expect(page.getByTestId("explore-summary")).toContainText("20");
  const chips = page.getByRole("region", { name: "類別" }).getByRole("button"); // the row is titled 類別 since IMP-038
  await chips.first().click();
  await expect(page.locator(".explore-tile").first()).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/explore.png` });
  await page.locator(".explore-tile").first().click();
  await page.keyboard.press("i");
  await expect(page.getByTestId("ai-caption")).not.toBeEmpty();
  await expect(page.getByTestId("ai-tags").getByRole("listitem").first()).toBeVisible();
});

test("[ACT-032] 手機：加入資料夾後，在照片頁看得到分析完成，並能從那裡開始整理", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/import");
  await page.getByRole("button", { name: "photos" }).click();
  await page.getByRole("button", { name: "trip", exact: true }).click();
  await page.getByRole("button", { name: "加入圖庫並開始分析" }).click();
  await expect(page).toHaveURL(/\/$/);
  const card = page.getByTestId("progress-dock").filter({ hasText: "分析完成" });
  await expect(card).toBeVisible({ timeout: 30_000 });
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  if (shots) await page.screenshot({ path: `${shots}/phone-done.png` });
  await card.getByRole("link", { name: "整理到資料夾" }).click();
  await expect(page).toHaveURL(/\/organize$/);
  await expect(card).toHaveCount(0); // it has said what it had to say
});

test("[IMP-014] 圖庫是空的時候，照片頁直接帶去匯入", async ({ page }) => {
  await page.request.post("/api/v1/sources", { data: { root_alias: "sorted", sub_path: "" } });
  await page.goto("/");
  await page.getByRole("link", { name: "匯入照片" }).click();
  await expect(page).toHaveURL(/\/import$/);
});
