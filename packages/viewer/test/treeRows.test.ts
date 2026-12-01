import { describe, expect, test } from "bun:test";
import { type TreeNode, visibleRows } from "../src/graph/tree.ts";

const decl = (name: string): TreeNode => ({ key: `a/${name}`, kind: "decl", name, path: "a/file.ts", id: `a/file.ts#${name}`, children: [] });
const file: TreeNode = { key: "a/file.ts", kind: "file", name: "file.ts", path: "a/file.ts", id: "a/file.ts", children: [decl("Button"), decl("Card")] };
const folder: TreeNode = { key: "dir:a", kind: "folder", name: "a", path: "a", children: [file] };
const shown = (rows: { node: TreeNode }[]) => rows.map((r) => r.node.name);

describe("visibleRows", () => {
  test("a filter opens what holds a match", () => {
    expect(shown(visibleRows([folder], new Set(), "button").rows)).toEqual(["a", "file.ts", "Button"]);
  });

  test("a row closed by hand while filtering stays closed", () => {
    const { rows } = visibleRows([folder], new Set(), "button", undefined, undefined, new Set(["a/file.ts"]));
    expect(shown(rows)).toEqual(["a", "file.ts"]);
    expect(rows[1]!.open).toBe(false);
  });

  test("without a filter, only what's open shows", () => {
    expect(shown(visibleRows([folder], new Set(["dir:a"]), "").rows)).toEqual(["a", "file.ts"]);
  });
});
