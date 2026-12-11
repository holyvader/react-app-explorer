import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { ThreadRecord } from "@rae/schema";
import { LOCAL_FILES, stopRunsIn } from "./branchRun.ts";
import { git, isBranchName } from "./git.ts";
import { worktreeCommit } from "./sessionDiff.ts";

export type { ThreadRecord };

/*
 * Claude threads (both servers call `threadsRequest`). Main is the project's own folder; an isolated
 * thread works in a linked git worktree on its own `rae/<slug>-<id6>` branch, in the app's data:
 *
 *   <threadsRoot>/<repoHash>/<id>/tree/         the worktree (nothing of ours inside it)
 *   <threadsRoot>/<repoHash>/<id>/.rae-thread   the marker, beside it
 *   <dataDir>/thread-records/<rootHash>.json    the project's records (outside threadsRoot)
 *   <dataDir>/thread-attachments/<rootHash>/<id>/  screenshots
 *
 * Git writes only that branch and worktree: hooks off, never `-B`, `git worktree remove` only (never
 * prune), ref updates as compare-and-swap, nothing removed outside threadsRoot or without the marker.
 */

export interface ThreadsCtx {
  threadsRoot: string;
  /** The app's data folder (records and attachments). */
  dataDir: string;
  /** A turn runs in that thread / anywhere in that folder (both refuse to finish). */
  running?: (root: string, thread: string) => boolean;
  workingIn?: (dir: string) => boolean;
  /** The folders a thread may be made on: the projects the app has read (its snapshot index). */
  knownRoot?: (dir: string) => boolean;
}

export const MAX_THREADS = 12;
export const ATTACHMENT_MAX = 5 * 1024 * 1024;
export const ATTACHMENTS_KEPT = 50;
export const THREAD_ID = /^[a-z0-9]{4,32}$/;
const MARKER = ".rae-thread";
const NOHOOKS = ["-c", "core.hooksPath=/dev/null"];

/** Where thread worktrees go: RAE_THREADS_DIR, else the app's data (desktop) or the temp folder (dev). */
export const threadsRootFor = (dataDir: string, desktop: boolean, env = process.env) => env.RAE_THREADS_DIR || (desktop ? join(dataDir, "threads") : join(tmpdir(), "rae-threads"));

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
const hash20 = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 20);
const inside = (root: string, p: string) => {
  const r = relative(root, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};
export const isInside = (root: string, p: string) => inside(real(root), real(p));

/** Whether `dir` is the root of a project in the snapshot index (`ThreadsCtx.knownRoot` for both servers). */
export const isIndexedRoot = (entries: readonly object[], dir: string) => {
  const d = real(dir);
  return entries.some((e) => {
    const r = (e as { rootDir?: unknown }).rootDir;
    return typeof r === "string" && real(r) === d;
  });
};
/** The only branches a thread's worktree is on, and the only ones Apply / Discard ever delete. */
export const isThreadBranch = (b: unknown): b is string => typeof b === "string" && b.startsWith("rae/") && b.length > 4 && isBranchName(b);

/** No symlink from `root` down to `p` (each existing level checked with lstat). */
export function noSymlinks(root: string, p: string): boolean {
  const rel = relative(root, p);
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  let cur = root;
  for (const part of ["", ...rel.split(sep).filter(Boolean)]) {
    cur = part ? join(cur, part) : cur;
    try {
      if (lstatSync(cur).isSymbolicLink()) return false;
    } catch {
      return true; // the rest doesn't exist yet
    }
  }
  return true;
}

// ── Records: one file per project, read-modify-write under a lock, written whole then renamed ─────

const recordsFile = (ctx: ThreadsCtx, root: string) => join(ctx.dataDir, "thread-records", `${hash20(real(root))}.json`);
export function readRecords(ctx: ThreadsCtx, root: string): ThreadRecord[] {
  try {
    const v = JSON.parse(readFileSync(recordsFile(ctx, root), "utf8")) as { threads?: ThreadRecord[] };
    return Array.isArray(v.threads) ? v.threads : [];
  } catch {
    return [];
  }
}
const locks = new Map<string, Promise<unknown>>();
export function withRecords<T>(ctx: ThreadsCtx, root: string, fn: (list: ThreadRecord[]) => T | Promise<T>): Promise<T> {
  const file = recordsFile(ctx, root);
  const run = (locks.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const list = readRecords(ctx, root);
    const out = await fn(list);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ rootDir: real(root), threads: list }));
    renameSync(`${file}.tmp`, file);
    return out;
  });
  locks.set(file, run);
  void run.finally(() => locks.get(file) === run && locks.delete(file)).catch(() => {});
  return run;
}

