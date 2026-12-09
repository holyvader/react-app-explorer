import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetFormatters, formatterFor, formatText } from "../src/formatter.ts";

const dirs: string[] = [];
const project = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "rae-fmt-"));
  dirs.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  forgetFormatters();
  return dir;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// a stand-in formatter: a JS launcher (as the real ones are) that upper-cases stdin, or fails on "bad"
const FAKE = `#!/usr/bin/env node
let t = ""; process.stdin.on("data", (d) => (t += d)); process.stdin.on("end", () => { if (t.includes("bad")) { console.error("SyntaxError: bad"); process.exit(2); } process.stdout.write(t.toUpperCase()); });`;

describe("the project's formatter", () => {
  test("the nearest config decides; indentation from it, else .editorconfig, else 2 spaces", () => {
    const dir = project({
      ".editorconfig": "root = true\n[*]\nindent_style = space\nindent_size = 4\n",
      "web/.prettierrc": `{ "useTabs": true, // tabs\n }`,
      "web/src/a.ts": "",
      "api/biome.json": `{ "formatter": { "indentStyle": "space", "indentWidth": 3 } }`,
      "api/src/b.ts": "",
      "lib/c.ts": "",
    });
    expect(formatterFor(join(dir, "web/src/a.ts"))).toMatchObject({ name: "prettier", missing: true, indent: { tabs: true, width: 4 } });
    expect(formatterFor(join(dir, "api/src/b.ts"))).toMatchObject({ name: "biome", indent: { tabs: false, width: 3 } });
    expect(formatterFor(join(dir, "lib/c.ts"))).toEqual({ indent: { tabs: false, width: 4 } });
  });

  test("a package.json's prettier key and an oxfmt config count; biome's default is tabs", () => {
    const dir = project({ "a/package.json": `{ "prettier": { "tabWidth": 8 } }`, "a/x.ts": "", "b/.oxfmtrc.json": `{ "singleQuote": true }`, "b/x.ts": "", "c/biome.json": "{}", "c/x.ts": "" });
    expect(formatterFor(join(dir, "a/x.ts"))).toMatchObject({ name: "prettier", indent: { width: 8, tabs: false } });
    expect(formatterFor(join(dir, "b/x.ts"))).toMatchObject({ name: "oxfmt", indent: { width: 2, tabs: false } });
    expect(formatterFor(join(dir, "c/x.ts"))).toMatchObject({ name: "biome", indent: { tabs: true } });
  });

  test("formats through the project's own install, on stdin; says why when it can't", async () => {
    const dir = project({ ".prettierrc": "{}", "node_modules/.bin/prettier": FAKE, "src/a.ts": "" });
    chmodSync(join(dir, "node_modules/.bin/prettier"), 0o755);
    expect(await formatText(join(dir, "src/a.ts"), "const a = 1;\n")).toEqual({ text: "CONST A = 1;\n", formatter: "prettier" });
    const bad = await formatText(join(dir, "src/a.ts"), "bad");
    expect(bad.text).toBeUndefined();
    expect(bad.error).toContain("SyntaxError");
    const none = project({ "src/a.ts": "" });
    expect((await formatText(join(none, "src/a.ts"), "x")).error).toContain("No formatter");
    const missing = project({ "biome.json": "{}", "a.ts": "" });
    expect((await formatText(join(missing, "a.ts"), "x")).error).toContain("not installed");
  });
});
