import { expect, it } from "vitest";
import { rangeText } from "./format";

it("[FACE-UI-094] 估計的時間範圍：同單位只寫一次，低的往下、高的往上取整", () => {
  expect(rangeText(7300, 17000, "zh-TW")).toBe("2～5 小時");
  expect(rangeText(1500, 7000, "zh-TW")).toBe("25 分鐘～2 小時");
  expect(rangeText(130, 290, "zh-TW")).toBe("2～5 分鐘");
  expect(rangeText(3700, 7100, "zh-TW")).toBe("1～2 小時");
  expect(rangeText(5, 40, "zh-TW")).toBe("1 分鐘");
  expect(rangeText(7300, 17000, "en")).toBe("2–5 hours");
  expect(rangeText(5, 40, "en")).toBe("1 minute");
});
