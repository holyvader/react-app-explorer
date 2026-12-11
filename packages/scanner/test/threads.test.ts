import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentRunning, agentStatus, parseAgentRequest, resolveTurn, runAgent, stopAgent, threadRunning, type AgentEvent } from "../src/agent.ts";
import { historyFile } from "../src/agentHistory.ts";
import { createThread, finishThread, historyTarget, isIndexedRoot, isThreadBranch, readRecords, withRecords, resolveThread, saveAttachment, sweepThreads, threadsRequest, type ThreadsCtx, updateTip } from "../src/threads.ts";

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

let tmp: string;
let ctx: ThreadsCtx;
/** A fresh repo with one commit (src/a.txt). */
function repo(name: string): string {
  const r = join(tmp, name);
  mkdirSync(join(r, "src"), { recursive: true });
  git(r, "init", "-q", "-b", "main");
  writeFileSync(join(r, "src/a.txt"), "a\n");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "init");
  return r;
}
const events = async (req: Parameters<typeof runAgent>[0]) => {
  const out: AgentEvent[] = [];
  await runAgent(req, (e) => out.push(e), { watch: false, threads: ctx });
  return out;
};
const texts = (ev: AgentEvent[]) => ev.flatMap((e) => (e.type === "text" ? [e.text] : e.type === "error" ? [`error: ${e.message}`] : []));

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-threads-")));
  ctx = { threadsRoot: join(tmp, "threads"), dataDir: join(tmp, "data"), running: threadRunning, workingIn: (d) => !!agentRunning(d) };
  process.env.RAE_FAKE_AGENT = "1";
});
afterAll(() => {
  delete process.env.RAE_FAKE_AGENT;
  rmSync(tmp, { recursive: true, force: true });
});

