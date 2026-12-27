import { expect, test } from "../fixtures";

// 「AI 問照片」 (10 §9): the side panel streams steps with their times, chips can be edited and re-run without
// re-parsing, cloud mode is always visible, and a machine without a GPU gets a way forward instead of an error.
test.describe("ask", () => {
  test.use({ scenario: { photos: "trip", library: true } });

  test("[ASK-SSE-004] 編輯條件 chips 後重跑：不重新解析問題，結果跟著變", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "✦ 問 AI" }).click();
    const panel = page.getByRole("complementary", { name: "問你的照片" });
    await panel.getByRole("textbox", { name: "問點什麼" }).fill("2023 年的照片");
    await panel.getByRole("textbox", { name: "問點什麼" }).press("Enter");
    await expect(panel.getByTestId("ask-photos-total")).toHaveText("找到 10 張");
    const steps = panel.getByTestId("ask-step");
    await expect(steps.first()).toContainText("理解問題");
    await expect(steps.nth(1)).toContainText(/搜尋照片.*\d+\.\d s/); // every tool step shows its time
    const chip = panel.getByRole("button", { name: /移除條件：日期/ });
    await expect(chip).toBeVisible();
    const sent: unknown[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/v1/ask")) sent.push(r.postDataJSON());
    });
    await chip.click();
    await panel.getByRole("button", { name: "以這些條件重新執行" }).click();
    await expect(panel.getByTestId("ask-photos-total").last()).toHaveText("找到 20 張");
    await expect(panel.getByTestId("ask-step").filter({ hasText: "使用你編輯的條件" })).toHaveCount(1);
    expect(sent.at(-1)).toMatchObject({ message: "2023 年的照片", filters: {} });
  });

  test("[ASK-UI-001] 空白面板顯示依圖庫資料產生的建議問題，點一下就問", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "✦ 問 AI" }).click();
    const panel = page.getByRole("complementary", { name: "問你的照片" });
    const chips = panel.getByRole("list", { name: "建議問題" }).getByRole("button");
    await expect(chips.filter({ hasText: "2024 年的照片" })).toHaveCount(1);
    await chips.filter({ hasText: "2024 年的照片" }).click();
    await expect(panel.getByTestId("ask-photos-total")).toHaveText("找到 10 張");
  });

  test("[ASK-PRV-001] 設定外部 endpoint 後，面板常駐雲端模式警示", async ({ page }) => {
    await page.goto("/settings/assistant");
    await page.getByRole("radio", { name: /外部 OpenAI 相容服務/ }).check();
    await page.getByRole("textbox", { name: "服務網址" }).fill("https://llm.example/v1");
    await page.getByRole("button", { name: "儲存" }).click();
    await expect(page.getByTestId("assistant-saved")).toBeVisible();
    await page.goto("/");
    await page.getByRole("button", { name: "✦ 問 AI" }).click();
    const panel = page.getByRole("complementary", { name: "問你的照片" });
    await expect(panel.getByTestId("ask-cloud-warning")).toContainText("照片影像不會送出");
    await expect(panel.getByTestId("ask-mode")).toHaveText("雲端");
  });
});

test.describe("ask on a machine without a GPU", () => {
  test.use({ scenario: { photos: "trip", library: true, hw: "no-gpu-linux" } });

  test("[ASK-PRV-005] 沒有 GPU：說明需要外部 endpoint 或較慢的本地模式，並給設定 CTA", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "✦ 問 AI" }).click();
    const panel = page.getByRole("complementary", { name: "問你的照片" });
    const advice = panel.getByTestId("ask-cpu-advice");
    await expect(advice).toContainText("外部服務");
    await expect(advice).toContainText("較慢的本地模式");
    await advice.getByRole("link", { name: "設定外部服務" }).click();
    await expect(page).toHaveURL(/\/settings\/assistant$/);
    await page.goBack();
    await panel.getByTestId("ask-cpu-advice").getByRole("button", { name: "使用較慢的本地模式" }).click();
    await expect(panel.getByTestId("ask-cpu-advice")).toHaveCount(0);
    await expect(panel.getByRole("textbox", { name: "問點什麼" })).toBeEnabled();
  });
});

