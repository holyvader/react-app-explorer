import { ActionIconButton, Spinner } from "@rae/design-system";
import { IconChevronDown, IconChevronRight, IconFile, IconOpen, IconRescan, IconUndo } from "@rae/design-system/icons";
import type { GitStatusFile, GraphNode, Snapshot } from "@rae/schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { fetchSource, revertFile, revertFiles } from "../../lib/api.ts";
import { openCode, setTabDiff, useCodeEditor } from "../../lib/codeEditor.ts";
import { type Against, openDiff, refreshGitStatus, setAgainst, useGitStatus } from "../../lib/gitStatus.ts";
import { diffLines } from "../../lib/lineDiff.ts";
import { useExplorer } from "../../store.ts";
import { ExplorerSection } from "../explorer/ExplorerSection.tsx";
import { NodeIcon } from "../NodeIcon.tsx";
import { CompareSideView } from "./GitControls.tsx";
import "./git.css";

/*
 * The Changes side view (an editor's Source Control) while nothing is compared: the project
 * folder's working tree against HEAD (or the base branch, from the merge-base), grouped as Modified,
 * New, Deleted and Renamed. Under each file, the components, hooks and functions its changes touch.
 * A row opens the file in the Code view as a diff (editable, F7 / ⇧F7 between changes); Revert puts
 * one file back as committed (a backup commit first). Checkboxes pick files for Revert selected;
 * Revert all takes every listed file (one backup commit either way). Below, Compare: a branch or
 * pull request.
 */

type Change = "added" | "changed" | "removed";
const GROUPS: { title: string; of: (f: GitStatusFile) => boolean }[] = [
  { title: "Modified", of: (f) => f.status === "modified" },
  { title: "New", of: (f) => f.status === "added" || f.status === "untracked" },
  { title: "Deleted", of: (f) => f.status === "deleted" },
  { title: "Renamed", of: (f) => f.status === "renamed" },
];
const LETTER: Record<GitStatusFile["status"], string> = { modified: "M", added: "A", untracked: "U", deleted: "D", renamed: "R" };
const WORD: Record<GitStatusFile["status"], string> = { modified: "Modified", added: "Added", untracked: "New, not yet added to git", deleted: "Deleted", renamed: "Renamed" };
const TONE: Record<GitStatusFile["status"], Change> = { modified: "changed", added: "added", untracked: "added", deleted: "removed", renamed: "changed" };
/** Files listed with their elements open at first (more: closed, opened by their chevron). */
const OPEN_UP_TO = 12;

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirName = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

export function ChangesView() {
  const snapshot = useExplorer((s) => s.snapshot);
  const { status, loading, error, against, dir } = useGitStatus();
  const mine = !!snapshot && dir === snapshot.rootDir;
  const files = useMemo(() => (mine ? (status?.files ?? []) : []), [mine, status]);
  useEffect(() => void refreshGitStatus(), []);
  const ref = status?.compared?.ref;
  // the files ticked for Revert selected (only ones still listed count)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const chosen = useMemo(() => files.filter((f) => picked.has(f.path)), [files, picked]);
  const toggle = (path: string) => setPicked((p) => (p.has(path) ? new Set([...p].filter((x) => x !== path)) : new Set([...p, path])));
  return (
    <div className="rae-xsections">
      <ExplorerSection
        id="changes"
        title={files.length ? `Changes · ${files.length}` : "Changes"}
        grow={3}
        actions={<ActionIconButton label="Refresh" icon={<IconRescan />} size="2xs" onClick={() => void refreshGitStatus()} />}
      >
        <div className="rae-scm">
          <div className="rae-scm__against" role="radiogroup" aria-label="Compare the files with">
            <span className="rae-scm__against-label">Against</span>
            <AgainstButton value="head" current={against} label="HEAD" hint="The last commit: your uncommitted changes" />
            <AgainstButton value="base" current={against} label={status?.repo?.defaultBranch ?? "base branch"} hint="The base branch from where yours started (as a pull request shows it): your branch's commits and uncommitted changes" />
            {loading && !status && <Spinner size="xs" />}
          </div>
          {!mine || (!status && !error) ? (
            <div className="rae-scm__note">{loading ? "Reading git…" : ""}</div>
          ) : !status?.repo && !error ? (
            <div className="rae-scm__note">Not a git repository: there's nothing to compare the files with.</div>
          ) : error ? (
            <div className="rae-scm__note">{error}</div>
          ) : !files.length ? (
            <div className="rae-scm__note">No changes against {ref === "HEAD" ? "the last commit" : ref}.</div>
          ) : (
            <>
            <RevertBar
              files={files}
              chosen={chosen}
              onAll={(all) => setPicked(all ? new Set(files.map((f) => f.path)) : new Set())}
              onDone={() => setPicked(new Set())}
            />
            <div className="rae-tree" role="tree" aria-label="Changed files">
              {GROUPS.map((g) => {
                const of = files.filter(g.of);
                if (!of.length) return null;
                return (
                  <div key={g.title} role="group" aria-label={g.title}>
                    <div className="rae-scm__group">
                      {g.title} <span className="rae-scm__group-n">{of.length}</span>
                    </div>
                    {of.map((f) => (
                      <FileRow key={f.path} snapshot={snapshot!} file={f} sha={status!.compared!.sha} initiallyOpen={files.length <= OPEN_UP_TO} picked={picked.has(f.path)} onPick={() => toggle(f.path)} />
                    ))}
                  </div>
                );
              })}
            </div>
            </>
          )}
        </div>
      </ExplorerSection>
      <ExplorerSection id="compare" title="Compare a branch or pull request" grow={2} defaultOpen={false}>
        <CompareSideView />
      </ExplorerSection>
    </div>
  );
}

