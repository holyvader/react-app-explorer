import { describe, expect, test } from "bun:test";
import { projectFile } from "../src/lib/codeFiles.ts";

describe("projectFile: the Code view's tabs are files inside the project, relative", () => {
  const root = "/work/app";
  test("a relative path stays", () => {
    expect(projectFile(root, "app/page.tsx")).toBe("app/page.tsx");
    expect(projectFile(root, "./app/page.tsx")).toBe("app/page.tsx");
  });
  test("an absolute path inside the project becomes relative", () => {
    expect(projectFile(root, "/work/app/app/page.tsx")).toBe("app/page.tsx");
    expect(projectFile(`${root}/`, "/work/app/lib/x.ts")).toBe("lib/x.ts");
    expect(projectFile("C:\\work\\app", "C:\\work\\app\\lib\\x.ts")).toBe("lib/x.ts");
  });
  test("outside the project, climbing out, or not a path: none", () => {
    expect(projectFile(root, "/work/application/x.ts")).toBeUndefined();
    expect(projectFile(root, "/etc/hosts")).toBeUndefined();
    expect(projectFile(root, "../x.ts")).toBeUndefined();
    expect(projectFile(root, "app/../../x.ts")).toBeUndefined();
    expect(projectFile(undefined, "/work/app/x.ts")).toBeUndefined();
    expect(projectFile(root, "")).toBeUndefined();
    expect(projectFile(root, 42)).toBeUndefined();
  });
});