test.describe("ask about one photo", () => {
  test.use({ scenario: { photos: "trip", library: true } });

  test("[ASK-UI-001] Lightbox「問這張」：建議問題用 metadata 回答", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("gridcell").first().click();
    const lb = page.getByTestId("lightbox");
    await lb.getByRole("button", { name: "資訊" }).click();
    const box = lb.getByRole("region", { name: "問這張" });
    await box.getByRole("button", { name: "這張是什麼時候拍的？" }).click();
    await expect(box.getByTestId("ask-answer")).toContainText(/拍攝於 20\d\d 年 \d+ 月 \d+ 日/);
  });
});

test.describe("ask shortcut", () => {
  test.use({ scenario: { photos: "trip", library: true } });

  test("[ASK-UI-002] ⌘I／Ctrl+I 開關問 AI；與活動抽屜（⌘J）互斥；關閉後焦點回到開啟它的地方", async ({ page }) => {
    await page.goto("/");
    const opener = page.getByRole("button", { name: "✦ 問 AI" });
    await opener.focus();
    await page.keyboard.press("Control+i");
    const panel = page.getByRole("complementary", { name: "問你的照片" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("textbox", { name: "問點什麼" })).toBeFocused();
    await page.keyboard.press("Control+j"); // Activity keeps ⌘J (ACT-005): opening it closes Ask
    await expect(page.getByRole("dialog", { name: "活動" })).toBeVisible();
    await expect(panel).toHaveCount(0);
    await page.keyboard.press("Control+i"); // and the reverse
    await expect(panel).toBeVisible();
    await expect(page.getByRole("dialog", { name: "活動" })).toHaveCount(0);
    await page.keyboard.press("Control+i");
    await expect(panel).toHaveCount(0);
    await expect(opener).toBeFocused();
  });
});

test.describe("the conversation", () => {
  test.use({ scenario: { photos: "trip", library: true } });

  test("[ASK-UI-083] 對話在關閉與重新整理後還在；回答裡的照片能打開，Esc 只關看圖器；追問接得上", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "✦ 問 AI" }).click();
    const panel = page.getByTestId("ask-panel");
    const box = panel.getByRole("textbox", { name: "問點什麼" });
    await box.fill("有幾張照片？");
    await box.press("Enter");
    await expect(panel.getByTestId("ask-answer")).toContainText(/共有 [\d,]+ 張/);
    const photo = panel.getByTestId("ask-photos").getByRole("button").nth(1);
    await photo.click();
    const viewer = page.getByTestId("lightbox");
    await expect(viewer).toBeVisible();
    expect(await page.evaluate(() => Boolean(document.elementFromPoint(innerWidth - 60, innerHeight / 2)?.closest('[data-testid="lightbox"]')))).toBe(true); // over the panel, not under it
    if (process.env.OPAGENT_E2E_SHOTS) await page.screenshot({ path: `${process.env.OPAGENT_E2E_SHOTS}/ask-viewer.png` });
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(photo).toBeFocused();
    await box.fill("那 2023 年的呢？");
    await box.press("Enter");
    await expect(panel.getByTestId("ask-user")).toHaveCount(2);
    await expect(panel.getByTestId("ask-answer")).toHaveCount(2);
    if (process.env.OPAGENT_E2E_SHOTS) await page.screenshot({ path: `${process.env.OPAGENT_E2E_SHOTS}/ask-thread.png` });
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await page.reload();
    await page.getByRole("button", { name: "✦ 問 AI" }).click();
    await expect(panel.getByTestId("ask-user")).toHaveCount(2);
    await panel.getByRole("button", { name: "新對話" }).click();
    await expect(panel.getByTestId("ask-user")).toHaveCount(0);
  });
});
