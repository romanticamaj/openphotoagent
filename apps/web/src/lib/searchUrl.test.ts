// The address of a search (UX round 156-7): a chosen year read `year=%222024%22`, because the router writes every
// value as JSON and a string of digits needs its quotes to stay a string. The facet params are written plainly.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { searchParams } from "../features/search/searchPlan";
import { parseSearch, stringifySearch } from "./searchUrl";

describe("facet params in the address", () => {
  it("[SRCH-UI-091] 年份在網址裡是 year=2024，不是 JSON 加引號的 year=%222024%22；讀回來仍是經過驗證的四位數字字串，舊的加引號網址照樣能讀；其他參數的寫法不變", () => {
    expect(stringifySearch({ q: "海邊", year: "2024" })).toBe("?q=%E6%B5%B7%E9%82%8A&year=2024");
    expect(stringifySearch({ year: "2024" })).toBe("?year=2024");
    expect(stringifySearch({})).toBe("");
    // there and back: a string again, and through the route's own validation
    const back = parseSearch(stringifySearch({ q: "海邊", year: "2024", tag: "beach" }));
    expect(back).toEqual({ q: "海邊", year: "2024", tag: "beach" });
    expect(searchParams(back)).toEqual({ q: "海邊", year: "2024", tag: "beach" });
    // an address shared before this change
    expect(parseSearch("?q=x&year=%222024%22")).toEqual({ q: "x", year: "2024" });
    // not a year: written as the router always did, and thrown away by the validation as before
    expect(stringifySearch({ q: "x", year: "20244" })).toBe("?q=x&year=%2220244%22");
    expect(searchParams(parseSearch("?q=x&year=2024%27%20OR%201%3D1"))).toEqual({ q: "x" });
    expect(searchParams(parseSearch("?q=x&year=99999"))).toEqual({ q: "x" });
    // other params are untouched: numbers stay numbers, objects stay JSON
    expect(parseSearch(stringifySearch({ job: "j1", n: 3, on: true }))).toEqual({ job: "j1", n: 3, on: true });
    expect(readFileSync(`${process.cwd()}/src/router.tsx`, "utf-8")).toMatch(/createRouter\(\{[^}]*parseSearch, stringifySearch[,\s}]/);
  });
});
