import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { createResolver, parseFrame } from "../src/preview/frames.ts";
import { decodeMap, lookup, mapUrlOf, dataMap, type RawMap } from "../src/preview/sourceMap.ts";

describe("stack frames", () => {
  test("V8 frames, with parentheses in the URL (webpack's layers)", () => {
    expect(parseFrame("    at LazyBox (webpack-internal:///(app-pages-browser)/./components/LazyBox.tsx:42:94)")).toEqual({
      owner: "LazyBox",
      url: "webpack-internal:///(app-pages-browser)/./components/LazyBox.tsx",
      line: 42,
      col: 94,
    });
    expect(parseFrame("    at http://localhost:5173/src/App.tsx:17:21")).toEqual({ owner: undefined, url: "http://localhost:5173/src/App.tsx", line: 17, col: 21 });
    expect(parseFrame("    at Object.react_stack_bottom_frame (http://x/a.js:1:2)")?.owner).toBe("react_stack_bottom_frame");
  });
  test("WebKit / Gecko frames", () => {
    expect(parseFrame("App@http://localhost:5173/src/App.tsx:17:21")).toEqual({ owner: "App", url: "http://localhost:5173/src/App.tsx", line: 17, col: 21 });
  });
});

describe("source maps", () => {
  test("a bundler's map gives back the source line of generated code", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-map-"));
    try {
      writeFileSync(join(dir, "x.tsx"), ["type P = { a: string };", "", "export function Panel(p: P) {", "  const label: string = p.a;", '  return <section title={label}>MARKER</section>;', "}"].join("\n"));
      const out = await Bun.build({ entrypoints: [join(dir, "x.tsx")], sourcemap: "inline", target: "browser", external: ["react", "react/jsx-dev-runtime"] });
      const code = await out.outputs[0]!.text();
      const raw = dataMap(mapUrlOf(code)!) as RawMap;
      const map = decodeMap(raw, "http://localhost:1/x.js");
      const lines = code.split("\n");
      const line = lines.findIndex((l) => l.includes("MARKER"));
      const at = lookup(map, line, lines[line]!.indexOf("MARKER"));
      expect(at?.source.endsWith("x.tsx")).toBe(true);
      expect(at?.line).toBe(4); // 0-based: the JSX line
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("index maps (sections, Turbopack's chunks) shift into the right section", () => {
    const section = (src: string): RawMap => ({ version: 3, sources: [src], mappings: "AAAA;AACA;AACA" });
    const map = decodeMap({ sections: [{ offset: { line: 0, column: 0 }, map: section("turbopack:///[project]/a.tsx") }, { offset: { line: 10, column: 0 }, map: section("turbopack:///[project]/b.tsx") }] }, "http://x/chunk.js");
    expect(lookup(map, 1, 5)).toEqual({ source: "turbopack:///[project]/a.tsx", line: 1, column: 0 });
    expect(lookup(map, 12, 0)).toEqual({ source: "turbopack:///[project]/b.tsx", line: 2, column: 0 });
  });
  test("relative sources resolve against the map's URL", () => {
    const map = decodeMap({ version: 3, sources: ["App.tsx"], mappings: "AAAA" }, "http://127.0.0.1:9/src/App.tsx");
    expect(lookup(map, 0, 0)?.source).toBe("http://127.0.0.1:9/src/App.tsx");
  });
});

describe("resolving frames: only the dev server is fetched", () => {
  const serve = (hits: string[]) =>
    new Promise<{ server: Server; origin: string }>((ok) => {
      const server = createServer((q, s) => {
        hits.push(q.url ?? "");
        s.end("x");
      }).listen(0, "127.0.0.1", () => ok({ server, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}` }));
    });

  test("a URL that only looks like the proxy's (userinfo, a longer port) is never fetched", async () => {
    const upHits: string[] = [];
    const decoyHits: string[] = [];
    const up = await serve(upHits);
    const decoy = await serve(decoyHits);
    const self = "http://127.0.0.1:5123";
    const resolver = createResolver(up.origin, self, tmpdir());
    const decoyHost = decoy.origin.slice("http://".length);
    await resolver.resolve([
      // as string prefixes, these passed: the first then pointed the fetch at the decoy
      `    at A (${self}@${decoyHost}/evil.js:1:1)`,
      `    at B (${self}4/evil.js:1:1)`,
      // the proxy's own: fetched from the dev server
      `    at C (${self}/src/App.tsx:1:1)`,
    ]);
    expect(decoyHits).toEqual([]);
    expect(upHits).toEqual(["/src/App.tsx"]);
    up.server.close();
    decoy.server.close();
  });
});
