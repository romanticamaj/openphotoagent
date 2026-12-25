import { feature } from "topojson-client";
import { expect, it } from "vitest";
import atlas from "world-atlas/countries-50m.json";
import { countryName, photosByCountry } from "./countries";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const borders = feature(atlas as any, (atlas as any).objects.countries) as unknown as GeoJSON.FeatureCollection;
const at = (...places: Array<[number, number]>) => places.map(([lat, lon], i) => ({ id: String(i), lat, lon }));

it("[MAP-023] 回歸：沒有街道圖時看不出照片在哪裡；依國家列出張數，多的在前", () => {
  const seen = photosByCountry(borders, at([35.01, 135.77], [35.68, 139.69], [25.03, 121.56]));
  expect(seen.map((c) => [countryName(c.name, "zh-TW"), c.count])).toEqual([["日本", 2], ["台灣", 1]]);
  expect(seen[0].bbox).toEqual([135.77, 35.01, 139.69, 35.68]); // to go there: around the photos, not the country
});

it("[MAP-023] 海邊的照片算在最近的國家；大海中央的不算在任何國家", () => {
  // Kaohsiung harbour and Enoshima fall just outside the simplified coast; the last is the middle of the Pacific
  const seen = photosByCountry(borders, at([22.61, 120.26], [35.299, 139.48], [0, -150]));
  expect(seen.map((c) => countryName(c.name, "zh-TW")).sort()).toEqual(["台灣", "日本"].sort());
  expect(seen.reduce((n, c) => n + c.count, 0)).toBe(2);
});

it("[MAP-023] 國名用介面的語言；認不得的名稱照原樣，不會寫錯", () => {
  expect(countryName("Japan", "en")).toBe("Japan");
  expect(countryName("United States of America", "zh-TW")).toBe("美國");
  expect(countryName("Atlantis", "zh-TW")).toBe("Atlantis");
});

it("[MAP-023] 一萬張照片不讓頁面停頓", () => {
  const many = Array.from({ length: 10_000 }, (_, i) => ({ id: String(i), lat: 34 + (i % 100) / 50, lon: 135 + (i % 97) / 40 }));
  const t0 = performance.now();
  const n = photosByCountry(borders, many).reduce((s, c) => s + c.count, 0);
  expect(n).toBeLessThanOrEqual(10_000);
  expect(performance.now() - t0).toBeLessThan(1000);
});
