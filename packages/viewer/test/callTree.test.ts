import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@rae/schema";
import { scan } from "../../scanner/src/scan.ts";
import { type CallRow, callersOf, callTree, hasCallTree } from "../src/graph/callTree.ts";
import { buildIndex } from "../src/graph/relations.ts";

const FILES: Record<string, string> = {
  "package.json": `{ "name": "calls-app" }`,
  "src/client.ts": `export const api: any = {};\n`,
  "src/users.tsx": [
    `import { api } from './client';`,
    `import { queryOptions, useMutation, useQuery } from '@tanstack/react-query';`,
    `import { useState } from 'react';`,
    `import { useParams, getRouteApi } from '@tanstack/react-router'; const route = getRouteApi('/users/$id');`,
    `declare const queryClient: any;`,
    `export const userById = (id: string) => queryOptions({ queryKey: ['users', id], queryFn: () => api.users[':id'].$get({ param: { id } }) });`,
    `function normalize(x: string) { return trim(x); }`,
    `function trim(x: string) { userById(x); return x.trim(); }`,
    `export function useRename(id: string) { useState(0); useParams({ strict: false }); return useMutation({ mutationFn: () => { normalize(id); return api.users[':id'].$patch({}); }, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['users'] }) }); }`,
    `export function UserPage({ id }: { id: string }) { useQuery(userById(id)); route.useSearch(); return null; }`,
    `export function RenameButton({ id }: { id: string }) { useRename(id); return null; }`,
    `declare function createContext(v: unknown): any;`,
    `declare function useContext(c: unknown): any;`,
    `export const ThemeContext = createContext(null);`,
    `function trimmed(x: string) { return x.trim(); }`,
    `export function useTheme() { const t = useContext(ThemeContext); return trimmed(t); }`,
    `export function ThemeRoot() { return <ThemeContext.Provider value={1}><Themed /></ThemeContext.Provider>; }`,
    `export function Themed() { useTheme(); return null; }`,
    `export type User = { id: string };`,
  ].join("\n"),
};

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "rae-calls-"));
  for (const [p, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const id = (name: string) => `src/users.tsx#${name}`;
/** A row as text, its rows indented under it. */
const text = (rows: CallRow[], depth = 0): string[] =>
  rows.flatMap((r) => {
    const pad = "  ".repeat(depth);
    if (r.kind === "el") return [`${pad}${s.nodes[r.id]!.name}`, ...text(r.kids, depth + 1)];
    if (r.kind === "api") return [`${pad}${r.call.method} ${r.call.path}`];
    if (r.kind === "helpers") return [`${pad}+${r.ids.map((h) => s.nodes[h]!.name).join(",")}`];
    if (r.kind === "invalidates") return [`${pad}invalidates ${r.key.join("/")}`, ...text(r.kids, depth + 1)];
    if (r.kind === "lib") return [`${pad}lib ${r.name}`];
    if (r.kind === "context") return [`${pad}context ${r.name} from ${r.providers.map((x) => s.nodes[x]!.name).join(",")}`];
    return [`${pad}query ${s.nodes[r.id]!.name} read by ${r.readers.map((x) => s.nodes[x]!.name).join(",")}`];
  });

describe("call tree", () => {
  test("boundaries only: the hook, its API call (a leaf), the query lifted through folded helpers, what it invalidates and who reads that", () => {
    const { rows } = callTree(s, buildIndex(s), id("RenameButton"), "boundaries");
    expect(text(rows)).toEqual([
      "useRename",
      "  PATCH /users/:id",
      "  invalidates users",
      "    query userById read by trim,UserPage",
      "  lib useParams",
      "  lib useMutation",
      "  userById",
      "    GET /users/:id",
      "    lib queryOptions",
      "  +normalize,trim",
    ]);
  });
  test("libraries' hooks and functions are leaves with their package; React's own (useState…) left out", () => {
    const [hook] = callTree(s, buildIndex(s), id("RenameButton"), "boundaries").rows as Extract<CallRow, { kind: "el" }>[];
    const libs = hook!.kids.filter((r): r is Extract<CallRow, { kind: "lib" }> => r.kind === "lib");
    expect(libs.map((l) => `${l.name} ${l.lib && s.nodes[l.lib]!.name}`)).toEqual(["useParams @tanstack/react-router", "useMutation @tanstack/react-query"]);
  });
  test("a hook on what a library's function made (route = getRouteApi(…); route.useSearch()) is that library's", () => {
    const rows = callTree(s, buildIndex(s), id("UserPage"), "boundaries").rows;
    const lib = rows.find((r): r is Extract<CallRow, { kind: "lib" }> => r.kind === "lib" && r.name === "route.useSearch");
    expect(lib?.lib && s.nodes[lib.lib]!.name).toBe("@tanstack/react-router");
  });
  test("each call's site: the caller and the line (a boundary lifted through a helper: the helper's line)", () => {
    const [hook] = callTree(s, buildIndex(s), id("RenameButton"), "boundaries").rows as Extract<CallRow, { kind: "el" }>[];
    expect(hook!.site).toEqual({ from: id("RenameButton"), line: 11 });
    const lifted = hook!.kids.find((r) => r.kind === "el" && r.id === id("userById")) as Extract<CallRow, { kind: "el" }>;
    expect(lifted.site).toEqual({ from: id("trim"), line: 8 });
  });
  test("all calls: the helpers as rows", () => {
    const { rows } = callTree(s, buildIndex(s), id("RenameButton"), "all");
    expect(text(rows).filter((l) => !l.includes("/"))).toContain("  normalize");
  });
  test("a hook's context reads, with who provides them; its helpers folded", () => {
    expect(text(callTree(s, buildIndex(s), id("Themed"), "boundaries").rows)).toEqual(["useTheme", "  context ThemeContext from ThemeRoot", "  +trimmed"]);
  });
  test("what has a call tree to show (the file tree greys out the rest): not a type, not a helper calling nothing", () => {
    const index = buildIndex(s);
    expect(hasCallTree(s, index, id("User"))).toBe(false);
    expect(hasCallTree(s, index, id("trimmed"))).toBe(false);
    expect(hasCallTree(s, index, id("useTheme"))).toBe(true);
    expect(hasCallTree(s, index, "src/users.tsx")).toBe(true);
  });
  test("who calls it", () => {
    expect(callersOf(s, buildIndex(s), id("userById")).map((x) => s.nodes[x]!.name).sort()).toEqual(["UserPage", "trim"]);
  });
});
