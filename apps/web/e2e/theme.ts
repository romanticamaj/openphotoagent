import { expect, type Page } from "@playwright/test";

export type Theme = "light" | "dark";

/** The app's own setting (設定 → 外觀) decides, and its default is dark: a light system alone changes nothing. Tests
 * that only emulated the system's scheme saw the dark theme twice and never the light one. */
export async function chooseTheme(page: Page, theme: Theme) {
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript((t) => localStorage.setItem("opa.theme", t), theme);
}

/** What the page really shows: every test that names a theme checks it once per page. */
export async function expectTheme(page: Page, theme: Theme) {
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
}
