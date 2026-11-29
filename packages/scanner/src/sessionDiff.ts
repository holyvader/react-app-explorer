import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Snapshot, SnapshotDiff } from "@rae/schema";
import { diffSnapshots } from "./diff.ts";
import { changedFiles, git, gitPath, repoOf } from "./git.ts";

/*
 * Claude's changes in a conversation, as a comparison: the project as it was when the conversation
 * started (its baseline) against the working tree now. The viewer shows it like any comparison (the
 * overlay, the Changes panel, What it affects, code diffs).
 *
 * The baseline is the snapshot open at the start (the graph), and, in a git repository, a commit of
 * the working tree as it was (untracked files too), written through a temporary index: the checkout,
 * its index and its branches are never touched, the commit is only an object no ref points to. Code
 * diffs read the "before" side from it.
 */

export interface Baseline {
  id: string;
  /** The project folder (real path). */
  dir: string;
  /** When it was taken (ISO). */
  at: string;
  /** The project's graph then. */
  base: Snapshot;
  /** The working tree then, as a commit; absent outside a git repository (no code diffs then). */
  sha?: string;
  repoRoot?: string;
}

/** Baselines by id, newest last: a conversation continues on the same one; a few are kept. */
const baselines = new Map<string, Baseline>();
const KEPT = 8;

