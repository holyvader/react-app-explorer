import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { closeCodeNav, codeRequest, fileProblems, findDefinition, findTypeDefinition, findUsages, hoverInfo, isCodeOp, parseCodeNavQuery, searchFiles } from "../src/codeNav.ts";

const root = join(import.meta.dir, "../../fixtures/next-app");

afterAll(() => closeCodeNav());

describe("code navigation (tsgo)", () => {
  test("go to declaration follows an import to the declaration", async () => {
    // app/page.tsx line 16: `<TodoList userId={user.id} />`
    const r = await findDefinition(root, "app/page.tsx", 16, 9, "t1");
    expect(r.error).toBeUndefined();
    expect(r.name).toBe("TodoList");
    expect(r.locations).toHaveLength(1);
    expect(r.locations[0]).toMatchObject({ file: "components/TodoList.tsx", line: 4, col: 22, endCol: 30 });
  }, 60_000);

  test("a library's declaration is marked outside the project", async () => {
    const r = await findDefinition(root, "app/page.tsx", 1, 10, "t1");
    expect(r.name).toBe("Suspense");
    expect(r.locations.length).toBeGreaterThan(0);
    expect(r.locations.every((l) => l.outside)).toBe(true);
  }, 60_000);

  test("find usages lists imports, usages and the declaration", async () => {
    // app/page.tsx line 7: `const user = await getUser();`
    const r = await findUsages(root, "app/page.tsx", 7, 22, "t1");
    expect(r.name).toBe("getUser");
    const where = r.locations.map((l) => `${l.file}:${l.line}:${l.role}`);
    expect(where).toContain("app/page.tsx:2:import");
    expect(where).toContain("app/page.tsx:7:usage");
    expect(where).toContain("lib/data.ts:6:declaration");
  }, 60_000);

  test("no name at the position: nothing", async () => {
    const r = await findDefinition(root, "app/page.tsx", 5, 0, "t1");
    expect(r.locations).toEqual([]);
  }, 60_000);

  test("hover: what it is, its type and docs", async () => {
    expect(await hoverInfo(root, "app/page.tsx", 7, 22, "t1")).toMatchObject({ name: "getUser", kind: "function", type: "() => Promise<User | null>" });
    expect(await hoverInfo(root, "app/page.tsx", 7, 9, "t1")).toMatchObject({ name: "user", kind: "const", type: "User | null" });
    const lib = await hoverInfo(root, "app/page.tsx", 1, 10, "t1");
    expect(lib.docs).toContain("fallback");
  }, 60_000);

  test("go to type definition sees through `| null`", async () => {
    const r = await findTypeDefinition(root, "app/page.tsx", 7, 9, "t1");
    expect(r.locations).toHaveLength(1);
    expect(r.locations[0]).toMatchObject({ file: "lib/data.ts", line: 3 });
  }, 60_000);

  test("problems: TypeScript's errors with their places", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-problems-"));
    writeFileSync(join(dir, "tsconfig.json"), `{ "compilerOptions": { "strict": true, "noEmit": true } }`);
    writeFileSync(join(dir, "bad.ts"), `const a: number = "x";\nexport const b = a;\n`);
    const r = await fileProblems(dir, "bad.ts", "p1");
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatchObject({ line: 1, col: 6, endLine: 1, endCol: 7, severity: "error", code: 2322 });
    closeCodeNav();
  }, 60_000);

  test("find in files: plain, whole word, regex, case", async () => {
    const plain = await searchFiles(root, "getUser");
    expect(plain.locations.map((l) => `${l.file}:${l.line}`)).toEqual(expect.arrayContaining(["app/page.tsx:2", "app/page.tsx:7", "lib/data.ts:6"]));
    expect(plain.locations.every((l) => !l.file.includes(".explorer"))).toBe(true);
    const word = await searchFiles(root, "user", { word: true, caseSensitive: true, include: "app/page" });
    expect(word.locations.every((l) => l.text.slice(l.col, l.endCol) === "user")).toBe(true);
    const re = await searchFiles(root, "get(User|Todos)\\(", { regex: true });
    expect(re.locations.length).toBeGreaterThan(1);
    expect((await searchFiles(root, "(", { regex: true })).error).toBeDefined();
  });

  test("one handler for every route", async () => {
    expect((await codeRequest("nope", new URLSearchParams(`path=${root}`))).status).toBe(404);
    expect((await codeRequest("problems", new URLSearchParams(`path=${root}&file=../x.ts`))).status).toBe(400);
    expect((await codeRequest("search", new URLSearchParams(`path=${root}&q=TodoList`))).status).toBe(200);
  });

  test("operations by name", () => {
    expect(isCodeOp("hover")).toBe(true);
    expect(isCodeOp("toString")).toBe(false);
  });

  test("query parsing refuses paths leaving the project", () => {
    expect(parseCodeNavQuery(new URLSearchParams("path=/x&file=../etc/passwd&line=1&col=0"))).toHaveProperty("error");
    expect(parseCodeNavQuery(new URLSearchParams("path=/x&file=a.ts&line=0&col=0"))).toHaveProperty("error");
    expect(parseCodeNavQuery(new URLSearchParams("path=/x&file=a.ts&line=3&col=2&rev=r"))).toEqual({ root: "/x", file: "a.ts", line: 3, col: 2, rev: "r" });
  });
});
