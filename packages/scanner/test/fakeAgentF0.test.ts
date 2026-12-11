import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { attachmentLines, echoOptions, fakeQuery, INSTRUCTIONS_MARK, settingsOf, whereOf } from "../src/fakeAgent.ts";

/** F0: the fake agent's [[where]], [[settings]] and [[attachments]] directives. */
let tmp: string;
let repo: string;
let tree: string;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-f0-")));
  repo = join(tmp, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  tree = join(tmp, "tree");
  git(repo, "worktree", "add", "-q", "-b", "rae/x-abc123", tree);
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

async function texts(prompt: string, o: Options): Promise<string[]> {
  const out: string[] = [];
  for await (const m of fakeQuery({ prompt, options: o })) {
    const msg = m as { type: string; message?: { content: { type: string; text?: string }[] } };
    if (msg.type === "assistant") for (const b of msg.message!.content) if (b.type === "text") out.push(b.text!);
  }
  return out;
}

describe("F0 directives", () => {
  test("F0.a [[where]] in a linked worktree and in the main checkout", async () => {
    expect(whereOf({ cwd: tree, projectConfigRoot: repo })).toEqual({ cwd: tree, worktree: true, branch: "rae/x-abc123", configRoot: repo });
    expect(whereOf({ cwd: repo })).toMatchObject({ worktree: false, branch: "main", configRoot: null });
    const t = await texts("[[where]]", { cwd: tree });
    expect(t.some((x) => x.startsWith('fake-where {"cwd"') && x.includes('"worktree":true') && x.includes('"branch":"rae/x-abc123"'))).toBe(true);
  });
  test("F0.b [[settings]] reports effort and the extra instructions", async () => {
    const o: Options = { effort: "high", model: "opus", permissionMode: "default", systemPrompt: { type: "preset", preset: "claude_code", append: `rules\n\n${INSTRUCTIONS_MARK}\nBe terse.` } };
    expect(settingsOf(o)).toEqual({ model: "opus", permissionMode: "default", effort: "high", instructions: "Be terse." });
    expect(settingsOf({}).instructions).toBe("");
    const t = await texts("[[settings]]", o);
    expect(t.some((x) => x.includes('"effort":"high"') && x.includes('"instructions":"Be terse."'))).toBe(true);
    // the echo gains effort only when set
    expect(echoOptions({ permissionMode: "acceptEdits" })).toBe('fake-options {"permissionMode":"acceptEdits"}');
    expect(echoOptions({ permissionMode: "acceptEdits", effort: "low" })).toBe('fake-options {"effort":"low","permissionMode":"acceptEdits"}');
  });
  test("F0.c [[attachments]]: a PNG inside an additional directory is readable; outside is not", async () => {
    const att = join(tmp, "att");
    mkdirSync(att);
    writeFileSync(join(att, "s.png"), PNG);
    writeFileSync(join(tmp, "out.png"), PNG);
    const prompt = `Look [[attachments]]\n\n[Preview comment]\ncomponent: TodoItem (components/TodoItem.tsx:7)\nurl: /\n\nAttached files:\n- ${join(att, "s.png")} (screenshot)\n- ${join(tmp, "out.png")}\n`;
    const lines = attachmentLines(prompt, { cwd: repo, additionalDirectories: [att] });
    expect(lines[0]).toBe(`fake-attachment s.png bytes=${PNG.length} png=true readable=true`);
    expect(lines[1]).toBe(`fake-attachment out.png bytes=${PNG.length} png=true readable=false`);
    expect(JSON.parse(lines[2]!.replace("fake-comment ", ""))).toEqual({ component: "TodoItem", url: "/" });
    expect(attachmentLines("nothing here", { cwd: repo })).toEqual([]);
  });
});
