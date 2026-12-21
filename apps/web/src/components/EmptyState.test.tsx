import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EmptyState } from "./EmptyState";

describe("the shared empty state", () => {
  it("[EMPTY-001] 一個 48 px 圖示、一行標題、一句說明、最多一個主要動作與一個次要連結；圖示不被朗讀", () => {
    const primary = vi.fn();
    const secondary = vi.fn();
    render(
      <EmptyState icon="search" title="找不到符合的照片" body="換個說法再試一次。"
        action={{ label: "清除篩選條件", onClick: primary }} secondary={{ label: "瀏覽分類", onClick: secondary }} />,
    );
    const box = screen.getByTestId("empty-state");
    const icon = box.querySelector("svg")!;
    expect(icon.getAttribute("width")).toBe("48");
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("heading", { level: 2, name: "找不到符合的照片" })).toBeTruthy();
    expect(box.textContent).toContain("換個說法再試一次。");
    expect(box.querySelectorAll("button")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "清除篩選條件" }));
    fireEvent.click(screen.getByRole("button", { name: "瀏覽分類" }));
    expect(primary).toHaveBeenCalledTimes(1);
    expect(secondary).toHaveBeenCalledTimes(1);
  });
  it("[EMPTY-002] 沒有說明與動作時只有圖示和標題；附帶的內容排在下面", () => {
    render(<EmptyState icon="copies" title="沒有找到重複照片"><p>更多</p></EmptyState>);
    const box = screen.getByTestId("empty-state");
    expect(box.querySelectorAll("button")).toHaveLength(0);
    expect(box.querySelectorAll("p")).toHaveLength(1);
    expect(box.lastElementChild?.textContent).toBe("更多");
  });
});