const mainOf = (root: string): ThreadRecord => ({ id: "main", rootDir: root, title: "Main", createdAt: "", isolated: false });

/** A thread of a project (Main included), or undefined. */
export function findThread(ctx: ThreadsCtx, root: string, id: string): ThreadRecord | undefined {
  if (id === "main") return mainOf(real(root));
  return readRecords(ctx, root).find((t) => t.id === id);
}

interface Marker {
  commonDir: string;
  repo: string;
  rootDir: string;
  branch: string;
  base: string;
  id: string;
}
const readMarker = (folder: string): Marker | undefined => {
  try {
    return JSON.parse(readFileSync(join(folder, MARKER), "utf8")) as Marker;
  } catch {
    return undefined;
  }
};

/** A path inside a thread's worktree → its project and thread (A9); anything else: undefined. */
export function resolveThread(ctx: ThreadsCtx, path: string): { rootDir: string; id: string } | undefined {
  const root = real(ctx.threadsRoot);
  const p = real(path);
  if (!inside(root, p) || p === root) return undefined;
  const parts = relative(root, p).split(sep);
  if (parts.length < 3 || parts[2] !== "tree" || !THREAD_ID.test(parts[1]!)) return undefined;
  const m = readMarker(join(root, parts[0]!, parts[1]!));
  return m && m.id === parts[1] ? { rootDir: m.rootDir, id: m.id } : undefined;
}

// ── Create ──────────────────────────────────────────────────────────────────────────────────────

