// One frame for every page (audit round 153, ADR-0081 「仍未處理」): the page title started at 12 different left edges
// and came in three sizes, so each click in the sidebar moved the content sideways. Every routed page now sits in
// <PageShell width="wide|narrow"> and titles itself with <PageTitle>; the frame and the title are drawn in one place.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import * as Shell from "./PageShell";
import { PageShell, PageTitle } from "./PageShell";

const SRC = join(process.cwd(), "src");
const read = (path: string) => readFileSync(join(SRC, path), "utf-8");
const walk = (dir: string): string[] =>
  readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
const sources = (ext: string) =>
  [...walk("features"), ...walk("components")].filter((f) => f.endsWith(ext) && !/\.(test|stories)\./.test(f));

type Width = "wide" | "narrow";
/** Every path in router.tsx: the component(s) that draw it, and the frame they share. */
const ROUTES: Record<string, { width: Width; file: string; components: string[] }> = {
  // grids: the full width of the page, the same inset on both sides
  "/": { width: "wide", file: "features/viewer/PhotosPage.tsx", components: ["PhotosPage"] },
  "/search": { width: "wide", file: "features/search/SearchPage.tsx", components: ["SearchPage"] },
  "/explore": { width: "wide", file: "features/library/ExplorePage.tsx", components: ["ExplorePage"] },
  "/albums": { width: "wide", file: "features/albums/AlbumsPage.tsx", components: ["AlbumsPage"] },
  "/albums/$albumId": { width: "wide", file: "features/albums/AlbumsPage.tsx", components: ["AlbumPage"] },
  "/videos": { width: "wide", file: "features/videos/VideosPage.tsx", components: ["VideosPage", "LocalVideos"] },
  "/map": { width: "wide", file: "features/map/MapPage.tsx", components: ["MapPage"] },
  "/duplicates": { width: "wide", file: "features/duplicates/DuplicatesPage.tsx", components: ["DuplicatesPage"] },
  "/people": { width: "wide", file: "features/people/PeoplePage.tsx", components: ["PeoplePage"] },
  "/people/find": { width: "wide", file: "features/people/FindPersonPage.tsx", components: ["FindPersonPage"] },
  "/people/$personId": { width: "wide", file: "features/people/FindPersonPage.tsx", components: ["FindPersonPage"] },
  // forms and reading pages: one centred column
  "/organize": { width: "narrow", file: "features/organize/OrganizeWizard.tsx", components: ["OrganizeWizard"] },
  "/plans/$planId": { width: "narrow", file: "features/organize/PlanPage.tsx", components: ["PlanContent"] },
  "/import": { width: "narrow", file: "features/library/ImportPage.tsx", components: ["ImportPage"] },
  "/review": { width: "narrow", file: "features/review/ReviewPage.tsx", components: ["ReviewPage"] },
  "/models": { width: "narrow", file: "features/models/ModelsPage.tsx", components: ["ModelsPage"] },
  "/models/$modelId": { width: "narrow", file: "features/models/ModelsPage.tsx", components: ["ModelCard"] },
  "/settings/integrations": { width: "narrow", file: "features/mcp/IntegrationsPage.tsx", components: ["IntegrationsPage"] },
  "/approvals/$approvalId": { width: "narrow", file: "features/mcp/ApprovalPage.tsx", components: ["ApprovalRequest"] },
  "/system/doctor": { width: "narrow", file: "features/system/DoctorPage.tsx", components: ["DoctorPage"] },
  "/settings": { width: "narrow", file: "features/system/SettingsPage.tsx", components: ["SettingsPage"] },
  "/settings/assistant": { width: "narrow", file: "features/ask/AssistantSettingsPage.tsx", components: ["AssistantSettingsPage"] },
  "/settings/faces": { width: "narrow", file: "features/people/PeoplePage.tsx", components: ["FaceSettingsPage"] },
  "/people/review": { width: "narrow", file: "features/people/PeoplePage.tsx", components: ["FaceReview"] },
};
/** Pages outside the frame, each with its reason. A new page does not belong here. */
const FULL_SCREEN: Record<string, string> = {
  "/welcome": "the first-run flow fills the window and has no page title row",
};
/** Files that may still write <h1> themselves. */
const OWN_H1 = [
  "components/PageShell.tsx", // the one place
  "components/BootGate.tsx", // drawn before the app, outside the shell
  "components/NotFound.tsx", // VIEW-101 keeps it centred, in the shape of an empty state
  "features/auth/LoginPage.tsx", // stands alone, outside the shell
  "features/onboarding/FirstLook.tsx",
  "features/onboarding/Welcome.tsx",
];
/** Style sheets of those screens. */
const OWN_H1_CSS = ["features/onboarding/first-look.css"];

