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

  await page.getByRole("checkbox", { name: /clip-01\.mp4/ }).check();
  await page.getByRole("button", { name: "複製 1 支影片…" }).click();
  await page.getByRole("radio", { name: "全部放在同一個資料夾" }).check();
  await page.getByRole("button", { name: "準備複製草稿" }).click();
  await expect(page).toHaveURL(/\/plans\//, { timeout: 30_000 });
  await expect(page.getByTestId("plan-summary")).toContainText("將複製 1 支影片到 1 個資料夾");
  expect(snapshot(t.sorted)).toEqual(empty); // a draft writes nothing

  await page.getByRole("button", { name: "核准並複製影片" }).click();
  await expect(page.getByTestId("done-title")).toHaveText("影片複製完成", { timeout: 30_000 });
  const copied = snapshot(t.sorted);
  const files = Object.keys(copied).filter((k) => copied[k] !== "dir");
  expect(files).toEqual(["clip-01.mp4"]);
  expect(copied["clip-01.mp4"].split(":")[0]).toBe(originals["clips/holiday/clip-01.mp4"].split(":")[0]);
  expect(snapshot(t.photos)).toEqual(originals); // content and modified time

  await page.getByRole("button", { name: "復原影片複製" }).click();
  await expect(page.getByTestId("undone-title")).toBeVisible({ timeout: 30_000 });
  expect(snapshot(t.sorted)).toEqual(empty);
  expect(snapshot(t.photos)).toEqual(originals);
});