const newId = () => [...randomBytes(12)].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
export const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "") || "thread";
export const validTitle = (t: unknown): t is string => typeof t === "string" && t.trim().length >= 1 && t.length <= 120 && ![...t].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function createThread(ctx: ThreadsCtx, path: string, title: string, isolated: boolean): Promise<ThreadRecord> {
  if (!validTitle(title)) throw new HttpError(400, "title must be 1–120 characters without control characters");
  const rootDir = real(path);
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) throw new HttpError(400, `Not a folder: ${path}`);
  if (resolveThread(ctx, rootDir)) throw new HttpError(400, "A thread's own folder can't have threads of its own");
  if (ctx.knownRoot && !ctx.knownRoot(rootDir)) throw new HttpError(400, `Not a project the app has read: ${path}`);
  const full = (l: ThreadRecord[]) => l.filter((t) => !t.archived).length >= MAX_THREADS;
  const limit = () => new HttpError(409, `At most ${MAX_THREADS} threads per project: finish one first`);
  if (full(readRecords(ctx, rootDir))) throw limit();
  const createdAt = new Date().toISOString();
  if (!isolated) {
    const rec: ThreadRecord = { id: newId(), rootDir, title: title.trim(), createdAt, isolated: false };
    await withRecords(ctx, rootDir, (l) => {
      if (full(l)) throw limit();
      l.push(rec);
    });
    return rec;
  }
  let repo: string;
  let commonDir: string;
  let base: string;
  try {
    repo = real((await git(rootDir, ["rev-parse", "--show-toplevel"])).trim());
    const common = (await git(repo, ["rev-parse", "--git-common-dir"])).trim();
    commonDir = real(isAbsolute(common) ? common : join(repo, common));
    base = (await git(repo, ["rev-parse", "--verify", "HEAD"])).trim();
  } catch {
    throw new HttpError(400, "This project isn't in git (or has no commit yet), so its threads share the working tree");
  }
  mkdirSync(ctx.threadsRoot, { recursive: true });
  const troot = real(ctx.threadsRoot);
  const group = join(troot, hash20(repo));
  if (!noSymlinks(troot, group)) throw new HttpError(400, "Refused: a symlink in the threads folder");
  for (let attempt = 0; ; attempt++) {
    const id = newId();
    const branch = `rae/${slugOf(title)}-${id.slice(0, 6)}`;
    if (!isBranchName(branch)) throw new HttpError(400, "The title doesn't make a branch name");
    const folder = join(group, id);
    const tree = join(folder, "tree");
    if (existsSync(folder) || !noSymlinks(troot, folder)) throw new HttpError(409, "That thread folder already exists");
    const taken = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
    if (taken) {
      if (attempt) throw new HttpError(409, "A branch with this name already exists. Try another title.");
      continue;
    }
    mkdirSync(folder, { recursive: true });
    const marker: Marker = { commonDir, repo, rootDir, branch, base, id };
    writeFileSync(join(folder, MARKER), JSON.stringify(marker));
    try {
      await git(repo, [...NOHOOKS, "worktree", "add", "-b", branch, tree, base], undefined, 300_000);
      await git(repo, ["worktree", "lock", "--reason", `React App Explorer thread ${id}`, tree]);
    } catch (e) {
      rmSync(folder, { recursive: true, force: true });
      throw new HttpError(400, `Couldn't create the thread: ${(e as Error).message}`);
    }
    // the project's local files a dev server needs (ignored by git): regular files only, never a link
    const sub = relative(repo, rootDir);
    const dir = join(tree, sub);
    for (const f of LOCAL_FILES) {
      try {
        if (!existsSync(join(dir, f)) && lstatSync(join(rootDir, f)).isFile()) copyFileSync(join(rootDir, f), join(dir, f));
      } catch {
        /* not there */
      }
    }
    const rec: ThreadRecord = { id, rootDir, title: title.trim(), createdAt, isolated: true, dir, tree, branch, base, tip: base };
    await withRecords(ctx, rootDir, (l) => {
      if (full(l)) throw limit();
      l.push(rec);
    }).catch(async (e) => {
      await removeTree(ctx, folder).catch(() => false);
      await git(repo, ["update-ref", "-d", `refs/heads/${branch}`, base]).catch(() => {});
      throw e;
    });
    return rec;
  }
}

// ── Finish and remove ───────────────────────────────────────────────────────────────────────────

/** Whether git lists `tree` as a worktree of the repo at `commonDir` (real paths on both sides: A30). */
async function listedWorktrees(repo: string): Promise<{ path: string; branch?: string }[] | undefined> {
  try {
    const out = await git(repo, ["worktree", "list", "--porcelain"]);
    return out
      .split("\n\n")
      .map((b) => ({ path: real(/^worktree (.+)$/m.exec(b)?.[1] ?? ""), branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] }))
      .filter((w) => w.path);
  } catch {
    return undefined;
  }
}

/**
 * Removes a thread's tree, only under the sweep's rules (A14): inside threadsRoot, no symlink on the
 * way, the marker beside it; through `git worktree remove` when the repo lists it, else (repo gone,
 * not listed) only that marked tree is deleted.
 */
export async function removeTree(ctx: ThreadsCtx, folder: string): Promise<boolean> {
  const troot = real(ctx.threadsRoot);
  const f = real(folder);
  if (!inside(troot, f) || f === troot || !noSymlinks(troot, join(f, "tree"))) return false;
  const m = readMarker(f);
  if (!m) return false;
  const tree = join(f, "tree");
  const listed = existsSync(m.repo) ? await listedWorktrees(m.repo) : undefined;
  if (listed?.some((w) => w.path === real(tree))) {
    await git(m.repo, ["worktree", "unlock", tree]).catch(() => {});
    await git(m.repo, [...NOHOOKS, "worktree", "remove", "--force", tree]);
  } else rmSync(tree, { recursive: true, force: true });
  rmSync(join(f, MARKER), { force: true });
  try {
    if (!readdirSync(f).length) rmSync(f, { recursive: true });
  } catch {
    /* gone */
  }
  return true;
}

