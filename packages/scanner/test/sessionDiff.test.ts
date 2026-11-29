import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBaseline, getBaseline, sessionDiff } from "../src/sessionDiff.ts";
import { scan, writeSnapshot } from "../src/scan.ts";

let root: string;
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const put = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text);
const component = (name: string, body = `<p>${name}</p>`) => `export function ${name}() {\n  return ${body};\n}\n`;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "rae-session-")));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function project(name: string, git: boolean) {
  const dir = join(root, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  put(dir, "package.json", JSON.stringify({ name, dependencies: { react: "19.0.0" } }));
  put(dir, "src/App.tsx", component("App"));
  put(dir, "src/Old.tsx", component("Old"));
  if (git) {
    sh(dir, "init", "-q");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "init");
    put(dir, "src/Draft.tsx", component("Draft")); // untracked before Claude starts
    put(dir, "src/App.tsx", component("App", "<main>edited by me</main>")); // uncommitted before Claude starts
  }
  const out = join(dir, ".snapshots");
  const file = writeSnapshot(await scan(dir, { types: false, cache: false }), out);
  return { dir, out, file };
}

describe("Claude's changes as a comparison", () => {
  test("in git: the baseline is a commit no ref points to; the checkout is untouched", async () => {
    const { dir, file } = await project("repo", true);
    const before = { status: sh(dir, "status", "--porcelain"), head: sh(dir, "rev-parse", "HEAD"), refs: sh(dir, "for-each-ref"), stash: sh(dir, "stash", "list") };
    const b = await createBaseline(dir, file);
    expect(b.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(getBaseline(b.id, dir)).toBe(b);
    expect(getBaseline(b.id, join(root, "elsewhere"))).toBeUndefined();
    // the baseline has the uncommitted and untracked work, as it was
    expect(sh(dir, "show", `${b.sha}:src/App.tsx`)).toContain("edited by me");
    expect(sh(dir, "show", `${b.sha}:src/Draft.tsx`)).toContain("Draft");

    // Claude: a new component, App changed, Old deleted
    put(dir, "src/Button.tsx", component("Button"));
    put(dir, "src/App.tsx", 'import { Button } from "./Button";\n' + component("App", "<Button />"));
    rmSync(join(dir, "src/Old.tsx"));
    const d = await sessionDiff(b, await scan(dir, { types: false, cache: false }));

    expect(d.session?.at).toBe(b.at);
    expect(d.compared).toBe(b.sha!);
    expect(d.head.worktree).toBe(true);
    const kinds = Object.fromEntries(Object.entries(d.nodes).filter(([id]) => !id.startsWith("react")));
    expect(kinds["src/Button.tsx"] ?? kinds["src/Button.tsx#Button"]).toBe("added");
    expect(kinds["src/App.tsx"] ?? kinds["src/App.tsx#App"]).toBe("changed");
    expect(kinds["src/Old.tsx"] ?? kinds["src/Old.tsx#Old"]).toBe("removed");
    // Draft.tsx was untracked all along: not "added"
    expect(d.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual(["added src/Button.tsx", "deleted src/Old.tsx", "modified src/App.tsx"]);

    expect({ status: sh(dir, "status", "--porcelain"), head: sh(dir, "rev-parse", "HEAD"), refs: sh(dir, "for-each-ref"), stash: sh(dir, "stash", "list") }).toEqual({
      status: before.status.replace(" M src/App.tsx\n", " M src/App.tsx\n D src/Old.tsx\n").replace("?? src/Draft.tsx\n", "?? src/Button.tsx\n?? src/Draft.tsx\n"),
      head: before.head,
      refs: before.refs,
      stash: "",
    });
  });

  test("outside git: the files come from the graphs (no code diff base)", async () => {
    const { dir, file } = await project("plain", false);
    const b = await createBaseline(dir, file);
    expect(b.sha).toBeUndefined();
    put(dir, "src/Button.tsx", component("Button"));
    rmSync(join(dir, "src/Old.tsx"));
    const d = await sessionDiff(b, await scan(dir, { types: false, cache: false }));
    expect(d.compared).toBe("");
    expect(d.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual(["added src/Button.tsx", "deleted src/Old.tsx"]);
  });
});

describe("what isn't Claude's change", () => {
  test("the scanner's own cache inside the project", async () => {
    const { dir, file } = await project("cached", true);
    mkdirSync(join(dir, ".explorer", "cache"), { recursive: true });
    put(dir, ".explorer/cache/extract.json", "[1]");
    const b = await createBaseline(dir, file);
    put(dir, ".explorer/cache/extract.json", "[1,2]");
    put(dir, "src/New.tsx", component("New"));
    const d = await sessionDiff(b, await scan(dir, { types: false, cache: false }));
    expect(d.files.map((f) => f.path)).toEqual(["src/New.tsx"]);
  });
});
