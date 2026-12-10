import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@rae/design-system";
import type { GraphNode, Snapshot } from "@rae/schema";
import { copySubmenu, elementMenu, groups, importStatement, showInSubmenu } from "../src/components/menus/elementMenu.tsx";
import { edgeMenuEntries, multiMenuEntries, nodeMenuEntries } from "../src/components/nodeMenu.tsx";
import { keyHint } from "../src/lib/keymap.ts";
import { useExplorer } from "../src/store.ts";

const n = (id: string, kind: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, kind, name: id.split("/").at(-1)!.replace(/\.tsx$/, ""), filePath: "src/Button.tsx", loc: { line: 3, col: 1 }, ...extra }) as unknown as GraphNode;
const snap = (): Snapshot =>
  ({
    schemaVersion: 3,
    createdAt: "2026-12-09T00:00:00.000Z",
    rootDir: "/p",
    framework: "react",
    stats: { files: 2, durationMs: 1, phases: {}, cacheHits: 0, types: false },
    nodes: {
      "src/Button.tsx": n("src/Button.tsx", "module", { name: "Button.tsx" }),
      "src/Button.tsx#Button": n("src/Button.tsx#Button", "component", { name: "Button", moduleId: "src/Button.tsx", exportNames: ["Button"], endLine: 9 }),
      "src/App.tsx#App": n("src/App.tsx#App", "component", { name: "App", filePath: "src/App.tsx", exportNames: ["default"] }),
    },
    edges: [{ from: "src/App.tsx#App", to: "src/Button.tsx#Button", kind: "renders", line: 7 }],
  }) as unknown as Snapshot;

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const find = (es: MenuEntry[], value: string) => es.find((e) => "value" in e && e.value === value);

beforeEach(() => {
  useExplorer.getState().setSnapshot(snap(), "s.json");
  useExplorer.getState().setViewMode("diagram");
  useExplorer.getState().addNodes(["src/App.tsx#App", "src/Button.tsx#Button"], { select: "src/Button.tsx#Button" });
});

describe("groups", () => {
  test("joins with one separator between non-empty groups, none at the ends", () => {
    const a: MenuEntry = { type: "item", value: "a", label: "A", onSelect: () => {} };
    const b: MenuEntry = { type: "item", value: "b", label: "B", onSelect: () => {} };
    expect(labels(groups([], [a], undefined, false, [b], []))).toEqual(["A", "|", "B"]);
    expect(groups()).toEqual([]);
  });
});

describe("importStatement", () => {
  test("named, default and none", () => {
    const s = snap();
    expect(importStatement(s.nodes["src/Button.tsx#Button"]!)).toBe('import { Button } from "./src/Button";');
    expect(importStatement(s.nodes["src/App.tsx#App"]!)).toBe('import App from "./src/App";');
    expect(importStatement(s.nodes["src/Button.tsx"]!)).toBeUndefined();
  });
});

describe("element menu", () => {
  test("groups in the shared order: navigate, the view's own, relations, …, copy/reveal, Claude, destructive last", () => {
    const es = nodeMenuEntries("src/Button.tsx#Button");
    const l = labels(es);
    expect(l[0]).toBe("Show details");
    expect(l.indexOf("Center")).toBeGreaterThan(l.indexOf("Show code"));
    expect(l.indexOf("Used by")).toBeGreaterThan(l.indexOf("Center"));
    expect(l.indexOf("Copy")).toBeGreaterThan(l.indexOf("Used by"));
    expect(l.indexOf("Show in")).toBe(l.indexOf("Copy") + 1);
    expect(l.at(-1)).toBe("Remove from diagram");
    expect(l).not.toContain("Select");
    // no doubled or trailing separators
    expect(l.some((x, i) => x === "|" && (i === 0 || l[i - 1] === "|" || i === l.length - 1))).toBe(false);
  });

  test("Show in leaves out the view on screen and Live preview", () => {
    const m = showInSubmenu("src/Button.tsx#Button");
    expect(m?.type).toBe("submenu");
    const l = labels(m!.type === "submenu" ? m!.entries : []);
    expect(l).not.toContain("Diagram");
    expect(l).not.toContain("Live preview");
    expect(l).toContain("Project tree");
  });

  test("Copy offers name, paths, path:line and the import", () => {
    const m = copySubmenu(["src/Button.tsx#Button"]);
    expect(labels(m!.type === "submenu" ? m!.entries : [])).toEqual(["Name", "Relative path", "Absolute path", "Path:line", "Import statement"]);
  });

  test("a selection of several gets the menu for all of them", () => {
    useExplorer.getState().selectMany(["src/App.tsx#App", "src/Button.tsx#Button"]);
    const l = labels(nodeMenuEntries("src/App.tsx#App"));
    expect(l).toContain("Remove 2 from diagram");
    expect(l).toContain("Ask Claude about 2 selected");
    expect(labels(multiMenuEntries(["src/App.tsx#App", "src/Button.tsx#Button"]))).toContain("Copy");
  });

  test("outside the diagram: no diagram actions, the view's own first after navigation", () => {
    useExplorer.getState().setViewMode("tree");
    const l = labels(elementMenu("src/Button.tsx#Button", { own: [{ type: "item", value: "x", label: "Own", onSelect: () => {} }] }));
    expect(l).not.toContain("Center");
    expect(l.indexOf("Own")).toBeGreaterThan(l.indexOf("Show details"));
  });
});

describe("edge menu", () => {
  test("where it happens, its ends, its kind alone or hidden", () => {
    const l = labels(edgeMenuEntries(snap().edges[0]!));
    expect(l).toEqual(["Show where it happens", "Go to App", "Go to Button", "Select both ends", "|", "Show only Renders", "Hide Renders"]);
  });
});

test("key hints follow the keymap (JetBrains unless VS Code was picked)", () => {
  expect(keyHint("rename")).toBe("Shift+F6");
});
