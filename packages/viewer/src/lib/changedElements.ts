import type { GitStatusFile, GraphNode, Snapshot } from "@rae/schema";
import { fetchSource } from "./api.ts";
import { diffLines } from "./lineDiff.ts";

/*
 * Which declarations a working-tree change touches, from a file's text then (HEAD or the merge-base)
 * and now. Shared by the Changes view (the elements under each file) and the Show all changes
 * window (what its Diagram, Render tree and Call tree mark). Pure, apart from `loadFileLines`.
 */

export type ElementChange = "added" | "changed";

/** The lines a file's changes touch, on the side of the file as it is now. */
export interface ChangedLines {
  /** Lines added (or rewritten). */
  added: Set<number>;
  /** Lines next to a deletion (the end of a declaration, or the next one). */
  touched: Set<number>;
  /** The whole file is new. */
  all?: boolean;
}

export interface ChangedElement {
  node: GraphNode;
  change: ElementChange;
  /** Where its change starts (its first line when it's new). */
  line: number;
}

/** The lines `now` adds or touches compared with `before`. */
export function changedLines(before: string, now: string): ChangedLines {
  const added = new Set<number>();
  const touched = new Set<number>();
  let lastB = 0;
  let pending = false;
  for (const r of diffLines(before.replace(/\r/g, "").split("\n"), now.replace(/\r/g, "").split("\n"))) {
    if (r.type === "del") pending = true;
    else {
      if (r.type === "add") added.add(r.b);
      if (pending) {
        touched.add(r.b);
        if (lastB) touched.add(lastB);
        pending = false;
      }
      lastB = r.b;
    }
  }
  if (pending && lastB) touched.add(lastB);
  return { added, touched };
}

/**
 * A file's declarations its changed lines fall in: `added` when every line of it is new, else
 * `changed`. In file order (a component before the functions inside it).
 */
export function changedDeclarations(snapshot: Snapshot, path: string, lines: ChangedLines): ChangedElement[] {
  const out: ChangedElement[] = [];
  for (const n of Object.values(snapshot.nodes)) {
    if (n.filePath !== path || n.kind === "module" || !n.loc || !n.endLine) continue;
    const from = n.loc.line;
    const to = n.endLine;
    if (lines.all) {
      out.push({ node: n, change: "added", line: from });
      continue;
    }
    let adds = 0;
    let first: number | undefined;
    for (let l = from; l <= to; l++) {
      if (lines.added.has(l)) {
        adds++;
        first ??= l;
      } else if (lines.touched.has(l)) first ??= l;
    }
    if (adds === to - from + 1) out.push({ node: n, change: "added", line: from });
    else if (first !== undefined) out.push({ node: n, change: "changed", line: first });
  }
  return out.sort((a, b) => a.node.loc!.line - b.node.loc!.line);
}

/** Reads a changed file then and now (read only) and returns the lines its changes touch. A deleted file has none. */
export async function loadFileLines(rootDir: string, sha: string, f: GitStatusFile): Promise<ChangedLines> {
  if (f.status === "deleted") return { added: new Set(), touched: new Set() };
  if (f.status === "added" || f.status === "untracked") return { added: new Set(), touched: new Set(), all: true };
  const [before, now] = await Promise.all([fetchSource(rootDir, sha, f.from ?? f.path), fetchSource(rootDir, "worktree", f.path)]);
  if (before.missing) return { added: new Set(), touched: new Set(), all: true };
  return changedLines(before.text, now.text);
}

/** The project's file node of a path (a module, or a declaration standing for its file), if scanned. */
export function fileNodeOf(snapshot: Snapshot, path: string): GraphNode | undefined {
  return Object.values(snapshot.nodes).find((n) => n.filePath === path && (n.kind === "module" || !!n.file));
}

/**
 * Every declaration the working tree's changes touch (the Changes view's files against `sha`, HEAD or
 * the merge-base): id → added / changed. A file that can't be read counts as unchanged.
 */
export async function changedInWorkingTree(snapshot: Snapshot, sha: string, files: GitStatusFile[]): Promise<Map<string, ElementChange>> {
  const out = new Map<string, ElementChange>();
  await Promise.all(
    files.map(async (f) => {
      try {
        for (const e of changedDeclarations(snapshot, f.path, await loadFileLines(snapshot.rootDir, sha, f))) out.set(e.node.id, e.change);
      } catch {
        /* unchanged, as far as this knows */
      }
    }),
  );
  return out;
}
