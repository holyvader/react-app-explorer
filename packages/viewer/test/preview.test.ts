import { describe, expect, test } from "bun:test";
import type { Snapshot } from "@rae/schema";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan } from "../../scanner/src/scan.ts";
import { matchItem, projectFile, routeMatches } from "../src/lib/preview.ts";

// Two components named Button (different files), rendered from the same file on lines 6 and 7.
async function project(): Promise<Snapshot> {
  const dir = mkdtempSync(join(tmpdir(), "rae-preview-"));
  const write = (f: string, text: string) => {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  };
  write("package.json", JSON.stringify({ name: "p", dependencies: { react: "*" } }));
  write("src/a/Button.tsx", "export function Button() {\n  return <button>a</button>;\n}\n");
  write("src/b/Button.tsx", "export function Button() {\n  return <button>b</button>;\n}\n");
  write("src/Header.tsx", "export function Header() {\n  return <header />;\n}\n");
  write(
    "src/App.tsx",
    'import { Button as A } from "./a/Button";\nimport { Button as B } from "./b/Button";\nimport { Header } from "./Header";\n\nexport function App() {\n  return (<main>\n    <A />\n    <B />\n    <Header />\n  </main>);\n}\n',
  );
  try {
    return await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
let cached: Promise<Snapshot> | undefined;
const load = () => (cached ??= project());
const fileOf = (s: Snapshot, item: Parameters<typeof matchItem>[1]) => matchItem(s, item, "http://localhost/")?.filePath;

describe("live preview matching", () => {
  test("a page's path finds the project file (a dev server's root may be a subfolder)", async () => {
    const s = await load();
    expect(projectFile(s, "/src/App.tsx")).toBe("src/App.tsx");
    expect(projectFile(s, "src/a/Button.tsx")).toBe("src/a/Button.tsx");
    expect(projectFile(s, "/Users/me/p/src/b/Button.tsx")).toBe("src/b/Button.tsx");
    expect(projectFile(s, "node_modules/x/index.js")).toBeUndefined();
  });

  test("the JSX site tells two components of the same name apart", async () => {
    const s = await load();
    expect(fileOf(s, { name: "Button", at: { file: "/src/App.tsx", line: 7, owner: "App" } })).toBe("src/a/Button.tsx");
    expect(fileOf(s, { name: "Button", at: { file: "/src/App.tsx", line: 8, owner: "App" } })).toBe("src/b/Button.tsx");
  });

  test("a name alone matches only when it's unique", async () => {
    const s = await load();
    expect(fileOf(s, { name: "Header" })).toBe("src/Header.tsx");
    expect(fileOf(s, { name: "Button" })).toBeUndefined();
    expect(fileOf(s, { name: "LinkComponent", at: { file: "node_modules/next/dist/client/link.js" } })).toBeUndefined();
  });

  test("route patterns", () => {
    expect(routeMatches("/", "/")).toBe(true);
    expect(routeMatches("/blog/[slug]", "/blog/hello")).toBe(true);
    expect(routeMatches("/blog/[slug]", "/blog")).toBe(false);
    expect(routeMatches("/docs/[...all]", "/docs/a/b")).toBe(true);
    expect(routeMatches("/docs/[...all]", "/docs")).toBe(false);
    expect(routeMatches("/shop/[[...opt]]", "/shop")).toBe(true);
    expect(routeMatches("/about", "/contact")).toBe(false);
  });
});
