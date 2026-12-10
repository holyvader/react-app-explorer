import { describe, expect, test } from "bun:test";
import { javascript } from "@codemirror/lang-javascript";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { growRange, statementSwap } from "../src/lib/ideKeys.ts";

const make = (doc: string) => {
  const state = EditorState.create({ doc, extensions: javascript({ typescript: true, jsx: true }) });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
};

describe("extend selection", () => {
  test("word, then the call's arguments, the call, the statement, the block's inside, the block…", () => {
    const doc = "function f() {\n  const x = useThing(alpha, beta);\n  return x;\n}\n";
    const s = make(doc);
    let r = { from: doc.indexOf("alpha") + 2, to: doc.indexOf("alpha") + 2 };
    const steps: string[] = [];
    for (let i = 0; i < 7; i++) {
      const g = growRange(s, r.from, r.to);
      if (!g) break;
      steps.push(doc.slice(g.from, g.to));
      r = g;
    }
    expect(steps[0]).toBe("alpha");
    expect(steps[1]).toBe("alpha, beta");
    expect(steps[2]).toBe("(alpha, beta)");
    expect(steps[3]).toBe("useThing(alpha, beta)");
    expect(steps).toContain("const x = useThing(alpha, beta);");
    expect(steps).toContain("const x = useThing(alpha, beta);\n  return x;");
  });
  test("a string's inside before its quotes", () => {
    const doc = 'const s = "hello world";';
    const s = make(doc);
    const at = doc.indexOf("world");
    const w = growRange(s, at, at)!;
    expect(doc.slice(w.from, w.to)).toBe("world");
    const inner = growRange(s, w.from, w.to)!;
    expect(doc.slice(inner.from, inner.to)).toBe("hello world");
    const whole = growRange(s, inner.from, inner.to)!;
    expect(doc.slice(whole.from, whole.to)).toBe('"hello world"');
  });
});

describe("move statement", () => {
  test("swaps whole statements, not lines", () => {
    const doc = "if (a) {\n  one();\n}\nconst b = [\n  1,\n];\n";
    const s = make(doc);
    const swap = statementSwap(s, doc.indexOf("const"), -1)!;
    expect(doc.slice(swap.a.from, swap.a.to)).toBe("const b = [\n  1,\n];");
    expect(doc.slice(swap.b.from, swap.b.to)).toBe("if (a) {\n  one();\n}");
  });
  test("object properties on their own lines; none on one line", () => {
    const doc = "const o = {\n  a: 1,\n  b: 2,\n};\nconst p = { c: 1, d: 2 };\n";
    const s = make(doc);
    const swap = statementSwap(s, doc.indexOf("b: 2"), -1)!;
    expect(doc.slice(swap.b.from, swap.b.to)).toBe("  a: 1,");
    // (one line: the move falls back to moving the line)
    const inline = statementSwap(s, doc.indexOf("d: 2"), -1);
    expect(inline).toBeUndefined();
  });
});
