import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TemplateError, compileTemplate, render, sanitizeSegment } from "./index.ts";

type Case = Record<string, any>;
const golden = JSON.parse(readFileSync(join(import.meta.dirname, "../../../fixtures/golden/path_template/cases.json"), "utf8"));

describe("[CORE-TPL-025] TS path_template matches the shared golden", () => {
  it("[CORE-TPL-025] a numbered region token does not authorize unknown variables", () => {
    const tpl = compileTemplate("{admin1}/{stem}{ext}");
    const values = { stem: "s", ext: ".jpg", admin1: "京都/府" };
    expect(render(tpl, values, null, "2025-01-01T00:00:00").rel).toBe("京都_府/s.jpg");
    for (const token of ["admin2", "admin11", "category_2", "person1"]) {
      expect(() => compileTemplate("p/{" + token + "}/{stem}{ext}")).toThrow("UNKNOWN_VAR at 3");
    }
    expect(() => compileTemplate("{stem}:photo")).toThrow("TEMPLATE_PATH_ESCAPE at 1");
    expect(() => compileTemplate("{taken_at:%X}")).toThrow("STRFTIME_NOT_ALLOWED at 1");
  });
  it("[CORE-TPL-026] refuses the names no disk takes, as Python does", () => {
    const names = JSON.parse(readFileSync(join(import.meta.dirname, "../../../fixtures/golden/path_template/names.json"), "utf8"));
    for (const t of names.bad) expect(() => compileTemplate(t), JSON.stringify(t)).toThrow(/^TEMPLATE_(NAME_INVALID|PATH_ESCAPE)/);
    for (const t of names.good) expect(() => compileTemplate(t), JSON.stringify(t)).not.toThrow();
  });
  it("[CORE-TPL-027] checks the whole name once it is put together", () => {
    const at = "2025-01-01T00:00:00";
    const rel = (tpl: string, stem: string, ext: string) => render(compileTemplate(tpl), { stem, ext, category_key: "food" }, null, at).rel;
    expect(rel("COM{stem}{ext}", "1", ".jpg")).toBe("COM1_.jpg");
    expect(rel("{stem}N/{category_key}{ext}", "CO", ".jpg")).toBe("CON_/food.jpg");
    expect(rel("{category_key}/{stem}{ext}", "a", ". ")).toBe("food/a");
    expect(rel("{category_key}/{stem}{ext}", "CON .x", ".jpg")).toBe("food/CON_.x.jpg");
    expect(rel("{category_key}/{stem}{ext}", "a", ".j:g")).toBe("food/a.j_g");
  });
  it("[CORE-TPL-025] has at least 200 cases", () => expect(golden.cases.length).toBeGreaterThanOrEqual(200));
  it("[CORE-TPL-025] every case matches Python", () => {
    for (const c of golden.cases as Case[]) {
      if (c.kind === "compile_error") {
        let err: unknown = null;
        try { compileTemplate(c.template); } catch (e) { err = e; }
        expect(err, c.template).toBeInstanceOf(TemplateError);
        expect([(err as TemplateError).code, (err as TemplateError).pos], c.template).toEqual([c.code, c.pos]);
      } else if (c.kind === "segment") {
        expect(sanitizeSegment(c.value), JSON.stringify(c.value)).toBe(c.out);
      } else {
        const r = render(compileTemplate(c.template), c.values, c.taken_at, c.mtime, c.fallback, c.lang);
        expect([r.rel, r.date_source], c.template).toEqual([c.rel, c.date_source]);
      }
    }
  });
});
