import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { affectsScan, watchProject } from "../src/watch.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "rae-watch-")));
mkdirSync(join(dir, "src"), { recursive: true });
mkdirSync(join(dir, "node_modules", "x"), { recursive: true });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The next batch the watcher reports (or [] after `ms`). */
const nextBatch = (stop: { fn?: () => void }, act: () => void, ms = 3000) =>
  new Promise<string[]>((ok) => {
    const t = setTimeout(() => (stop.fn?.(), ok([])), ms);
    stop.fn = watchProject(dir, (files) => (clearTimeout(t), stop.fn?.(), ok(files.sort())), { quietMs: 150 });
    setTimeout(act, 100);
  });

describe("file watcher", () => {
  test("what a scan reads differently: sources and settings, not tests, assets, dependencies or git", () => {
    expect(affectsScan("src/App.tsx")).toBe(true);
    expect(affectsScan("package.json")).toBe(true);
    expect(affectsScan("tsconfig.app.json")).toBe(true);
    expect(affectsScan("next.config.mjs")).toBe(true);
    expect(affectsScan("src/App.test.tsx")).toBe(false);
    expect(affectsScan("src/types.d.ts")).toBe(false);
    expect(affectsScan("src/logo.svg")).toBe(false);
    expect(affectsScan("node_modules/x/index.js")).toBe(false);
    expect(affectsScan(".git/index")).toBe(false);
    expect(affectsScan("vite.config.ts")).toBe(false);
  });

  test("a burst of saves is one batch; what a scan doesn't read isn't in it", async () => {
    const stop: { fn?: () => void } = {};
    const files = await nextBatch(stop, () => {
      writeFileSync(join(dir, "src", "A.tsx"), "export const A = () => <div />;\n");
      writeFileSync(join(dir, "src", "B.ts"), "export const b = 1;\n");
      writeFileSync(join(dir, "src", "A.tsx"), "export const A = () => <span />;\n");
      writeFileSync(join(dir, "node_modules", "x", "index.js"), "module.exports = 1;\n");
      writeFileSync(join(dir, "src", "A.test.tsx"), "test;\n");
    });
    expect(files).toEqual(["src/A.tsx", "src/B.ts"]);
  });

  test("only ignored changes: nothing reported", async () => {
    const stop: { fn?: () => void } = {};
    const files = await nextBatch(stop, () => writeFileSync(join(dir, "node_modules", "x", "other.js"), "1;\n"), 1200);
    expect(files).toEqual([]);
  });
});
