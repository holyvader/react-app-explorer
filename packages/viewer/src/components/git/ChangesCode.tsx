import { Spinner } from "@rae/design-system";
import { IconFile } from "@rae/design-system/icons";
import type { GitStatusFile, GraphNode } from "@rae/schema";
import { Fragment, useEffect, useMemo, useState } from "react";
import { fetchSource } from "../../lib/api.ts";
import { type DiffLine, diffLines, foldUnchanged } from "../../lib/lineDiff.ts";
import { type NodeDiff, useColoured } from "../../lib/nodeDiff.ts";
import { plural } from "../../lib/text.ts";
import { InlineRow } from "../DiffCode.tsx";
import "../nodeDiff.css";

/*
 * Show all changes → Code: the changed files' diffs, read only, each file in its own rounded box
 * (header: name, folder, + / −, status), unchanged lines folded. All changes: every file; a file:
 * that one; an element: only its lines in its file. A file's header goes to that file in the
 * dialog (it never leaves it). The texts are read from git (then) and the disk (now), read only.
 */

const LETTER: Record<GitStatusFile["status"], string> = { modified: "M", added: "A", untracked: "U", deleted: "D", renamed: "R" };
const TONE: Record<GitStatusFile["status"], "added" | "changed" | "removed"> = { modified: "changed", added: "added", untracked: "added", deleted: "removed", renamed: "changed" };
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirName = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const split = (t: string) => t.replace(/\r/g, "").split("\n");

/** A file's diff, then (HEAD or the merge-base) against now. */
async function loadFileDiff(rootDir: string, sha: string, f: GitStatusFile): Promise<NodeDiff> {
  const isNew = f.status === "added" || f.status === "untracked";
  const [before, after] = await Promise.all([
    isNew ? Promise.resolve(undefined) : fetchSource(rootDir, sha, f.from ?? f.path).then((r) => (r.missing ? undefined : r.text)),
    f.status === "deleted" ? Promise.resolve(undefined) : fetchSource(rootDir, "worktree", f.path).then((r) => (r.missing ? undefined : r.text)),
  ]);
  const lines = diffLines(before === undefined ? [] : split(before), after === undefined ? [] : split(after));
  return { lines, before, after, added: lines.filter((l) => l.type === "add").length, removed: lines.filter((l) => l.type === "del").length };
}

/** Only an element's lines (now `from`–`to`), with what was removed inside or right after them. */
function linesWithin(lines: DiffLine[], from: number, to: number): DiffLine[] {
  const out: DiffLine[] = [];
  let lastB = 0;
  for (const l of lines) {
    if (l.type === "del") {
      if (lastB >= from - 1 && lastB <= to) out.push(l);
    } else {
      lastB = l.b;
      if (l.b >= from && l.b <= to) out.push(l);
    }
  }
  return out;
}

export function ChangesCode({ rootDir, sha, files, element, onPickFile }: { rootDir: string; sha: string; files: GitStatusFile[]; element?: GraphNode; onPickFile: (path: string) => void }) {
  return (
    <div className="rae-allch__scroll rae-allch__code" aria-label="Code of the changes">
      {files.map((f) => (
        <FileDiff key={`${f.path}|${f.status}|${f.additions}/${f.deletions}`} rootDir={rootDir} sha={sha} file={f} element={element?.filePath === f.path ? element : undefined} onPick={() => onPickFile(f.path)} />
      ))}
    </div>
  );
}

function FileDiff({ rootDir, sha, file: f, element, onPick }: { rootDir: string; sha: string; file: GitStatusFile; element?: GraphNode; onPick: () => void }) {
  const [state, setState] = useState<{ diff?: NodeDiff; error?: string }>();
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    let live = true;
    loadFileDiff(rootDir, sha, f)
      .then((diff) => live && setState({ diff }))
      .catch((e: Error) => live && setState({ error: e.message }));
    return () => {
      live = false;
    };
  }, [rootDir, sha, f]);
  const coloured = useColoured(state?.diff);
  const lines = useMemo(() => {
    const all = state?.diff?.lines ?? [];
    return element?.loc && element.endLine ? linesWithin(all, element.loc.line, element.endLine) : all;
  }, [state, element]);
  const parts = useMemo(() => (showAll || element ? [{ type: "rows" as const, rows: lines }] : foldUnchanged(lines, (l) => l.type !== "same")), [lines, showAll, element]);
  return (
    <section className="rae-allch__file" aria-label={f.path}>
      <button type="button" className="rae-allch__file-head" title={`${f.path}${f.from ? ` (from ${f.from})` : ""} · show only this file`} onClick={onPick}>
        <IconFile size={14} />
        <span className="rae-allch__file-name" data-change={TONE[f.status]}>
          {baseName(f.path)}
        </span>
        <span className="rae-allch__file-dir">{f.from && f.status === "renamed" ? `← ${f.from}` : dirName(f.path)}</span>
        {element && <span className="rae-allch__file-el">· {element.name}</span>}
        <span className="rae-scm__counts">
          {f.additions > 0 && <span className="rae-scm__add">+{f.additions}</span>}
          {f.deletions > 0 && <span className="rae-scm__del">−{f.deletions}</span>}
        </span>
        <span className="rae-tree__change rae-scm__letter" data-change={TONE[f.status]}>
          {LETTER[f.status]}
        </span>
      </button>
      {!state ? (
        <div className="rae-allch__file-note">
          <Spinner size="xs" /> Reading…
        </div>
      ) : state.error ? (
        <div className="rae-allch__file-note">{state.error}</div>
      ) : !lines.length ? (
        <div className="rae-allch__file-note">{f.status === "deleted" ? "Deleted (it was empty)." : "No line changes (whitespace or mode only)."}</div>
      ) : (
        <div className="rae-cdiff rae-allch__file-code" data-mode="inline">
          <table>
            <tbody>
              {parts.map((p, i) =>
                p.type === "fold" ? (
                  <tr key={i} className="rae-cdiff__fold">
                    <td colSpan={4}>
                      <button type="button" onClick={() => setShowAll(true)} title="Show every line of the file">
                        ⋯ {p.count} unchanged {plural(p.count, "line", { word: true })}
                      </button>
                    </td>
                  </tr>
                ) : (
                  <Fragment key={i}>
                    {p.rows.map((l, k) => (
                      <InlineRow key={k} line={l} coloured={coloured} />
                    ))}
                  </Fragment>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
