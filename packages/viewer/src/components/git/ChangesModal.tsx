import { Modal, Spinner, useColorMode } from "@rae/design-system";
import { IconChevronDown, IconChevronRight, IconFile, IconFiles } from "@rae/design-system/icons";
import type { GitStatus, GitStatusFile, GraphNode, Snapshot } from "@rae/schema";
import { applyNodeChanges, Background, BackgroundVariant, type Edge, type NodeChange, ReactFlow, ReactFlowProvider, useStore } from "@xyflow/react";
import { type CSSProperties, Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type CallRow, CALLERS, callersOf, callTree } from "../../graph/callTree.ts";
import { collapseFrames } from "../../graph/collapse.ts";
import { type DrawnGraph, drawnGraph } from "../../graph/drawn.ts";
import type { GraphIndex } from "../../graph/relations.ts";
import { renderForest, type StackNode } from "../../graph/renderStack.ts";
import type { PlacedElement } from "../../graph/layout.ts";
import { layoutOffThread } from "../../graph/layoutOffThread.ts";
import { withFiles } from "../../lib/diff.ts";
import { type ChangedElement, changedDeclarations, type ElementChange, fileNodeOf, loadFileLines } from "../../lib/changedElements.ts";
import { formatCondition } from "../../lib/conditions.ts";
import { displayName } from "../../lib/displayName.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { useExplorer, useRelationFilter, type ViewMode } from "../../store.ts";
import { VIEWS } from "../../lib/views.tsx";
import { RelationFilters } from "../canvas/CanvasChrome.tsx";
import { useCanvasEdges } from "../canvas/edges.ts";
import { EdgeLabelLayer } from "../canvas/edgeLabelLayer.ts";
import { useCanvasNodes, useRelated } from "../canvas/nodes.ts";
import { ConditionEdge } from "../ConditionEdge.tsx";
import { LabelsContext, LodContext, lodOf } from "../lod.ts";
import { NodeIcon } from "../NodeIcon.tsx";
import { CardNode } from "../nodes/CardNode.tsx";
import { FrameNode } from "../nodes/FrameNode.tsx";
import type { ElementFlowNode } from "../nodes/types.ts";
import { ChangesCode } from "./ChangesCode.tsx";
import "../canvas.css";
import "../picker/picker.css";
import "../views/views.css";
import "../viewTabs.css";
import "./git.css";

/*
 * Show all changes: every working-tree change (the Changes view's list) in one read-only window.
 * Left, the changed files and the declarations their changes touch; picking one narrows the views
 * to it ("All changes" widens them again). Right, three views of the same changes, drawn from the
 * project as last read and marked A / M like a comparison:
 *   Diagram     the changed declarations in their files, drawn and laid out as the diagram draws
 *               a comparison (its cards, its layout in its mode; cards can be dragged here),
 *               optionally with what they use and what uses them, unchanged ones dimmed; the
 *               relations it draws follow the diagram's own filter (the same RelationFilters button);
 *   Render tree every entry point's render tree cut down to the branches that reach a change;
 *   Call tree   what each changed component, hook or function calls, and who calls it;
 *   Code        the files' diffs, each in its own box (ChangesCode.tsx).
 * Nothing here edits, selects on the main diagram or moves the main view.
 */

type ViewKind = "diagram" | "render" | "calls" | "code";
/** The dialog's views, each as the app's own view of the same kind (its name and icon). */
const CHANGE_VIEWS: [ViewKind, ViewMode][] = [["diagram", "diagram"], ["render", "tree"], ["calls", "calls"], ["code", "code"]];
type Scope = { kind: "all" } | { kind: "file"; path: string } | { kind: "el"; id: string; path: string };

const LETTER: Record<GitStatusFile["status"], string> = { modified: "M", added: "A", untracked: "U", deleted: "D", renamed: "R" };
const TONE: Record<GitStatusFile["status"], "added" | "changed" | "removed"> = { modified: "changed", added: "added", untracked: "added", deleted: "removed", renamed: "changed" };
const MARK: Record<ElementChange, string> = { added: "A", changed: "M" };
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirName = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
/** Most changed declarations drawn at once (the rest: pick a file). */
const DIAGRAM_MAX = 160;

