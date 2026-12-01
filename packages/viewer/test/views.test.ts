import { describe, expect, test } from "bun:test";
import type { Snapshot } from "@rae/schema";
import { scan } from "../../scanner/src/scan.ts";
import { ledgerRows, sortLedger } from "../src/graph/ledger.ts";
import { DEFAULT_EXCLUDED } from "../src/graph/packages.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { renderStack, type StackNode, stackRoots, stacksReaching } from "../src/graph/renderStack.ts";

// A fresh snapshot of the Next.js fixture (not merged: pages are modules declaring their component).
let cached: Promise<Snapshot> | undefined;
const load = () => (cached ??= scan(new URL("../../fixtures/next-app", import.meta.url).pathname, { cache: false, types: false, mergeSingleExport: false }));
const filter = { excluded: new Set(DEFAULT_EXCLUDED), hideAll: false, showAssets: false, hideRemoved: false };
const ids = (n: StackNode): string[] => [n.id, ...n.kids.flatMap(ids)];

describe("render stack", () => {
  test("entry points are the routes with a page", async () => {
    const s = await load();
    expect(stackRoots(s, buildIndex(s), filter).map((r) => r.label)).toEqual(["/", "/dashboard"]);
  });

  test("a route's layout wraps its page, which renders down to the server action it calls", async () => {
    const s = await load();
    const { tree, truncated } = renderStack(s, buildIndex(s), "route:/", filter);
    expect(truncated).toBe(false);
    expect(tree.id).toBe("app/layout.tsx#RootLayout");
    const page = tree.kids.find((k) => k.via === "children")!;
    expect(page.id).toBe("app/page.tsx#HomePage");
    expect(ids(page)).toContain("components/TodoItem.tsx#TodoItem");
    const call = ids(tree).find((id) => id.endsWith("#addTodo"));
    expect(call).toBeDefined();
    // width: the leaves under a block add up to its parent's
    expect(tree.leaves).toBe(tree.kids.reduce((n, k) => n + k.leaves, 0));
  });

  test("without routes, the components nothing else renders are the entry points", async () => {
    const s = await scan(new URL("../../fixtures/react-app", import.meta.url).pathname, { cache: false, types: false, mergeSingleExport: false });
    const index = buildIndex(s);
    const roots = stackRoots(s, index, filter);
    expect(roots.map((r) => r.label)).toContain("App");
    expect(renderStack(s, index, roots[0]!.id, filter).tree.kids.length).toBeGreaterThan(0);
  });

  test("each element knows the routes holding it", async () => {
    const s = await load();
    const reach = stacksReaching(s, buildIndex(s), filter);
    expect(reach.get("app/layout.tsx#RootLayout")?.size).toBe(2);
    expect(reach.get("components/Chart.tsx#Chart")).toEqual(new Set(["route:/dashboard"]));
  });
});

describe("ledger", () => {
  test("every declaration once, files and routes left out, counted both ways", async () => {
    const s = await load();
    const index = buildIndex(s);
    const rows = ledgerRows(s, index, filter, stacksReaching(s, index, filter));
    expect(rows.every((r) => !["module", "route", "external"].includes(r.kind))).toBe(true);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    const header = rows.find((r) => r.name === "Header")!;
    expect(header.usedBy).toBeGreaterThan(0);
    expect(header.routes).toBe(2);
  });

  test("sorted by a column, ties by weight", async () => {
    const s = await load();
    const index = buildIndex(s);
    const rows = ledgerRows(s, index, filter, stacksReaching(s, index, filter));
    const byUse = sortLedger(rows, { key: "usedBy", dir: -1 });
    for (let i = 1; i < byUse.length; i++) expect(byUse[i - 1]!.usedBy).toBeGreaterThanOrEqual(byUse[i]!.usedBy);
    const byName = sortLedger(rows, { key: "name", dir: 1 });
    expect(byName.map((r) => r.name)).toEqual([...byName.map((r) => r.name)].sort((a, b) => a.localeCompare(b)));
  });
});
