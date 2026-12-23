import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../lib/i18n";
import { Facet } from "./SearchPage";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

describe("search facets", () => {
  it("[SRCH-FAC-010] 回歸：篩選顯示中文名稱，不是 people.child 這種 key（驗證第 1 輪）", () => {
    const pick = vi.fn();
    render(<Facet label="標籤" values={{ "people.child": 9, 地板: 3 }} names={{ "people.child": "小孩" }} onPick={pick} />);
    expect(screen.queryByText(/people\.child/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /小孩/ }));
    expect(pick).toHaveBeenCalledWith("people.child"); // the filter still uses the key
    expect(screen.getByRole("button", { name: /地板/ })).toBeTruthy(); // a free tag is its own name
  });

  it("[SRCH-UI-093] 篩選晶片的名稱與張數分得開：之間有間距、張數是另一個樣子（同「分類」頁的晶片），讀出來是「2024，10 張」而不是「202410」（UX 稽核 156-9：「2024」+10 讀成日期，「art20」）", () => {
    render(<Facet label="年份" values={{ "2024": 10, "2023": 1234 }} onPick={vi.fn()} />);
    const chip = screen.getByRole("button", { name: "2024，10 張" });
    expect(screen.getByRole("button", { name: "2023，1,234 張" })).toBeTruthy();
    const count = chip.querySelector(".chip-count")!;
    expect(count.textContent).toBe("10");
    expect(count.className).toContain("tnum");
    expect(chip.textContent).toBe("202410"); // two nodes: the gap is the chip's own, not a space that a flex row drops
    const sheet = readFileSync(`${process.cwd()}/src/styles.css`, "utf-8").replace(/\s+/g, " ");
    expect(sheet).toMatch(/\.facet-chip \{[^}]*display: inline-flex;[^}]*gap: 6px;[^}]*\}/);
  });
});