/** The source of one top-level function: from its declaration to the closing brace in column 0. */
function body(file: string, name: string): string {
  const src = read(file).replace(/\r\n/g, "\n");
  const start = src.search(new RegExp(`^(export )?function ${name}\\(`, "m"));
  if (start < 0) throw new Error(`${file}: no function ${name}`);
  const end = src.indexOf("\n}\n", start);
  return src.slice(start, end < 0 ? undefined : end);
}

/** Each `selector { declarations }` of a style sheet, innermost rules of @media and @container included. */
function rules(css: string): Array<{ selector: string; declarations: string }> {
  const out: Array<{ selector: string; declarations: string }> = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    out.push({ selector: m[1].trim().replace(/\s+/g, " "), declarations: m[2] });
  }
  return out;
}
/** Does one of the selector's alternatives end at an h1 (or at the shared title), not at something inside it? */
const targetsTitle = (selector: string) =>
  selector.split(",").some((part) => /(^|[\s>+~(])h1(?![\w-])[^\s>+~]*$/.test(part.trim()) || /\.page-title(?![\w-])[^\s>+~]*$/.test(part.trim()));
const TYPE = /(^|[;\s])(font|font-size|font-weight|line-height|letter-spacing)\s*:/;

describe("the page frame", () => {
  it("[SHELL-001] every route in router.tsx draws inside PageShell, wide or narrow, and names its page with PageTitle", () => {
    const router = read("router.tsx");
    const paths = [...new Set([...router.matchAll(/\bpath: "([^"]+)"/g)].map((m) => m[1]))].sort();
    expect(paths.length).toBeGreaterThan(20);
    // a new page cannot skip the frame: it has to be listed here, with its width
    expect(paths).toEqual([...Object.keys(ROUTES), ...Object.keys(FULL_SCREEN)].sort());
    expect(Object.keys(FULL_SCREEN)).toEqual(["/welcome"]);
    // the router adds no frame of its own around a page
    expect(router).not.toMatch(/max-w-|mx-auto/);

    for (const [path, { width, file, components }] of Object.entries(ROUTES)) {
      for (const name of components) {
        const src = body(file, name);
        const shells = src.match(/<PageShell\b/g) ?? [];
        const sized = [...src.matchAll(/<PageShell width="(wide|narrow)"/g)].map((m) => m[1]);
        expect(shells.length, `${path}: ${name} uses PageShell`).toBeGreaterThan(0);
        expect(sized, `${path}: ${name} is ${width} in every state`).toEqual(shells.map(() => width));
        expect(src, `${path}: ${name} has a PageTitle`).toMatch(/<PageTitle\b/);
      }
    }
  });

  it("[SHELL-002] no page sizes its own title or sets its own page width: no <h1> outside PageTitle, no type rules on h1 in a feature's CSS", () => {
    for (const file of sources(".tsx")) {
      const src = read(file);
      if (!OWN_H1.includes(file)) expect(src, `${file} writes its own <h1>`).not.toMatch(/<h1\b/);
      for (const line of src.split("\n")) {
        // the title takes no classes; the frame takes none that set its width or padding
        expect(line, file).not.toMatch(/<PageTitle\b[^>]*className=/);
        expect(line, file).not.toMatch(/<PageShell\b[^>]*[" ](max-w-|mx-auto|(md:|sm:|lg:)?p[xytblr]?-\d)/);
      }
    }
    const sheets = [...sources(".css"), "styles.css", "studio.css"].filter((f) => !OWN_H1_CSS.includes(f));
    expect(sheets.length).toBeGreaterThan(8);
    const offenders: string[] = [];
    for (const file of sheets) {
      for (const { selector, declarations } of rules(read(file))) {
        if (!targetsTitle(selector) || !TYPE.test(declarations)) continue;
        // the shared rules: the title itself, and the fallback VIEW-101 pins for an <h1> outside the frame
        if (file === "styles.css" && (selector === ".page-title" || selector === ":where(.page h1:not(.sr-only))")) continue;
        if (file === "studio.css" && selector === ".page :where(h1:not(.sr-only))") continue;
        offenders.push(`${file}: ${selector}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("[SHELL-021] 窄版頁面（表單與閱讀頁）與寬版頁面的左緣相同：欄寬不變，但不再置中，換頁時內容不會左右跳（UX 稽核 156-8：寬版從 x=256 開始、窄版從 x=325）", () => {
    const css = read("styles.css").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
    const narrow = css.match(/:where\(\.page-shell\[data-page="narrow"\]\) \{([^}]*)\}/)?.[1] ?? "";
    expect(narrow).toContain("max-width: calc(var(--page-narrow) + 2 * var(--inset));");
    expect(narrow).not.toMatch(/margin(-inline|-left)?\s*:/);
    // and no rule anywhere centres the frame again
    for (const file of ["styles.css", "studio.css", ...sources(".css")]) {
      for (const m of read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (/\.page-shell(?![\w-])[^\s>+~]*$/.test(m[1].trim())) expect(m[2], `${file}: ${m[1].trim()}`).not.toMatch(/margin(-inline|-left)?\s*:[^;]*auto/);
      }
    }
  });

  it("[SHELL-003] the frame is drawn once: one inset, one top offset, one narrow width, one title size", () => {
    const css = read("styles.css").replace(/\s+/g, " ");
    // zero specificity: a page's own class may add to the frame (a taller foot), a utility class may not undo it
    expect(css).toContain(":where(.page-shell) { box-sizing: border-box; width: 100%; min-width: 0; padding: var(--page-top) var(--inset) var(--inset); }");
    // Changed in UX round 156-8 (the reviewer measured content starting at x=256 on wide routes and x=325 on narrow
    // ones): this asserted `margin-inline: auto`, a centred column. The column keeps its width and starts at the same
    // left edge as a wide page (SHELL-021).
    expect(css).toContain(':where(.page-shell[data-page="narrow"]) { max-width: calc(var(--page-narrow) + 2 * var(--inset)); }');
    // the same size as the fallback of VIEW-101, in a box as tall as a button so a row of actions does not move it
    expect(css).toContain(".page-title { min-height: 40px; align-content: center; font-size: clamp(22px, 2vw, 30px); font-weight: 650; line-height: 1.28; letter-spacing: -.025em; text-wrap: balance; }");
    const all = ["styles.css", "studio.css", ...sources(".css")].map((f) => read(f)).join("\n");
    expect(all.match(/--page-narrow\s*:/g)).toHaveLength(1);
    expect(all.match(/--page-top\s*:/g)).toHaveLength(1);
    // nothing else gives the frame a width or moves its left edge
    const moved = ["styles.css", "studio.css", ...sources(".css")].flatMap((file) =>
      rules(read(file))
        .filter(({ selector }) => /\.page-shell(?![\w-])[^\s>+~]*$/.test(selector) && !selector.startsWith(":where(.page-shell"))
        .filter(({ declarations }) => /(^|[;\s])(max-width|width|margin|margin-inline|margin-left|padding|padding-inline|padding-left|padding-top|padding-block)\s*:/.test(declarations))
        .map(({ selector }) => `${file}: ${selector}`),
    );
    // the photo desk scrolls inside itself: its tool row carries the frame's padding instead (same variables)
    expect(moved).toEqual(["features/viewer/photo-desk.css: .photo-desk.page-shell"]);
    const desk = read("features/viewer/photo-desk.css").replace(/\s+/g, " ");
    expect(desk).toContain(".photo-desk.page-shell { padding: 0; }");
    expect(desk).toContain("--desk-padding: var(--inset);");
    expect(desk).toMatch(/\.desk-tools \{[^}]*padding: var\(--page-top\) var\(--desk-padding\) 13px;/);
  });

  it("[SHELL-004] PageShell keeps the page's own element, landmarks and handlers; PageTitle is the h1 and can take focus", () => {
    const title = createRef<HTMLHeadingElement>();
    render(
      <PageShell width="narrow" as="article" aria-labelledby="t" data-testid="frame" className="org-plan">
        <PageTitle id="t" ref={title} tabIndex={-1} data-testid="title">名稱</PageTitle>
      </PageShell>,
    );
    const frame = screen.getByTestId("frame");
    expect(frame.tagName).toBe("ARTICLE");
    expect(frame.getAttribute("data-page")).toBe("narrow");
    expect(frame.className).toBe("page-shell org-plan");
    expect(frame.getAttribute("aria-labelledby")).toBe("t");
    const h1 = screen.getByRole("heading", { level: 1, name: "名稱" });
    expect(h1).toBe(title.current);
    expect(h1.className).toBe("page-title");
    expect(h1.getAttribute("tabindex")).toBe("-1");
    title.current?.focus();
    expect(document.activeElement).toBe(h1);

    render(<PageShell width="wide" data-testid="wide"><PageTitle>照片</PageTitle></PageShell>);
    expect(screen.getByTestId("wide").tagName).toBe("SECTION");
    expect(screen.getByTestId("wide").getAttribute("data-page")).toBe("wide");
    expect(screen.getByTestId("wide").className).toBe("page-shell");
  });

  it("[SHELL-005] 標題與它下面那一句說明的距離只定義一次：PageHeader 包住 PageTitle 與 PageLede，頁面不自己排", () => {
    const { PageHeader, PageLede } = Shell as unknown as {
      PageHeader?: (p: { children: React.ReactNode }) => React.ReactNode; PageLede?: (p: { children: React.ReactNode }) => React.ReactNode;
    };
    expect(PageHeader, "PageShell exports PageHeader").toBeTypeOf("function");
    expect(PageLede, "PageShell exports PageLede").toBeTypeOf("function");
    const Header = PageHeader!;
    const Lede = PageLede!;
    render(<Header><PageTitle>整理照片</PageTitle><Lede>一句說明。</Lede></Header>);
    const header = screen.getByRole("heading", { level: 1, name: "整理照片" }).parentElement!;
    expect(header.tagName).toBe("HEADER");
    expect(header.className).toBe("page-header");
    expect(header.lastElementChild!.tagName).toBe("P");
    expect(header.lastElementChild!.className).toBe("page-lede");
    // one gap, in one place
    const all = ["styles.css", "studio.css", ...sources(".css")].map((f) => read(f)).join("\n").replace(/\s+/g, " ");
    expect(all.match(/\.page-header \{/g)).toHaveLength(1);
    expect(all).toContain(".page-header { display: grid; gap: 4px; min-width: 0; }");
    // the pages that have such a sentence use it, and no longer space the pair themselves
    for (const file of ["features/organize/OrganizeWizard.tsx", "features/library/ImportPage.tsx"]) {
      const src = read(file);
      expect(src, file).toMatch(/<PageHeader>\s*<PageTitle\b[^]*?<PageLede>/);
      expect(src, file).not.toMatch(/<header className="space-y-1">/);
    }
  });

  it("[SHELL-006] 設定頁在 1440×900 不再多出 11 px 的捲動：區塊間距收緊，頁框的留白不動", () => {
    expect(read("features/system/SettingsPage.tsx")).toContain('import "./settings.css";');
    const css = read("features/system/settings.css").replace(/\s+/g, " ");
    expect(css).toContain(".studio-settings.page-shell { gap: 22px; }");
  });

  it("[SHELL-010] 標題下面的那一句說明一律是 PageHeader 裡的 PageLede：沒有頁面在 </PageTitle> 後面直接接 <p>，也沒有樣式表自己調標題與說明的距離（UX 稽核 156：4～24 px 七種）", () => {
    /** a paragraph right under a title that is not the page's description, each with its reason */
    const NOT_A_LEDE: Record<string, string> = {
      "features/review/ReviewPage.tsx": "no paragraph follows; listed so a future one is looked at",
    };
    const offenders: string[] = [];
    for (const file of sources(".tsx")) {
      if (file in NOT_A_LEDE || file === "components/PageShell.tsx") continue;
      const src = read(file).replace(/\{\/\*[^]*?\*\/\}/g, "");
      // the title, then (after an action or two that share its row) a paragraph
      for (const m of src.matchAll(/<\/PageTitle>\s*(?:<\/(?:div|header)>\s*)?<p\b/g)) offenders.push(`${file}:${src.slice(0, m.index).split("\n").length}`);
      if (/<header className="space-y-\d">\s*<PageTitle/.test(src)) offenders.push(`${file}: <header className="space-y-…">`);
    }
    expect(offenders).toEqual([]);
    const spaced = ["styles.css", "studio.css", ...sources(".css")].flatMap((file) =>
      rules(read(file))
        .filter(({ selector }) => /(header|h1|\.page-title|\.page-header)\s*\+\s*p\b/.test(selector) || /\.page-lede/.test(selector))
        .filter(({ selector }) => !(file === "components/page-header.css" && selector === ".page-lede"))
        .filter(({ declarations }) => /(^|[;\s])(margin|margin-top|margin-block|margin-block-start|padding-top)\s*:/.test(declarations))
        .map(({ selector }) => `${file}: ${selector}`),
    );
    expect(spaced).toEqual([]);
  });

  it("[SHELL-011] 區塊標題（h2）只有一個尺寸：section-heading（頁面裡沒有 class 的 h2 也是它）；頁面不用 text-lg／text-base，樣式表不另外給 16～18 px（UX 稽核 156：16、17、18 px 三種）", () => {
    const css = read("studio.css").replace(/\s+/g, " ");
    expect(css).toContain(".section-heading, .page-shell :where(h2:not([class]), h2.text-lg) { font-size: 17px; font-weight: 620; line-height: 1.4; }");
    // 匯入's 「已在圖庫的資料夾」 keeps the two classes IMP-041 pins; the shared rule covers h2.text-lg, so it is 17 px too
    const inTsx = sources(".tsx").filter((file) => file !== "features/library/ImportPage.tsx").flatMap((file) =>
      [...read(file).matchAll(/<h2\b[^>]*className="[^"]*\btext-(lg|base|xl)\b/g)].map(() => file));
    expect(inTsx).toEqual([]);
    /** an h2 that is not a section heading, each with its reason */
    const OWN_SIZE: Record<string, string> = {
      "features/onboarding/first-look.css: .sample h2": "the first-run sample scales with its container",
      "features/videos/video-copy.css: .video-copy-dialog h2": "a dialog's title, 20 px",
    };
    const inCss = ["styles.css", "studio.css", ...sources(".css")].flatMap((file) =>
      rules(read(file))
        .filter(({ selector }) => selector.split(",").some((part) => /(^|[\s>+~(])h2(?![\w-])[^\s>+~]*$/.test(part.trim())))
        .filter(({ declarations }) => /(^|[;\s])font-size\s*:\s*(1[5-9]px|20px|1(\.\d+)?rem|clamp)/.test(declarations))
        .map(({ selector }) => `${file}: ${selector}`)
        .filter((at) => !(at in OWN_SIZE) && at !== "studio.css: .section-heading, .page-shell :where(h2:not([class]), h2.text-lg)" && at !== "studio.css: .empty-state h2"));
    expect(inCss).toEqual([]);
  });
});
