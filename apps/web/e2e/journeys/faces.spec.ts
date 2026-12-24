import type { APIRequestContext, Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "../fixtures";

// Faces (07 §4): off by default and never blocking, a review loop by keyboard, and disabling deletes by default.
test.describe("faces", () => {
  test.use({ scenario: { photos: "trip", library: true } });

  test("[FACE-GATE-004] 人臉卡片可按「稍後」略過；之後可在設定開啟；未開啟時沒有「人物」導覽", async ({ page }) => {
    const settings = page.waitForResponse((r) => r.url().includes("/faces/settings"));
    await page.goto("/");
    await expect(page.getByRole("gridcell").first()).toBeVisible();
    await settings;
    await expect(page.getByRole("link", { name: "人物" })).toHaveCount(0);
    // decided later than 300 ms the card waits for the next visit, so that it never pushes the photos down (VIEW-160)
    await page.getByRole("link", { name: "影片" }).click();
    await expect(page).toHaveURL(/\/videos$/);
    await page.getByRole("link", { name: "照片", exact: true }).click();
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
  async function start(page: Page, request: APIRequestContext, many = false): Promise<People> {
    const made = await request.post("/__e2e/find-person-library", { timeout: 60_000, data: { many } });
    expect(made.ok(), await made.text()).toBeTruthy();
    await page.goto("/settings/faces");
    await page.getByRole("button", { name: "開啟人臉辨識" }).click();
    const wiz = page.getByRole("dialog", { name: "開啟人臉辨識" });
    await wiz.getByRole("checkbox", { name: /我了解/ }).check();
    await wiz.getByRole("button", { name: "同意並開啟" }).click();
    await page.getByRole("link", { name: "人物" }).click();
    // 5 + 2 + 4 + 1 + 2 faces, the last photo's included
    await expect.poll(async () => (await (await request.get("/__e2e/faces-found")).json()).faces, { timeout: 30_000 }).toBe(many ? 14 + 24 : 14);
    // grouped now, not whenever the worker is next idle: whether the page has a guess must not depend on it
    expect((await request.post("/api/v1/faces/cluster", { headers: { "X-OPA-UI": "1" } })).ok()).toBeTruthy();
    return (await made.json()) as People;
  }
  const choose = async (page: Page, button: string, file: string) => {
    const asked = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: button }).click();
    await (await asked).setFiles(file);
  };
  /** every photo of the results in order: only the rows near the window are drawn, so the page is scrolled through */
  const shown = (page: Page) =>
    page.evaluate(async () => {
      const box = document.querySelector<HTMLElement>(".page")!;
      const seen = new Map<number, string>();
      for (let y = 0; ; y += 200) {
        box.scrollTop = y;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        for (const e of document.querySelectorAll<HTMLElement>("[data-testid=found]")) seen.set(Number(e.dataset.photo), e.dataset.asset!);
        if (y >= box.scrollHeight - box.clientHeight) break;
      }
      box.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return [...seen].sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    });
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

  /** 「確定 6 張」 for person 1, from the group photo */
  async function findOne(page: Page, lib: People) {
    await page.getByRole("link", { name: "找一個人" }).click();
    await choose(page, "選一張照片", join(lib.queries, "ask_group.jpg"));
    await page.getByRole("button", { name: "第 1 張臉" }).click();
    await expect(page.getByTestId("found-summary")).toContainText("確定 6 張");
  }
  /** 「是這個人嗎？」 is answered 分開找: the search stands by itself, and can be saved under a name of its own */
  async function someoneElse(page: Page) {
    const card = page.getByTestId("find-guess");
    await expect(card).toContainText("是這個人嗎？");
    await card.getByRole("button", { name: "分開找" }).click();
    await expect(card).toHaveCount(0);
  }
  const axe = async (page: Page, what: string) => {
    await page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== "running"));
    const res = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(res.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${what}: ${v.id} ${v.nodes[0].target}`)).toEqual([]);
  };

  // Changed in round 160: 「送出」 is gone (every answer is saved as it is given), and a dropped photo's results are
  // saved as a person themselves, where this used to need a face of the library
  test("[FACE-UI-040] [FACE-UI-053] 放照片 → 把確定的全部存成人物 → 確認一張可能的，多找到另一個年紀 → 重新整理後張數不減少；復原", async ({ page, request }) => {
    const lib = await start(page, request);
    const people = async (name: string) =>
      ((await (await request.get(`/api/v1/assets/${lib.assets[name]}`)).json()).people as Array<{ name: string | null }>).map((p) => p.name).filter(Boolean);
    await findOne(page, lib);
    await axe(page, "results");
    await someoneElse(page);
    await page.getByLabel("這個人是誰？").fill("小明");
    await page.getByRole("button", { name: "存成人物（6 張）" }).click();
    await expect(page.getByTestId("find-saved")).toContainText("存了 6 張給小明");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("小明的所有照片");
    await expect(page).toHaveURL(/person=/);
    expect(await people("one_3.jpg")).toEqual(["小明"]);
    expect(await people("bridge.jpg")).toEqual([]); // possible is not certain: nothing is said about it

    const summary = page.getByTestId("found-summary");
    await page.getByRole("button", { name: "一張一張確認" }).click();
    const one = page.getByRole("dialog", { name: "這是小明嗎？" });
    await expect(one.getByTestId("one-progress")).toHaveText("1／1");
    await expect.poll(() => one.locator(".face-crop img").evaluateAll((els) => els.map((e) => (e as HTMLImageElement).naturalWidth > 0))).toEqual([true, true]);
    await axe(page, "one by one");
    await page.keyboard.press("y");
    await expect(one.getByTestId("answer-note")).toContainText("又找到 2 張");
    await page.keyboard.press("Escape");
    await expect(summary).toContainText("確定 7 張");
    await expect(summary).toContainText("可能 2 張");
    expect((await shown(page)).sort()).toEqual(ids(lib, [...ONE, "bridge.jpg", ...LATER]));

    await page.reload();
    await expect(summary).toContainText("確定 7 張");
    await expect(summary).toContainText("可能 2 張");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("小明的所有照片");

    // 「不是」 in one press, there after a reload too, and taken back. 「可能」 is one press down the page
    await summary.getByRole("button", { name: "可能 2 張" }).click();
    await page.getByRole("button", { name: "不是：可能的第 1 張" }).click();
    await expect(page.getByTestId("answer-note")).toContainText("已存「不是」");
    await expect(summary).toContainText("可能 1 張");
    await page.getByRole("button", { name: "復原" }).click();
    await expect(summary).toContainText("可能 2 張");
    await page.getByRole("button", { name: "不是：可能的第 1 張" }).click();
    await expect(page.getByTestId("answer-note")).toContainText("已存「不是」");
    await page.reload();
    await expect(summary).toContainText("確定 7 張");
    await expect(summary).toContainText("可能 1 張");
  });

  test("[FACE-UI-063] 照片單獨只找到 2 張 → 「這是 小明 嗎？」→ 是 → 確定 6 張，沒有替任何臉做確認 → 一下回到 2 張", async ({ page, request }) => {
    const lib = await start(page, request);
    const h = { "X-OPA-UI": "1" };
    const { people } = await (await request.get(`/api/v1/assets/${lib.assets["one_0.jpg"]}`)).json();
    const them = people[0].id as string;
    expect((await request.post(`/api/v1/people/${them}/name`, { headers: h, data: { name: "小明" } })).ok()).toBeTruthy();
    const faces = async () => ((await (await request.get(`/api/v1/people/${them}`)).json()).faces as Array<{ id: string; state: string }>).map((f) => `${f.id} ${f.state}`);
    const before = await faces();

    await page.goto("/people/find");
    await choose(page, "選一張照片", join(lib.queries, "ask_angle.jpg"));
    const summary = page.getByTestId("found-summary");
    const card = page.getByTestId("find-guess");
    await expect(card).toContainText("這是 小明 嗎？");
    await expect(card).toContainText("圖庫裡已有 6 張");
    await expect(summary).toContainText("確定 2 張");
    await expect.poll(() => card.locator(".face-crop img").evaluateAll((els) => els.map((e) => (e as HTMLImageElement).naturalWidth > 0))).toEqual([true, true, true, true, true]);
    await axe(page, "guess");
    await card.getByRole("button", { name: "用小明的臉一起找" }).click();
    await expect(page.getByTestId("find-agreed")).toContainText("確定 2 → 6 張");
    await expect(summary).toContainText("確定 6 張");
    expect((await shown(page)).slice(0, 6).sort()).toEqual(ids(lib, ONE));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("小明的所有照片");
    expect(await faces()).toEqual(before); // agreeing confirms nothing
    await page.getByRole("button", { name: "只看這張照片找到的" }).click();
    await expect(summary).toContainText("確定 2 張");
    await expect(page).not.toHaveURL(/person=/);
  });

  test("[FACE-UI-065] [FACE-UI-073] 兩個人的照片一起找：先問是不是同一個人，不能一起存；說保留後存，再並排問一次，不是就什麼都不存", async ({ page, request }) => {
    const lib = await start(page, request);
    await page.getByRole("link", { name: "找一個人" }).click();
    await choose(page, "選一張照片", join(lib.queries, "ask_one.jpg"));
    await expect(page.getByTestId("found-summary")).toContainText("確定 6 張");
    await choose(page, "再加一張參考照片", join(lib.queries, "ask_two.jpg"));
    const ask = page.getByTestId("find-unlike");
    await expect(ask).toContainText("ask_two.jpg");
    await expect(page.getByTestId("find-guess")).toHaveCount(0);
    await expect(page.getByLabel("這個人是誰？")).toHaveCount(0);
    await expect(page.getByText(/先決定上面那張/)).toBeVisible();
    await ask.getByRole("button", { name: "保留" }).click(); // the wrong answer: the save still asks
    const card = page.getByTestId("find-guess");
    while (await card.count()) await card.getByRole("button", { name: "分開找" }).click();
    await page.getByLabel("這個人是誰？").fill("小明");
    await page.getByRole("button", { name: /^存成人物/ }).click();
    const mixed = page.getByTestId("find-mixed");
    await expect(mixed).toContainText("像兩個人");
    await expect(mixed.locator("img")).toHaveCount(2);
    await axe(page, "two people");
    await mixed.getByRole("button", { name: "不是，先不要存" }).click();
    const named = await (await request.get("/api/v1/people?q=" + encodeURIComponent("小明"))).json();
    expect(named.people).toEqual([]);
  });

  test("[FACE-UI-066] [FACE-UI-067] [FACE-UI-074] 從人物牆進去：確定的一張說「不是」→ 重新整理後不在，最近的更動可以復原；Ctrl+Z 也可以；燈箱裡也能說", async ({ page, request }) => {
    const lib = await start(page, request);
    const { people } = await (await request.get(`/api/v1/assets/${lib.assets["one_0.jpg"]}`)).json();
    const them = people[0].id as string;
    expect((await request.post(`/api/v1/people/${them}/name`, { headers: { "X-OPA-UI": "1" }, data: { name: "小明" } })).ok()).toBeTruthy();
    await page.reload();
    await page.getByRole("button", { name: /小明/ }).click();
    await expect(page).toHaveURL(new RegExp(`/people/${them}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("小明的所有照片");
    const summary = page.getByTestId("found-summary");
    await expect(summary).toContainText("確定 6 張");
    const wrong = page.locator(`[data-asset="${lib.assets["one_2.jpg"]}"]`);
    await wrong.focus();
    await page.keyboard.press("n");
    await expect(page.getByTestId("answer-note")).toContainText("已存「不是」");
    await expect(summary).toContainText("確定 5 張");

    await page.reload();
    await expect(summary).toContainText("確定 5 張");
    await expect(wrong).toHaveCount(0);
    await page.getByRole("button", { name: "最近的更動" }).click();
    await axe(page, "person");
    await expect(page.getByTestId("person-history")).toContainText("1 張不是這個人");
    await page.getByTestId("person-history").getByRole("button", { name: "復原" }).first().click();
    await expect(summary).toContainText("確定 6 張");
    await expect(page.getByTestId("person-history").getByRole("button", { name: "復原" })).toHaveCount(0);

    // in the viewer, and Ctrl+Z after a reload
    await page.getByRole("button", { name: "最近的更動" }).click();
    await wrong.click();
    await page.getByTestId("lb-judge").getByRole("button", { name: "不是小明" }).click();
    await expect(page.getByTestId("lb-judge")).toContainText("已存「不是」");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("lightbox")).toHaveCount(0);
    await page.waitForFunction(() => !(window.history.state as { opaOver?: string } | null)?.opaOver); // its step of history is gone too
    await expect(summary).toContainText("確定 5 張");
    await page.reload();
    await expect(page.getByTestId("answer-note")).toContainText("上次");
    await page.keyboard.press("Control+z");
    await expect(summary).toContainText("確定 6 張");
    await expect(wrong).toHaveCount(1);
  });

  test("[FACE-UI-085] 存給已有的人物時像另一個人：並排問，不是就不動他；兩個分頁：在這裡復原的是這裡的那一次", async ({ page, request, context }) => {
    const lib = await start(page, request);
    const h = { "X-OPA-UI": "1" };
    const person = async (name: string) => (await (await request.get(`/api/v1/assets/${lib.assets[name]}`)).json()).people[0].id as string;
    const them = await person("one_0.jpg");
    expect((await request.post(`/api/v1/people/${them}/name`, { headers: h, data: { name: "小明" } })).ok()).toBeTruthy();
    const count = async () => (await (await request.get(`/api/v1/people/${them}`)).json()).faces.length as number;
    await page.goto("/people/find");
    await choose(page, "選一張照片", join(lib.queries, "ask_two.jpg"));
    const card = page.getByTestId("find-guess");
    await expect(card).toBeVisible();
    while (await card.count()) await card.getByRole("button", { name: "分開找" }).click();
    await page.getByLabel("這個人是誰？").fill("小明");
    await page.getByRole("button", { name: /^存給小明（新增/ }).click();
    const mixed = page.getByTestId("find-mixed");
    await expect(mixed).toContainText("這是同一個人嗎？");
    await expect(mixed.locator("figcaption").first()).toContainText("小明 · 6 張");
    await mixed.getByRole("button", { name: "不是，先不要存" }).click();
    expect(await count()).toBe(6);

    // two tabs, one 「不是」 in each: 復原 here takes back what was said here
    const other = await context.newPage();
    const tile = (p: Page, name: string) => p.locator(`[data-asset="${lib.assets[name]}"]`);
    await page.goto(`/people/${them}`);
    await tile(page, "one_1.jpg").focus();
    await page.keyboard.press("n");
    await expect(page.getByTestId("answer-note")).toContainText("已存「不是」");
    await other.goto(`/people/${them}`);
    await tile(other, "one_2.jpg").focus();
    await other.keyboard.press("n");
    await expect(other.getByTestId("answer-note")).toContainText("已存「不是」");
    await page.bringToFront();
    await page.getByTestId("answer-note").getByRole("button", { name: "復原" }).click();
    await expect(tile(page, "one_1.jpg")).toHaveCount(1);
    await expect(page.getByTestId("found-summary")).toContainText("確定 5 張");
    await expect(tile(page, "one_2.jpg")).toHaveCount(0);
  });

  test("[FACE-UI-077] [FACE-UI-085] 拿掉最後一張：先說，之後這個人還在、有復原；重新整理也一樣", async ({ page, request }) => {
    const lib = await start(page, request);
    const h = { "X-OPA-UI": "1" };
    // someone with one photo: a face saved by itself
    const buffer = readFileSync(join(lib.queries, "ask_later.jpg"));
    const { handle } = await (await request.post("/api/v1/faces/query-image", { multipart: { file: { name: "a.jpg", mimeType: "image/jpeg", buffer } } })).json();
    const { sure } = await (await request.post("/api/v1/faces/find", { data: { query: handle, index: 0 } })).json();
    const made = await (await request.post("/api/v1/people/from-find", { headers: h, data: { name: "阿姨", face_ids: [sure[0].face_id] } })).json();
    await page.goto(`/people/${made.person_id}`);
    await page.locator(`[data-asset="${sure[0].asset_id}"]`).focus();
    await page.keyboard.press("n");
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText("最後一張");
    await axe(page, "last photo");
    await ask.getByRole("button", { name: "拿掉" }).click();
    const empty = page.getByTestId("empty-state");
    const summary = page.getByTestId("found-summary");
    // the other photo at that age may still be offered as possible: the person is here either way
    await expect(page.getByTestId("person-header")).toContainText("已存 0 張照片");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("阿姨的所有照片");
    await expect(empty.or(summary).first()).toBeVisible();
    await expect(page.getByText("找不到這個人物")).toHaveCount(0);
    await page.getByRole("button", { name: "復原" }).first().click();
    await expect(page.getByTestId("person-header")).toContainText("已存 1 張照片");
  });

  test("[FACE-UI-093] 加強孩子辨識：同意 → 下載（可暫停）→ 換好 → 名字與回答都在、多找到孩子的照片 → 換回", async ({ page, request }) => {
    const lib = await start(page, request);
    await findOne(page, lib);
    await someoneElse(page);
    await page.getByLabel("這個人是誰？").fill("小明");
    await page.getByRole("button", { name: "存成人物（6 張）" }).click();
    await expect(page.getByTestId("find-saved")).toContainText("存了 6 張給小明");
    const summary = page.getByTestId("found-summary");
    await expect(summary).toContainText("確定 6 張");
    const theirs = page.url();
    await page.goto(theirs); // as they are found again: what is under test is the model, not the moment after saving
    await expect(summary).toContainText("確定 6 張");
    // one of theirs is said not to be them
    const wrong = page.locator(`[data-testid=found][data-asset="${lib.assets["one_4.jpg"]}"]`);
    await wrong.focus();
    await page.keyboard.press("n");
    await expect(page.getByTestId("answer-note")).toContainText("已存「不是」");
    await expect(summary).toContainText("確定 5 張");

    await request.post("/__e2e/slow-downloads", { data: { rate_bps: 80_000 } });
    await page.goto("/settings/faces");
    const card = page.getByTestId("face-model");
    await axe(page, "face model offer");
    const go = card.getByRole("button", { name: "同意並下載" });
    await expect(go).toHaveAttribute("aria-disabled", "true");
    await card.getByRole("checkbox").check();
    await go.click();
    const now = card.locator("[aria-current=step]");
    await expect(now).toContainText("下載");
    await expect(card).toContainText(/[1-9]\d* KB／1 MB/, { timeout: 15_000 }); // the counter moves (FACE-UI-106)
    await card.getByRole("button", { name: "暫停" }).click();
    await expect(card.getByRole("button", { name: "繼續" })).toBeVisible();
    await expect(card).not.toContainText("會在背景繼續");
    await axe(page, "face model download");
    await page.reload(); // still right after a reload
    await expect(now).toContainText("下載");
    await expect(card.getByRole("button", { name: "繼續" })).toBeVisible();
    await page.goto(theirs); // and everything is still found, with the model there was
    await expect(page.getByTestId("face-model-note")).toContainText("目前的結果來自原本的辨識方式");
    await expect(summary).toContainText("確定 5 張");
    await request.post("/__e2e/slow-downloads", { data: { rate_bps: 50_000_000 } });
    await page.getByTestId("face-model-note").getByRole("link").click();
    await card.getByRole("button", { name: "繼續" }).click();
    await expect(card.getByRole("button", { name: "換回原本的" })).toBeVisible({ timeout: 40_000 });

    await page.goto(theirs);
    await expect(page.getByTestId("face-model-note")).toContainText("你命名和確認過的都保留");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("小明的所有照片");
    await expect.poll(() => shown(page)).toEqual(expect.arrayContaining(ids(lib, LATER)));
    expect(await shown(page)).not.toContain(lib.assets["one_4.jpg"]); // the answer stands
    await page.getByTestId("face-model-note").getByRole("button", { name: "換回原本的" }).click();
    await expect(page.getByTestId("face-model-note")).toHaveCount(0);
    await expect(summary).toContainText("確定 5 張");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("小明的所有照片");
    expect(await shown(page)).not.toContain(lib.assets["one_4.jpg"]);
  });

  /** two people under one name: everything of the second was merged into 小明 by mistake */
  async function mixedUp(page: Page, request: APIRequestContext) {
    const lib = await start(page, request, true);
    const h = { "X-OPA-UI": "1" };
    const who = async (name: string) => (await (await request.get(`/api/v1/assets/${lib.assets[name]}`)).json()).people[0].id as string;
    const [a, b] = [await who("one_0.jpg"), await who("two_0.jpg")];
    expect(a).not.toBe(b);
    expect((await request.post(`/api/v1/people/${a}/name`, { headers: h, data: { name: "小明" } })).ok()).toBeTruthy();
    expect((await request.post(`/api/v1/people/${b}/merge`, { headers: h, data: { into: a } })).ok()).toBeTruthy();
    const photos = async (id: string) => {
      const p = await (await request.get(`/api/v1/people/${id}`)).json();
      return (p.faces as Array<{ asset_id: string }>).map((f) => f.asset_id).sort();
    };
    return { lib, a, photos, h };
  }
  const splitNow = async (page: Page, name: string) => {
    const card = page.getByTestId("split-suggestion");
    await card.getByRole("button", { name: "拆成兩個人" }).click();
    if (name) await card.getByLabel(/另一個人的名字/).fill(name);
    await card.getByRole("button", { name: "拆開" }).click();
  };

  test("[FACE-UI-097] 兩個人混成一個：指出來 → 看幾張 → 拆開並取名 → 兩邊的照片都對 → 復原回到一個人", async ({ page, request }) => {
    const { lib, a, photos } = await mixedUp(page, request);
    const all = await photos(a);

    await page.goto(`/people/${a}`);
    const card = page.getByTestId("split-suggestion");
    await expect(card).toContainText("這裡看起來有兩個人");
    await card.getByRole("button", { name: "多看幾張" }).click();
    await axe(page, "two people");
    await card.getByRole("button", { name: "拆成兩個人" }).click();
    await card.getByLabel(/另一個人的名字/).fill("小華");
    await card.getByRole("button", { name: "拆開" }).click();
    const done = page.getByTestId("split-done");
    await expect(done).toContainText("已拆成兩個人");
    await expect(card).toHaveCount(0);
    await axe(page, "split");

    const other = (await done.getByRole("link", { name: "小華" }).getAttribute("href"))!.split("/").at(-1)!;
    const [mine, theirs] = [await photos(a), await photos(other)];
    expect([...mine, ...theirs].sort()).toEqual(all);
    // no photo of only one of them is on the wrong side
    const ones = Object.keys(lib.assets).filter((n) => /^(more_)?one_/.test(n)).map((n) => lib.assets[n]);
    const twos = Object.keys(lib.assets).filter((n) => /^(more_)?two_/.test(n)).map((n) => lib.assets[n]);
    const [keeps, left] = ones.includes(mine.find((x) => ones.includes(x) || twos.includes(x))!) ? [ones, twos] : [twos, ones];
    expect(mine.filter((x) => left.includes(x))).toEqual([]);
    expect(theirs.filter((x) => keeps.includes(x))).toEqual([]);

    await done.getByRole("button", { name: "復原" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "復原" }).click(); // 小華 goes with it: asked first
    await expect(done).toHaveCount(0);
    expect(await photos(a)).toEqual(all);
    await page.getByRole("button", { name: "最近的更動" }).click();
    await expect(page.getByTestId("person-history")).toContainText("已復原");
  });

  test("[FACE-UI-108] 拆開記在兩個人的更動裡；在拆出來的人那一頁復原：先問，回到原本的人，不再詢問不在的人", async ({ page, request }) => {
    const { a, photos } = await mixedUp(page, request);
    const all = await photos(a);
    await page.goto(`/people/${a}`);
    await splitNow(page, "小華");
    await page.getByTestId("split-done").getByRole("link", { name: "小華" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("小華的所有照片");
    const gone = page.url().split("/").at(-1)!;
    await page.getByRole("button", { name: "最近的更動" }).click();
    const list = page.getByTestId("person-history");
    await expect(list).toContainText(/從 小明 拆出 \d+ 張/);
    await list.getByRole("button", { name: "復原" }).click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText("小華");
    await axe(page, "undo a split");
    await ask.getByRole("button", { name: "復原" }).click();
    await expect(page).toHaveURL(new RegExp(`/people/${a}$`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("小明的所有照片");
    await expect(page.getByTestId("found-summary")).toBeVisible();
    expect(await photos(a)).toEqual(all);
    await page.getByRole("button", { name: "最近的更動" }).click();
    await expect(page.getByTestId("person-history")).toContainText(/從 小明 拆出 \d+ 張.*已復原/);

    // an old address of someone gone: said once, and not asked about again and again
    const asked: string[] = [];
    page.on("request", (r) => void (r.url().includes(gone) && r.url().includes("/api/") && asked.push(r.url())));
    await page.goto(`/people/${gone}`);
    await expect(page.getByText("找不到這個人物")).toBeVisible();
    const n = asked.length;
    await page.waitForTimeout(2500);
    expect(asked.length).toBe(n);
  });

  test("[FACE-UI-109] 拆之前：「是同一個人」有回應也能復原；自己要拆；看整張照片；點臉換到另一邊；名字已經有人用時合併", async ({ page, request }) => {
    const { a, photos, h } = await mixedUp(page, request);
    const all = await photos(a);
    await page.goto(`/people/${a}`);
    const card = page.getByTestId("split-suggestion");
    await card.getByRole("button", { name: "是同一個人" }).click();
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("found-summary")).toBeVisible();
    await expect(card).toHaveCount(0); // not asked again…
    await page.getByRole("button", { name: "最近的更動" }).click();
    await page.getByTestId("person-history").locator("li").filter({ hasText: "說過是同一個人" }).getByRole("button", { name: "復原" }).click();
    await expect(card).toBeVisible(); // …until that is taken back
    await page.getByRole("button", { name: "拆開這個人" }).click();
    await expect(card).toContainText("拆開這個人");

    await card.getByRole("button", { name: "多看幾張" }).click();
    await card.getByRole("button", { name: "看整張照片" }).first().click();
    const large = page.getByRole("dialog", { name: "看整張照片" });
    await expect.poll(() => large.locator("img").evaluateAll((els) => els.map((e) => (e as HTMLImageElement).naturalWidth > 0))).toEqual([true, true]);
    await axe(page, "a face large");
    await page.keyboard.press("Escape");
    const [stays, leaves] = [card.getByRole("figure").first(), card.getByRole("figure").last()];
    const count = async (f: typeof stays) => Number(/(\d+) 張照片/.exec((await f.textContent())!)![1]);
    const [x, y] = [await count(stays), await count(leaves)];
    await stays.getByRole("button", { name: "移到另一個人" }).first().click();
    expect([await count(stays), await count(leaves)]).toEqual([x - 1, y + 1]);

    // someone here is called 小華 already
    const { sure } = await (await request.post("/api/v1/faces/find", { data: { person_id: a } })).json();
    const one = sure.at(-1);
    const taken = await (await request.post(`/api/v1/people/${a}/split`, { headers: h, data: { face_ids: [one.face_id] } })).json();
    expect((await request.post(`/api/v1/people/${taken.person_id}/name`, { headers: h, data: { name: "小華" } })).ok()).toBeTruthy();
    await page.goto(`/people/${a}`);
    await page.getByRole("button", { name: "拆開這個人" }).click();
    await splitNow(page, "小華");
    const done = page.getByTestId("split-done");
    await expect(done).toContainText("已經有一個「小華」");
    await done.getByRole("button", { name: "合併" }).click();
    await expect(done.getByRole("link", { name: "小華" })).toHaveAttribute("href", new RegExp(`/people/${taken.person_id}$`));
    expect([...(await photos(a)), ...(await photos(taken.person_id))].sort()).toEqual(all);

    // [FACE-UI-112] joined to them, the split cannot be taken back first: it says where to begin, and that way works
    await expect(done).toContainText("要復原，先到小華復原合併");
    await page.getByRole("button", { name: "最近的更動" }).click();
    const row = page.getByTestId("person-history").locator("li").filter({ hasText: "要復原，先到小華復原合併" });
    await expect(row).toHaveCount(1);
    await row.getByRole("link", { name: "小華" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("小華的所有照片");
    await expect(page.getByTestId("answer-note")).toContainText("合併了");
    await page.getByTestId("answer-note").getByRole("button", { name: "復原" }).click();
    await expect(page.getByTestId("answer-note")).toContainText("已復原：合併了");
    await page.goto(`/people/${a}`);
    await page.getByRole("button", { name: "最近的更動" }).click();
    await page.getByTestId("person-history").locator("li").filter({ hasText: "拆出" }).first().getByRole("button", { name: "復原" }).click();
    const ask = page.getByRole("alertdialog");
    await expect.poll(async () => (await ask.count()) || (await photos(a)).length).toBeTruthy();
    if (await ask.count()) await ask.getByRole("button", { name: "復原" }).click();
    await expect.poll(async () => (await photos(a)).length).toBe(all.length - 1); // the one 小華 had is still theirs
  });

  test("[FACE-UI-111] 回歸：手機上看得到「復原」要復原的是什麼，按了之後說復原了什麼（P1：一點就靜靜撤銷整次合併）", async ({ page, request }) => {
    const { a, photos } = await mixedUp(page, request);
    const all = (await photos(a)).length;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/people/${a}`);
    const note = page.getByTestId("answer-note");
    const what = note.getByText(/^上次：合併了 \d+ 張$/);
    await expect(what).toBeVisible();
    expect((await what.boundingBox())!.width).toBeGreaterThan(80); // not hidden from the eye and kept for a screen reader
    const undo = note.getByRole("button", { name: "復原" });
    expect((await undo.boundingBox())!.x + (await undo.boundingBox())!.width).toBeLessThanOrEqual(390);
    await undo.click();
    const said = note.getByText(/^已復原：合併了 \d+ 張$/);
    await expect(said).toBeInViewport();
    expect((await photos(a)).length).toBeLessThan(all);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await axe(page, "undone on a phone");
  });

  test("[FACE-UI-110] 兩個分頁：一邊拆開後另一邊再拆，說改過、不拆出多的人；一邊復原後另一邊再復原，說已經復原過", async ({ page, request, context }) => {
    const { a, photos } = await mixedUp(page, request);
    const all = await photos(a);
    const people = async () => (await (await request.get("/api/v1/people")).json()).people.length as number;
    const other = await context.newPage();
    await page.goto(`/people/${a}`);
    await other.goto(`/people/${a}`);
    await expect(page.getByTestId("split-suggestion")).toBeVisible();
    await expect(other.getByTestId("split-suggestion")).toBeVisible();
    await splitNow(other, "小華");
    await expect(other.getByTestId("split-done")).toContainText("小華");
    const n = await people();
    await splitNow(page, "小美"); // from what this tab was shown before
    await expect(page.getByTestId("split-moved")).toContainText("剛才在別處改過");
    await expect(page.getByTestId("split-suggestion")).toHaveCount(0);
    expect(await people()).toBe(n);

    // both see the split; the other takes it back first
    await page.reload();
    await page.getByRole("button", { name: "最近的更動" }).click();
    const row = page.getByTestId("person-history").locator("li").filter({ hasText: "從 小明 拆出" });
    await expect(row.getByRole("button", { name: "復原" })).toBeVisible();
    await other.getByTestId("split-done").getByRole("button", { name: "復原" }).click();
    await other.getByRole("alertdialog").getByRole("button", { name: "復原" }).click();
    await expect(other.getByTestId("split-done")).toHaveCount(0);
    await row.getByRole("button", { name: "復原" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "復原" }).click();
    await expect(page.getByTestId("person-history").getByRole("alert")).toContainText("已經復原過");
    await expect(row).toContainText("已復原");
    expect(await photos(a)).toEqual(all);
  });

  test("[FACE-UI-042] 存成人物可以整個復原，回到剛才的搜尋", async ({ page, request }) => {
    const lib = await start(page, request);
    await findOne(page, lib);
    await someoneElse(page);
    await page.getByLabel("這個人是誰？").fill("小明");
    await page.getByRole("button", { name: "存成人物（6 張）" }).click();
    await page.getByTestId("find-saved").getByRole("button", { name: "復原" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("找一個人");
    await expect(page.getByTestId("found-summary")).toContainText("確定 6 張"); // the dropped photo's search is still here
    const named = await (await request.get("/api/v1/people?q=" + encodeURIComponent("小明"))).json();
    expect(named.people).toEqual([]);
  });

  test("[FACE-UI-054] 全選確定的 → 複製到資料夾 → 只建立計畫，等人核准，什麼都還沒複製", async ({ page, request }) => {
    const lib = await start(page, request);
    await findOne(page, lib);
    await page.getByRole("button", { name: "選取照片" }).click();
    await page.getByRole("button", { name: "全選確定的 6 張" }).click();
    const batch = page.getByTestId("timeline-batch");
    await expect(batch).toContainText("已選 6 張");
    await batch.getByRole("button", { name: "複製到資料夾…" }).click();
    const dlg = page.getByRole("dialog", { name: "複製到資料夾" });
    await dlg.getByRole("combobox").selectOption("sorted");
    await dlg.getByRole("textbox").fill("xiaoming");
    await dlg.getByRole("button", { name: "建立計畫" }).click();
    await expect(page).toHaveURL(/\/plans\//);
    await expect(page.getByTestId("plan-summary")).toContainText("6");
    const { sorted } = await (await request.get("/__e2e/tree")).json();
    expect(existsSync(join(sorted, "xiaoming"))).toBe(false);
  });

  test("[FACE-UI-055] 在燈箱按瀏覽器的上一頁：回到結果與那張照片，不是人物頁；相符的臉有標示", async ({ page, request }) => {
    const lib = await start(page, request);
    await findOne(page, lib);
    const list = await shown(page);
    await expect(page.getByTestId("found-face").first()).toBeVisible();
    await page.getByTestId("found").first().click();
    await expect(page.getByTestId("lightbox")).toBeVisible();
    await expect(page.getByTestId("found-face-box")).toContainText("確定");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("lightbox-position")).toContainText("2");
    await page.goBack();
    await expect(page.getByTestId("lightbox")).toHaveCount(0);
    await expect(page).toHaveURL(/\/people\/find/);
    await expect(page.getByTestId("found-summary")).toContainText("確定 6 張");
    await expect(page.locator(`[data-asset="${list[1]}"]`)).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(/\/people$/); // one step each: no empty press in between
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
