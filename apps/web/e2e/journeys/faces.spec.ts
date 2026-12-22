import type { APIRequestContext, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "../fixtures";

// Faces (07 §4): off by default and never blocking, a review loop by keyboard, and disabling deletes by default.
test.describe("faces", () => {
  test.use({ scenario: { photos: "trip", library: true } });

  test("[FACE-GATE-004] 人臉卡片可按「稍後」略過；之後可在設定開啟；未開啟時沒有「人物」導覽", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("link", { name: "人物" })).toHaveCount(0);
    const card = page.getByTestId("faces-optin-card");
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "稍後" }).click();
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("faces-optin-card")).toHaveCount(0); // stays dismissed, never blocks
    await expect(page.getByRole("gridcell").first()).toBeVisible();
    await page.goto("/settings/faces");
    await page.getByRole("button", { name: "開啟人臉辨識" }).click();
    const wiz = page.getByRole("dialog", { name: "開啟人臉辨識" });
    const go = wiz.getByRole("button", { name: "同意並開啟" });
    await expect(go).toHaveAttribute("aria-disabled", "true"); // consent first
    await wiz.getByRole("checkbox", { name: /我了解/ }).check();
    await go.click();
    await expect(page.getByRole("link", { name: "人物" })).toBeVisible();
  });

  test("[FACE-REV-001] 「這是不是小明？」：Y／N／S 鍵盤連續處理，依分數由低到高", async ({ page, request }) => {
    const lib = await (await request.post("/__e2e/face-library")).json();
    await page.goto("/people/review");
    const q = page.getByTestId("face-question");
    await expect(q).toContainText("這是不是 小明？");
    await expect(page.getByTestId("face-score")).toHaveText("0.50"); // least certain first
    await page.keyboard.press("y");
    await expect(page.getByTestId("face-score")).toHaveText("0.51");
    await page.keyboard.press("n");
    await expect(page.getByTestId("face-score")).toHaveText("0.52");
    await page.keyboard.press("s");
    await expect(page.getByTestId("face-review-done")).toBeVisible();
    const states = await (await request.get(`/api/v1/faces/review`)).json();
    expect(states.map((x: { face_id: string }) => x.face_id)).toEqual([lib.suggestions[2]]); // skipped stays
  });

  test("[FACE-PRG-004] 停用人臉時預設勾選「同時刪除」，確認後全部刪除", async ({ page, request }) => {
    await request.post("/__e2e/face-library");
    await page.goto("/settings/faces");
    await page.getByRole("button", { name: "停用人臉辨識" }).click();
    const dlg = page.getByRole("dialog", { name: "停用人臉辨識" });
    await expect(dlg.getByRole("checkbox", { name: /同時刪除/ })).toBeChecked();
    await dlg.getByRole("textbox", { name: /輸入圖庫名稱/ }).fill("Default");
    await dlg.getByRole("button", { name: "停用並刪除" }).click();
    await expect(page.getByTestId("purge-report")).toContainText("16");
    expect((await (await request.get("/api/v1/people")).json()).people).toEqual([]);
  });
});

// 「找一個人」 on the real API and worker (07 §2.5): the photos are files, scanned and read; only the face model is the
// fake one (opagent_testing.e2e_faces). Person 1: one_0..4 and both; person 2: two_0..3 and both; later_0..1: person 1
// at another age, unlike the first; bridge: one small face between the two ages, never more than 「可能」.
type People = { assets: Record<string, string>; queries: string };
const ONE = ["one_0.jpg", "one_1.jpg", "one_2.jpg", "one_3.jpg", "one_4.jpg", "both.jpg"];
const LATER = ["later_0.jpg", "later_1.jpg"];

