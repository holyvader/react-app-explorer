import { existsSync, type FSWatcher, statSync, watch } from "node:fs";

/** Folders a scan never reads (scanner/src/project.ts DEFAULT_EXCLUDE), and git's: changes there aren't the project's code. */
const SKIP_DIR = /(^|[\\/])(node_modules|\.git|\.next|dist|build|out|coverage|\.explorer|\.turbo|\.cache)([\\/]|$)/;
/** The files a scan reads (sources, not tests / stories / declarations), and those that change how it reads them. */
const SOURCE = /\.(tsx?|jsx?|mjs|cjs|mts|cts)$/;
const SKIP_FILE = /\.d\.[mc]?ts$|\.(test|spec|stories)\.|(^|[\\/])__(tests|mocks)__[\\/]/;
const SETTINGS = /(^|[\\/])(package\.json|tsconfig[^\\/]*\.json|jsconfig\.json|next\.config\.[mc]?[jt]s)$/;

/** Whether a changed path (relative to the project) is one a scan would read differently. */
export function affectsScan(rel: string): boolean {
  if (SKIP_DIR.test(rel)) return false;
  if (SETTINGS.test(rel)) return true;
  return SOURCE.test(rel) && !SKIP_FILE.test(rel) && !/\.config\./.test(rel);
}

export interface WatchOptions {
  /** Quiet this long after the last change before reporting (a save, a formatter, a branch switch: one report). */
  quietMs?: number;
  /** …but never hold changes longer than this while they keep coming. */
  maxWaitMs?: number;
  onError?: (e: Error) => void;
}

/**
 * Watches a project folder for changes a scan would read differently, with one native recursive
 * watcher (FSEvents on macOS, ReadDirectoryChangesW on Windows, inotify on Linux) — no polling, no
 * walking the tree. Changes are batched: `onChange` gets each batch's files (relative paths) once the
 * project has been quiet for `quietMs`. An event without a name (the OS dropped detail) reports `["*"]`.
 * Returns a function that stops watching.
 */
export function watchProject(root: string, onChange: (files: string[]) => void, opts: WatchOptions = {}): () => void {
  const quietMs = opts.quietMs ?? 400;
  const maxWaitMs = opts.maxWaitMs ?? 3000;
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`Not a folder: ${root}`);
  const pending = new Set<string>();
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let since = 0;
  let closed = false;
  const flush = () => {
    clearTimeout(quiet);
    quiet = undefined;
    since = 0;
    if (closed || !pending.size) return;
    const files = [...pending];
    pending.clear();
    onChange(files);
  };
  let watcher: FSWatcher;
  try {
    watcher = watch(root, { recursive: true, persistent: false }, (_event, name) => {
      const rel = name == null ? "*" : String(name);
      if (rel !== "*" && !affectsScan(rel)) return;
      pending.add(rel);
      if (!since) since = Date.now();
      clearTimeout(quiet);
      // a steady stream of changes (a long checkout): reported at least every `maxWaitMs`
      quiet = setTimeout(flush, Date.now() - since >= maxWaitMs ? 0 : quietMs);
    });
  } catch (e) {
    throw new Error(`Can't watch ${root}: ${(e as Error).message}`);
  }
  watcher.on("error", (e) => opts.onError?.(e as Error));
  return () => {
    closed = true;
    clearTimeout(quiet);
    watcher.close();
  };
}

/**
 * One watcher per project, shared by the viewers following it (a window and a reload, two tabs): the
 * servers' `/api/watch` streams. A project's watcher stops when its last follower goes.
 */
const shared = new Map<string, { stop: () => void; followers: Set<(files: string[]) => void> }>();

export function followProject(root: string, onChange: (files: string[]) => void, opts: Omit<WatchOptions, "onError"> & { onError?: (e: Error) => void } = {}): () => void {
  let entry = shared.get(root);
  if (!entry) {
    const followers = new Set<(files: string[]) => void>();
    const stop = watchProject(root, (files) => followers.forEach((f) => f(files)), opts);
    entry = { stop, followers };
    shared.set(root, entry);
  }
  entry.followers.add(onChange);
  const mine = entry;
  return () => {
    mine.followers.delete(onChange);
    if (!mine.followers.size && shared.get(root) === mine) {
      mine.stop();
      shared.delete(root);
    }
  };
}