/** Apply (as uncommitted changes in the checkout), Keep as branch, or Discard (A13, A26). */
export async function finishThread(ctx: ThreadsCtx, path: string, id: string, action: "apply" | "keep" | "discard"): Promise<{ ok: true; note?: string }> {
  const root = real(path);
  const rec = readRecords(ctx, root).find((t) => t.id === id);
  if (!rec || !rec.isolated || !rec.tree || !rec.branch || !rec.dir) throw new HttpError(404, "No such isolated thread in this project");
  if (rec.archived && rec.archived !== "lost") throw new HttpError(409, "That thread is finished already");
  if (ctx.running?.(root, id)) throw new HttpError(409, "Claude is working in this thread: stop it first");
  if (action === "apply" && ctx.workingIn?.(root)) throw new HttpError(409, "Claude is working in your project: wait for it before applying");
  const folder = dirname(rec.tree);
  const m = readMarker(folder);
  if (!m || m.id !== id) throw new HttpError(409, "The thread's folder isn't ours any more: nothing was touched");
  // the branch is the one the app made, as the marker beside the tree says, and always a rae/ one:
  // an altered record never gets another branch moved or deleted
  if (!isThreadBranch(m.branch) || m.branch !== rec.branch) throw new HttpError(409, "The thread's branch isn't one the app made: nothing was touched");
  const branch = m.branch;
  const lost = !existsSync(rec.tree);
  let note: string | undefined;
  if (!lost) await stopRunsIn(real(rec.tree));
  // capture: the tree as a commit (no ref moved, no hook), its parent the tree's HEAD (A26)
  let head = rec.tip ?? rec.base!;
  let sha: string | undefined;
  if (!lost) {
    head = (await git(rec.tree, ["rev-parse", "HEAD"])).trim();
    const dirty = (await git(rec.tree, ["status", "--porcelain"])).trim();
    if (dirty) sha = await worktreeCommit(rec.tree, rec.title);
  }
  const result = sha ?? head;
  if (action === "apply") {
    if (lost) throw new HttpError(409, "The thread's folder is missing: nothing to apply");
    if (result !== rec.base) {
      const patch = join(ctx.dataDir, `thread-${id}-${randomUUID()}.patch`);
      mkdirSync(ctx.dataDir, { recursive: true });
      writeFileSync(patch, await git(m.repo, ["diff", "--binary", rec.base!, result]));
      try {
        try {
          await git(m.repo, ["apply", "--check", patch]);
        } catch (e) {
          const msg = (e as Error).message;
          const conflicts = [...new Set([...msg.matchAll(/(?:patch failed|error): ([^:\n]+?)(?::\d+)?(?::|$)/gm)].map((x) => x[1]!.trim()).filter((x) => !x.startsWith("patch")))];
          throw new HttpError(409, "These files didn't apply: keep the thread as a branch instead?", { conflicts });
        }
        await git(m.repo, ["apply", patch]);
      } finally {
        rmSync(patch, { force: true });
      }
    } else note = "Nothing to apply: the thread changed nothing";
  }
  // moved since the app last saw it (a commit made in the tree after a turn, an update-ref): left as it is
  if (action === "keep" && !lost && head !== (rec.tip ?? rec.base)) throw new HttpError(409, `${branch} moved: kept as it is`);
  if (action === "keep" && !lost && result !== head) {
    try {
      await git(m.repo, ["update-ref", `refs/heads/${branch}`, result, head]);
    } catch {
      throw new HttpError(409, `${branch} moved: kept as it is`);
    }
  }
  if (!lost) await removeTree(ctx, folder);
  else await removeTree(ctx, folder).catch(() => false);
  if (action !== "keep") {
    // the branch goes only if it is where the app left it and no other worktree has it (A13, A26)
    const tip = (await git(m.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).catch(() => "")).trim();
    const elsewhere = (await listedWorktrees(m.repo))?.some((w) => w.branch === branch);
    if (tip && tip === rec.tip && (lost || tip === head) && !elsewhere) await git(m.repo, ["update-ref", "-d", `refs/heads/${branch}`, tip]);
    else if (tip) note = `${branch} has commits the thread didn't make: kept as it is`;
    rmSync(attachmentsDir(ctx, root, id), { recursive: true, force: true });
  }
  await withRecords(ctx, root, (l) => {
    const r = l.find((t) => t.id === id);
    if (r) r.archived = action === "apply" ? "applied" : action === "keep" ? "kept" : "discarded";
  });
  return { ok: true, ...(note ? { note } : {}) };
}

