import { describe, expect, test } from "bun:test";
import { Text } from "@codemirror/state";
import { matchName, rankCompletions } from "@rae/schema/match";
import { importChange, shortSource } from "../src/lib/completion.ts";

const apply = (src: string, name: string, mod: string, typeOnly = false) => {
  const doc = Text.of(src.split("\n"));
  const c = importChange(doc, name, mod, typeOnly) as { from: number; insert: string } | undefined;
  return c ? src.slice(0, c.from) + c.insert + src.slice(c.from) : undefined;
};

describe("completion matching", () => {
  test("prefix, camel humps, a hump inside, the word inside; never scattered letters", () => {
    expect(matchName("use", "useState")).toEqual({ tier: 0, ranges: [0, 3] });
    expect(matchName("uSH", "useSelectionHistory")).toEqual({ tier: 1, ranges: [0, 1, 3, 4, 12, 13] });
    expect(matchName("useSH", "useSelectionHistory")?.tier).toBe(1);
    expect(matchName("History", "useSelectionHistory")).toEqual({ tier: 2, ranges: [12, 19] });
    expect(matchName("lection", "useSelectionHistory")?.tier).toBe(3);
    expect(matchName("test", "DOMTokenList")).toBeUndefined();
    expect(matchName("test", "AuthenticatorAttestationResponse")?.tier).toBe(3);
    expect(matchName("", "anything")).toEqual({ tier: 0, ranges: [] });
  });

  test("ranked: in scope (yours, then libraries), then imports (yours, then libraries), then globals; out of scope only prefix or humps unless more", () => {
    const items = [
      { label: "DOMTokenList", group: "global" as const, scope: false, sort: "15" },
      { label: "AuthenticatorAttestationResponse", group: "global" as const, scope: false, sort: "15" },
      { label: "testIds", group: "project" as const, scope: false, sort: "16" },
      { label: "latestRun", group: "project" as const, scope: true, sort: "11" },
      { label: "test", group: "library" as const, scope: false, sort: "16" },
      { label: "testUtil", group: "project" as const, scope: true, sort: "11" },
    ];
    expect(rankCompletions(items, "test", false).map((r) => r.item.label)).toEqual(["testUtil", "latestRun", "testIds", "test"]);
    // ⌃Space again: the word inside a global too
    expect(rankCompletions(items, "test", true).map((r) => r.item.label)).toContain("AuthenticatorAttestationResponse");
  });
});

test("an object's own members first; use (picks, the file) lifts any; the match still comes first", () => {
  const m = (label: string, extra: object = {}) => ({ label, group: "project" as const, scope: true, sort: "11", ...extra });
  const items = [m("id"), m("scrollTo"), m("title", { own: true }), m("dir", { own: true })];
  const order = (xs: typeof items, word = "") => rankCompletions(xs, word, false).map((r) => r.item.label);
  expect(order(items)).toEqual(["dir", "title", "id", "scrollTo"]);
  // picked twice (4 each) passes the own ones; written once only orders among equals
  expect(order(items.map((i) => (i.label === "scrollTo" ? { ...i, uses: 8 } : i.label === "id" ? { ...i, uses: 1 } : i)))).toEqual(["scrollTo", "dir", "title", "id"]);
  // a prefix beats a much-used name matched inside
  expect(order([m("tabIndex"), m("getAttribute", { uses: 40 })], "t")).toEqual(["tabIndex", "getAttribute"]);
});

describe("auto-import", () => {
  test("into the module's import, after the last import, in the file's quotes; not twice", () => {
    expect(apply(`import { a } from "react";\n\nx`, "useState", "react")).toBe(`import { a, useState } from "react";\n\nx`);
    expect(apply(`import { a, } from 'react'\nx`, "b", "react")).toBe(`import { a, b } from 'react'\nx`);
    expect(apply(`import {\n  a,\n} from "m";\nx`, "b", "m")).toBe(`import {\n  a, b\n} from "m";\nx`);
    expect(apply(`import { a } from "react";`, "a", "react")).toBeUndefined();
    expect(apply(`import x from 'y'\nimport { z } from 'w'\n\ncode`, "useLod", "./lod.ts")).toBe(`import x from 'y'\nimport { z } from 'w'\nimport { useLod } from './lod.ts'\n\ncode`);
    expect(apply(`"use client";\nconst x = 1;`, "a", "m")).toBe(`"use client";\nimport { a } from "m";\nconst x = 1;`);
  });
  test("a type: `import type`, or `type` inside a value import; a value never into `import type`", () => {
    expect(apply(`const x = 1;`, "User", "./user.ts", true)).toBe(`import type { User } from "./user.ts";\nconst x = 1;`);
    expect(apply(`import { a } from "m";\n`, "User", "m", true)).toBe(`import { a, type User } from "m";\n`);
    expect(apply(`import type { A } from "m";\n`, "b", "m")).toBe(`import type { A } from "m";\nimport { b } from "m";\n`);
  });
});

test("a long source keeps its end, in whole folders", () => {
  expect(shortSource("react")).toBe("react");
  expect(shortSource("#/features/design-docs/ui/model-tree/tree-store.ts")).toBe("…/ui/model-tree/tree-store.ts");
  expect(shortSource("#backend/app/information-sources/list-documents-in-change.ts")).toBe("…/list-documents-in-change.ts");
});