/** What every changed file's changes touch, read once the window opens (and again when the list changes). */
function useAllChanges(snapshot: Snapshot, status: GitStatus | undefined, open: boolean) {
  const sha = status?.compared?.sha;
  // git status is asked again every few seconds and comes back as a new object each time: everything
  // below follows what it says (the key), not the object, or the views would be redrawn on every poll
  const key = `${snapshot.rootDir}|${sha}|${(status?.files ?? []).map((f) => `${f.path}:${f.from ?? ""}:${f.status}:${f.additions}/${f.deletions}`).join(",")}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names what's read
  const files = useMemo(() => status?.files ?? [], [key]);
  const [loaded, setLoaded] = useState<{ key: string; byFile: Map<string, ChangedElement[]> }>();
  useEffect(() => {
    if (!open || !sha) return;
    let live = true;
    void Promise.all(
      files.map(async (f) => {
        try {
          const lines = await loadFileLines(snapshot.rootDir, sha, f);
          return [f.path, changedDeclarations(snapshot, f.path, lines)] as const;
        } catch {
          return [f.path, [] as ChangedElement[]] as const;
        }
      }),
    ).then((entries) => live && setLoaded({ key, byFile: new Map(entries) }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names everything read
  }, [open, key, snapshot]);
  const byFile = loaded?.key === key ? loaded.byFile : undefined;
  /** Every changed element (and changed file's node) → added / changed. */
  const changes = useMemo(() => {
    const m = new Map<string, ElementChange>();
    if (!byFile) return m;
    for (const f of files) {
      const fileNode = fileNodeOf(snapshot, f.path);
      if (fileNode && f.status !== "deleted") m.set(fileNode.id, TONE[f.status] === "added" ? "added" : "changed");
      for (const e of byFile.get(f.path) ?? []) m.set(e.node.id, e.change);
    }
    return m;
  }, [byFile, files, snapshot]);
  return { files, byFile, changes };
}

export function ChangesModal({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const status = useGitStatusSnapshot();
  if (!snapshot || !index) return null;
  return (
    // the whole window but for the dialog layer's 40px margin on each side (top and bottom alike)
    <Modal open={open} onOpenChange={onOpenChange} title="All changes" description={status?.compared ? `Working tree against ${status.compared.ref === "HEAD" ? "the last commit (HEAD)" : status.compared.ref} · read only` : "Read only"} size="cover" height="calc(100dvh - 80px)" flush>
      <AllChanges snapshot={snapshot} index={index} status={status} />
    </Modal>
  );
}

/** The Changes view's status while it is of the open project. */
function useGitStatusSnapshot(): GitStatus | undefined {
  const rootDir = useExplorer((s) => s.snapshot?.rootDir);
  const dir = useGitStatus((s) => s.dir);
  const status = useGitStatus((s) => s.status);
  return dir === rootDir ? status : undefined;
}

function AllChanges({ snapshot, index, status }: { snapshot: Snapshot; index: GraphIndex; status: GitStatus | undefined }) {
  const { files, byFile, changes } = useAllChanges(snapshot, status, true);
  const [scope, setScope] = useState<Scope>({ kind: "all" });
  // the file of each change: a click on an added or changed element in a view goes to it here
  // (picked in the left tree, the views narrowed to it), staying in the window
  const fileOfChange = useMemo(() => {
    const m = new Map<string, { path: string; isFile: boolean }>();
    for (const f of files) {
      const fileNode = fileNodeOf(snapshot, f.path);
      if (fileNode) m.set(fileNode.id, { path: f.path, isFile: true });
      for (const e of byFile?.get(f.path) ?? []) m.set(e.node.id, { path: f.path, isFile: false });
    }
    return m;
  }, [files, byFile, snapshot]);
  const openChange = (id: string) => {
    const at = fileOfChange.get(id);
    if (!at) return;
    setScope(at.isFile ? { kind: "file", path: at.path } : { kind: "el", id, path: at.path });
  };
  const [view, setView] = usePersistentState<ViewKind>("rae.allChangesView", "diagram");
  // the ids the views are about: every change, a file's, or one element
  const scoped = useMemo(() => {
    if (scope.kind === "el") return new Set([scope.id]);
    if (scope.kind === "file") {
      const s = new Set((byFile?.get(scope.path) ?? []).map((e) => e.node.id));
      const fileNode = fileNodeOf(snapshot, scope.path);
      if (fileNode && changes.has(fileNode.id)) s.add(fileNode.id);
      return s;
    }
    return new Set(changes.keys());
  }, [scope, byFile, changes, snapshot]);
  // declarations, not the files they're in
  const changedCount = [...scoped].filter((id) => snapshot.nodes[id]?.kind !== "module").length;
  const scopeLabel = scope.kind === "all" ? "All changes" : scope.kind === "file" ? baseName(scope.path) : displayName(snapshot.nodes[scope.id]!);
  return (
    <div className="rae-allch">
      <aside className="rae-allch__side" aria-label="Changed files">
        <ChangedFilesTree snapshot={snapshot} files={files} byFile={byFile} scope={scope} onScope={setScope} />
      </aside>
      <section className="rae-allch__main">
        <div className="rae-allch__bar">
          {/* the same switch as the views' in every editor strip (viewTabs.css), with their icons */}
          <div className="rae-viewtabs rae-viewtabs--seg" role="radiogroup" aria-label="View">
            {CHANGE_VIEWS.map(([value, of]) => {
              const v = VIEWS.find((x) => x.value === of)!;
              const on = value === view;
              return (
                <button key={value} type="button" role="radio" aria-checked={on} className="rae-viewtabs__tab" data-on={on || undefined} onClick={() => setView(value)}>
                  {v.icon}
                  <span className="rae-viewtabs__label">{v.label}</span>
                </button>
              );
            })}
          </div>
          <span className="rae-allch__scope" title="What the view shows: pick a file or an element on the left">
            {scopeLabel}
            <span className="rae-allch__n">{changedCount === 1 ? "1 element changed" : `${changedCount} elements changed`}</span>
          </span>
          <span className="rae-allch__legend" aria-hidden>
            <span className="rae-stack__change" data-change="added">A</span> added
            <span className="rae-stack__change" data-change="changed">M</span> changed
          </span>
        </div>
        <div className="rae-allch__view">
          {!byFile ? (
            <div className="rae-allch__note">
              <Spinner size="sm" /> Reading the changes…
            </div>
          ) : !files.length ? (
            <div className="rae-allch__note">No changes.</div>
          ) : view === "code" ? (
            <ChangesCode
              rootDir={snapshot.rootDir}
              sha={status!.compared!.sha}
              files={scope.kind === "all" ? files : files.filter((f) => f.path === scope.path)}
              element={scope.kind === "el" ? snapshot.nodes[scope.id] : undefined}
              onPickFile={(path) => setScope({ kind: "file", path })}
            />
          ) : !scoped.size ? (
            <div className="rae-allch__note">No scanned element changed here (a deleted file, styles, or a file the scan doesn't read).</div>
          ) : view === "diagram" ? (
            <ReactFlowProvider>
              <ChangesDiagram snapshot={snapshot} index={index} ids={scoped} changes={changes} onOpen={openChange} />
            </ReactFlowProvider>
          ) : view === "render" ? (
            <ChangesRenderTree snapshot={snapshot} index={index} ids={scoped} changes={changes} onOpen={openChange} />
          ) : (
            <ChangesCallTree snapshot={snapshot} index={index} ids={scoped} changes={changes} onOpen={openChange} />
          )}
        </div>
      </section>
    </div>
  );
}

/* ---------------------------------------------------------------- the left tree */

function ChangedFilesTree({ snapshot, files, byFile, scope, onScope }: { snapshot: Snapshot; files: GitStatusFile[]; byFile?: Map<string, ChangedElement[]>; scope: Scope; onScope: (s: Scope) => void }) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  // folders, then the files in each (sorted by path)
  const folders = useMemo(() => {
    const m = new Map<string, GitStatusFile[]>();
    for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) m.set(dirName(f.path), [...(m.get(dirName(f.path)) ?? []), f]);
    return [...m];
  }, [files]);
  const flip = (k: string) => setClosed((c) => (c.has(k) ? new Set([...c].filter((x) => x !== k)) : new Set([...c, k])));
  // a change picked from a view: its row brought into sight
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector("[data-on]")?.scrollIntoView({ block: "nearest" });
  }, [scope]);
  const totals = files.reduce((t, f) => ({ add: t.add + f.additions, del: t.del + f.deletions }), { add: 0, del: 0 });
  return (
    <div className="rae-tree rae-allch__tree" role="tree" aria-label="Changed files" ref={list}>
      <button type="button" role="treeitem" className="rae-tree__row rae-allch__row" aria-selected={scope.kind === "all"} data-on={scope.kind === "all" || undefined} onClick={() => onScope({ kind: "all" })}>
        <span className="rae-tree__icon">
          <IconFiles size={14} />
        </span>
        <span className="rae-tree__name">All changes</span>
        <span className="rae-scm__counts">
          <span className="rae-allch__dim">{files.length} files</span>
          {totals.add > 0 && <span className="rae-scm__add">+{totals.add}</span>}
          {totals.del > 0 && <span className="rae-scm__del">−{totals.del}</span>}
        </span>
      </button>
      {folders.map(([dir, of]) => (
        <div key={dir} role="group" aria-label={dir || "project root"}>
          <div className="rae-scm__group rae-allch__folder" title={dir || "The project's root folder"}>
            {dir || "/"}
          </div>
          {of.map((f) => {
            const els = byFile?.get(f.path) ?? [];
            const isOpen = !closed.has(f.path) || (scope.kind === "el" && scope.path === f.path);
            const gone = f.status === "deleted";
            const on = scope.kind === "file" && scope.path === f.path;
            return (
              <Fragment key={f.path}>
                <button
                  type="button"
                  role="treeitem"
                  aria-expanded={els.length ? isOpen : undefined}
                  aria-selected={on}
                  data-on={on || undefined}
                  className="rae-tree__row rae-allch__row"
                  data-gone={gone || undefined}
                  title={`${f.path}${f.from ? ` (from ${f.from})` : ""}`}
                  onClick={() => onScope({ kind: "file", path: f.path })}
                  onKeyDown={(e) => {
                    if ((e.key === "ArrowRight" && !isOpen) || (e.key === "ArrowLeft" && isOpen)) flip(f.path);
                  }}
                >
                  <span
                    aria-hidden
                    className="rae-tree__chev"
                    onClick={(e) => {
                      if (!els.length) return;
                      e.stopPropagation();
                      flip(f.path);
                    }}
                  >
                    {els.length ? isOpen ? <IconChevronDown size={11} /> : <IconChevronRight size={11} /> : null}
                  </span>
                  <span className="rae-tree__icon">
                    <IconFile size={14} />
                  </span>
                  <span className="rae-tree__name" data-change={TONE[f.status]}>
                    {baseName(f.path)}
                  </span>
                  <span className="rae-scm__counts">
                    {f.additions > 0 && <span className="rae-scm__add">+{f.additions}</span>}
                    {f.deletions > 0 && <span className="rae-scm__del">−{f.deletions}</span>}
                  </span>
                  <span className="rae-tree__change rae-scm__letter" data-change={TONE[f.status]}>
                    {LETTER[f.status]}
                  </span>
                </button>
                {isOpen &&
                  els.map((e) => {
                    const elOn = scope.kind === "el" && scope.id === e.node.id;
                    return (
                      <button
                        key={e.node.id}
                        type="button"
                        role="treeitem"
                        aria-selected={elOn}
                        data-on={elOn || undefined}
                        className="rae-tree__row rae-scm__el rae-allch__row"
                        title={`${e.node.name} · ${e.change} · line ${e.line}`}
                        onClick={() => onScope({ kind: "el", id: e.node.id, path: f.path })}
                      >
                        <span className="rae-tree__icon" data-kind={e.node.kind}>
                          <NodeIcon node={e.node} size={13} />
                        </span>
                        <span className="rae-tree__name">{displayName(e.node)}</span>
                        <span className="rae-tree__change" data-change={e.change}>
                          {e.change === "added" ? "+" : "~"}
                        </span>
                      </button>
                    );
                  })}
                {isOpen && !els.length && !gone && byFile && fileNodeOf(snapshot, f.path) === undefined && <div className="rae-scm__el-note">not scanned</div>}
              </Fragment>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- Diagram */

const nodeTypes = { card: CardNode, frame: FrameNode };
const edgeTypes = { condition: ConditionEdge };
const NO_REVIEW = new Map();
const NO_IDS: ReadonlySet<string> = new Set();
/** Before the first layout (one array: a new one each render would redraw forever). */
const NOTHING_PLACED: PlacedElement[] = [];
const BIG_FILE = { lines: Number.POSITIVE_INFINITY, functions: Number.POSITIVE_INFINITY };

/** One hop of relations around the changes (not containment): what they use and what uses them. */
function neighboursOf(snapshot: Snapshot, index: GraphIndex, ids: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    for (const e of index.out.get(id) ?? []) if (e.kind !== "declares" && snapshot.nodes[e.to]?.kind !== "external") out.add(e.to);
    for (const e of index.in.get(id) ?? []) if (e.kind !== "declares" && snapshot.nodes[e.from]?.kind !== "external") out.add(e.from);
  }
  for (const id of ids) out.delete(id);
  return [...out];
}

function ChangesDiagram({ snapshot, index, ids, changes, onOpen }: { snapshot: Snapshot; index: GraphIndex; ids: ReadonlySet<string>; changes: Map<string, ElementChange>; onOpen: (id: string) => void }) {
  // the main diagram's relation filter, shared: hiding a relation here hides it there too
  const filter = useRelationFilter();
  const [around, setAround] = usePersistentState("rae.allChangesAround", false);
  const colorMode = useColorMode();
  // drawn and laid out as the diagram draws a comparison: each change in its file's frame (folders
  // and routes as the diagram's own settings say), placed by the diagram's layout in its mode
  const folders = useExplorer((s) => s.folders);
  const routes = useExplorer((s) => s.routes);
  const layoutMode = useExplorer((s) => s.layoutMode);
  const { graph, context, cut } = useMemo(() => {
    let own = [...ids];
    const cut = own.length > DIAGRAM_MAX;
    if (cut) own = own.slice(0, DIAGRAM_MAX);
    const extra = around ? neighboursOf(snapshot, index, new Set(own)) : [];
    const visible = withFiles(snapshot, [...new Set([...own, ...extra])]);
    const graph = drawnGraph(snapshot, visible, { enabled: filter.enabled, filter: filter.libraries, folders, routes }, index);
    const context = new Set(visible.filter((id) => !changes.has(id)));
    return { graph, context, cut };
  }, [snapshot, index, ids, around, filter, changes, folders, routes]);
  const scope = `${[...ids].sort().join("|")}|${around}`;
  // the layout follows what's drawn (elements and where they nest), never which relations are shown:
  // toggling a relation redraws the edges over the same places, so a settled diagram stays as it is
  const elementsKey = useMemo(() => graph.elements.map((e) => `${e.id}<${e.parent ?? ""}`).join("|"), [graph]);
  const [laidOut, setLaidOut] = useState<{ placed: PlacedElement[]; scope: string; elementsKey: string }>();
  const graphNow = useRef(graph);
  graphNow.current = graph;
  useEffect(() => {
    let live = true;
    const g = graphNow.current;
    if (!g.elements.length) return;
    layoutOffThread(g, null, "thorough", layoutMode, "allChanges")
      .then((placed) => live && setLaidOut({ placed, scope, elementsKey }))
      .catch(() => {
        /* superseded by a newer layout */
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `scope` goes with `elementsKey`
  }, [elementsKey, layoutMode]);
  // until a new layout is ready the last one stays drawn, so nothing blinks; the edges are the
  // current graph's when the elements match (a relation toggled), else the ones laid out with them
  const [laidGraph, setLaidGraph] = useState<DrawnGraph>(graph);
  if (laidOut?.elementsKey === elementsKey && laidGraph !== graph) setLaidGraph(graph);
  const placed = laidOut?.placed ?? NOTHING_PLACED;
  const shown = { graph: laidOut?.elementsKey === elementsKey ? graph : laidGraph };
  const zoom = useStore((s) => s.transform[2]);
  const lod = lodOf(zoom);
  const collapse = useMemo(() => collapseFrames(placed, "none"), [placed]);
  const related = useRelated([], shown.graph);
  const flowNodes = useCanvasNodes({ snapshot, index, placed, filter, showDiff: false, collapse, selection: [], related, bigFile: BIG_FILE, review: NO_REVIEW, appearing: NO_IDS });
  const edges = useCanvasEdges({ graph: shown.graph, placed, showDiff: false, collapse, related, lod, appearing: NO_IDS });
  // marked like a comparison: A / M from the working tree's changes; what's only context is dimmed
  const flowLaid = useMemo<ElementFlowNode[]>(
    () => flowNodes.map((n) => ({ ...n, draggable: true, className: context.has(n.id) && n.type === "card" ? "rae-allch__context" : undefined, data: { ...n.data, change: changes.get(n.id) } }) as ElementFlowNode),
    [flowNodes, changes, context],
  );
  // cards move (dragged here only: nothing is saved); a new layout puts them back, anything else
  // (a relation toggled, a change re-read) keeps where they were dragged to
  const [nodes, setNodes] = useState(flowLaid);
  const [laid, setLaid] = useState({ flowLaid, placed });
  if (laid.flowLaid !== flowLaid) {
    const relaid = laid.placed !== placed;
    setLaid({ flowLaid, placed });
    if (relaid) setNodes(flowLaid);
    else {
      const at = new Map(nodes.map((n) => [n.id, n.position]));
      setNodes(flowLaid.map((n) => (at.has(n.id) ? { ...n, position: at.get(n.id)! } : n)));
    }
  }
  const onNodesChange = useCallback((changes: NodeChange<ElementFlowNode>[]) => setNodes((ns) => applyNodeChanges(changes, ns)), []);
  const shell = useRef<HTMLDivElement>(null);
  const [labelLayer, setLabelLayer] = useState<HTMLElement | null>(null);
  useEffect(() => setLabelLayer(shell.current?.querySelector<HTMLElement>(".react-flow__edgelabel-renderer") ?? null), []);
  return (
    <div className="rae-allch__diagram" ref={shell}>
      <div className="rae-allch__tools">
        <label className="rae-allch__check" title="Also draw what the changed elements use and what uses them (dimmed)">
          <input type="checkbox" checked={around} onChange={(e) => setAround(e.target.checked)} /> Show what they use and what uses them
        </label>
        <RelationFilters />
        {cut && <span className="rae-allch__dim">First {DIAGRAM_MAX} of {ids.size} changes: pick a file on the left for the rest</span>}
      </div>
      <LodContext.Provider value={lod}>
        <LabelsContext.Provider value={zoom >= 1}>
          <EdgeLabelLayer.Provider value={labelLayer}>
            <ReactFlow<ElementFlowNode, Edge>
              // a new scope fits the view once its first layout is in; a re-layout keeps the view
              key={laidOut?.scope ?? "none"}
              colorMode={colorMode}
              proOptions={{ hideAttribution: true }}
              nodes={nodes}
              edges={edges as Edge[]}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              nodesConnectable={false}
              onNodesChange={onNodesChange}
              // an added or changed card: go to it (a drag isn't a click)
              onNodeClick={(_, n) => n.type === "card" && changes.has(n.id) && onOpen(n.id)}
              nodesDraggable
              elementsSelectable={false}
              deleteKeyCode={null}
              selectionKeyCode={null}
              multiSelectionKeyCode={null}
              edgesFocusable={false}
              minZoom={0.05}
              maxZoom={2}
              fitView
              fitViewOptions={{ padding: 0.12, maxZoom: 1 }}
            >
              <Background variant={BackgroundVariant.Dots} gap={22} size={1} />
            </ReactFlow>
          </EdgeLabelLayer.Provider>
        </LabelsContext.Provider>
      </LodContext.Provider>
    </div>
  );
}

/* ---------------------------------------------------------------- Render tree */

/** Marks a change: A / M, as the main views do in a comparison. */
function ChangeMark({ change }: { change?: ElementChange }) {
  if (!change) return null;
  return (
    <span className="rae-stack__change" data-change={change} title={change}>
      {MARK[change]}
    </span>
  );
}

/** A branch's chevron: opens or closes it (the row itself may open the change). */
function Chevron({ branch, open, onFlip }: { branch: boolean; open: boolean; onFlip: () => void }) {
  return (
    <span
      className="rae-rtree__chev"
      aria-hidden
      onClick={(e) => {
        if (!branch) return;
        e.stopPropagation();
        onFlip();
      }}
    >
      {branch ? open ? <IconChevronDown size={13} /> : <IconChevronRight size={13} /> : null}
    </span>
  );
}

const guides = (depth: number) => Array.from({ length: depth }, (_, i) => <span key={i} className="rae-rtree__guide" style={{ left: 16 + i * 18 }} aria-hidden />);

/** A tree cut down to the branches holding one of `ids` (the change and the way down to it); undefined if none. */
function pruneTo(n: StackNode, ids: ReadonlySet<string>): StackNode | undefined {
  const kids = n.kids.map((k) => pruneTo(k, ids)).filter((k): k is StackNode => !!k);
  if (!kids.length && !ids.has(n.id)) return undefined;
  return { ...n, kids };
}

function elementName(n: GraphNode | undefined, id: string): ReactNode {
  if (!n) return id;
  const name = displayName(n);
  if (n.kind === "component")
    return (
      <>
        <span className="rae-jsx">&lt;</span>
        {name}
        <span className="rae-jsx"> /&gt;</span>
      </>
    );
  return name;
}

function ChangesRenderTree({ snapshot, index, ids, changes, onOpen }: { snapshot: Snapshot; index: GraphIndex; ids: ReadonlySet<string>; changes: Map<string, ElementChange>; onOpen: (id: string) => void }) {
  const filter = useRelationFilter();
  const trees = useMemo(() => {
    const forest = renderForest(snapshot, index, filter.libraries);
    return [...forest.entries, ...forest.rest].map((t) => pruneTo(t, ids)).filter((t): t is StackNode => !!t);
  }, [snapshot, index, filter, ids]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const flip = (k: string) => setClosed((c) => (c.has(k) ? new Set([...c].filter((x) => x !== k)) : new Set([...c, k])));
  const rows: ReactNode[] = [];
  const walk = (n: StackNode, key: string, depth: number) => {
    const el = snapshot.nodes[n.id];
    const branch = n.kids.length > 0;
    const isOpen = !closed.has(key);
    const Icon = el ? KIND_META[el.kind]?.icon : undefined;
    const change = changes.get(n.id);
    const conds = n.conditions;
    rows.push(
      <div
        key={key}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={branch ? isOpen : undefined}
        tabIndex={0}
        className="rae-rtree__row"
        data-kind={el?.kind}
        data-change={change}
        data-dim={!ids.has(n.id) || undefined}
        style={{ paddingLeft: 8 + depth * 18 }}
        title={[el ? displayName(el) : n.id, el?.filePath, change ? `${change}: click to go to it` : undefined, conds?.length ? `rendered ${conds.map(formatCondition).join(" ∧ ")}` : undefined].filter(Boolean).join(" · ")}
        data-opens={change ? "" : undefined}
        onClick={() => (change ? onOpen(n.id) : branch && flip(key))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && change) onOpen(n.id);
          else if ((e.key === "ArrowRight" && branch && !isOpen) || (e.key === "ArrowLeft" && branch && isOpen)) flip(key);
        }}
      >
        {guides(depth)}
        <Chevron branch={branch} open={isOpen} onFlip={() => flip(key)} />
        <span className="rae-rtree__line">
          <ChangeMark change={change} />
          {Icon && el?.kind !== "component" && <Icon size={13} className="rae-rtree__icon" aria-hidden />}
          <span className="rae-rtree__name">{n.tag ? `<${n.tag} />` : elementName(el, n.id)}</span>
          {conds?.length ? <span className="rae-rtree__pill">when {conds.map(formatCondition).join(" ∧ ")}</span> : null}
          {n.via === "calls" && <span className="rae-allch__dim">calls</span>}
        </span>
      </div>,
    );
    if (branch && isOpen) n.kids.forEach((k, i) => walk(k, `${key}.${i}`, depth + 1));
  };
  trees.forEach((t, i) => walk(t, String(i), 0));
  return (
    <div className="rae-view rae-rtree rae-allch__scroll" aria-label="Render tree of the changes">
      <p className="rae-view__note rae-allch__lead">Every entry point's render tree, cut down to the branches that lead to a change. Unchanged elements on the way are dimmed.</p>
      <div className="rae-rtree__list" role="tree" aria-label="Render tree">
        {rows.length ? rows : <p className="rae-view__note rae-rtree__empty">Nothing changed here is rendered from an entry point (hooks, functions and types show in the Call tree and Diagram).</p>}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Call tree */

const CALL_OPEN_DEPTH = 2;

function ChangesCallTree({ snapshot, index, ids, changes, onOpen }: { snapshot: Snapshot; index: GraphIndex; ids: ReadonlySet<string>; changes: Map<string, ElementChange>; onOpen: (id: string) => void }) {
  const roots = useMemo(
    () =>
      [...ids]
        .map((id) => snapshot.nodes[id])
        .filter((n): n is GraphNode => !!n && CALLERS.has(n.kind))
        .sort((a, b) => a.filePath.localeCompare(b.filePath) || (a.loc?.line ?? 0) - (b.loc?.line ?? 0)),
    [snapshot, ids],
  );
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const flip = (k: string) => setToggled((c) => (c.has(k) ? new Set([...c].filter((x) => x !== k)) : new Set([...c, k])));
  const isOpen = (key: string, depth: number) => (depth < CALL_OPEN_DEPTH) !== toggled.has(key);
  if (!roots.length) return <div className="rae-allch__note">None of these changes is a component, hook or function: nothing here calls anything.</div>;
  const label = (n: GraphNode | undefined, id: string) => {
    if (!n) return id;
    const name = displayName(n);
    return n.kind === "component" ? `<${name} />` : n.kind === "hook" || n.kind === "function" || n.kind === "serverAction" ? `${name}()` : name;
  };
  const rows: ReactNode[] = [];
  const row = (key: string, depth: number, branch: boolean, body: ReactNode, extra?: { change?: ElementChange; title?: string; id?: string }) => {
    const open = isOpen(key, depth);
    // an added or changed element: go to it; anything else opens or closes its branch
    const opens = extra?.change && extra.id ? extra.id : undefined;
    rows.push(
      <div
        key={key}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={branch ? open : undefined}
        tabIndex={0}
        className="rae-rtree__row rae-calls__row"
        data-change={extra?.change}
        data-opens={opens ? "" : undefined}
        style={{ paddingLeft: 8 + depth * 18 } as CSSProperties}
        title={[extra?.title, opens ? `${extra!.change}: click to go to it` : undefined].filter(Boolean).join(" · ")}
        onClick={() => (opens ? onOpen(opens) : branch && flip(key))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && opens) onOpen(opens);
          else if ((e.key === "ArrowRight" && branch && !open) || (e.key === "ArrowLeft" && branch && open)) flip(key);
        }}
      >
        {guides(depth)}
        <Chevron branch={branch} open={open} onFlip={() => flip(key)} />
        {body}
      </div>,
    );
    return open;
  };
  const kindIcon = (n: GraphNode | undefined) => {
    if (!n) return null;
    const Icon = KIND_META[n.kind].icon;
    return <Icon size={14} className="rae-calls__icon" data-kind={n.kind} aria-label={KIND_META[n.kind].label} />;
  };
  const walk = (r: CallRow, key: string, depth: number) => {
    switch (r.kind) {
      case "el": {
        const n = snapshot.nodes[r.id];
        const change = changes.get(r.id);
        const open = row(
          key,
          depth,
          r.kids.length > 0,
          <>
            {kindIcon(n)}
            <span className="rae-calls__name" data-change={change}>
              {r.member && n ? `${displayName(n)}.${r.member}` : label(n, r.id)}
            </span>
            <ChangeMark change={change} />
            <span className="rae-calls__dim">{n?.filePath.split("/").pop()}</span>
          </>,
          { change, title: n?.filePath, id: r.id },
        );
        if (open) r.kids.forEach((k, i) => walk(k, `${key}.${i}`, depth + 1));
        return;
      }
      case "api":
        row(
          key,
          depth,
          false,
          <>
            <span className="rae-calls__badge" data-tone="http">
              {r.call.method}
            </span>
            <span className="rae-calls__path">{r.call.path}</span>
          </>,
        );
        return;
      case "context":
        row(
          key,
          depth,
          false,
          <>
            <span className="rae-calls__badge" data-tone="ctx">
              CONTEXT
            </span>
            <span className="rae-calls__path">{r.name}</span>
          </>,
        );
        return;
      case "lib":
        row(
          key,
          depth,
          false,
          <>
            <span className="rae-calls__badge" data-tone="lib">
              {r.via === "hook" ? "HOOK" : "LIB"}
            </span>
            <span className="rae-calls__path">{r.name}()</span>
            <span className="rae-calls__dim">{(r.lib && snapshot.nodes[r.lib]?.name) ?? "a library"}</span>
          </>,
        );
        return;
      case "invalidates": {
        const open = row(
          key,
          depth,
          r.kids.length > 0,
          <>
            <span className="rae-calls__badge" data-tone="data">
              INVALIDATES
            </span>
            <span className="rae-calls__path">[{r.key.join(", ")}]</span>
          </>,
        );
        if (open) r.kids.forEach((k, i) => walk(k, `${key}.${i}`, depth + 1));
        return;
      }
      case "query":
        row(
          key,
          depth,
          false,
          <>
            <span className="rae-calls__badge" data-tone="data">
              QUERY
            </span>
            <span className="rae-calls__path">{label(snapshot.nodes[r.id], r.id)}</span>
          </>,
        );
        return;
    }
  };
  roots.forEach((n, i) => {
    const key = `r${i}`;
    const tree = callTree(snapshot, index, n.id);
    const callers = callersOf(snapshot, index, n.id);
    const change = changes.get(n.id);
    const open = row(
      key,
      0,
      true,
      <>
        {kindIcon(n)}
        <span className="rae-calls__name" data-change={change}>
          {label(n, n.id)}
        </span>
        <ChangeMark change={change} />
        <span className="rae-calls__dim">
          {n.filePath} · calls {tree.rows.length} · called by {callers.length}
        </span>
      </>,
      { change, title: n.filePath, id: n.id },
    );
    if (!open) return;
    tree.rows.forEach((r, j) => walk(r, `${key}.${j}`, 1));
    if (callers.length) {
      const ck = `${key}.callers`;
      const cOpen = row(ck, 1, true, <span className="rae-allch__dim">called by {callers.length}</span>);
      if (cOpen)
        callers.forEach((c, j) => {
          const cn = snapshot.nodes[c];
          const cc = changes.get(c);
          row(
            `${ck}.${j}`,
            2,
            false,
            <>
              {kindIcon(cn)}
              <span className="rae-calls__name" data-change={cc}>
                {label(cn, c)}
              </span>
              <ChangeMark change={cc} />
              <span className="rae-calls__dim">{cn?.filePath.split("/").pop()}</span>
            </>,
            { change: cc, title: cn?.filePath, id: c },
          );
        });
    }
  });
  return (
    <div className="rae-view rae-calls rae-allch__scroll" aria-label="Call tree of the changes">
      <p className="rae-view__note rae-allch__lead">What each changed component, hook and function calls, and who calls it. Changed calls are marked.</p>
      <div className="rae-rtree__list" role="tree" aria-label="Call trees">
        {rows}
      </div>
    </div>
  );
}
