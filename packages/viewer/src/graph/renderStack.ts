import type { Condition, GraphNode, JsxNode, Snapshot } from "@rae/schema";
import { displayName } from "../lib/displayName.ts";
import { isFiltered, type LibraryFilter } from "./packages.ts";
import type { GraphIndex } from "./relations.ts";

/**
 * The render stack (components/views/RenderStackView.tsx): one entry point's render tree as an
 * icicle. An entry is a route with a page (its layouts and templates wrap the page, root first),
 * or — an app without routes — a component nothing in the project renders. What each element
 * renders follows, and the server actions it calls as leaves. Pure: tested in test/views.test.ts.
 *
 * Where it renders is where React renders it: JSX handed to another of the project's components — as
 * `children` or a prop (`<Surface switcher={<ViewSwitch />}>`) — sits under that component, not under
 * the one that wrote it, with the conditions from there on (a prop's name among them). Library
 * wrappers (`<Stack><Foo /></Stack>`) don't take it: they'd turn every layout box into a branch.
 */
export interface StackNode {
  id: string;
  /** How its parent holds it: a layout's `{children}`, rendered (maybe conditionally), or a server action called. */
  via: "root" | "children" | "renders" | "calls";
  conditions?: Condition[];
  kids: StackNode[];
  /** Leaves under it (1 for a leaf): its width in the icicle. */
  leaves: number;
}

export interface StackRoot {
  id: string;
  label: string;
  /** Routes: how the page renders (static, ppr, dynamic…). */
  rendering?: string;
}

/** Most elements one stack draws: a render DAG expands into a tree, and big apps would explode. */
export const STACK_LIMIT = 1500;

const routesOf = (s: Snapshot) => Object.values(s.nodes).filter((n) => n.kind === "route" && n.route);

/** The element that renders for a route file: the file itself (merged scan), or what it declares with that role. */
export function rendererOf(s: Snapshot, index: GraphIndex, id: string | undefined): string | undefined {
  const n = id ? s.nodes[id] : undefined;
  if (!n) return undefined;
  if (n.kind !== "module") return n.id;
  const declared = (index.out.get(n.id) ?? []).filter((e) => e.kind === "declares").map((e) => s.nodes[e.to]).filter((d): d is GraphNode => !!d && d.kind === "component");
  return (declared.find((d) => d.nextRole) ?? declared.find((d) => d.exported) ?? declared[0])?.id;
}

/** The entry points to pick from: routes with a page, else the components nothing renders (the biggest first). */
function computeRoots(s: Snapshot, index: GraphIndex, filter: LibraryFilter): StackRoot[] {
  const pages = routesOf(s).filter((r) => r.route!.files.page && rendererOf(s, index, r.route!.files.page));
  if (pages.length) {
    const roots = pages
      .sort((a, b) => a.route!.url.localeCompare(b.route!.url) || a.id.localeCompare(b.id))
      .map((r) => ({ id: r.id, label: r.route!.url === "/" && r.route!.segment ? `/${r.route!.segment}` : r.route!.url, rendering: r.route!.rendering?.mode ?? undefined }));
    // one URL served twice (an intercepting route in a slot): told apart by the slot
    const seen = new Map<string, number>();
    for (const r of roots) seen.set(r.label, (seen.get(r.label) ?? 0) + 1);
    for (const r of roots) {
      const slot = r.id.split("/").find((part) => part.startsWith("@"));
      if ((seen.get(r.label) ?? 0) > 1 && slot) r.label = `${r.label} (${slot})`;
    }
    return roots;
  }
  // rendered by another component (an entry file's render() call doesn't count: that's where it starts)
  const rendered = new Set(s.edges.filter((e) => e.kind === "renders" && (s.nodes[e.from]?.kind === "component" || s.nodes[e.from]?.kind === "function")).map((e) => e.to));
  const roots = Object.values(s.nodes).filter((n) => n.kind === "component" && !rendered.has(n.id) && !isFiltered(n, filter) && (index.out.get(n.id) ?? []).some((e) => e.kind === "renders"));
  const size = (id: string) => (index.out.get(id) ?? []).filter((e) => e.kind === "renders").length;
  return roots.sort((a, b) => size(b.id) - size(a.id) || a.name.localeCompare(b.name)).slice(0, 40).map((n) => ({ id: n.id, label: displayName(n) }));
}

