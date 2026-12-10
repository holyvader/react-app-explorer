import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentFromText, BUILTIN_AGENTS, FILE_MAX, LIST_MAX, libraryRequest, parseFrontmatter, readLibrary, removeEntry, saveEntry, writeFrontmatter, yamlScalar } from "../src/agentLibrary.ts";

let root: string;
let home: string;
let n = 0;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "rae-library-")));
  home = join(root, "home");
  mkdirSync(home);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A fresh project folder. */
const project = () => {
  const p = join(root, `p${++n}`);
  mkdirSync(p);
  return p;
};
const agent = (path: string, extra: Record<string, unknown> = {}) => ({ path, kind: "agent", create: true, name: "doc-writer", description: "Writes docs", prompt: "Write the docs.", ...extra });
const ctx = () => ({ home });

describe("frontmatter", () => {
  const file = [
    "---",
    "name: my-agent",
    "description: Old text",
    "# a comment",
    "tools:",
    "  - Read",
    "  - Grep",
    "hooks:",
    "  PreToolUse:",
    "    - matcher: Bash",
    "model: sonnet",
    "---",
    "",
    "The prompt.",
    "",
  ].join("\n");

  test("reads scalars, unquotes, sees lists and blocks", () => {
    const fm = parseFrontmatter(file);
    expect(fm.data).toEqual({ name: "my-agent", description: "Old text", model: "sonnet" });
    expect(fm.complex).toEqual({ tools: ["Read", "Grep"], hooks: undefined });
    expect(parseFrontmatter('---\ndescription: "Fix: things"\nother: \'it\'\'s\'\n---\nx').data).toEqual({ description: "Fix: things", other: "it's" });
    expect(parseFrontmatter("no frontmatter").has).toBe(false);
  });

  test("F4.7: a hooks block and list-form tools round-trip byte for byte, only the description line changes; tools is locked", () => {
    const a = agentFromText(file, "x", "project");
    expect(a.locked).toEqual(["tools"]);
    expect(a.tools).toEqual(["Read", "Grep"]);
    const out = writeFrontmatter(file, { name: "my-agent", description: "New text", model: "sonnet", tools: "Bash" }, a.locked, a.prompt);
    expect(out).toBe(file.replace("description: Old text", "description: New text"));
  });

  test("YAML safety: risky descriptions are quoted, and read back the same", () => {
    for (const d of ["Fix: things", "#tag", "*bold*", "- dash", "[x]", "'q'", "true", "123", "a #b", "ends:"]) {
      expect(yamlScalar(d)).toBe(JSON.stringify(d));
      const out = writeFrontmatter("---\n---\n", { description: d }, [], "p");
      expect(parseFrontmatter(out).data.description).toBe(d);
    }
    expect(yamlScalar("Plain words, fine")).toBe("Plain words, fine");
  });

  test("a model the form can't offer is locked and kept", () => {
    const text = "---\nname: a\nmodel: claude-sonnet-4-5[1m]\n---\nP\n";
    const a = agentFromText(text, "a", "project");
    expect(a.locked).toEqual(["model"]);
    expect(writeFrontmatter(text, { model: "" }, a.locked, "P")).toBe(text);
    expect(agentFromText("---\nmodel: inherit\n---\n", "a", "project").locked).toEqual(["model"]);
    expect(agentFromText("---\nmodel: opus\n---\n", "a", "project").locked).toBeUndefined();
  });
});

