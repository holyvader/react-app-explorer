import { describe, expect, test } from "bun:test";
import type { GraphNode, Snapshot } from "@rae/schema";
import { changedDeclarations, changedLines } from "../src/lib/changedElements.ts";

const decl = (id: string, line: number, endLine: number, kind: GraphNode["kind"] = "function"): GraphNode =>
  ({ id, kind, name: id, filePath: "src/a.ts", loc: { line, column: 0 }, endLine }) as unknown as GraphNode;
const snap = (nodes: GraphNode[]) => ({ rootDir: "/p", nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) }) as unknown as Snapshot;

describe("changed declarations (Changes view, Show all changes)", () => {
  const before = ["function a() {", "  return 1;", "}", "", "function b() {", "  return 2;", "}"].join("\n");

  test("an edited line marks the declaration it's in as changed", () => {
    const now = before.replace("return 2;", "return 3;");
    const out = changedDeclarations(snap([decl("a", 1, 3), decl("b", 5, 7)]), "src/a.ts", changedLines(before, now));
    expect(out.map((e) => [e.node.id, e.change])).toEqual([["b", "changed"]]);
  });

  test("a declaration whose every line is new is added", () => {
    const now = `${before}\n\nfunction c() {\n  return 4;\n}`;
    const out = changedDeclarations(snap([decl("a", 1, 3), decl("b", 5, 7), decl("c", 9, 11)]), "src/a.ts", changedLines(before, now));
    expect(out.map((e) => [e.node.id, e.change])).toEqual([["c", "added"]]);
  });

  test("a deleted line touches the lines around it", () => {
    const now = before.replace("  return 1;\n", "");
    const out = changedDeclarations(snap([decl("a", 1, 2), decl("b", 4, 6)]), "src/a.ts", changedLines(before, now));
    expect(out.map((e) => e.node.id)).toEqual(["a"]);
  });

  test("a new file: everything in it is added; modules are left out", () => {
    const out = changedDeclarations(snap([decl("m", 1, 7, "module"), decl("a", 1, 3)]), "src/a.ts", { added: new Set(), touched: new Set(), all: true });
    expect(out.map((e) => [e.node.id, e.change])).toEqual([["a", "added"]]);
  });
});
