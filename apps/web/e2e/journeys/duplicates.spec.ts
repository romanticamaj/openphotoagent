import { expect, test } from "../fixtures";
import { snapshot, tree } from "../fsutil";

test("[TRASH-005] 重複照片一鍵計畫：選 20 組 → 保留代表張、其餘移到垃圾桶（可復原）→ 核准 → 復原", async ({ page, request }) => {
  const lib = await (await request.post("/__e2e/dup-library")).json(); // 20 photos × 2 locations on a writable root
  const before = snapshot(lib.dups);
  await page.goto("/duplicates");
  const groups = page.getByTestId("dup-group");
  await expect(groups).toHaveCount(20);
  await page.getByRole("checkbox", { name: "全選" }).check();
  await page.getByRole("button", { name: /產生清理計畫/ }).click();
  await expect(page.getByTestId("plan-summary")).toHaveText("將移到垃圾桶 20 張，保留每組的代表張。可隨時復原", { timeout: 30_000 });
  await page.getByRole("button", { name: "核准並開始" }).click();
  await expect(page.getByTestId("done-title")).toHaveText("整理完成", { timeout: 30_000 });
  const after = snapshot(lib.dups);
  const kept = Object.keys(after).filter((k) => after[k] !== "dir" && !k.startsWith(".opagent-trash/"));
  expect(kept).toHaveLength(20); // one location per photo remains
  const root = snapshot(tree().sorted); // the trash lives at the root: <root>/.opagent-trash/<plan>/dups/b/…
  expect(Object.keys(root).filter((k) => k.startsWith(".opagent-trash/") && root[k] !== "dir")).toHaveLength(20);
  await page.getByRole("button", { name: "復原" }).click();
  await page.getByRole("button", { name: "確定復原" }).click(); // undo states what it will do and asks first (ADR-0081)
  await expect(page.getByTestId("undone-title")).toHaveText("已復原", { timeout: 30_000 });
  const restored = snapshot(lib.dups);
  for (const [k, v] of Object.entries(before)) expect(restored[k]).toEqual(v); // every file back, bytes and mtime
});

test("[TRASH-014] 選一張照片 → 移到垃圾桶 → 計畫頁核准 → 檔案在 .opagent-trash → 復原後原樣回來", async ({ page, request }) => {
  const lib = await (await request.post("/__e2e/dup-library")).json(); // 20 photos × 2 locations on a writable root
  const before = snapshot(lib.dups);
  await page.goto("/");
  await page.getByRole("grid", { name: "照片網格" }).getByRole("gridcell").first().click({ modifiers: ["ControlOrMeta"] });
  await page.getByTestId("timeline-batch").getByRole("button", { name: "移到垃圾桶" }).click();
  await expect(page.getByTestId("plan-summary")).toHaveText("將移到垃圾桶 2 個檔案，可隨時復原", { timeout: 30_000 }); // not 「保留代表張」
  const moved = snapshot(lib.dups);
  for (const [k, v] of Object.entries(before)) expect(moved[k]).toEqual(v); // nothing moves before approval
  await page.getByRole("button", { name: "核准並開始" }).click();
  await expect(page.getByTestId("done-title")).toBeVisible({ timeout: 30_000 });
  const root = snapshot(tree().sorted);
  expect(Object.keys(root).filter((k) => k.startsWith(".opagent-trash/") && root[k] !== "dir")).toHaveLength(2); // both copies
  await page.getByRole("button", { name: "復原" }).click();
  await page.getByRole("button", { name: "確定復原" }).click(); // undo states what it will do and asks first (ADR-0081)
  await expect(page.getByTestId("undone-title")).toHaveText("已復原", { timeout: 30_000 });
  const restored = snapshot(lib.dups);
  for (const [k, v] of Object.entries(before)) expect(restored[k]).toEqual(v); // every file back, bytes and mtime
});

test("[SRCH-DUP-022] 改留另一張 → 核准後留下的就是選的那個檔案 → 復原", async ({ page, request }) => {
  const lib = await (await request.post("/__e2e/dup-library")).json();
  const before = snapshot(lib.dups);
  await page.goto("/duplicates");
  await expect(page.getByTestId("dup-total")).toHaveText(/^多出 20 個檔案，共 [\d.]+ [KM]B$/);
  const group = page.getByTestId("dup-group").first();
  const other = group.locator('figure[data-kept="false"]');
  const [file, folder] = await other.locator("figcaption > span").allTextContents(); // its name, then its folder
  await other.getByRole("button", { name: /^改留 / }).click();
  await expect(group.locator('figure[data-kept="true"]')).toContainText(folder);
  if (process.env.OPAGENT_E2E_SHOTS) {
    await page.screenshot({ path: `${process.env.OPAGENT_E2E_SHOTS}/dups.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${process.env.OPAGENT_E2E_SHOTS}/dups-phone.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1280, height: 800 });
  }
  await group.getByRole("checkbox").check();
  await page.getByRole("button", { name: "產生清理計畫（移到垃圾桶 1 張）" }).click();
  await page.getByRole("button", { name: "核准並開始" }).click();
  await expect(page.getByTestId("done-title")).toHaveText("整理完成", { timeout: 30_000 });
  const after = snapshot(lib.dups);
  const gone = Object.keys(before).filter((k) => before[k] !== "dir" && !(k in after));
  expect(gone).toHaveLength(1);
  const sub = folder.split("/").pop()!; // photos of one group have the same name in two folders
  expect(gone[0].endsWith(`/${file}`)).toBe(true);
  expect(gone[0].startsWith(`${sub}/`)).toBe(false);
  expect(after[`${sub}/${file}`]).toEqual(before[`${sub}/${file}`]);
  await page.getByRole("button", { name: "復原" }).click();
  await page.getByRole("button", { name: "確定復原" }).click();
  await expect(page.getByTestId("undone-title")).toHaveText("已復原", { timeout: 30_000 });
  const restored = snapshot(lib.dups);
  for (const [k, v] of Object.entries(before)) expect(restored[k]).toEqual(v);
});
