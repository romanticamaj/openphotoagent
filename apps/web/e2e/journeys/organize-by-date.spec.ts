import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "../fixtures";
import { countFiles, snapshot, tree } from "../fsutil";

test("[E2E-B-001] 依日期端到端：選資料夾 → 依日期 → 預設輸出 → 預覽 → 核准 → 完成 → 復原", { tag: ["@critical"] }, async ({ page }) => {
  const t = tree();
  const photosBefore = snapshot(t.photos);
  const sortedBefore = snapshot(t.sorted);

  await page.goto("/organize"); // 04 §8.1: photos is the home page; organize has its own route
  // 1. choose a folder inside an allowed root
  await page.getByText("圖庫以外的資料夾…").click(); // the folder tree is folded on 整理 (ADR-0044)
  await page.getByRole("button", { name: "photos" }).click();
  await page.getByRole("button", { name: "trip", exact: true }).click();
  await page.getByRole("button", { name: "選擇此資料夾" }).click();
  // 2. method: by date
  await page.getByRole("radio", { name: /依日期/ }).check();
  // 3. default output location is the writable root
  await expect(page.getByTestId("output-target")).toHaveText("sorted");
  await page.getByRole("button", { name: "預覽" }).click();

  // 4. plan summary sentence
  const summary = page.getByTestId("plan-summary");
  await expect(summary).toHaveText(/^將複製 20 張到 \d+ 個資料夾，原檔不動。可隨時復原$/, { timeout: 30_000 });
  const folders = Number((await summary.textContent())!.match(/到 (\d+) 個/)![1]);

  // 5. approve -> completed
  await page.getByRole("button", { name: "核准並開始" }).click();
  await expect(page.getByTestId("done-title")).toHaveText("整理完成", { timeout: 30_000 });

  const after = snapshot(t.sorted);
  const files = Object.keys(after).filter((k) => after[k] !== "dir");
  expect(files).toHaveLength(20);
  for (const f of files) expect(f).toMatch(/^\d{4}\/\d{4}-\d{2}\/IMG_\d{4}\.jpg$/);
  expect(new Set(files.map((f) => f.split("/").slice(0, 2).join("/"))).size).toBe(folders);
  expect(snapshot(t.photos)).toEqual(photosBefore); // originals: content + mtime unchanged

  // 6. undo -> output folder back to the pre-apply state
  await page.getByRole("button", { name: "復原" }).click();
  await page.getByRole("button", { name: "確定復原" }).click(); // undo states what it will do and asks first (ADR-0081)
  await expect(page.getByTestId("undone-title")).toHaveText("已復原", { timeout: 30_000 });
  expect(snapshot(t.sorted)).toEqual(sortedBefore);
  expect(snapshot(t.photos)).toEqual(photosBefore);
});

test("[E2E-B-011] 回歸：復原時畫面上的張數跟著磁碟走，不是停在 0", async ({ page, request }) => {
  const files = () => countFiles(tree().sorted); // read while the undo removes files and folders
  await page.goto("/organize");
  await page.getByText("圖庫以外的資料夾…").click();
  await page.getByRole("button", { name: "photos" }).click();
  await page.getByRole("button", { name: "trip", exact: true }).click();
  await page.getByRole("button", { name: "選擇此資料夾" }).click();
  await page.getByRole("radio", { name: /依日期/ }).check();
  await page.getByRole("button", { name: "預覽" }).click();
  const before = files();
  await page.getByRole("button", { name: "核准並開始" }).click({ timeout: 30_000 });
  await expect(page.getByTestId("done-title")).toHaveText("整理完成", { timeout: 30_000 });
  expect((await request.post("/__e2e/slow", { data: { apply_throttle_s: 0.3 } })).ok()).toBeTruthy();
  await page.getByRole("button", { name: "復原" }).click();
  await page.getByRole("button", { name: "確定復原" }).click();
  const seen = new Set<number>();
  await expect.poll(async () => {
    const text = await page.getByTestId("undo-count").textContent({ timeout: 1000 }).catch(() => null);
    const n = Number(text?.match(/已復原 (\d+)／20/)?.[1] ?? NaN);
    if (n > 0 && n < 20) {
      expect(before + 20 - files()).toBeGreaterThanOrEqual(n); // read after the page: it never claims more than is true
      seen.add(n);
    }
    return seen.size;
  }, { timeout: 15_000, intervals: [150] }).toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId("undone-title")).toHaveText("已復原", { timeout: 30_000 });
  expect(files()).toBe(before);
});

test("[ORG-UI-117] 同名的檔案擋住資料夾：說出哪些檔案、為什麼；移開後重試是一份要再核准的計畫", async ({ page }) => {
  const t = tree();
  const block = join(t.sorted, "2023");
  writeFileSync(block, "in the way");
  await page.goto("/organize");
  await page.getByText("圖庫以外的資料夾…").click();
  await page.getByRole("button", { name: "photos" }).click();
  await page.getByRole("button", { name: "trip", exact: true }).click();
  await page.getByRole("button", { name: "選擇此資料夾" }).click();
  await page.getByRole("radio", { name: /依日期/ }).check();
  await page.getByRole("button", { name: "預覽" }).click();
  await page.getByRole("button", { name: "核准並開始" }).click();
  const problems = page.getByRole("region", { name: "沒有整理的檔案" });
  await expect(problems).toContainText("目的地不能使用", { timeout: 60_000 });
  await expect(problems).toContainText(/photos\/trip\/.+/);
  if (process.env.OPAGENT_E2E_SHOTS) await page.screenshot({ path: `${process.env.OPAGENT_E2E_SHOTS}/plan-problems.png`, fullPage: true });
  rmSync(block);
  const before = countFiles(t.sorted);
  await problems.getByRole("button", { name: /^重試這 \d+ 個檔案$/ }).click();
  await expect(page.getByRole("button", { name: "核准並開始" })).toBeVisible();
  expect(countFiles(t.sorted)).toBe(before); // nothing is written before the approval
  await page.getByRole("button", { name: "核准並開始" }).click();
  await expect(page.getByTestId("done-title")).toBeVisible({ timeout: 60_000 });
  expect(countFiles(t.sorted)).toBeGreaterThan(before);
  await expect(page.getByRole("region", { name: "沒有整理的檔案" })).toHaveCount(0);
});