function AgainstButton({ value, current, label, hint }: { value: Against; current: Against; label: string; hint: string }) {
  return (
    <button type="button" role="radio" aria-checked={current === value} className="rae-scm__seg" data-on={current === value || undefined} title={hint} onClick={() => current !== value && setAgainst(value)}>
      {label}
    </button>
  );
}

/** Reverts files, each back as committed, with one backup commit; unsaved editor buffers hold it back. */
async function revertSome(rootDir: string, files: GitStatusFile[]): Promise<boolean> {
  const dirty = files.filter((f) => useCodeEditor.getState().dirty[f.path]);
  if (dirty.length) {
    useExplorer.getState().notify(`${dirty.length === 1 ? baseName(dirty[0]!.path) : `${dirty.length} files`} ${dirty.length === 1 ? "has" : "have"} unsaved changes in the editor: save or close ${dirty.length === 1 ? "it" : "them"} first`);
    return false;
  }
  try {
    const r = files.length === 1 ? await revertFile(rootDir, files[0]!.path, files[0]!.status === "renamed" ? files[0]!.from : undefined) : await revertFiles(rootDir, files.map((f) => ({ file: f.path, ...(f.status === "renamed" && f.from ? { from: f.from } : {}) })));
    const what = files.length === 1 ? baseName(files[0]!.path) : `${files.length} files`;
    useExplorer.getState().notify(`${what} reverted${r.backup ? ` (backup commit ${r.backup.slice(0, 7)})` : ""}`);
    useCodeEditor.setState((s) => ({ written: s.written + 1 }));
    return true;
  } catch (e) {
    useExplorer.getState().notify((e as Error).message);
    return false;
  } finally {
    void refreshGitStatus();
  }
}

/** A click that asks to be clicked again within 3 s (Revert's confirm), and is busy while it runs. */
function useConfirm(run: () => Promise<unknown>) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const click = async () => {
    clearTimeout(timer.current);
    if (!confirm) {
      setConfirm(true);
      timer.current = setTimeout(() => setConfirm(false), 3000);
      return;
    }
    setConfirm(false);
    setBusy(true);
    try {
      await run();
    } finally {
      setBusy(false);
    }
  };
  return { confirm, busy, click };
}

/**
 * Above the list: tick all (or none), Revert selected (off until something is ticked) and Revert
 * all. Each asks once more before it runs; one backup commit keeps what they undo.
 */