export const getBaseline = (id: string, dir: string): Baseline | undefined => {
  const b = baselines.get(id);
  return b && b.dir === real(dir) ? b : undefined;
};

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** Who the baseline commits say wrote them (git refuses a commit without one; the user's config may have none). */
const AUTHOR = { GIT_AUTHOR_NAME: "React App Explorer", GIT_AUTHOR_EMAIL: "rae@localhost", GIT_COMMITTER_NAME: "React App Explorer", GIT_COMMITTER_EMAIL: "rae@localhost" };

/**
 * The working tree as a commit (tracked and untracked files, .gitignore respected), without touching
 * the checkout: `git add -A` into a copy of the index (its stat cache keeps it fast), a tree, a
 * commit on HEAD (none in a repo without commits). Returns its sha.
 */
export async function worktreeCommit(repoRoot: string, message: string): Promise<string> {
  const index = join(tmpdir(), `rae-index-${randomUUID()}`);
  try {
    const own = (await git(repoRoot, ["rev-parse", "--git-path", "index"])).trim();
    const ownPath = isAbsolute(own) ? own : join(repoRoot, own);
    if (existsSync(ownPath)) copyFileSync(ownPath, index);
    const env = { GIT_INDEX_FILE: index, ...AUTHOR };
    // the scanner's own cache (`.explorer/`, wherever a project keeps it) isn't the project's change
    await git(repoRoot, ["add", "-A", "--", ".", ":(exclude,glob)**/.explorer/**"], env);
    const tree = (await git(repoRoot, ["write-tree"], env)).trim();
    const head = (await git(repoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
    return (await git(repoRoot, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message], env)).trim();
  } finally {
    rmSync(index, { force: true });
  }
}

/** Takes the baseline: the snapshot open now (`snapshotPath`) and, in a repository, the working tree as a commit. */
export async function createBaseline(dir: string, snapshotPath: string, onWarn?: (m: string) => void): Promise<Baseline> {
  const at = new Date().toISOString();
  const base = JSON.parse(readFileSync(snapshotPath, "utf8")) as Snapshot;
  const repo = await repoOf(real(dir)).catch(() => undefined);
  let sha: string | undefined;
  if (repo) {
    try {
      sha = await worktreeCommit(repo.root, `React App Explorer: the project before Claude's changes (${at})`);
    } catch (e) {
      onWarn?.(`baseline commit failed (code diffs off): ${(e as Error).message}`);
    }
  }
  const b: Baseline = { id: randomUUID(), dir: real(dir), at, base, ...(sha ? { sha, repoRoot: repo!.root } : {}) };
  baselines.set(b.id, b);
  while (baselines.size > KEPT) baselines.delete(baselines.keys().next().value!);
  return b;
}

/** What changed since the baseline: `head` is the project now (the refreshed snapshot). */
export async function sessionDiff(b: Baseline, head: Snapshot): Promise<SnapshotDiff> {
  let files: SnapshotDiff["files"];
  let headSha = "";
  if (b.sha && b.repoRoot) {
    // both sides as commits: a file untracked all along isn't "added" (as it is against the working tree)
    headSha = await worktreeCommit(b.repoRoot, "React App Explorer: the project with Claude's changes");
    const sub = relative(b.repoRoot, b.dir).split(sep).join("/");
    const prefix = sub ? `${sub}/` : "";
    const inside = (p?: string) => !!p && (!prefix || p.startsWith(prefix));
    files = (await changedFiles(b.repoRoot, b.sha, headSha))
      .filter((f) => inside(f.path) || inside(f.from))
      .map((f) => ({ ...f, path: f.path.slice(prefix.length), ...(f.from ? { from: f.from.slice(prefix.length) } : {}) }));
  } else files = filesFromGraphs(b.base, head);
  const sides = {
    base: { ref: "before Claude", sha: b.sha ?? "", subject: "The project when the conversation started" },
    head: { ref: "now", sha: headSha, subject: "With Claude's changes", worktree: true },
    against: "base" as const,
    compared: b.sha ?? "",
  };
  return { ...diffSnapshots(b.base, head, files, sides), session: { at: b.at } };
}

/** Outside a repository: the files whose elements changed (no line counts). */
function filesFromGraphs(base: Snapshot, head: Snapshot): SnapshotDiff["files"] {
  const hashes = (s: Snapshot) => {
    const m = new Map<string, string>();
    for (const n of Object.values(s.nodes)) if (n.kind !== "external" && !n.asset) m.set(n.filePath, `${m.get(n.filePath) ?? ""}|${n.id}:${n.hash ?? ""}`);
    return m;
  };
  const was = hashes(base);
  const now = hashes(head);
  const out: SnapshotDiff["files"] = [];
  for (const [path, h] of now) if (!was.has(path)) out.push({ path, status: "added", additions: 0, deletions: 0 });
  else if (was.get(path) !== h) out.push({ path, status: "modified", additions: 0, deletions: 0 });
  for (const path of was.keys()) if (!now.has(path)) out.push({ path, status: "deleted", additions: 0, deletions: 0 });
  return out;
}

/** A file as the baseline has it, as bytes (binary files too). */
function blob(repoRoot: string, sha: string, path: string): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const bin = gitPath();
    if (!bin) return fail(new Error("git isn't installed"));
    execFile(bin, ["cat-file", "blob", `${sha}:${path}`], { cwd: repoRoot, encoding: "buffer", maxBuffer: 512 * 1024 * 1024 }, (err, out) => (err ? fail(err) : ok(out)));
  });
}

/** One changed path between two commits, exactly (no whitespace leniency): its status, and its mode in the base. */
interface RawChange {
  status: "A" | "M" | "D" | "R" | "T";
  path: string;
  from?: string;
  /** The base's mode (`120000`: a symlink); "000000" when it didn't exist there. */
  baseMode: string;
}

/** `git diff --raw` between two commits: every byte-level change, with modes (for symlinks). */
async function rawChanges(root: string, a: string, b: string): Promise<RawChange[]> {
  const out = await git(root, ["diff", "--raw", "-z", "-M", a, b, "--"]);
  const parts = out.split("\0");
  const changes: RawChange[] = [];
  for (let i = 0; i < parts.length && parts[i]; ) {
    // ":<base mode> <head mode> <base sha> <head sha> <status>"
    const [baseMode = "000000", , , , code = ""] = parts[i++]!.slice(1).split(" ");
    const status = code[0] as RawChange["status"];
    if (status === "R" || code[0] === "C") {
      const from = parts[i++]!;
      const path = parts[i++]!;
      changes.push(code[0] === "C" ? { status: "A", path, baseMode: "000000" } : { status: "R", path, from, baseMode });
    } else changes.push({ status, path: parts[i++]!, baseMode });
  }
  return changes;
}

