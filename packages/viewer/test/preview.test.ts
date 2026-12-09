import { describe, expect, test } from "bun:test";
import type { Snapshot } from "@rae/schema";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan } from "../../scanner/src/scan.ts";
import { crumbsOf, matchItem, projectFile, routeAt, routeMatches, routeParams } from "../src/lib/preview.ts";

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

  test("route parameters' values", () => {
    expect(routeParams("/blog/[slug]", "/blog/hello%20there")).toEqual([["slug", "hello there"]]);
    expect(routeParams("/docs/[...all]", "/docs/a/b")).toEqual([["all", "a/b"]]);
    expect(routeParams("/posts/$postId", "/posts/7")).toEqual([["postId", "7"]]);
    expect(routeParams("/about", "/about")).toEqual([]);
  });
});

// A Next app: app/ (layout) → (shop) group → products/[id] and products/new pages.
async function nextApp(): Promise<Snapshot> {
  const dir = mkdtempSync(join(tmpdir(), "rae-preview-next-"));
  const write = (f: string, text: string) => {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  };
  write("package.json", JSON.stringify({ name: "n", dependencies: { react: "*", next: "*" } }));
  write("app/layout.tsx", "export default function RootLayout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n");
  write("app/page.tsx", "export default function Home() {\n  return <main />;\n}\n");
  write("components/Price.tsx", "export function Price() {\n  return <b>1</b>;\n}\n");
  write("components/Card.tsx", 'import { Price } from "./Price";\nexport function Card() {\n  return <div><Price /></div>;\n}\n');
  write("app/(shop)/products/[id]/page.tsx", 'import { Card } from "../../../../components/Card";\nexport default function Product() {\n  return <Card />;\n}\n');
  write("app/(shop)/products/new/page.tsx", "export default function NewProduct() {\n  return <form />;\n}\n");
  try {
    return await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
let nextCached: Promise<Snapshot> | undefined;
const loadNext = () => (nextCached ??= nextApp());

describe("live preview route bar", () => {
  test("the most specific page route serves a path", async () => {
    const s = await loadNext();
    expect(routeAt(s, "/products/new")?.route?.url).toBe("/products/new");
    expect(routeAt(s, "/products/42")?.route?.url).toBe("/products/[id]");
    expect(routeAt(s, "/")?.route?.url).toBe("/");
    expect(routeAt(s, "/nowhere")).toBeUndefined();
  });

  test("the breadcrumb: route segments, then the components on screen down to the one shown", async () => {
    const s = await loadNext();
    const id = (name: string) => Object.values(s.nodes).find((n) => n.kind === "component" && n.name === name)!.id;
    const items = [
      { id: 1, name: "RootLayout", server: true },
      { id: 2, name: "Product", server: true, parent: 1 },
      { id: 3, name: "Card", parent: 2 },
      { id: 4, name: "Price", parent: 3 },
    ];
    const matched = new Map([
      [1, id("RootLayout")],
      [2, id("Product")],
      [3, id("Card")],
      [4, id("Price")],
    ]);
    const href = "http://localhost:3000/products/42";
    const labels = (shown?: string) => crumbsOf(s, items, matched, href, shown).map((c) => `${c.kind[0]}:${c.label}`);
    expect(labels(id("Price"))).toEqual(["r:/", "r:(shop)/products/[id]", "e:RootLayout", "e:Product", "e:Card", "e:Price"]);
    // nothing on screen shown: down to the page
    expect(labels()).toEqual(["r:/", "r:(shop)/products/[id]", "e:RootLayout", "e:Product"]);
    // the file shown: its component on screen
    expect(labels(s.nodes[id("Card")]!.moduleId)).toEqual(["r:/", "r:(shop)/products/[id]", "e:RootLayout", "e:Product", "e:Card"]);
  });
});
