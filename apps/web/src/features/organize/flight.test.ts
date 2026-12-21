// 整理時的動畫 (ADR-0081 補充): what the run board shows is a pure function of the run's real progress. It never shows a
// file in a folder before the run has counted it, it holds while the run is paused, undo plays it backwards, and
// 10,000 files cost a handful of elements.
import { describe, expect, it } from "vitest";
import type { PlanAction } from "../../lib/api";
import { boardOf, CARDS_SHOWN, frameOf, MAX_FLIGHTS } from "./flight";

function actions(dirs: string[], extra: (i: number) => Partial<PlanAction> = () => ({})): PlanAction[] {
  return dirs.map((dir, i) => ({
    id: String(i), asset_id: `a${i}`, action: "copy", src_alias: "photos", src_rel: `in/${i}.jpg`,
    dst_alias: "sorted", dst_rel: `${dir}/${i}.jpg`, status: "planned", conflict: "none", ...extra(i),
  }));
}
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("the run board's model", () => {
  it("[MOTION-010] 資料夾卡片與完成摘要同一種分法（輸出根目錄下第一層），大的在前；每一步照計畫順序落在自己的資料夾", () => {
    const board = boardOf(actions(["風景/2024", "藝術/2023", "藝術/2024", "藝術/2023", "風景/2023"]));
    expect(board.cards.map((c) => [c.dir, c.total])).toEqual([["sorted/藝術", 3], ["sorted/風景", 2]]);
    expect([...board.steps]).toEqual([1, 0, 0, 0, 1]);
    expect(board.cards[0].ids).toEqual(["a1", "a2", "a3"]);
    expect(board.more).toBe(0);
    // nothing has happened: every card is empty, everything waits
    expect(frameOf(board, 0, 0, false)).toEqual({ landed: [0, 0], pile: 5, pileIds: ["a0", "a1", "a2"], flights: [] });
  });

  it("[MOTION-011] 各資料夾的數字加起來永遠不超過真正的進度，照執行順序分配；進度超出範圍時夾住", () => {
    const board = boardOf(actions(["風景", "藝術", "藝術", "藝術", "風景"]));
    for (let done = 0; done <= 5; done++) {
      const f = frameOf(board, Math.max(0, done - 1), done, false);
      expect(sum(f.landed)).toBe(done);
      expect(f.pile).toBe(5 - done);
    }
    expect(frameOf(board, 0, 3, false).landed).toEqual([2, 1]);
    expect(frameOf(board, 0, 99, false).landed).toEqual([3, 2]);
    expect(frameOf(board, 0, -4, false).landed).toEqual([0, 0]);
    expect(frameOf(board, 0, Number.NaN, false).landed).toEqual([0, 0]);
  });

  it("[MOTION-012] 飛行中的縮圖只來自這次真正前進的那幾步，飛向各自的資料夾；沒有前進就沒有東西在飛", () => {
    const board = boardOf(actions(["風景", "藝術", "藝術", "藝術", "風景"]));
    const f = frameOf(board, 1, 3, false);
    expect(f.flights).toEqual([
      { key: "in:1", card: 0, id: "a1", way: "in" },
      { key: "in:2", card: 0, id: "a2", way: "in" },
    ]);
    expect(frameOf(board, 3, 3, false).flights).toEqual([]);
  });

  it("[MOTION-013] 暫停、等待或失敗時：數字照實顯示，沒有任何縮圖在飛", () => {
    const board = boardOf(actions(["風景", "藝術", "藝術", "藝術", "風景"]));
    const held = frameOf(board, 1, 3, true);
    expect(held.landed).toEqual([2, 1]);
    expect(held.flights).toEqual([]);
  });

  it("[MOTION-014] 復原是同一件事倒著放：數字往下，縮圖離開資料夾，最後一個進去的最先出來", () => {
    const board = boardOf(actions(["風景", "藝術", "藝術", "藝術", "風景"]));
    const f = frameOf(board, 5, 3, false);
    expect(f.landed).toEqual([2, 1]);
    expect(f.pile).toBe(2);
    expect(f.flights).toEqual([
      { key: "out:4", card: 1, id: "a4", way: "out" },
      { key: "out:3", card: 0, id: "a3", way: "out" },
    ]);
  });

  it("[MOTION-015] 一次前進很多步時最多 6 個在飛，從這一段平均取樣；10,000 個檔案也一樣", () => {
    const dirs = Array.from({ length: 10_000 }, (_, i) => `d${i % 5}`);
    const board = boardOf(actions(dirs));
    const f = frameOf(board, 0, 9000, false);
    expect(MAX_FLIGHTS).toBe(6);
    expect(f.flights).toHaveLength(6);
    expect(new Set(f.flights.map((x) => x.key)).size).toBe(6);
    // spread over the whole stretch, not its first six files
    expect(Math.max(...f.flights.map((x) => Number(x.key.slice(3))))).toBeGreaterThan(6000);
    expect(sum(f.landed)).toBe(9000);
    expect(frameOf(board, 0, 9000, false, 2).flights).toHaveLength(2);
  });

  it("[MOTION-016] 資料夾很多時只畫前 8 張卡，其餘合成一張；不落在資料夾的動作（丟垃圾桶、已知略過或失敗）不算進任何卡片", () => {
    const many = boardOf(actions(Array.from({ length: 30 }, (_, i) => `d${String(i % 12).padStart(2, "0")}`)));
    expect(CARDS_SHOWN).toBe(8);
    expect(many.cards).toHaveLength(8);
    expect(many.more).toBe(4);
    const all = frameOf(many, 0, 30, false);
    expect(all.landed).toHaveLength(9); // the ninth is 「還有 4 個資料夾」
    expect(sum(all.landed)).toBe(30);
    const mixed = boardOf(actions(["a", "a", "a", "a"], (i) => (i === 0 ? { action: "trash" } : i === 1 ? { status: "failed" } : i === 2 ? { status: "skipped" } : {})));
    expect(mixed.cards.map((c) => c.total)).toEqual([1]);
    expect(frameOf(mixed, 0, 4, false).landed).toEqual([1]);
    expect(frameOf(mixed, 0, 3, false)).toMatchObject({ landed: [0], flights: [] });
    // an action without a photo (a video copy) still counts, and flies as a plain chip
    const video = boardOf(actions(["v"], () => ({ asset_id: null })));
    expect(frameOf(video, 0, 1, false).flights).toEqual([{ key: "in:0", card: 0, id: null, way: "in" }]);
    expect(video.cards[0].ids).toEqual([]);
  });
});