/**
 * Discard: every file changed since the baseline, inside the project, put back as it was then — edits
 * restored (byte for byte, whitespace too), files Claude added removed (and the folders that leaves
 * empty), deleted ones recreated, renames undone, symlinks as symlinks. What changed is worked out here
 * (the baseline commit against the working tree), never taken from the page. Nothing is written or
 * removed through a symlinked folder or outside the project: such a path is refused and listed in the
 * error. Needs a git baseline. Returns the paths put back (relative to the project).
 */
export async function discardChanges(b: Baseline): Promise<string[]> {
  if (!b.sha || !b.repoRoot) throw new Error("Discarding needs a git repository: this project isn't in one");
  const root = b.repoRoot;
  const projectReal = real(b.dir);
  const now = await worktreeCommit(root, "React App Explorer: the project before discarding Claude's changes");
  const sub = relative(root, b.dir).split(sep).join("/");
  const prefix = sub ? `${sub}/` : "";
  const inside = (p?: string): p is string => !!p && (!prefix || p.startsWith(prefix)) && !p.split("/").includes("..");
  const refused: string[] = [];

  /** The path is safe to touch: every folder from the project down to it is a real folder (no symlink), inside the project. */
  const safe = (path: string): boolean => {
    const rel = path.slice(prefix.length).split("/");
    let at = b.dir;
    for (const seg of rel.slice(0, -1)) {
      at = join(at, seg);
      try {
        if (lstatSync(at).isSymbolicLink()) return false;
      } catch {
        break; // the rest doesn't exist yet: it will be created as real folders
      }
    }
    const parent = real(dirname(join(root, path)));
    return parent === projectReal || parent.startsWith(projectReal + sep) || !existsSync(dirname(join(root, path)));
  };
  /** Removes the path itself, never what a symlink there points to. */
  const unlinkSelf = (abs: string) => {
    try {
      const st = lstatSync(abs);
      if (st.isSymbolicLink() || st.isFile()) unlinkSync(abs);
      else rmSync(abs, { recursive: true, force: true });
    } catch {
      /* not there */
    }
  };
  const restore = async (path: string, mode: string) => {
    const abs = join(root, path);
    mkdirSync(dirname(abs), { recursive: true });
    unlinkSelf(abs); // a symlink Claude left there is replaced, not written through
    const bytes = await blob(root, b.sha!, path);
    if (mode === "120000") symlinkSync(bytes.toString("utf8"), abs);
    else writeFileSync(abs, bytes, { mode: mode === "100755" ? 0o755 : 0o644 });
  };
  const remove = (path: string) => {
    unlinkSelf(join(root, path));
    // the folders it leaves empty go too, up to the project
    for (let d = dirname(join(root, path)); d.startsWith(b.dir + sep); d = dirname(d)) {
      try {
        if (readdirSync(d).length) break;
        rmdirSync(d);
      } catch {
        break;
      }
    }
  };

  const done: string[] = [];
  for (const f of await rawChanges(root, b.sha, now)) {
    const touched = [f.path, ...(f.from ? [f.from] : [])].filter(inside);
    if (!touched.length) continue;
    const bad = touched.filter((p) => !safe(p));
    if (bad.length) {
      refused.push(...bad.map((p) => p.slice(prefix.length)));
      continue;
    }
    if (f.status === "R") {
      if (inside(f.path)) remove(f.path);
      if (inside(f.from)) await restore(f.from, f.baseMode);
    } else if (f.status === "A") remove(f.path);
    else await restore(f.path, f.baseMode);
    done.push((f.status === "R" && f.from ? f.from : f.path).slice(prefix.length));
  }
  if (refused.length) throw new Error(`Put back ${done.length} ${done.length === 1 ? "file" : "files"}, but not these: they're behind a symbolic link or outside the project (${refused.join(", ")}). Check them by hand.`);
  return done;
}
