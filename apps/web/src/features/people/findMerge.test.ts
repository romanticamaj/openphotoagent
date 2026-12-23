import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mergeFinds } from "./findMerge";

const f = (asset_id: string, score: number) => ({ asset_id, score });

describe("several photos of one person, one answer", () => {
  it("[FACE-UI-026] 多張參考照片的結果合併：任何一張說「確定」就是確定，每張照片只出現一次、取最高分，依分數排序", () => {
    const out = mergeFinds([
      { sure: [f("a", 0.7), f("b", 0.6)], maybe: [f("c", 0.5), f("d", 0.45)] },
      { sure: [f("c", 0.58), f("a", 0.9)], maybe: [f("b", 0.44), f("d", 0.5), f("e", 0.43)] },
    ]);
    expect(out.sure).toEqual([f("a", 0.9), f("b", 0.6), f("c", 0.58)]);
    expect(out.maybe).toEqual([f("d", 0.5), f("e", 0.43)]);
  });

  it("[FACE-UI-026] 小臉分數高但只算「可能」時，仍留在可能；沒有參考照片就沒有結果", () => {
    // the API never calls a small face certain (ADR-0036): its score alone must not promote it here
    expect(mergeFinds([{ sure: [], maybe: [f("s", 0.8)] }])).toEqual({ sure: [], maybe: [f("s", 0.8)] });
    expect(mergeFinds([])).toEqual({ sure: [], maybe: [] });
  });
});

describe("the results bar on a phone", () => {
  it("[FACE-UI-057] 選取照片時操作列維持兩行，按鈕左右滑，不疊成四五行蓋住照片（原本約 265 px 高）", () => {
    const css = readFileSync(`${process.cwd()}/src/features/people/find-person.css`, "utf-8").replace(/\s+/g, " ");
    const phone = css.slice(css.indexOf("@media (max-width: 720px) { /* one line each */"));
    expect(phone.startsWith("@media")).toBe(true);
    expect(phone).toContain(".found-bar-row, .found-bar .timeline-batch { flex-wrap: nowrap; overflow-x: auto;");
    expect(phone).toContain(".found-bar:has(.timeline-batch) .found-order { display: none; }");
  });
});
