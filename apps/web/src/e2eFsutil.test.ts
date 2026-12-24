import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { countFiles, snapshot } from "../e2e/fsutil";

const gone = vi.hoisted(() => ({ afterListing: "", remove: [] as string[] }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const readdirSync = ((dir: string, options?: never) => {
    const listed = fs.readdirSync(dir, options);
    if (dir === gone.afterListing) for (const p of gone.remove) fs.rmSync(p, { recursive: true });
    return listed;
  }) as typeof fs.readdirSync;
  return { ...fs, readdirSync, default: { ...fs, readdirSync } };
});

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "opa-fsutil-"));
  for (const month of ["2024-07", "2024-08"]) {
    mkdirSync(join(root, "2024", month), { recursive: true });
    writeFileSync(join(root, "2024", month, "a.jpg"), month);
  }
});
afterEach(() => {
  gone.afterListing = "";
  gone.remove = [];
  rmSync(root, { recursive: true, force: true });
});

it("[VIS-008] 回歸：清點途中資料夾被復原移除時，只算還在的檔案，不會因此失敗", () => {
  expect(countFiles(root)).toBe(2);
  gone.afterListing = join(root, "2024");
  gone.remove = [join(root, "2024", "2024-08")];
  let counted: unknown;
  try {
    counted = countFiles(root);
  } catch (e) {
    counted = (e as NodeJS.ErrnoException).code;
  }
  expect(counted).toBe(1);
});

it("[VIS-008] 根目錄不存在仍然是錯誤；snapshot 不放寬", () => {
  expect(() => countFiles(join(root, "nowhere"))).toThrow(/ENOENT/);
  gone.afterListing = join(root, "2024");
  gone.remove = [join(root, "2024", "2024-08")];
  expect(() => snapshot(root)).toThrow(/ENOENT/);
});