/** One entry point's stack: a route's layouts around its page, or a component, and everything under them. */
function computeStack(s: Snapshot, index: GraphIndex, rootId: string, filter: LibraryFilter): { tree: StackNode; truncated: boolean } {
  let count = 0;
  let truncated = false;
  const placedMemo = new Map<string, Placed[]>();
  const placedIn = (id: string) => {
    let p = placedMemo.get(id);
    if (!p) placedMemo.set(id, (p = placeJsx(s, s.nodes[id]?.renderTree ?? [])));
    return p;
  };
  // the JSX the functions an element calls render (and the functions they call), not filtered out
  const helperMemo = new Map<string, { to: string; conditions?: Condition[] }[]>();
  const helperRenders = (id: string) => {
    const known = helperMemo.get(id);
    if (known) return known;
    const out: { to: string; conditions?: Condition[] }[] = [];
    const seenFns = new Set<string>();
    const visit = (from: string) => {
      for (const e of index.out.get(from) ?? []) {
        if (e.kind !== "invokes" || seenFns.has(e.to) || s.nodes[e.to]?.kind !== "function") continue;
        seenFns.add(e.to);
        for (const r of index.out.get(e.to) ?? []) {
          const to = s.nodes[r.to];
          if (r.kind === "renders" && to && !isFiltered(to, filter) && to.kind === "component") out.push({ to: r.to, conditions: r.conditions });
        }
        visit(e.to);
      }
    };
    visit(id);
    helperMemo.set(id, out);
    return out;
  };
  /** `passed`: JSX another component wrote inside this one's element (its children, its props). */
  const grow = (id: string, via: StackNode["via"], seen: ReadonlySet<string>, conditions?: Condition[], passed: JsxNode[] = []): StackNode => {
    count++;
    const node: StackNode = { id, via, conditions, kids: [], leaves: 1 };
    if (seen.has(id)) return node;
    const next = new Set(seen).add(id);
    const mine = placedIn(id);
    // what it writes only inside another of the project's components renders there, not here
    const direct = new Set(mine.map((p) => p.jsx.targetId));
    const handed = new Set<string>();
    const walk = (t: JsxNode[]) => t.forEach((j) => (j.targetId && handed.add(j.targetId), walk(j.children)));
    walk(s.nodes[id]?.renderTree ?? []);
    const add = (to: string, kind: StackNode["via"], conds?: Condition[], inner?: JsxNode[]) => {
      if (count >= STACK_LIMIT) return !(truncated = true);
      node.kids.push(grow(to, kind, next, conds, inner));
      return true;
    };
    for (const e of index.out.get(id) ?? []) {
      if (e.kind !== "renders" && e.kind !== "invokesAction") continue;
      const to = s.nodes[e.to];
      if (!to || isFiltered(to, filter)) continue;
      if (e.kind === "renders" && handed.has(e.to) && !direct.has(e.to)) continue;
      if (!add(e.to, e.kind === "invokesAction" ? "calls" : "renders", e.conditions, innerOf(mine, e.to, s))) break;
    }
    // what the functions it calls render for it (render helpers: `sections()` returning JSX), as its own
    const own = new Set(node.kids.map((k) => k.id));
    for (const h of helperRenders(id)) {
      if (own.has(h.to)) continue;
      own.add(h.to);
      if (!add(h.to, "renders", h.conditions)) break;
    }
    // what it was handed, where it renders it
    const given = placeJsx(s, passed);
    for (const to of [...new Set(given.map((p) => p.jsx.targetId!))]) {
      const n = s.nodes[to];
      if (!n || isFiltered(n, filter)) continue;
      const first = given.find((p) => p.jsx.targetId === to)!;
      if (!add(to, "renders", first.conds.length ? first.conds : undefined, innerOf(given, to, s))) break;
    }
    return node;
  };
  const root = s.nodes[rootId];
  let tree: StackNode;
  if (root?.kind === "route" && root.route) {
    const page = rendererOf(s, index, root.route.files.page);
    tree = page ? grow(page, "root", new Set()) : { id: rootId, via: "root", kids: [], leaves: 1 };
    // the route's ancestors, root first: each layout (and template) wraps what's below it
    const chain: GraphNode[] = [];
    for (let r: GraphNode | undefined = root; r; r = parentRoute(s, index, r.id)) chain.unshift(r);
    for (const r of chain.reverse()) {
      for (const role of ["template", "layout"] as const) {
        const w = rendererOf(s, index, r.route?.files[role]);
        if (!w || w === page) continue;
        const wrapper = grow(w, "root", new Set());
        tree.via = "children";
        wrapper.kids.push(tree);
        tree = wrapper;
      }
    }
  } else tree = grow(rootId, "root", new Set());
  const measure = (n: StackNode): number => (n.leaves = n.kids.length ? n.kids.reduce((sum, k) => sum + measure(k), 0) : 1);
  measure(tree);
  return { tree, truncated };
}

/** An element with a target in a component's JSX, and the conditions from the top of that JSX down to it. */
interface Placed {
  jsx: JsxNode;
  conds: Condition[];
}