describe("readLibrary", () => {
  test("built-ins, project and user agents and skills", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    writeFileSync(join(p, ".claude", "agents", "mine.md"), "---\nname: mine\ndescription: Mine\ntools: Read, Grep\n---\nDo it.\n");
    mkdirSync(join(p, ".claude", "skills", "greet"), { recursive: true });
    writeFileSync(join(p, ".claude", "skills", "greet", "SKILL.md"), "---\nname: greet\ndescription: Says hi\n---\nSay hi.\n");
    const lib = readLibrary(p, home);
    expect(lib.agents.filter((a) => a.source === "builtin").map((a) => a.name)).toEqual(BUILTIN_AGENTS.map((a) => a.name));
    expect(lib.agents.find((a) => a.name === "mine")).toMatchObject({ source: "project", tools: ["Read", "Grep"], prompt: "Do it." });
    expect(lib.skills).toEqual([{ name: "greet", description: "Says hi", source: "project", file: join(p, ".claude", "skills", "greet", "SKILL.md"), body: "Say hi.", id: "greet" }]);
  });

  test("names Claude Code can't be asked for are flagged invalid; the file or folder is the entry's id", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    writeFileSync(join(p, ".claude", "agents", "My Agent.md"), "---\ndescription: Spaced\n---\nX\n");
    writeFileSync(join(p, ".claude", "agents", "foo.md"), "---\nname: bar\ndescription: Renamed\n---\nX\n");
    mkdirSync(join(p, ".claude", "skills", "MySkill"), { recursive: true });
    writeFileSync(join(p, ".claude", "skills", "MySkill", "SKILL.md"), "---\ndescription: No name\n---\nX\n");
    mkdirSync(join(p, ".claude", "skills", "folder"), { recursive: true });
    writeFileSync(join(p, ".claude", "skills", "folder", "SKILL.md"), "---\nname: other\n---\nX\n");
    const lib = readLibrary(p, home);
    expect(lib.agents.find((a) => a.id === "My Agent")).toMatchObject({ name: "My Agent", invalid: expect.any(String) });
    expect(lib.agents.find((a) => a.id === "foo")).toMatchObject({ name: "bar" });
    expect(lib.agents.find((a) => a.id === "foo")?.invalid).toBeUndefined();
    expect(lib.skills.find((s) => s.id === "MySkill")).toMatchObject({ name: "MySkill", invalid: expect.any(String) });
    expect(lib.skills.find((s) => s.id === "folder")).toMatchObject({ name: "other" });
    // what is listed valid is what a turn accepts
    const { parseAgentRequest } = require("../src/agent.ts") as typeof import("../src/agent.ts");
    for (const a of lib.agents) expect("error" in parseAgentRequest({ path: p, prompt: "x", agent: a.name })).toBe(!!a.invalid);
    for (const k of lib.skills) expect("error" in parseAgentRequest({ path: p, prompt: "x", skillsOff: [k.name] })).toBe(!!k.invalid);
  });

  test("F3.5: a project reviewer.md replaces the built-in reviewer", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    writeFileSync(join(p, ".claude", "agents", "reviewer.md"), "---\nname: reviewer\ndescription: Ours\n---\nReview.\n");
    const reviewers = readLibrary(p, home).agents.filter((a) => a.name === "reviewer");
    expect(reviewers).toHaveLength(1);
    expect(reviewers[0]!.source).toBe("project");
  });

  test("caps: 200 per kind and source, files over 256 KB skipped, both flagged", () => {
    const p = project();
    const dir = join(p, ".claude", "agents");
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < LIST_MAX + 5; i++) writeFileSync(join(dir, `a${String(i).padStart(3, "0")}.md`), "---\ndescription: x\n---\n");
    const lib = readLibrary(p, home);
    expect(lib.agents.filter((a) => a.source === "project")).toHaveLength(LIST_MAX);
    expect(lib.truncated).toBe(true);
    const q = project();
    mkdirSync(join(q, ".claude", "agents"), { recursive: true });
    writeFileSync(join(q, ".claude", "agents", "big.md"), "x".repeat(FILE_MAX + 1));
    const big = readLibrary(q, home);
    expect(big.agents.some((a) => a.name === "big")).toBe(false);
    expect(big.truncated).toBe(true);
  });
});

