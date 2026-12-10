import type { Snapshot } from "@rae/schema";
import { create } from "zustand";
import { isComparison } from "./diff.ts";
import { setTabsPersisted, useCodeEditor } from "./codeEditor.ts";
import { cancelScan, isScanning } from "./scanJob.ts";
import { writeSetting } from "./settings.ts";
import { useExplorer } from "../store.ts";

/*
 * Workspaces, so a comparison never moves you: your project (its working tree) is the home
 * workspace. Comparing a branch or pull request, or viewing a branch's newest commit, opens a
 * read-only workspace of its own over it: its own diagram, tabs, selection, history and views. The
 * home one isn't unloaded meanwhile: it's kept here as it was (the snapshot, the canvas, the undo
 * history, the Code view's tabs and unsaved edits), and Exit puts it back exactly, with no reload.
 * Its files stay followed: a change on disk while you were away is read once you're back.
 *
 * Nothing here touches git: what's compared comes from commits exported to a folder of their own
 * (scanner/src/git.ts `exportCommit`), never the checkout.
 */

/** A snapshot shown in a read-only workspace: a comparison, or a branch's newest commit. */
export const isAway = (s: Pick<Snapshot, "diff" | "commit"> | undefined): boolean => !!s && (isComparison(s) || !!s.commit);

/** What of the window belongs to a workspace (everything else, like settings, is the app's). */
const EXPLORER_KEYS = [
  "snapshot",
  "snapshotName",
  "index",
  "visible",
  "selectedId",
  "selection",
  "codeView",
  "inspectedId",
  "treeView",
  "viewMode",
  "beside",
  "stackPlace",
  "stackPast",
  "stackFuture",
  "treeTab",
  "previewRoute",
  "tabStart",
  "graph",
  "placed",
  "past",
  "future",
  "impactOpen",
  "impactFor",
] as const;
const CODE_KEYS = ["tabs", "active", "other", "side", "pinned", "caret", "past", "future", "closed", "diff", "dirty", "problems", "conflict", "closing"] as const;

type ExplorerState = ReturnType<typeof useExplorer.getState>;
type CodeState = ReturnType<typeof useCodeEditor.getState>;
interface Home {
  explorer: Pick<ExplorerState, (typeof EXPLORER_KEYS)[number]>;
  code: Pick<CodeState, (typeof CODE_KEYS)[number]>;
  /** Its files changed on disk while away: read again on the way back. */
  stale: boolean;
}

const pick = <T extends object, K extends keyof T>(o: T, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, o[k]])) as Pick<T, K>;

let home: Home | undefined;

/** The home workspace while away: its project folder and snapshot name (the band says what's kept). */
export const useWorkspace = create<{ home?: { rootDir: string; name?: string; branch?: string } }>(() => ({}));

/** The home workspace's snapshot while away (what the file watcher follows). */
export const homeSnapshot = (): Snapshot | undefined => home?.explorer.snapshot;

/** Marks the home workspace's files as changed on disk (the watcher, while away). */
export const markHomeStale = () => {
  if (home) home.stale = true;
};

/**
 * Before a snapshot goes on screen (App.tsx `load`). Into a read-only workspace from home: home is
 * kept as it is, and the new one starts empty (its own tabs). Back to the same project's working
 * tree while away: home comes back (`true`: handled, don't load it over home). Another project:
 * home is let go.
 */
export function beforeLoad(next: Snapshot, name: string): boolean {
  const st = useExplorer.getState();
  const cur = st.snapshot;
  if (isAway(next)) {
    if (!home && cur && !isAway(cur) && cur.rootDir === next.rootDir) enter();
    else if (home && home.explorer.snapshot?.rootDir !== next.rootDir) drop();
    return false;
  }
  if (!home) return false;
  if (home.explorer.snapshot?.rootDir !== next.rootDir) {
    drop();
    return false;
  }
  exitWorkspace(next, name);
  return true;
}

function enter() {
  const st = useExplorer.getState();
  home = { explorer: pick(st, EXPLORER_KEYS), code: pick(useCodeEditor.getState(), CODE_KEYS), stale: false };
  useWorkspace.setState({ home: { rootDir: st.snapshot!.rootDir, name: st.snapshotName, branch: undefined } });
  // the read-only workspace's Code view starts with no tabs (and doesn't write over home's saved ones)
  setTabsPersisted(false);
  useCodeEditor.setState({ tabs: [], active: undefined, other: undefined, side: "left", pinned: [], caret: {}, past: [], future: [], closed: [], diff: {}, dirty: {}, problems: {}, conflict: undefined, closing: undefined, results: undefined, peek: undefined, palette: undefined, rename: undefined });
}

function drop() {
  home = undefined;
  setTabsPersisted(true);
  useWorkspace.setState({ home: undefined });
}

/**
 * Leaves the read-only workspace: the project comes back exactly as it was left (no reload). A
 * comparison still being read is stopped first. `fresh`: a newer snapshot of the project to swap in
 * (its diagram, selection and history kept).
 */
export function exitWorkspace(fresh?: Snapshot, freshName?: string) {
  const h = home;
  if (!h) return;
  const st = useExplorer.getState();
  if (isScanning(st.scan) && st.scan?.path === h.explorer.snapshot?.rootDir) cancelScan();
  drop();
  useCodeEditor.setState({ ...h.code, results: undefined, peek: undefined, palette: undefined, rename: undefined });
  useExplorer.setState({ ...h.explorer, menu: null, pending: undefined, focusId: undefined, fitIds: undefined, viewFocus: undefined });
  if (h.explorer.snapshotName) writeSetting(LAST_SNAPSHOT_KEY, h.explorer.snapshotName);
  // what changed meanwhile: a newer read swapped in as an edit would be, or the project read again
  if (fresh && freshName && freshName !== h.explorer.snapshotName) {
    useExplorer.setState({ snapshotName: freshName });
    useExplorer.getState().followSnapshot(fresh, freshName, []);
  } else if (h.stale && h.explorer.snapshot) void import("./projects.ts").then(({ read }) => read(h.explorer.snapshot!.rootDir, {}, true));
}

/** Whether a read-only workspace is open over the project (Exit has somewhere to go). */
export const canExit = () => !!home;

/** The snapshot opened last (App.tsx): a read-only workspace never becomes what opens next time. */
export const LAST_SNAPSHOT_KEY = "rae.lastSnapshot";