/**
 * The elements a piece of JSX renders itself: down through native elements and libraries, stopping at
 * the project's components — what's inside those is handed to them.
 */
function placeJsx(s: Snapshot, tree: JsxNode[], above: Condition[] = [], out: Placed[] = []): Placed[] {
  for (const j of tree) {
    const conds = [...above, ...j.conditions];
    if (j.targetId) out.push({ jsx: j, conds });
    if (!(j.targetId && s.nodes[j.targetId]?.kind === "component")) placeJsx(s, j.children, conds, out);
  }
  return out;
}

/** The JSX written inside a component's elements (all of them, if it's written more than once); a library's stays with whoever wrote it. */
const innerOf = (placed: Placed[], id: string, s: Snapshot) => (s.nodes[id]?.kind !== "component" ? undefined : placed.filter((p) => p.jsx.targetId === id && p.jsx.children.length).flatMap((p) => p.jsx.children));

function parentRoute(s: Snapshot, index: GraphIndex, routeId: string): GraphNode | undefined {
  const e = (index.in.get(routeId) ?? []).find((x) => x.kind === "routeChild");
  return e ? s.nodes[e.from] : undefined;
}

/** The entry point to show first: the one with the biggest stack (of the first 60). */
export function biggestRoot(s: Snapshot, index: GraphIndex, roots: StackRoot[], filter: LibraryFilter): StackRoot | undefined {
  return cached(s, `biggest|${roots.map((r) => r.id).join(",")}`, filter, () => {
    let best: StackRoot | undefined;
    let most = -1;
    const count = (n: StackNode): number => 1 + n.kids.reduce((sum, k) => sum + count(k), 0);
    for (const r of roots.slice(0, 60)) {
      const c = count(renderStack(s, index, r.id, filter).tree);
      if (c > most) [best, most] = [r, c];
    }
    return best;
  });
}

/** What a tree row stands for in a stack: an element itself, or a file's declarations (and the file, merged). */
export function targetsOf(s: Snapshot, index: GraphIndex, id: string): Set<string> {
  const n = s.nodes[id];
  const out = new Set([id]);
  if (n?.kind === "module") for (const e of index.out.get(id) ?? []) if (e.kind === "declares") out.add(e.to);
  return out;
}

/**
 * The entry point whose stack holds what a tree row stands for: the route itself (one with a page),
 * else `preferred` when it holds it, else the first that does. Undefined: no stack holds it.
 */
export function rootHolding(s: Snapshot, index: GraphIndex, id: string, filter: LibraryFilter, preferred?: string): string | undefined {
  const roots = stackRoots(s, index, filter);
  if (roots.some((r) => r.id === id)) return id;
  const targets = targetsOf(s, index, id);
  const holds = (rootId: string) => {
    const walk = (n: StackNode): boolean => targets.has(n.id) || n.kids.some(walk);
    return walk(renderStack(s, index, rootId, filter).tree);
  };
  if (preferred && roots.some((r) => r.id === preferred) && holds(preferred)) return preferred;
  return roots.find((r) => r.id !== preferred && holds(r.id))?.id;
}

/** What a block's badges show: the project's functions, types and hooks an element uses, in that order. */
export interface StackBadge {
  id: string;
  kind: "function" | "type" | "hook";
}

const BADGE_EDGES: Record<string, StackBadge["kind"]> = { invokes: "function", usesType: "type", usesHook: "hook" };
const BADGE_ORDER: StackBadge["kind"][] = ["function", "type", "hook"];

function computeBadges(s: Snapshot, index: GraphIndex, id: string, filter: LibraryFilter): StackBadge[] {
  const seen = new Set<string>();
  const out: StackBadge[] = [];
  for (const e of index.out.get(id) ?? []) {
    const kind = BADGE_EDGES[e.kind];
    const to = s.nodes[e.to];
    // the project's own only (a library's hook or type is no element of this app), and the right kind
    if (!kind || !to || to.kind !== kind || seen.has(e.to) || isFiltered(to, filter)) continue;
    seen.add(e.to);
    out.push({ id: e.to, kind });
  }
  return out.sort((a, b) => BADGE_ORDER.indexOf(a.kind) - BADGE_ORDER.indexOf(b.kind) || (s.nodes[a.id]?.name ?? "").localeCompare(s.nodes[b.id]?.name ?? ""));
}

/** Whether the part of an entry point's stack under `path` (the block zoomed into) holds what a tree row stands for. */
export function placeHolds(s: Snapshot, index: GraphIndex, rootId: string, path: readonly number[], id: string, filter: LibraryFilter): boolean {
  let node: StackNode | undefined = renderStack(s, index, rootId, filter).tree;
  for (const i of path) node = node?.kids[i];
  if (!node) return false;
  const targets = targetsOf(s, index, id);
  const walk = (n: StackNode): boolean => targets.has(n.id) || n.kids.some(walk);
  return walk(node);
}