test.describe("找一個人", () => {
  test.use({ scenario: { photos: "empty" } });

  /** the photos on disk and scanned, faces turned on in Settings as a person does, every photo read */
  async function start(page: Page, request: APIRequestContext): Promise<People> {
    const made = await request.post("/__e2e/find-person-library", { timeout: 60_000 });
    expect(made.ok(), await made.text()).toBeTruthy();
    await page.goto("/settings/faces");
    await page.getByRole("button", { name: "開啟人臉辨識" }).click();
    const wiz = page.getByRole("dialog", { name: "開啟人臉辨識" });
    await wiz.getByRole("checkbox", { name: /我了解/ }).check();
    await wiz.getByRole("button", { name: "同意並開啟" }).click();
    await page.getByRole("link", { name: "人物" }).click();
    // 5 + 2 + 4 + 1 + 2 faces, the last photo's included
    await expect.poll(async () => (await (await request.get("/__e2e/faces-found")).json()).faces, { timeout: 30_000 }).toBe(14);
    return (await made.json()) as People;
  }
  const choose = async (page: Page, button: string, file: string) => {
    const asked = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: button }).click();
    await (await asked).setFiles(file);
  };
  const shown = (page: Page) => page.getByTestId("found").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.asset!));
  const ids = (p: People, names: string[]) => names.map((n) => p.assets[n]).sort();

  test("[FACE-UI-039] 開啟人臉 → 找一個人 → 選臉：張數與照片正確、不含另一個人；加第二張參考變多；看完照片回到那一張", async ({ page, request }) => {
    const lib = await start(page, request);
    await page.getByRole("link", { name: "找一個人" }).click();
    await choose(page, "選一張照片", join(lib.queries, "ask_group.jpg"));
    await expect(page.getByTestId("find-box")).toHaveCount(2);
    await page.getByRole("button", { name: "第 1 張臉" }).click();
    const summary = page.getByTestId("found-summary");
    await expect(summary).toContainText("確定 6 張");
    await expect(summary).toContainText("可能 1 張");
    const first = await shown(page);
    expect(first.slice(0, 6).sort()).toEqual(ids(lib, ONE));
    expect(first.slice(6)).toEqual(ids(lib, ["bridge.jpg"]));
    // real thumbnails, not broken images
    await expect.poll(() => page.getByTestId("found").locator("img").evaluateAll((els) => els.every((e) => (e as HTMLImageElement).naturalWidth > 0))).toBe(true);

    // the other face of the same photo is the other person
    await page.getByRole("button", { name: "參考照片 1：換一張臉" }).click();
    await page.getByRole("button", { name: "第 2 張臉" }).click();
    await expect(summary).toContainText("確定 5 張");
    expect((await shown(page)).sort()).toEqual(ids(lib, ["two_0.jpg", "two_1.jpg", "two_2.jpg", "two_3.jpg", "both.jpg"]));
    await page.getByRole("button", { name: "參考照片 1：換一張臉" }).click();
    await page.getByRole("button", { name: "第 1 張臉" }).click();
    await expect(summary).toContainText("確定 6 張");

    // the same person at another age, which the first photo does not find
    await choose(page, "再加一張參考照片", join(lib.queries, "ask_later.jpg"));
    await expect(summary).toContainText("確定 8 張");
    const both = await shown(page);
    expect(both.slice(0, 8).sort()).toEqual(ids(lib, [...ONE, ...LATER]));

    await page.getByTestId("found").first().click();
    await expect(page.getByTestId("lightbox")).toBeVisible();
    await expect(page.getByTestId("lightbox-position")).toContainText("1");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("lightbox-position")).toContainText("2");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("lightbox")).toHaveCount(0);
    await expect(page.locator(`[data-asset="${both[1]}"]`)).toBeFocused();
  });

  test("[FACE-UI-040] 從圖庫的一張臉存成人物，把「可能」標「是」後找到另一個年紀的照片；復原回到原本", async ({ page, request }) => {
    const lib = await start(page, request);
    const people = async (name: string) => (await (await request.get(`/api/v1/assets/${lib.assets[name]}`)).json()).people as Array<{ id: string; name: string | null }>;
    // the face on one_0.jpg, as the photo's info panel links to it
    const buffer = readFileSync(join(lib.queries, "ask_one.jpg"));
    const { handle } = await (await request.post("/api/v1/faces/query-image", { multipart: { file: { name: "a.jpg", mimeType: "image/jpeg", buffer } } })).json();
    const { sure } = await (await request.post("/api/v1/faces/find", { data: { query: handle, index: 0 } })).json();
    const face = sure.find((x: { asset_id: string }) => x.asset_id === lib.assets["one_0.jpg"]).face_id;
    await page.goto(`/people/find?face=${face}&photo=${lib.assets["one_0.jpg"]}`);
    const summary = page.getByTestId("found-summary");
    await expect(summary).toContainText("確定 6 張");
    await expect(summary).toContainText("可能 1 張");
    await expect(page.getByRole("button", { name: "確認可能的照片" })).toHaveCount(0); // nobody to confirm them for yet
    await page.getByLabel("這個人是誰？").fill("小明");
    await page.getByRole("button", { name: "存成人物" }).click();
    await expect(page.getByRole("link", { name: "打開 小明 的頁面" })).toBeVisible();
    await page.getByRole("button", { name: "確認可能的照片" }).click();
    const bridge = page.locator(`[data-asset="${lib.assets["bridge.jpg"]}"]`);
    await expect(bridge).toBeFocused();
    expect(await people("bridge.jpg")).toEqual([]); // looking at it confirms nothing
    await page.keyboard.press("y");
    await page.getByRole("button", { name: "送出（1 是、0 不是）" }).click();
    await expect(page.getByTestId("review-done")).toContainText("又找到 2 張新的照片");
    await expect(summary).toContainText("確定 7 張");
    await expect(summary).toContainText("可能 2 張");
    const grown = await shown(page);
    expect(grown.slice(0, 7).sort()).toEqual(ids(lib, [...ONE, "bridge.jpg"]));
    expect(grown.slice(7).sort()).toEqual(ids(lib, LATER));
    expect((await people("bridge.jpg")).map((p) => p.name)).toEqual(["小明"]);
    await page.getByRole("button", { name: "復原" }).click();
    await expect(summary).toContainText("確定 6 張");
    await expect(summary).toContainText("可能 1 張");
    expect(await people("bridge.jpg")).toEqual([]);
  });

  test("[FACE-UI-041] 照片不能用時說明是沒有臉、臉太小還是打不開；換一張就能找", async ({ page, request }) => {
    const lib = await start(page, request);
    await page.getByRole("link", { name: "找一個人" }).click();
    const said = page.locator(".find-trouble");
    await choose(page, "選一張照片", join(lib.queries, "ask_landscape.jpg"));
    await expect(said).toContainText("沒有找到臉");
    await choose(page, "換一張照片", join(lib.queries, "ask_far.jpg"));
    await expect(said).toContainText("有 2 張臉");
    await choose(page, "換一張照片", join(lib.queries, "broken.jpg"));
    await expect(said).toContainText("打不開");
    await choose(page, "換一張照片", join(lib.queries, "ask_one.jpg"));
    await expect(page.getByTestId("found-summary")).toContainText("確定 6 張");
    await expect(said).toHaveCount(0);
    await expect(page.getByTestId("find-reference")).toHaveCount(1);
  });
});