/** After each of an isolated thread's turns: its tip is the tree's HEAD (Claude's own commits are the thread's: A26). */
export async function updateTip(ctx: ThreadsCtx, root: string, id: string): Promise<void> {
  const rec = readRecords(ctx, root).find((t) => t.id === id);
  if (!rec?.tree || !existsSync(rec.tree)) return;
  const head = (await git(rec.tree, ["rev-parse", "HEAD"]).catch(() => "")).trim();
  if (head && head !== rec.tip)
    await withRecords(ctx, root, (l) => {
      const r = l.find((t) => t.id === id);
      if (r) r.tip = head;
    });
}

/**
 * On start: marked folders with no live record are removed (through git), marker-less ones are
 * never touched, records whose tree is gone become `lost`.
 */
export async function sweepThreads(ctx: ThreadsCtx): Promise<{ removed: string[]; lost: string[] }> {
  const out = { removed: [] as string[], lost: [] as string[] };
  const troot = ctx.threadsRoot;
  if (!existsSync(troot)) return out;
  for (const group of readdirSync(troot)) {
    const g = join(troot, group);
    if (!noSymlinks(real(troot), g) || !statSync(g).isDirectory()) continue;
    for (const id of readdirSync(g)) {
      const folder = join(g, id);
      const m = readMarker(folder);
      if (!m || m.id !== id) continue;
      const rec = readRecords(ctx, m.rootDir).find((t) => t.id === id);
      if (rec && !rec.archived) continue;
      if (await removeTree(ctx, folder).catch(() => false)) out.removed.push(folder);
    }
  }
  const dir = join(ctx.dataDir, "thread-records");
  for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith(".json")) : []) {
    try {
      const { rootDir } = JSON.parse(readFileSync(join(dir, f), "utf8")) as { rootDir: string };
      if (readRecords(ctx, rootDir).some((t) => t.isolated && !t.archived && t.tree && !existsSync(t.tree)))
        await withRecords(ctx, rootDir, (l) => {
          for (const t of l) {
            if (!t.isolated || t.archived || !t.tree || existsSync(t.tree)) continue;
            t.archived = "lost";
            out.lost.push(t.id);
          }
        });
    } catch {
      /* unreadable: left */
    }
  }
  return out;
}

// ── Attachments (F4.2) ──────────────────────────────────────────────────────────────────────────

export const attachmentsDir = (ctx: ThreadsCtx, root: string, id: string) => join(ctx.dataDir, "thread-attachments", hash20(real(root)), id);
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function saveAttachment(ctx: ThreadsCtx, path: string, id: string, png: unknown): { file: string } {
  const root = real(path);
  if (!THREAD_ID.test(id) || !findThread(ctx, root, id)) throw new HttpError(404, "No such thread in this project");
  if (typeof png !== "string") throw new HttpError(400, "png must be base64");
  const bytes = Buffer.from(png, "base64");
  if (bytes.length > ATTACHMENT_MAX) throw new HttpError(413, "The screenshot is over 5 MB");
  if (!PNG.every((b, i) => bytes[i] === b)) throw new HttpError(400, "Not a PNG");
  const base = join(ctx.dataDir, "thread-attachments");
  mkdirSync(base, { recursive: true });
  const dir = attachmentsDir(ctx, root, id);
  if (!noSymlinks(real(base), join(real(base), relative(base, dir)))) throw new HttpError(400, "Refused: a symlink in the attachments folder");
  mkdirSync(dir, { recursive: true });
  if (!isInside(base, dir)) throw new HttpError(400, "Refused: outside the attachments folder");
  const file = join(real(dir), `${randomUUID()}.png`);
  writeFileSync(file, bytes, { flag: "wx" });
  const all = readdirSync(dir)
    .filter((f) => f.endsWith(".png"))
    .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => a.t - b.t);
  for (const x of all.slice(0, Math.max(0, all.length - ATTACHMENTS_KEPT))) unlinkSync(join(dir, x.f));
  return { file };
}

