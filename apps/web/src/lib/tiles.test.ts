// One photo grid (UX round 156-7): the library drew 268×201 tiles 16 px apart, search 186 px squares 5 px apart and
// 分類 220×165 tiles 10 px apart. The gap, the corner and the target height are named once; each grid keeps the
// shape of tile its own tests pin (justified rows, squares, 4:3 with a caption).
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { TILE_GAP, TILE_TARGETS, applyTileSize, storedTileSize } from "./tiles";
import { fitRow, justify, single } from "../features/viewer/layout";
import { timelineSize } from "../features/viewer/timeline";

const read = (f: string) => readFileSync(`${process.cwd()}/src/${f}`, "utf-8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.tileSize;
});

describe("one photo grid", () => {
  it("[VIEW-123] 圖庫、搜尋與分類的縮圖用同一個間距（--tile-gap，與圖庫排版用的 TILE_GAP 相同）與同一個圓角；不再各寫各的 gap", () => {
    const studio = read("studio.css");
    expect(studio).toMatch(new RegExp(`:root \\{[^}]*--tile-gap: ${TILE_GAP}px;`));
    expect(studio.match(/--tile-gap\s*:/g)).toHaveLength(1); // one value, on every width
    expect(studio).toMatch(/\.studio-results \[role="grid"\], \.studio-results \[data-testid="search-skeleton"\] \{ gap: var\(--tile-gap\);/);
    expect(studio).not.toMatch(/\.studio-results \[role="grid"\][^{]*\{[^}]*gap: \d/);
    const explore = read("features/explore/classification.css");
    expect(explore).toMatch(/\.classification \.explore-grid \{[^}]*column-gap: ?var\(--tile-gap\);/);
    expect(explore).not.toMatch(/\.explore-grid \{[^}]*(?<![-\w])gap: ?[.\d]/);
    expect(explore).toMatch(/\.classification \.explore-tile img \{ border-radius: ?var\(--tile-radius\); \}/);
    // the library's rows are laid out in script: the same number
    expect(single([1.5, 1], 180).rows[0].tiles[1].x).toBe(270 + TILE_GAP);
    expect(fitRow([1.5, 1], 500 + TILE_GAP, 200).rows[0].tiles[1].x).toBeCloseTo(300 + TILE_GAP, 6);
    const rows = justify([1, 1, 1, 1], 400 + 3 * TILE_GAP, 100).rows;
    expect(rows[0].tiles[1].x - rows[0].tiles[0].w).toBeCloseTo(TILE_GAP, 6);
  });

  it("[VIEW-136] 分類頁的縮圖從外框到圖片都是共用的圓角（--tile-radius）：外框與按鈕原本是 4 px、稽核量到 0，旁邊的圖庫與搜尋是 6 px（UX 稽核 156-8）", () => {
    const explore = read("features/explore/classification.css");
    expect(explore).toMatch(/\.classify-photo \{[^}]*border-radius: ?var\(--tile-radius\);/);
    expect(explore).toMatch(/\.classification \.explore-tile \{[^}]*border-radius: ?var\(--tile-radius\);/);
    expect(explore).toMatch(/\.classification \.explore-tile img \{ border-radius: ?var\(--tile-radius\); \}/);
    expect(explore).not.toMatch(/\.(classify-photo|explore-tile)[^{]*\{[^}]*border-radius: ?var\(--radius-photo\)/);
  });

  it("[VIEW-124] 縮圖大小的設定（緊密／標準／舒適）是全站的：三個格線用同一個目標高度（120／180／240 px），搜尋的方格與分類的 4:3 縮圖都由它算出欄寬；設定記在這台裝置，開啟時就套用", () => {
    expect(TILE_TARGETS).toEqual({ comfortable: 240, standard: 180, compact: 120 });
    // the library's own rows use the same table
    expect(timelineSize(4000, "comfortable").target).toBe(240);
    expect(timelineSize(4000, "standard").target).toBe(180);
    expect(timelineSize(4000, "compact").target).toBe(120);
    const studio = read("studio.css");
    expect(studio).toMatch(/:root \{[^}]*--tile-h: 180px;/);
    expect(studio).toContain(':root[data-tile-size="comfortable"] { --tile-h: 240px; }');
    expect(studio).toContain(':root[data-tile-size="compact"] { --tile-h: 120px; }');
    // squares as tall as the target; 4:3 tiles as tall as the target
    expect(studio).toMatch(/\.studio-results \[role="grid"\], \.studio-results \[data-testid="search-skeleton"\] \{ gap: var\(--tile-gap\); grid-template-columns: repeat\(auto-fill, ?minmax\(min\(var\(--tile-h\), ?100%\), ?1fr\)\); \}/);
    expect(read("features/explore/classification.css")).toMatch(/\.classification \.explore-grid \{ grid-template-columns: ?repeat\(auto-fill, ?minmax\(min\(calc\(var\(--tile-h\) \* 4 \/ 3\), ?100%\), ?1fr\)\);/);
    // the choice: stored, validated, on <html> for every page
    expect(storedTileSize()).toBe("standard");
    localStorage.setItem("opa.photoDensity", "compact");
    expect(storedTileSize()).toBe("compact");
    localStorage.setItem("opa.photoDensity", "<b>");
    expect(storedTileSize()).toBe("standard");
    applyTileSize("comfortable");
    expect(document.documentElement.dataset.tileSize).toBe("comfortable");
    expect(localStorage.getItem("opa.photoDensity")).toBe("comfortable");
    // the app puts the stored choice on <html> as it starts; the library's control goes through the same function
    expect(readFileSync(`${process.cwd()}/src/main.tsx`, "utf-8")).toMatch(/applyTileSize\(storedTileSize\(\)\)/);
    expect(readFileSync(`${process.cwd()}/src/features/viewer/PhotosPage.tsx`, "utf-8")).toMatch(/applyTileSize\(size\)/);
  });
});
