import type { GraphNode, NodeId, Snapshot } from "@rae/schema";
import { create } from "zustand";
import type { GraphIndex } from "../graph/relations.ts";
import { useExplorer } from "../store.ts";
import { type CodeLocation, fetchCodeNav } from "./api.ts";
import { codeLinks } from "./codeLinks.ts";
import { sourceOf } from "./diff.ts";
import { hasCode } from "./nodeDiff.ts";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * The Code view (View menu → Code): the project's files in editor tabs, with an IDE's moves —
 * go to declaration and find usages. TypeScript's checker answers them on the working tree
 * (`/api/code/*`, scanner/src/codeNav.ts); a commit or a comparison's older side falls back to the
 * snapshot's relations (names the scanner resolved, "Used by"), marked as approximate.
 * Tabs (and the one shown) are kept per project (`rae.codeTabs:<rootDir>`); Back / Forward walk the
 * places jumped from and to (⌘[ / ⌘], the bar's arrows).
 */

/** A place in a file: 1-based line, 0-based columns (a name's span when known). */
export interface CodePos {
  file: string;
  line: number;
  col?: number;
  endCol?: number;
  /** The name there, when the caret is on one. */
  name?: string;
}

export interface CodeResults {
  kind: "usages" | "declarations";
  name: string;
  /** Where it was asked from (not listed as a usage target to jump to first). */
  from: CodePos;
  locations?: CodeLocation[];
  error?: string;
  /** From the snapshot's relations, not the checker: lines may be the element's, not the name's. */
  approximate?: boolean;
}

interface CodeEditorState {
  root?: string;
  tabs: string[];
  active?: string;
  /** The caret (the name clicked) in each open file. */
  caret: Record<string, CodePos>;
  /** Bumped on each jump: the editor scrolls the caret's line into view. */
  reveal: number;
  past: CodePos[];
  future: CodePos[];
  results?: CodeResults;
  /** A request running (go to declaration / usages). */
  busy?: string;
}

const tabsKey = (root: string) => `rae.codeTabs:${root}`;
const HISTORY_MAX = 100;

export const useCodeEditor = create<CodeEditorState>(() => ({ tabs: [], caret: {}, reveal: 0, past: [], future: [] }));

function persist() {
  const { root, tabs, active } = useCodeEditor.getState();
  if (root) writeSetting(tabsKey(root), { tabs, active });
}

/** The project's tabs, read when another project is open. */
function loadProject(root: string | undefined) {
  if (useCodeEditor.getState().root === root) return;
  const saved = root ? readSetting<{ tabs?: string[]; active?: string }>(tabsKey(root), {}) : {};
  const tabs = Array.isArray(saved.tabs) ? saved.tabs.filter((t) => typeof t === "string") : [];
  useCodeEditor.setState({ root, tabs, active: tabs.includes(saved.active ?? "") ? saved.active : tabs[0], caret: {}, past: [], future: [], results: undefined, busy: undefined });
}

const here = (): CodePos | undefined => {
  const { active, caret } = useCodeEditor.getState();
  return active ? (caret[active] ?? { file: active, line: 1 }) : undefined;
};

/** Opens a file in a tab (a new one after the one shown) and puts the caret there; a step Back returns from. */
export function openCode(pos: CodePos, record = true) {
  const s = useCodeEditor.getState();
  const from = here();
  const tabs = s.tabs.includes(pos.file) ? s.tabs : [...s.tabs.slice(0, s.active ? s.tabs.indexOf(s.active) + 1 : s.tabs.length), pos.file, ...s.tabs.slice(s.active ? s.tabs.indexOf(s.active) + 1 : s.tabs.length)];
  const same = from && from.file === pos.file && from.line === pos.line && from.col === pos.col;
  useCodeEditor.setState({
    tabs,
    active: pos.file,
    caret: { ...s.caret, [pos.file]: pos },
    reveal: s.reveal + 1,
    ...(record && from && !same ? { past: [...s.past, from].slice(-HISTORY_MAX), future: [] } : {}),
  });
  persist();
}

/** Shows a tab already open, where its caret was (not a history step). */
export function showTab(file: string) {
  const s = useCodeEditor.getState();
  if (s.active === file) return;
  const from = here();
  useCodeEditor.setState({ active: file, reveal: s.reveal + 1, ...(from ? { past: [...s.past, from].slice(-HISTORY_MAX), future: [] } : {}) });
  persist();
}

export function closeTab(file: string) {
  const s = useCodeEditor.getState();
  const at = s.tabs.indexOf(file);
  if (at < 0) return;
  const tabs = s.tabs.filter((t) => t !== file);
  const active = s.active === file ? (tabs[at] ?? tabs[at - 1]) : s.active;
  const { [file]: _, ...caret } = s.caret;
  useCodeEditor.setState({ tabs, active, caret, reveal: s.reveal + 1 });
  persist();
}

export function closeOtherTabs(file: string) {
  const s = useCodeEditor.getState();
  useCodeEditor.setState({ tabs: s.tabs.filter((t) => t === file), active: file, caret: s.caret[file] ? { [file]: s.caret[file]! } : {} });
  persist();
}

/** The caret moved inside the file shown (a click): no history step. */
export function setCaret(pos: CodePos) {
  const s = useCodeEditor.getState();
  useCodeEditor.setState({ caret: { ...s.caret, [pos.file]: pos } });
}

export const canCodeBack = () => useCodeEditor.getState().past.length > 0;
export const canCodeForward = () => useCodeEditor.getState().future.length > 0;

export function codeBack() {
  const s = useCodeEditor.getState();
  const to = s.past.at(-1);
  if (!to) return;
  const from = here();
  useCodeEditor.setState({ past: s.past.slice(0, -1), future: from ? [from, ...s.future] : s.future });
  openCode(to, false);
}

export function codeForward() {
  const s = useCodeEditor.getState();
  const to = s.future[0];
  if (!to) return;
  const from = here();
  useCodeEditor.setState({ future: s.future.slice(1), past: from ? [...s.past, from] : s.past });
  openCode(to, false);
}

export const closeResults = () => useCodeEditor.setState({ results: undefined });

/** A graph node's place: its file, at its declaration's line (a file from the top). */
export function nodePos(n: GraphNode): CodePos | undefined {
  if (!hasCode(n) || !n.filePath) return undefined;
  return { file: n.filePath, line: n.kind === "module" ? 1 : (n.loc?.line ?? 1), col: n.kind === "module" || !n.loc ? undefined : n.loc.col - 1 };
}

/** Opens an element (a tree row, a link in the details) in the Code view. */
export function openNodeInCode(id: NodeId) {
  const n = useExplorer.getState().snapshot?.nodes[id];
  const pos = n && nodePos(n);
  if (pos) openCode(pos);
}

const fileNodeOf = (s: Snapshot, file: string) => Object.values(s.nodes).find((n) => n.kind === "module" && n.filePath === file);

/** Whether the checker can answer for this snapshot: it reads the working tree. */
export const checkerAnswers = (s: Snapshot) => sourceOf(s).sha === "worktree";

/** Without the checker: the name as the snapshot resolved it in that file (imports, what it uses, its own declarations). */
function linkedNode(s: Snapshot, index: GraphIndex, file: string, name: string): GraphNode | undefined {
  const fileNode = fileNodeOf(s, file);
  if (!fileNode) return undefined;
  const id = codeLinks(s, index, fileNode).get(name);
  if (id) return s.nodes[id];
  return Object.values(s.nodes).find((n) => n.moduleId === fileNode.id && n.name === name);
}

/** Go to declaration of the name at `pos` (`name`: its text): one place → there; several → listed. */
export async function goToDeclaration(pos: CodePos, name: string) {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s || !st.index) return;
  if (!checkerAnswers(s)) {
    const n = linkedNode(s, st.index, pos.file, name);
    const to = n && nodePos(n);
    if (to) openCode(to);
    else useCodeEditor.setState({ results: { kind: "declarations", name, from: pos, locations: [], approximate: true } });
    return;
  }
  useCodeEditor.setState({ busy: "declaration" });
  try {
    const r = await fetchCodeNav("definition", s.rootDir, pos.file, pos.line, pos.col ?? 0, st.snapshotName);
    if (useExplorer.getState().snapshot?.rootDir !== s.rootDir) return;
    const inside = r.locations.filter((l) => !l.outside);
    // at its own declaration already: usages, as IDEs do
    const self = r.locations.length === 1 && r.locations[0]!.file === pos.file && r.locations[0]!.line === pos.line && r.locations[0]!.col <= (pos.col ?? 0) && (pos.col ?? 0) <= r.locations[0]!.endCol;
    if (self) return void (await findUsages(pos, name));
    if (r.error || inside.length !== 1 || r.locations.length !== 1) {
      useCodeEditor.setState({ results: { kind: "declarations", name: r.name ?? name, from: pos, locations: r.locations, error: r.error } });
      return;
    }
    const l = inside[0]!;
    openCode({ file: l.file, line: l.line, col: l.col, endCol: l.endCol });
  } catch (e) {
    useCodeEditor.setState({ results: { kind: "declarations", name, from: pos, error: (e as Error).message } });
  } finally {
    useCodeEditor.setState({ busy: undefined });
  }
}