function RevertBar({ files, chosen, onAll, onDone }: { files: GitStatusFile[]; chosen: GitStatusFile[]; onAll: (all: boolean) => void; onDone: () => void }) {
  const rootDir = useExplorer((s) => s.snapshot?.rootDir);
  const some = useConfirm(async () => rootDir && (await revertSome(rootDir, chosen)) && onDone());
  const all = useConfirm(async () => rootDir && (await revertSome(rootDir, files)) && onDone());
  const box = useRef<HTMLInputElement>(null);
  const state = chosen.length === 0 ? "none" : chosen.length === files.length ? "all" : "some";
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === "some";
  }, [state]);
  const busy = some.busy || all.busy;
  return (
    <div className="rae-scm__bar">
      <label className="rae-scm__pick-all" title={state === "all" ? "Untick all" : "Tick every file"}>
        <input ref={box} type="checkbox" className="rae-scm__check" checked={state === "all"} onChange={() => onAll(state !== "all")} aria-label="Select all changed files" />
        {chosen.length > 0 && <span title={`${chosen.length} of ${files.length} files selected`}>{chosen.length}</span>}
      </label>
      {busy && <Spinner size="xs" />}
      <button
        type="button"
        className="rae-scm__bar-btn"
        data-confirm={some.confirm || undefined}
        disabled={!chosen.length || busy}
        title={chosen.length ? "Put the ticked files back as committed (new ones deleted; one backup commit is kept)" : "Tick files to revert them"}
        onClick={() => void some.click()}
      >
        <IconUndo size={12} /> {some.confirm ? `Revert ${chosen.length === 1 ? "1 file" : `${chosen.length} files`}?` : "Revert selected"}
      </button>
      <button
        type="button"
        className="rae-scm__bar-btn"
        data-confirm={all.confirm || undefined}
        disabled={busy}
        title="Put every listed file back as committed (new ones deleted; one backup commit is kept)"
        onClick={() => void all.click()}
      >
        {all.confirm ? `Revert all ${files.length}?` : "Revert all"}
      </button>
    </div>
  );
}

/** One changed file: its tick box and row (open as a diff, open the file, revert), then the elements its changes touch. */
function FileRow({ snapshot, file: f, sha, initiallyOpen, picked, onPick }: { snapshot: Snapshot; file: GitStatusFile; sha: string; initiallyOpen: boolean; picked: boolean; onPick: () => void }) {
  const [open, setOpen] = useState(initiallyOpen && f.status !== "deleted");
  const elements = useChangedElements(snapshot, f, sha, open);
  const gone = f.status === "deleted";
  const first = elements?.[0]?.line;
  const { confirm, busy, click: revert } = useConfirm(() => revertSome(snapshot.rootDir, [f]));
  return (
    <>
      <div className="rae-scm__row-wrap" data-picked={picked || undefined}>
        <input type="checkbox" className="rae-scm__check rae-scm__row-check" checked={picked} onChange={onPick} aria-label={`Select ${baseName(f.path)}`} />
        <button
          type="button"
          role="treeitem"
          aria-expanded={gone ? undefined : open}
          className="rae-tree__row rae-scm__row"
          data-gone={gone || undefined}
          title={`${f.path} · ${WORD[f.status]}${f.from ? ` from ${f.from}` : ""}${gone ? " · Revert brings it back" : " · open the diff"}`}
          onClick={() => !gone && openDiff(f.path, first ?? 1)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" && !open && !gone) setOpen(true);
            else if (e.key === "ArrowLeft" && open) setOpen(false);
          }}
        >
          <span
            aria-hidden
            className="rae-tree__chev"
            onClick={(e) => {
              if (gone) return;
              e.stopPropagation();
              setOpen(!open);
            }}
          >
            {gone ? null : open ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
          </span>
          <span className="rae-tree__icon">
            <IconFile size={14} />
          </span>
          <span className="rae-tree__name" data-change={TONE[f.status]}>
            {baseName(f.path)}
          </span>
          <span className="rae-scm__dir">{f.from && f.status === "renamed" ? `← ${f.from}` : dirName(f.path)}</span>
          <span className="rae-scm__counts">
            {f.additions > 0 && <span className="rae-scm__add">+{f.additions}</span>}
            {f.deletions > 0 && <span className="rae-scm__del">−{f.deletions}</span>}
          </span>
          <span className="rae-tree__change rae-scm__letter" data-change={TONE[f.status]} title={WORD[f.status]}>
            {LETTER[f.status]}
          </span>
        </button>
        <span className="rae-scm__acts">
          {busy ? (
            <Spinner size="xs" />
          ) : (
            <>
              {!gone && (
                <ActionIconButton
                  label="Open the file (no diff)"
                  icon={<IconOpen />}
                  size="2xs"
                  onClick={() => {
                    const st = useExplorer.getState();
                    if (st.viewMode !== "code" && st.beside !== "code") st.setViewMode("code");
                    setTabDiff(f.path, false);
                    openCode({ file: f.path, line: first ?? 1 });
                  }}
                />
              )}
              <button type="button" className="rae-scm__revert" data-confirm={confirm || undefined} title={confirm ? "Click again to revert (a backup commit is kept)" : f.status === "untracked" || f.status === "added" ? "Revert: delete this new file (a backup commit is kept)" : "Revert: back as committed (a backup commit is kept)"} aria-label={confirm ? `Confirm revert ${baseName(f.path)}` : `Revert ${baseName(f.path)}`} onClick={() => void revert()}>
                {confirm ? "Revert?" : <IconUndo size={13} />}
              </button>
            </>
          )}
        </span>
      </div>
      {open &&
        !gone &&
        (elements === undefined ? (
          <div className="rae-scm__el-note">…</div>
        ) : (
          elements.map((e) => (
            <button key={e.node.id} type="button" role="treeitem" className="rae-tree__row rae-scm__el" title={`${e.node.name} · ${e.change === "added" ? "added" : "changed"} · line ${e.line}`} onClick={() => openDiff(f.path, e.line)}>
              <span className="rae-tree__icon" data-kind={e.node.kind}>
                <NodeIcon node={e.node} size={13} />
              </span>
              <span className="rae-tree__name">{e.node.name}</span>
              <span className="rae-tree__change" data-change={e.change}>
                {e.change === "added" ? "+" : "~"}
              </span>
            </button>
          ))
        ))}
    </>
  );
}