/** Attachments a turn names: all inside that thread's own folder, else an error (F4.2.b). */
export function checkAttachments(ctx: ThreadsCtx | undefined, root: string, id: string, files: string[] | undefined): string | undefined {
  if (!files?.length) return undefined;
  if (!ctx) return "attachments need the threads folder";
  const dir = real(attachmentsDir(ctx, root, id));
  for (const f of files) if (!existsSync(f) || !inside(dir, real(f)) || lstatSync(f).isSymbolicLink()) return `Not an attachment of this thread: ${f}`;
  return undefined;
}

/** Whose history a request means: a worktree path is its thread's (never a `main` file for it: A9). */
export function historyTarget(ctx: ThreadsCtx, path: string, thread?: string | null): { root: string; thread: string } {
  const self = resolveThread(ctx, path);
  return self ? { root: self.rootDir, thread: self.id } : { root: real(path), thread: thread && THREAD_ID.test(thread) ? thread : "main" };
}

/** The most a request body to the threads routes may carry (a 5 MB screenshot as base64): A23. */
export const THREADS_BODY_MAX = 7 * 1024 * 1024;

// ── The HTTP routes (both servers) ──────────────────────────────────────────────────────────────

/** `/api/threads` (GET ?path=, POST {path,title,isolated}), `/finish`, `/attachment`: status and body. */
export async function threadsRequest(sub: string, method: string, query: URLSearchParams, contentType: string, body: unknown, ctx: ThreadsCtx): Promise<{ status: number; body: unknown }> {
  try {
    if (sub === "" && method === "GET") {
      const path = query.get("path");
      if (!path) return { status: 400, body: { error: "path is required" } };
      const self = resolveThread(ctx, path);
      const root = self?.rootDir ?? real(path);
      const list = readRecords(ctx, root).map((t) => (t.isolated && !t.archived && t.tree && !existsSync(t.tree) ? { ...t, archived: "lost" as const } : t));
      return { status: 200, body: { threads: [mainOf(root), ...list], limit: MAX_THREADS, ...(self ? { self } : {}) } };
    }
    if (method !== "POST") return { status: 405, body: { error: "GET or POST only" } };
    if (!contentType.startsWith("application/json")) return { status: 415, body: { error: "Content-Type must be application/json" } };
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    if (typeof b.path !== "string" || !b.path) return { status: 400, body: { error: "path is required" } };
    if (sub === "") return { status: 200, body: await createThread(ctx, b.path, b.title as string, b.isolated === true) };
    if (typeof b.id !== "string" || !THREAD_ID.test(b.id)) return { status: 400, body: { error: "id must be a thread id" } };
    if (sub === "/finish") {
      if (b.action !== "apply" && b.action !== "keep" && b.action !== "discard") return { status: 400, body: { error: "action must be apply, keep or discard" } };
      return { status: 200, body: await finishThread(ctx, b.path, b.id, b.action) };
    }
    if (sub === "/attachment") return { status: 200, body: saveAttachment(ctx, b.path, b.id, b.png) };
    return { status: 404, body: { error: "not found" } };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { error: e.message, ...e.extra } };
    return { status: 400, body: { error: (e as Error).message } };
  }
}