// ---- caches: one per snapshot (and library filter) — a place change, Back, reopening the view or a
// tree click reuses what's been worked out (the index comes with the snapshot)
const caches = new WeakMap<Snapshot, Map<string, unknown>>();
const filterKey = (f: LibraryFilter) => `${[...f.excluded].sort().join(",")}|${f.hideAll ? 1 : 0}|${f.showAssets ? 1 : 0}|${f.hideRemoved ? 1 : 0}`;
function cached<T>(s: Snapshot, key: string, filter: LibraryFilter, make: () => T): T {
  let m = caches.get(s);
  if (!m) caches.set(s, (m = new Map()));
  const k = `${key}|${filterKey(filter)}`;
  if (m.has(k)) return m.get(k) as T;
  const v = make();
  m.set(k, v);
  return v;
}

/** The entry points to pick from: routes with a page, else the components nothing renders (the biggest first). Cached. */
export function stackRoots(s: Snapshot, index: GraphIndex, filter: LibraryFilter): StackRoot[] {
  return cached(s, "roots", filter, () => computeRoots(s, index, filter));
}

/** One entry point's stack: a route's layouts around its page, or a component, and everything under them. Cached. */
/**
 * Every entry point's render tree, side by side (the render tree view): a route app's routes (each
 * one's layouts around its page); else the files that render the project's components without
 * declaring any (`main.tsx`, a router's route files), the ones nothing imports first; with none, the
 * components nothing renders. `rest`: the components nothing renders that none of them reach (a
 * library renders them: a `nodeTypes` map, a router's object), each with its own tree.
 */
export interface RenderForest {
  entries: StackNode[];
  rest: StackNode[];
  truncated: boolean;
  /** The entry points (and the rest) whose tree stopped at `STACK_LIMIT` elements. */
  cut: string[];
}

export function renderForest(s: Snapshot, index: GraphIndex, filter: LibraryFilter): RenderForest {
  return cached(s, "forest", filter, () => {
    let truncated = false;
    const cut: string[] = [];
    const grown = (id: string) => {
      const st = renderStack(s, index, id, filter);
      if (st.truncated) cut.push(id);
      truncated ||= st.truncated;
      return st.tree;
    };
    const roots = stackRoots(s, index, filter);
    const isRoute = (id: string) => s.nodes[id]?.kind === "route";
    let entries: StackNode[];
    if (roots.some((r) => isRoute(r.id))) {
      // a route: its row, its stack under it
      entries = roots.map((r) => {
        const tree = grown(r.id);
        return { id: r.id, via: "root", kids: [{ ...tree, via: "children" }], leaves: tree.leaves };
      });
      return { entries, rest: [], truncated, cut };
    }
    const declaresComponent = (m: string) => (index.out.get(m) ?? []).some((e) => e.kind === "declares" && s.nodes[e.to]?.kind === "component");
    const files = Object.values(s.nodes)
      .filter((n) => n.kind === "module" && !declaresComponent(n.id) && (index.out.get(n.id) ?? []).some((e) => e.kind === "renders" && s.nodes[e.to]?.kind === "component" && !isFiltered(s.nodes[e.to]!, filter)))
      .map((n) => ({ id: n.id, imported: (index.in.get(n.id) ?? []).some((e) => e.kind === "imports") }))
      .sort((a, b) => Number(a.imported) - Number(b.imported) || a.id.localeCompare(b.id));
    if (!files.length) {
      const all = roots.map((r) => grown(r.id));
      return { entries: all, rest: [], truncated, cut };
    }
    entries = files.map((f) => grown(f.id));
    const reached = new Set<string>();
    const mark = (n: StackNode) => (reached.add(n.id), n.kids.forEach(mark));
    entries.forEach(mark);
    const rest = roots.filter((r) => !reached.has(r.id)).map((r) => grown(r.id));
    return { entries, rest, truncated, cut };
  });
}

export function renderStack(s: Snapshot, index: GraphIndex, rootId: string, filter: LibraryFilter): { tree: StackNode; truncated: boolean } {
  return cached(s, `stack|${rootId}`, filter, () => computeStack(s, index, rootId, filter));
}

/** A block's badges (see StackBadge). Cached. */
export function badgesOf(s: Snapshot, index: GraphIndex, id: string, filter: LibraryFilter): StackBadge[] {
  return cached(s, `badges|${id}`, filter, () => computeBadges(s, index, id, filter));
}
