import { expect, test } from "../fixtures";

// geotagged photos on a real back end: found by where they were taken (ADR-0095)
test.use({ scenario: { photos: "trip", library: true } });

test("[SRCH-UI-103] 搜尋「台灣的照片」依拍攝位置找，可移除、可改用文字；換頁面再回來仍一樣", async ({ page, request }) => {
  await request.post("/__e2e/gps-library"); // Tokyo, Taipei, Paris, New York: 5 each, 2 without a position
  await page.goto("/search?q=" + encodeURIComponent("台灣的照片"));
  const chip = page.getByRole("list", { name: "篩選條件" }).getByText("地點：台灣");
  await expect(chip).toBeVisible();
  const note = page.getByTestId("place-note");
  await expect(note).toContainText("依拍攝位置");
  const there = Number((await page.getByTestId("result-count").textContent())!.replace(/\D/g, ""));
  expect(there).toBe(5);
  await expect(page.locator(".studio-results [role=gridcell]")).toHaveCount(there);
  if (process.env.OPAGENT_E2E_SHOTS) await page.screenshot({ path: `${process.env.OPAGENT_E2E_SHOTS}/place.png` });
  await page.getByRole("button", { name: "改用文字「台灣」搜尋" }).click();
  await expect(page).toHaveURL(/words=/);
  await expect(chip).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("台灣");
  await expect(chip).toHaveCount(0);
  await page.goBack();
  await expect(chip).toBeVisible();
  await page.getByRole("button", { name: "移除 地點：台灣" }).click();
  await expect(chip).toHaveCount(0);
});

test("[SRCH-UI-103] 沒有在那裡拍的照片時說出來，不列出整個圖庫", async ({ page, request }) => {
  await request.post("/__e2e/gps-library");
  await page.goto("/search?q=" + encodeURIComponent("韓國的照片"));
  await expect(page.getByText(/沒有位置在「韓國」的照片/)).toBeVisible();
  await expect(page.locator(".studio-results [role=gridcell]")).toHaveCount(0);
});

test("[ASK-UI-088] 問 AI 追問另一個地點後，搜尋頁找到一樣多張；手機上面板收起來", async ({ page, request }) => {
  await request.post("/__e2e/gps-library");
  await page.goto("/");
  await page.getByRole("button", { name: "✦ 問 AI" }).click();
  const panel = page.getByTestId("ask-panel");
  const field = panel.getByRole("textbox", { name: "問點什麼" });
  for (const q of ["在台北拍的照片有幾張？", "那東京呢？"]) {
    await field.fill(q);
    await field.press("Enter");
    await expect(panel.getByTestId("ask-assistant").last()).toContainText("共有 5 張");
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByRole("link", { name: "在搜尋頁看全部 5 張" }).last().click();
  await expect(panel).toBeHidden();
  await expect(page.getByText("地點：東京")).toBeVisible();
  await expect(page.getByTestId("result-count")).toContainText("5 張");
});

for (const first of [/^移除 地點/, /^移除 .*\d{4}/]) {
  test(`[SRCH-UI-108] 「去年在台北」依序移除兩個條件（先 ${first}），回到照片頁，不是空白查詢`, async ({ page, request }) => {
    await request.post("/__e2e/gps-library");
    await page.goto("/search?q=" + encodeURIComponent("去年在台北"));
    const chips = page.getByRole("list", { name: "篩選條件" }).getByRole("button");
    await expect(chips).toHaveCount(2);
    await page.getByRole("button", { name: first }).click();
    await expect(chips).toHaveCount(1);
    await chips.first().click();
    await expect(page).toHaveURL(/:\d+\/$/);
  });
}

test("[COL-UI-002] 複製對話框：依年月分資料夾，選項是圓的，計畫的路徑有年和月", async ({ page }) => {
  await page.goto("/search?q=&year=2024");
  await page.locator(".studio-results [role=gridcell]").first().click({ modifiers: ["Control"] });
  await page.getByRole("button", { name: "複製到資料夾…" }).click();
  const byDate = page.getByRole("radio", { name: "依年月分資料夾" });
  await byDate.check();
  const box = (await byDate.boundingBox())!;
  expect(Math.abs(box.width - box.height)).toBeLessThan(1);
  await page.getByRole("button", { name: "建立計畫" }).click();
  await expect(page.getByTestId("plan-tree")).toContainText(/sorted\/2024\/2024-\d\d/, { timeout: 30_000 });
});