describe("threads: worktrees (F2.1)", () => {
  test("F2.1.a an isolated thread: a linked, locked worktree on rae/<slug>-<id6> at HEAD, the marker beside it; the checkout untouched", async () => {
    const r = repo("a");
    writeFileSync(join(r, ".git/info/exclude"), "# mine\n");
    const exclude = readFileSync(join(r, ".git/info/exclude"));
    const status = git(r, "status", "--porcelain");
    const t = await createThread(ctx, r, "Fix header!", true);
    expect(t.branch).toBe(`rae/fix-header-${t.id.slice(0, 6)}`);
    expect(t.base).toBe(git(r, "rev-parse", "HEAD"));
    expect(existsSync(join(t.tree!, ".git"))).toBe(true);
    expect(git(t.tree!, "rev-parse", "--abbrev-ref", "HEAD")).toBe(t.branch!);
    expect(git(r, "worktree", "list", "--porcelain")).toContain("locked");
    expect(existsSync(join(t.tree!, "..", ".rae-thread"))).toBe(true);
    expect(existsSync(join(t.tree!, ".rae-thread"))).toBe(false);
    expect(git(r, "status", "--porcelain")).toBe(status);
    expect(git(r, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(readFileSync(join(r, ".git/info/exclude")).equals(exclude)).toBe(true);
    expect(resolveThread(ctx, join(t.tree!, "src"))).toEqual({ rootDir: r, id: t.id });
    const list = (await threadsRequest("", "GET", new URLSearchParams({ path: t.tree! }), "", undefined, ctx)).body as { threads: { id: string }[]; self?: { id: string } };
    expect(list.self?.id).toBe(t.id);
    expect(list.threads.map((x) => x.id)).toEqual(["main", t.id]);
  });

  test("F2.1.b / F2.1.i several threads at once; one turn per thread; the 4th is refused; stopping one leaves the other", async () => {
    const r = repo("b");
    const [t1, t2, t3] = [await createThread(ctx, r, "One", true), await createThread(ctx, r, "Two", true), await createThread(ctx, r, "Three", true)];
    const a = events({ path: r, prompt: "[[sleep 600]]", thread: t1.id });
    const b = events({ path: r, prompt: "[[sleep 1500]]", thread: t2.id });
    const c = events({ path: r, prompt: "[[sleep 1500]]", thread: t3.id });
    await Bun.sleep(50);
    expect(agentStatus().running?.length).toBe(3);
    expect(resolveTurn({ path: r, prompt: "x", thread: t1.id }, ctx)).toMatchObject({ status: 409 });
    expect(resolveTurn({ path: r, prompt: "x" }, ctx)).toMatchObject({ status: 429 });
    expect(stopAgent({ path: r, thread: t2.id }, ctx)).toBe(true);
    const [ea, eb] = await Promise.all([a, b]);
    expect(eb.some((e) => e.type === "cancelled")).toBe(true);
    expect(ea.some((e) => e.type === "result")).toBe(true);
    expect(threadRunning(r, t3.id)).toBe(true);
    expect((await c).some((e) => e.type === "result")).toBe(true);
  });

  test("F2.1.c / F2.1.m / F2.1.n a turn works in the tree on its branch; agentRunning; the tree's path is its thread", async () => {
    const r = repo("c");
    const t = await createThread(ctx, r, "Work", true);
    const ev = await events({ path: r, prompt: "[[where]] [[write src/t.txt]]", thread: t.id, mode: "edit" });
    const where = JSON.parse(texts(ev).find((x) => x.startsWith("fake-where"))!.slice(11));
    expect(where).toMatchObject({ worktree: true, branch: t.branch, configRoot: r });
    expect(existsSync(join(t.tree!, "src/t.txt"))).toBe(true);
    expect(existsSync(join(r, "src/t.txt"))).toBe(false);
    // the tree's path with no thread runs that thread; naming main there is refused
    expect(resolveTurn({ path: t.tree!, prompt: "x" }, ctx)).toMatchObject({ thread: t.id, root: r, isolated: true });
    expect(resolveTurn({ path: t.tree!, prompt: "x", thread: "main" }, ctx)).toMatchObject({ status: 400 });
    expect(historyTarget(ctx, t.tree!, "main")).toEqual({ root: r, thread: t.id });
    expect(historyFile("/h", r, t.id)).toMatch(new RegExp(`-${t.id}\\.json$`));
    // while it works: the tree and inside it are busy; the checkout only by config
    const run = events({ path: t.tree!, prompt: "[[sleep 400]]" });
    await Bun.sleep(50);
    expect(agentStatus().running).toEqual([{ root: r, thread: t.id }]);
    expect(!!agentRunning(t.tree!)).toBe(true);
    expect(!!agentRunning(join(t.tree!, "src"))).toBe(true);
    expect(!!agentRunning(r)).toBe(false);
    expect(!!agentRunning(r, { config: true })).toBe(true);
    expect(await finishThread(ctx, r, t.id, "discard").catch((e) => e.status)).toBe(409);
    await run;
  });

  test("F2.1.d another project's path, or an unknown id: refused, nothing runs", async () => {
    const r = repo("d");
    const other = repo("d2");
    const t = await createThread(ctx, r, "Mine", true);
    expect(resolveTurn({ path: other, prompt: "x", thread: t.id }, ctx)).toMatchObject({ status: 404 });
    expect(resolveTurn({ path: r, prompt: "x", thread: "zzzzzz" }, ctx)).toMatchObject({ status: 404 });
    expect(parseAgentRequest({ path: r, prompt: "x", thread: "../x" })).toEqual({ error: "thread must be a thread id" });
  });

  test("F2.1.e apply: the checkout gains the file uncommitted; a conflict touches nothing", async () => {
    const r = repo("e");
    const head = git(r, "rev-parse", "HEAD");
    const t = await createThread(ctx, r, "Apply me", true);
    writeFileSync(join(t.tree!, "src/t.txt"), "new\n");
    await finishThread(ctx, r, t.id, "apply");
    expect(readFileSync(join(r, "src/t.txt"), "utf8")).toBe("new\n");
    expect(git(r, "status", "--porcelain")).toBe("?? src/t.txt");
    expect(git(r, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(t.tree!)).toBe(false);
    expect(git(r, "branch", "--list", t.branch!)).toBe("");
    expect(readRecords(ctx, r).find((x) => x.id === t.id)?.archived).toBe("applied");
    // a conflicting local edit
    const t2 = await createThread(ctx, r, "Conflict", true);
    writeFileSync(join(t2.tree!, "src/a.txt"), "theirs\n");
    writeFileSync(join(r, "src/a.txt"), "mine\n");
    const before = readFileSync(join(r, "src/a.txt"), "utf8");
    const res = await threadsRequest("/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: t2.id, action: "apply" }, ctx);
    expect(res.status).toBe(409);
    expect((res.body as { conflicts: string[] }).conflicts).toContain("src/a.txt");
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe(before);
    expect(existsSync(t2.tree!)).toBe(true);
  });

  test("F2.1.f / F2.1.k / F2.1.l keep and discard; captured commits; hooks never run; tips Claude moved", async () => {
    const r = repo("f");
    // a post-checkout hook that writes a file, a pre-commit hook that fails
    writeFileSync(join(r, ".git/hooks/post-checkout"), "#!/bin/sh\ntouch HOOK_RAN\n");
    writeFileSync(join(r, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(r, ".git/hooks/post-checkout"), 0o755);
    chmodSync(join(r, ".git/hooks/pre-commit"), 0o755);
    const base = git(r, "rev-parse", "HEAD");
    const t = await createThread(ctx, r, "Keep me", true);
    expect(existsSync(join(t.tree!, "HOOK_RAN"))).toBe(false);
    writeFileSync(join(t.tree!, "src/new.txt"), "n\n");
    await finishThread(ctx, r, t.id, "keep");
    expect(existsSync(t.tree!)).toBe(false);
    const kept = git(r, "rev-parse", t.branch!);
    expect(git(r, "rev-parse", `${kept}^`)).toBe(base);
    expect(git(r, "ls-tree", "-r", "--name-only", kept)).toContain("src/new.txt");
    expect(git(r, "ls-tree", "-r", "--name-only", kept)).not.toContain(".rae-thread");
    expect(git(r, "worktree", "list", "--porcelain")).not.toContain(t.tree!);
    expect(existsSync(join(r, ".git/worktrees")) ? readdirSync(join(r, ".git/worktrees")).length : 0).toBe(0);
    // Keep after the user moved the branch: 409, the branch untouched
    const t2 = await createThread(ctx, r, "Moved", true);
    writeFileSync(join(t2.tree!, "src/x.txt"), "x\n");
    // the branch moved after the turn (a commit made in the tree by hand): Keep leaves it as it is
    git(t2.tree!, "commit", "-q", "--allow-empty", "--no-verify", "-m", "by hand");
    const moved = git(r, "rev-parse", t2.branch!);
    expect(await finishThread(ctx, r, t2.id, "keep").catch((e) => e.status)).toBe(409);
    expect(git(r, "rev-parse", t2.branch!)).toBe(moved);
    // Discard keeps a branch with a commit the thread didn't make, and says so
    const t3 = await createThread(ctx, r, "Extra", true);
    const out = await finishThread(ctx, r, t3.id, "discard").then(() => "") ;
    void out;
    expect(git(r, "branch", "--list", t3.branch!)).toBe("");
    const t4 = await createThread(ctx, r, "User commit", true);
    git(r, "update-ref", `refs/heads/${t4.branch}`, kept, t4.base!);
    git(t4.tree!, "reset", "-q", "--hard", t4.base!);
    git(r, "update-ref", `refs/heads/${t4.branch}`, kept);
    const res = await finishThread(ctx, r, t4.id, "discard");
    expect(res.note).toContain("kept as it is");
    expect(git(r, "rev-parse", t4.branch!)).toBe(kept);
    // a commit made in the tree during a turn (A26): the tip follows it, Keep works and Discard removes it
    const t5 = await createThread(ctx, r, "Claude commits", true);
    writeFileSync(join(t5.tree!, "src/c.txt"), "c\n");
    git(t5.tree!, "add", "-A");
    git(t5.tree!, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "by claude");
    await updateTip(ctx, r, t5.id);
    writeFileSync(join(t5.tree!, "src/d.txt"), "d\n");
    await finishThread(ctx, r, t5.id, "keep");
    expect(git(r, "ls-tree", "-r", "--name-only", t5.branch!)).toContain("src/d.txt");
    const t6 = await createThread(ctx, r, "Claude commits again", true);
    git(t6.tree!, "commit", "-q", "--allow-empty", "--no-verify", "-m", "by claude");
    await updateTip(ctx, r, t6.id);
    await finishThread(ctx, r, t6.id, "discard");
    expect(git(r, "branch", "--list", t6.branch!)).toBe("");
    expect(git(r, "worktree", "list", "--porcelain")).not.toContain(t6.id);
  });

  test("F2.1.g symlinks, bad ids, and the sweep's rules", async () => {
    const r = repo("g");
    expect((await threadsRequest("/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: "../x", action: "discard" }, ctx)).status).toBe(400);
    // a symlinked group folder is refused
    const hash = (await import("node:crypto")).createHash("sha1").update(r).digest("hex").slice(0, 20);
    mkdirSync(join(tmp, "elsewhere"), { recursive: true });
    mkdirSync(ctx.threadsRoot, { recursive: true });
    symlinkSync(join(tmp, "elsewhere"), join(ctx.threadsRoot, hash));
    expect(await createThread(ctx, r, "Linked", true).catch((e) => e.status)).toBe(400);
    rmSync(join(ctx.threadsRoot, hash));
    // a folder without the marker is never removed; a marked tree whose repo is gone is, and only it
    const stray = join(ctx.threadsRoot, "strayhash", "abcdef12");
    mkdirSync(join(stray, "tree"), { recursive: true });
    const r2 = repo("g2");
    const t = await createThread(ctx, r2, "Orphan", true);
    rmSync(r2, { recursive: true, force: true });
    await import("../src/threads.ts").then((m) => m.withRecords(ctx, r2, (l) => void l.splice(0)));
    const swept = await sweepThreads(ctx);
    expect(existsSync(join(stray, "tree"))).toBe(true);
    expect(existsSync(t.tree!)).toBe(false);
    expect(swept.removed.some((f) => f.endsWith(t.id))).toBe(true);
  });

  test("F2.1 an altered record never gets a non-rae/ branch deleted: the branch comes from the marker and must be rae/", async () => {
    const r = repo("tamper");
    git(r, "branch", "side");
    const side = git(r, "rev-parse", "side");
    const t = await createThread(ctx, r, "Tamper", true);
    // the records file says the thread's branch is the user's `side`
    await withRecords(ctx, r, (l) => {
      const rec = l.find((x) => x.id === t.id)!;
      rec.branch = "side";
      rec.tip = side;
    });
    expect(await finishThread(ctx, r, t.id, "discard").catch((e) => e.status)).toBe(409);
    expect(git(r, "rev-parse", "side")).toBe(side);
    expect(existsSync(t.tree!)).toBe(true);
    // the marker altered too (record and marker agree on a non-rae/ branch): still refused
    const marker = join(t.tree!, "..", ".rae-thread");
    writeFileSync(marker, JSON.stringify({ ...JSON.parse(readFileSync(marker, "utf8")), branch: "side" }));
    for (const action of ["discard", "apply", "keep"] as const) expect(await finishThread(ctx, r, t.id, action).catch((e) => e.status)).toBe(409);
    expect(git(r, "rev-parse", "side")).toBe(side);
    // put right, the thread finishes and only its own rae/ branch goes
    writeFileSync(marker, JSON.stringify({ ...JSON.parse(readFileSync(marker, "utf8")), branch: t.branch }));
    await withRecords(ctx, r, (l) => {
      const rec = l.find((x) => x.id === t.id)!;
      rec.branch = t.branch;
      rec.tip = t.base;
    });
    await finishThread(ctx, r, t.id, "discard");
    expect(git(r, "branch", "--list", t.branch!)).toBe("");
    expect(git(r, "rev-parse", "side")).toBe(side);
    expect(isThreadBranch("rae/x-abc123")).toBe(true);
    for (const b of ["side", "main", "rae/", "rae", "raex/y", "rae/../main", undefined]) expect(isThreadBranch(b)).toBe(false);
  });

  test("F2.1 a thread is made only on a project the app has read (knownRoot), never on any folder such as /etc", async () => {
    const r = repo("known");
    const known: ThreadsCtx = { ...ctx, knownRoot: (d) => isIndexedRoot([{ rootDir: r }, {}], d) };
    const post = (path: string, isolated: boolean) => threadsRequest("", "POST", new URLSearchParams(), "application/json", { path, title: "x", isolated }, known);
    expect((await post("/etc", false)).status).toBe(400);
    expect((await post(tmp, false)).status).toBe(400);
    expect((await post(join(r, "src"), false)).status).toBe(400);
    expect((await post(join(r, "src"), true)).status).toBe(400);
    expect(readRecords(known, "/etc")).toEqual([]);
    expect((await post(r, false)).status).toBe(200);
    expect((await post(join(r, "src", ".."), true)).status).toBe(200);
  });

  test("F2.1.j twenty concurrent writes: every change kept (mutex); past the limit, 409", async () => {
    const r = repo("j");
    const post = (i: number) => threadsRequest("", "POST", new URLSearchParams(), "application/json", { path: r, title: `t${i}`, isolated: false }, ctx).then((x) => x.status);
    const statuses = await Promise.all(Array.from({ length: 12 }, (_, i) => post(i)));
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(new Set(readRecords(ctx, r).map((t) => t.title)).size).toBe(12);
    const more = await Promise.all(Array.from({ length: 8 }, (_, i) => post(12 + i)));
    expect(more.every((s) => s === 409)).toBe(true);
    expect(readRecords(ctx, r).length).toBe(12);
  });
});

describe("attachments (F4.2)", () => {
  test("F4.2.a saveAttachment's gates", () => {
    const r = repo("att");
    expect(() => saveAttachment(ctx, r, "main", Buffer.from("not a png").toString("base64"))).toThrow("Not a PNG");
    expect(() => saveAttachment(ctx, r, "main", Buffer.alloc(5 * 1024 * 1024 + 10, 0x89).toString("base64"))).toThrow("over 5 MB");
    expect(() => saveAttachment(ctx, r, "nosuch", PNG.toString("base64"))).toThrow("No such thread");
    const { file } = saveAttachment(ctx, r, "main", PNG.toString("base64"));
    expect(file.startsWith(realpathSync(ctx.dataDir))).toBe(true);
    expect(readFileSync(file).equals(PNG)).toBe(true);
    // a symlinked folder on the way is refused
    const r2 = repo("att2");
    const hash = (require("node:crypto") as typeof import("node:crypto")).createHash("sha1").update(r2).digest("hex").slice(0, 20);
    symlinkSync(join(tmp, "elsewhere"), join(ctx.dataDir, "thread-attachments", hash));
    expect(() => saveAttachment(ctx, r2, "main", PNG.toString("base64"))).toThrow("symlink");
  });
  test("F4.2.b a turn's attachments must be that thread's", async () => {
    const r = repo("att3");
    const t = await createThread(ctx, r, "Other", false);
    const mine = saveAttachment(ctx, r, "main", PNG.toString("base64")).file;
    const theirs = saveAttachment(ctx, r, t.id, PNG.toString("base64")).file;
    expect(resolveTurn({ path: r, prompt: "x", attachments: ["/etc/passwd"] }, ctx)).toMatchObject({ status: 400 });
    expect(resolveTurn({ path: r, prompt: "x", attachments: [theirs] }, ctx)).toMatchObject({ status: 400 });
    expect(resolveTurn({ path: r, prompt: "x", attachments: [mine] }, ctx)).toMatchObject({ thread: "main" });
    const ev = await events({ path: r, prompt: `[[attachments]]\n\nAttached files:\n- ${mine} (screenshot)\n`, attachments: [mine] });
    expect(texts(ev).join("\n")).toMatch(/fake-attachment .+\.png bytes=11 png=true readable=true/);
  });
});

describe("request fields (F3.1.b)", () => {
  test("effort and instructions", () => {
    expect(parseAgentRequest({ path: "/p", prompt: "x", effort: "ultra" })).toHaveProperty("error");
    expect(parseAgentRequest({ path: "/p", prompt: "x", instructions: "a".repeat(4001) })).toHaveProperty("error");
    for (const effort of ["low", "medium", "high", "xhigh", "max"]) expect(parseAgentRequest({ path: "/p", prompt: "x", effort })).toMatchObject({ effort });
    expect(parseAgentRequest({ path: "/p", prompt: "x", instructions: "Be terse." })).toMatchObject({ instructions: "Be terse." });
  });
});

describe("parity (F2.1.h)", () => {
  test("both servers route /api/threads to threadsRequest and cap its bodies", () => {
    const root = join(import.meta.dir, "../..");
    for (const f of ["server/src/server.ts", "viewer/vite-plugin-snapshots.ts"]) {
      const src = readFileSync(join(root, f), "utf8");
      expect(src).toContain("threadsRequest(");
      expect(src).toContain("THREADS_BODY_MAX");
      expect(src).toMatch(/"\/api\/threads"/);
      expect(src).toContain("resolveTurn(");
      expect(src).toContain("historyTarget(");
    }
  });
});