/** Every usage of the name at `pos`, listed under the code. */
export async function findUsages(pos: CodePos, name: string) {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s || !st.index) return;
  if (!checkerAnswers(s)) {
    const n = linkedNode(s, st.index, pos.file, name);
    const locations: CodeLocation[] = [];
    for (const e of n ? (st.index.in.get(n.id) ?? []) : []) {
      if (e.kind === "declares") continue;
      const from = s.nodes[e.from];
      const at = from && nodePos(from);
      if (!from || !at) continue;
      const line = e.line ?? at.line;
      if (!locations.some((l) => l.file === at.file && l.line === line)) locations.push({ file: at.file, line, col: 0, endCol: 0, text: `in ${from.name}`, role: e.kind === "imports" ? "import" : "usage" });
    }
    locations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    useCodeEditor.setState({ results: { kind: "usages", name, from: pos, locations, approximate: true } });
    return;
  }
  useCodeEditor.setState({ busy: "usages", results: { kind: "usages", name, from: pos } });
  try {
    const r = await fetchCodeNav("usages", s.rootDir, pos.file, pos.line, pos.col ?? 0, st.snapshotName);
    if (useExplorer.getState().snapshot?.rootDir !== s.rootDir) return;
    useCodeEditor.setState({ results: { kind: "usages", name: r.name ?? name, from: pos, locations: r.locations, error: r.error } });
  } catch (e) {
    useCodeEditor.setState({ results: { kind: "usages", name, from: pos, error: (e as Error).message } });
  } finally {
    useCodeEditor.setState({ busy: undefined });
  }
}

// another project: its own tabs; the Code view entered with nothing open: the element shown, if any
useExplorer.subscribe((s, prev) => {
  if (s.snapshot?.rootDir !== prev.snapshot?.rootDir) loadProject(s.snapshot?.rootDir);
  if (s.viewMode === "code" && prev.viewMode !== "code" && !useCodeEditor.getState().tabs.length) {
    const id = s.inspectedId ?? s.selectedId;
    if (id) openNodeInCode(id);
  }
});
loadProject(useExplorer.getState().snapshot?.rootDir);
