import { describe, expect, test } from "bun:test";
import { layeredTree } from "../src/graph/layeredTree.ts";

const box = (id: string) => ({ id, width: 100, height: 40 });

describe("layered tree layout (Show all changes diagram)", () => {
  test("what uses something sits above it, by the longest way down", () => {
    const at = layeredTree(["a", "b", "c"].map(box), [
      { source: "a", target: "b" },
      { source: "b", target: "c" },
      { source: "a", target: "c" },
    ]);
    expect(at.get("a")!.y).toBeLessThan(at.get("b")!.y);
    expect(at.get("b")!.y).toBeLessThan(at.get("c")!.y);
  });

  test("a cycle still places every card, and nothing overlaps on a level", () => {
    const at = layeredTree(["a", "b", "c", "d"].map(box), [
      { source: "a", target: "b" },
      { source: "b", target: "a" },
      { source: "a", target: "c" },
      { source: "a", target: "d" },
    ]);
    expect(at.size).toBe(4);
    const c = at.get("c")!;
    const d = at.get("d")!;
    expect(c.y).toBe(d.y);
    expect(Math.abs(c.x - d.x)).toBeGreaterThanOrEqual(100);
  });

  test("cards that relate to nothing go below the tree; wide levels wrap", () => {
    const kids = Array.from({ length: 8 }, (_, i) => `k${i}`);
    const at = layeredTree([box("top"), ...kids.map(box), box("alone")], kids.map((k) => ({ source: "top", target: k })), { maxPerRow: 4 });
    const ys = new Set(kids.map((k) => at.get(k)!.y));
    expect(ys.size).toBe(2);
    expect(at.get("alone")!.y).toBeGreaterThan(Math.max(...ys));
  });
});
