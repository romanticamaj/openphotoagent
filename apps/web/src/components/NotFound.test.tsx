// An address that is no page (audit round 153): a bare 「Not Found」 under the last page's title.
import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../lib/i18n";
import { pageTitleKey } from "../lib/pageTitle";

vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children, to, className }: { children: React.ReactNode; to: string; className?: string }) => <a href={to} className={className}>{children}</a>,
}));

import { NotFound } from "./NotFound";

beforeAll(async () => {
  await i18n.changeLanguage("zh-TW");
});

describe("an unknown address", () => {
  it("[VIEW-100] 找不到的頁面：圖示、標題、一句話、回到「照片」的連結；標題是頁面自己的 h1", () => {
    render(<NotFound />);
    const page = screen.getByTestId("not-found");
    // the page's heading: the window title follows it and focus arrives on it (VIEW-054)
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("找不到這個頁面");
    expect(page.querySelector("svg[aria-hidden=true]")).toBeTruthy();
    expect(page.querySelectorAll("p")).toHaveLength(1);
    expect(page.querySelector("p")?.textContent).toBe("這個網址沒有對應的頁面，可能是連結已經失效或打錯了。");
    const home = screen.getByRole("link", { name: "回到照片" });
    expect(home.getAttribute("href")).toBe("/");
    expect(page.textContent).not.toContain("Not Found");
    // no page's name is borrowed for the title: it comes from this heading
    expect(pageTitleKey("/no-such-page")).toBeNull();
    // the router shows it for every address it does not know
    const router = readFileSync(`${process.cwd()}/src/router.tsx`, "utf-8");
    expect(router).toMatch(/createRootRoute\(\{ component: Root, notFoundComponent: NotFound \}\)/);
  });

  it("[VIEW-100] in English too", async () => {
    await i18n.changeLanguage("en");
    try {
      render(<NotFound />);
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Page not found");
      expect(screen.getByRole("link", { name: "Back to Photos" })).toBeTruthy();
    } finally {
      await i18n.changeLanguage("zh-TW");
    }
  });
});