/**
 * The declarations a file's changes touch, from its text then (HEAD or the merge-base) and now:
 * `added` when all of it is new, else `changed`. Read only while the row is open. Declarations come
 * from the project as last read (it follows saved files), so lines match the file on disk.
 */
function useChangedElements(snapshot: Snapshot, f: GitStatusFile, sha: string, open: boolean): { node: GraphNode; change: Change; line: number }[] | undefined {
  const key = `${snapshot.rootDir}|${sha}|${f.path}|${f.status}|${f.additions}/${f.deletions}`;
  const [lines, setLines] = useState<{ key: string; added: Set<number>; touched: Set<number>; all?: boolean }>();
  useEffect(() => {
    if (!open || f.status === "deleted") return;
    let live = true;
    const isNew = f.status === "added" || f.status === "untracked";
    Promise.all([isNew ? Promise.resolve({ text: "", missing: true }) : fetchSource(snapshot.rootDir, sha, f.from ?? f.path), fetchSource(snapshot.rootDir, "worktree", f.path)])
      .then(([before, now]) => {
        if (!live) return;
        if (before.missing) return setLines({ key, added: new Set(), touched: new Set(), all: true });
        const added = new Set<number>();
        // a deletion touches the new-side lines around it (the end of a declaration, or the next one)
        const touchedNew = new Set<number>();
        let lastB = 0;
        let pending = false;
        for (const r of diffLines(before.text.replace(/\r/g, "").split("\n"), now.text.replace(/\r/g, "").split("\n"))) {
          if (r.type === "del") pending = true;
          else {
            if (r.type === "add") added.add(r.b);
            if (pending) {
              touchedNew.add(r.b);
              if (lastB) touchedNew.add(lastB);
              pending = false;
            }
            lastB = r.b;
          }
        }
        if (pending && lastB) touchedNew.add(lastB);
        setLines({ key, added, touched: touchedNew });
      })
      .catch(() => live && setLines({ key, added: new Set(), touched: new Set() }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names everything read
  }, [open, key]);
  return useMemo(() => {
    if (!lines || lines.key !== key) return undefined;
    const decls = Object.values(snapshot.nodes).filter((n) => n.filePath === f.path && n.kind !== "module" && n.loc && n.endLine);
    const out: { node: GraphNode; change: Change; line: number }[] = [];
    for (const n of decls) {
      const from = n.loc!.line;
      const to = n.endLine!;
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
    // in file order: a component before the functions inside it
    return out.sort((a, b) => a.node.loc!.line - b.node.loc!.line);
  }, [lines, key, snapshot, f.path]);
}