describe("write rules", () => {
  test("1: JSON only (415); GET lists, other methods 405", () => {
    const p = project();
    expect(libraryRequest("/save", "POST", new URLSearchParams(), "text/plain", agent(p), ctx()).status).toBe(415);
    expect(libraryRequest("/save", "GET", new URLSearchParams(), "application/json", agent(p), ctx()).status).toBe(405);
    expect(libraryRequest("/save", "POST", new URLSearchParams(), "application/json", undefined, ctx()).status).toBe(400);
    const list = libraryRequest("", "GET", new URLSearchParams({ path: p }), "", undefined, ctx());
    expect(list.status).toBe(200);
    expect((list.body as { agents: unknown[] }).agents.length).toBe(4);
  });

  test("2: kind and name checked before any path; single-line fields; charset on model and tools", () => {
    const p = project();
    expect(saveEntry(agent(p, { name: "../x" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { name: "Bad" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { kind: "plugin" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { description: "a\nmodel: opus" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { model: "opus\r" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { model: "*alias" }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { tools: ["Read", "x\ny"] }), ctx()).status).toBe(400);
    expect(saveEntry(agent(p, { tools: ["&anchor"] }), ctx()).status).toBe(400);
    expect(existsSync(join(p, ".claude"))).toBe(false);
  });

  test("2: each refusal names what's wrong (a missing description, a prompt too long)", () => {
    const p = project();
    const err = (extra: Record<string, unknown>) => (saveEntry(agent(p, extra), ctx()).body as { error: string }).error;
    expect(err({ description: undefined })).toBe("description is required");
    expect(err({ description: "a\nb" })).toBe("description must be one line");
    expect(err({ description: "x".repeat(1001) })).toBe("description must be up to 1000 characters");
    expect(err({ prompt: undefined })).toBe("prompt is required");
    expect(err({ prompt: "x".repeat(FILE_MAX + 1) })).toBe("prompt must be up to 256 KB");
    expect(existsSync(join(p, ".claude"))).toBe(false);
  });

  test("3: the project must be a folder", () => {
    const f = join(root, "a-file");
    writeFileSync(f, "x");
    expect(saveEntry(agent(f), ctx()).status).toBe(400);
    expect(saveEntry(agent(join(root, "missing")), ctx()).status).toBe(400);
  });

  test("4: links on the way are refused", () => {
    const p = project();
    const elsewhere = join(root, `elsewhere${n}`);
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(p, ".claude"));
    expect(saveEntry(agent(p), ctx()).status).toBe(400);
    expect(readdirSync(elsewhere)).toEqual([]);
    const q = project();
    mkdirSync(join(q, ".claude", "agents"), { recursive: true });
    symlinkSync(join(elsewhere, "target.md"), join(q, ".claude", "agents", "doc-writer.md"));
    expect(saveEntry(agent(q), ctx()).status).toBe(400);
    expect(saveEntry(agent(q, { create: false }), ctx()).status).toBe(400);
    expect(existsSync(join(elsewhere, "target.md"))).toBe(false);
    const s = project();
    mkdirSync(join(s, ".claude", "skills"), { recursive: true });
    symlinkSync(elsewhere, join(s, ".claude", "skills", "greet"));
    expect(saveEntry({ ...agent(s), kind: "skill", name: "greet" }, ctx()).status).toBe(400);
  });

  test("5 + 6: create writes the file through a temp (none left), 409 when it exists; edit 404 when missing", () => {
    const p = project();
    const r = saveEntry(agent(p, { model: "sonnet", tools: ["Read", "Grep"] }), ctx());
    expect(r).toEqual({ status: 200, body: { ok: true, file: join(p, ".claude", "agents", "doc-writer.md") } });
    const file = join(p, ".claude", "agents", "doc-writer.md");
    const text = readFileSync(file, "utf8");
    expect(text).toBe("---\nname: doc-writer\ndescription: Writes docs\nmodel: sonnet\ntools: Read, Grep\n---\n\nWrite the docs.\n");
    expect(readdirSync(join(p, ".claude", "agents"))).toEqual(["doc-writer.md"]);
    expect(saveEntry(agent(p, { description: "Other" }), ctx())).toEqual({ status: 409, body: { error: "already exists" } });
    expect(readFileSync(file, "utf8")).toBe(text);
    const edited = saveEntry(agent(p, { create: false, description: "Better docs" }), ctx());
    expect(edited.status).toBe(200);
    expect(readFileSync(file, "utf8")).toContain("description: Better docs\n");
    expect(saveEntry(agent(p, { create: false, name: "ghost" }), ctx()).status).toBe(404);
    expect(existsSync(join(p, ".claude", "agents", "ghost.md"))).toBe(false);
  });

  test("an edit keeps what the form doesn't know", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    const file = join(p, ".claude", "agents", "doc-writer.md");
    writeFileSync(file, "---\nname: doc-writer\ndescription: Old\ntools:\n  - Read\ncolor: blue\n---\nPrompt\n");
    expect(saveEntry(agent(p, { create: false, description: "New", tools: ["Bash"], prompt: "Prompt" }), ctx()).status).toBe(200);
    expect(readFileSync(file, "utf8")).toBe("---\nname: doc-writer\ndescription: New\ntools:\n  - Read\ncolor: blue\n---\nPrompt\n");
  });

  test("edit and delete address the file or folder (id), not the frontmatter name", () => {
    const p = project();
    mkdirSync(join(p, ".claude", "agents"), { recursive: true });
    const foo = join(p, ".claude", "agents", "foo.md");
    writeFileSync(foo, "---\nname: bar\ndescription: Old\n---\nX\n");
    expect(saveEntry(agent(p, { create: false, name: "bar", id: "foo", description: "New", prompt: "X" }), ctx()).status).toBe(200);
    expect(readFileSync(foo, "utf8")).toBe("---\nname: bar\ndescription: New\n---\nX\n");
    expect(existsSync(join(p, ".claude", "agents", "bar.md"))).toBe(false);
    // a spaced file name, as listed
    const spaced = join(p, ".claude", "agents", "My Agent.md");
    writeFileSync(spaced, "---\ndescription: Old\n---\nX\n");
    expect(saveEntry(agent(p, { create: false, name: "My Agent", id: "My Agent", description: "New", prompt: "X" }), ctx()).status).toBe(200);
    expect(readFileSync(spaced, "utf8")).toBe("---\ndescription: New\n---\nX\n");
    expect(removeEntry({ path: p, kind: "agent", id: "My Agent" }, ctx()).status).toBe(200);
    expect(existsSync(spaced)).toBe(false);
    expect(removeEntry({ path: p, kind: "agent", name: "bar", id: "foo" }, ctx()).status).toBe(200);
    expect(existsSync(foo)).toBe(false);
    // a skill folder that differs from its name
    mkdirSync(join(p, ".claude", "skills", "folder"), { recursive: true });
    writeFileSync(join(p, ".claude", "skills", "folder", "SKILL.md"), "---\nname: other\n---\nX\n");
    expect(saveEntry({ ...agent(p), kind: "skill", create: false, name: "other", id: "folder", description: "D", prompt: "X" }, ctx()).status).toBe(200);
    expect(readFileSync(join(p, ".claude", "skills", "folder", "SKILL.md"), "utf8")).toBe("---\nname: other\ndescription: D\n---\nX\n");
    expect(removeEntry({ path: p, kind: "skill", id: "folder" }, ctx()).status).toBe(200);
    expect(existsSync(join(p, ".claude", "skills", "folder"))).toBe(false);
    // ids are one path segment
    for (const id of ["../x", "a/b", "..", ".hidden", ""]) {
      expect(removeEntry({ path: p, kind: "agent", id }, ctx()).status).toBe(400);
      expect(saveEntry(agent(p, { create: false, id }), ctx()).status).toBe(400);
    }
  });

  test("7: delete removes a regular file; a skill's folder only when empty", () => {
    const p = project();
    expect(saveEntry({ ...agent(p), kind: "skill", name: "greet", description: "Says hi", prompt: "Say hi." }, ctx()).status).toBe(200);
    expect(readFileSync(join(p, ".claude", "skills", "greet", "SKILL.md"), "utf8")).toBe("---\nname: greet\ndescription: Says hi\n---\n\nSay hi.\n");
    expect(removeEntry({ path: p, kind: "skill", name: "greet" }, ctx())).toEqual({ status: 200, body: { ok: true } });
    expect(existsSync(join(p, ".claude", "skills", "greet"))).toBe(false);
    expect(saveEntry({ ...agent(p), kind: "skill", name: "kept" }, ctx()).status).toBe(200);
    writeFileSync(join(p, ".claude", "skills", "kept", "notes.txt"), "mine");
    expect(removeEntry({ path: p, kind: "skill", name: "kept" }, ctx()).status).toBe(200);
    expect(existsSync(join(p, ".claude", "skills", "kept", "notes.txt"))).toBe(true);
    expect(saveEntry(agent(p), ctx()).status).toBe(200);
    expect(removeEntry({ path: p, kind: "agent", name: "doc-writer" }, ctx()).status).toBe(200);
    expect(existsSync(join(p, ".claude", "agents", "doc-writer.md"))).toBe(false);
    expect(removeEntry({ path: p, kind: "agent", name: "../x" }, ctx()).status).toBe(400);
    expect(removeEntry({ path: p, kind: "agent", name: "nothing" }, ctx()).status).toBe(404);
    // a folder where the file should be is refused, never removed
    mkdirSync(join(p, ".claude", "agents", "dir.md"));
    expect(removeEntry({ path: p, kind: "agent", name: "dir" }, ctx()).status).toBe(400);
    expect(lstatSync(join(p, ".claude", "agents", "dir.md")).isDirectory()).toBe(true);
  });

  test("8: 409 while a session runs; built-in and user entries are read-only (403)", () => {
    const p = project();
    expect(saveEntry(agent(p), { ...ctx(), running: p }).status).toBe(409);
    expect(removeEntry({ path: p, kind: "agent", name: "doc-writer" }, { ...ctx(), running: p }).status).toBe(409);
    expect(saveEntry(agent(p, { create: false, name: "reviewer" }), ctx()).status).toBe(403);
    expect(removeEntry({ path: p, kind: "agent", name: "reviewer" }, ctx()).status).toBe(403);
    mkdirSync(join(home, ".claude", "agents"), { recursive: true });
    writeFileSync(join(home, ".claude", "agents", "users.md"), "---\nname: users\n---\n");
    expect(removeEntry({ path: p, kind: "agent", name: "users" }, ctx()).status).toBe(403);
    expect(readLibrary(p, home).agents.find((a) => a.name === "users")?.source).toBe("user");
    // a project agent may take a built-in's name: it replaces it
    expect(saveEntry(agent(p, { name: "reviewer" }), ctx()).status).toBe(200);
    rmSync(join(home, ".claude"), { recursive: true });
  });
});
