// One way to write a date (UX round 156-7): the same day read 「2024 年 12 月」, 「2024年12月19日」,
// 「2024/12/19 上午4:30:00」 and 「2024-12-19」 on four screens, each from its own toLocale…String call.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatDate, formatMonth, isoDay } from "./dates";

const root = `${process.cwd()}/src`;
function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.(test|stories)\./.test(e.name)) out.push(p);
  }
  return out;
}

describe("dates are written one way", () => {
  const at = "2024-12-19T04:30:15Z";

  it("[I18N-012] 日期只有幾種具名的寫法：月份標題、日、日加星期、日期時間（到分鐘，不寫秒）、時間；機器用的 ISO 日另有 isoDay", () => {
    expect(formatMonth(2024, 12, "zh-TW")).toBe("2024 年 12 月");
    expect(formatMonth(2024, 12, "en")).toBe("December 2024");
    expect(formatDate(at, "month", "zh-TW", "UTC")).toBe("2024 年 12 月");
    expect(formatDate(at, "day", "zh-TW", "UTC")).toBe("2024年12月19日");
    expect(formatDate(at, "day", "en", "UTC")).toBe("Dec 19, 2024");
    expect(formatDate(at, "weekday", "zh-TW", "UTC")).toBe("12月19日週四");
    // the day, as above, and the time to the minute: 「2024/12/19 上午4:30:00」 was a second format and a precision nobody reads
    expect(formatDate(at, "dateTime", "zh-TW", "UTC")).toBe(`${formatDate(at, "day", "zh-TW", "UTC")} ${formatDate(at, "time", "zh-TW", "UTC")}`);
    expect(formatDate(at, "dateTime", "zh-TW", "UTC")).toBe("2024年12月19日 上午04:30");
    expect(formatDate(at, "dateTime", "en", "UTC")).toBe("Dec 19, 2024 04:30 AM");
    expect(formatDate(at, "time", "zh-TW", "UTC")).toBe("上午04:30");
    // a number of milliseconds or a Date is the same moment
    expect(formatDate(Date.parse(at), "day", "zh-TW", "UTC")).toBe("2024年12月19日");
    expect(formatDate(new Date(at), "day", "zh-TW", "UTC")).toBe("2024年12月19日");
    // not a date: nothing, rather than 「Invalid Date」 on the page
    expect(formatDate("nonsense", "day", "zh-TW")).toBe("");
    expect(isoDay(at)).toBe("2024-12-19");
  });

  it("[I18N-013] 功能頁與元件不再自己呼叫 toLocaleDateString／toLocaleTimeString／Intl.DateTimeFormat 或把日期 toLocaleString：一律經過 lib/dates", () => {
    const own = [...walk("features"), ...walk("components"), "router.tsx"].filter((f) => {
      const src = readFileSync(join(root, f), "utf-8");
      return /toLocaleDateString\(|toLocaleTimeString\(|Intl\.DateTimeFormat\(|new Date\([^()]*\)\.toLocaleString\(/.test(src);
    });
    expect(own).toEqual([]);
  });
});
