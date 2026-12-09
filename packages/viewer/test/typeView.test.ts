import { describe, expect, test } from "bun:test";
import { parseType } from "../src/lib/typeView.ts";

describe("a type's text parsed for laying out", () => {
  test("bracket groups nest; brackets inside string literals don't count", () => {
    const parts = parseType(`{ a: "{(x"; b: ({ c: 1; } | [d])[]; }[]`);
    expect(parts).toHaveLength(2);
    const obj = parts[0] as { open: string; parts: unknown[]; text: string };
    expect(obj.open).toBe("{");
    expect(obj.text).toBe(`{ a: "{(x"; b: ({ c: 1; } | [d])[]; }`);
    expect(obj.parts[0]).toBe(` a: "{(x"; b: `);
    const paren = obj.parts[1] as { open: string; parts: { open: string }[] };
    expect(paren.open).toBe("(");
    expect(paren.parts.map((p) => (typeof p === "string" ? p : p.open))).toEqual(["{", " | ", "["]);
    expect(parts[1]).toMatchObject({ open: "[", parts: [], text: "[]" });
  });
  test("unbalanced text never throws", () => {
    expect(() => parseType("{ a: (b")).not.toThrow();
    expect(() => parseType("a) }")).not.toThrow();
  });
});
