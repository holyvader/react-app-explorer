import type { Condition, GraphNode, Snapshot } from "@rae/schema";
import { displayName } from "../lib/displayName.ts";
import { isFiltered, type LibraryFilter } from "./packages.ts";
import type { GraphIndex } from "./relations.ts";

/**
 * The render stack (components/views/RenderStackView.tsx): one entry point's render tree as an
 * icicle. An entry is a route with a page (its layouts and templates wrap the page, root first),
 * or — an app without routes — a component nothing in the project renders. What each element
 * renders follows, and the server actions it calls as leaves. Pure: tested in test/renderStack.test.ts.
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
export function stackRoots(s: Snapshot, index: GraphIndex, filter: LibraryFilter): StackRoot[] {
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
  const rendered = new Set(s.edges.filter((e) => e.kind === "renders" && s.nodes[e.from]?.kind === "component").map((e) => e.to));
  const roots = Object.values(s.nodes).filter((n) => n.kind === "component" && !rendered.has(n.id) && !isFiltered(n, filter) && (index.out.get(n.id) ?? []).some((e) => e.kind === "renders"));
  const size = (id: string) => (index.out.get(id) ?? []).filter((e) => e.kind === "renders").length;
  return roots.sort((a, b) => size(b.id) - size(a.id) || a.name.localeCompare(b.name)).slice(0, 40).map((n) => ({ id: n.id, label: displayName(n) }));
}

/** One entry point's stack: a route's layouts around its page, or a component, and everything under them. */
export function renderStack(s: Snapshot, index: GraphIndex, rootId: string, filter: LibraryFilter): { tree: StackNode; truncated: boolean } {
  let count = 0;
  let truncated = false;
  const grow = (id: string, via: StackNode["via"], seen: ReadonlySet<string>, conditions?: Condition[]): StackNode => {
    count++;
    const node: StackNode = { id, via, conditions, kids: [], leaves: 1 };
    if (seen.has(id)) return node;
    const next = new Set(seen).add(id);
    for (const e of index.out.get(id) ?? []) {
      if (e.kind !== "renders" && e.kind !== "invokesAction") continue;
      const to = s.nodes[e.to];
      if (!to || isFiltered(to, filter)) continue;
      if (count >= STACK_LIMIT) {
        truncated = true;
        break;
      }
      node.kids.push(grow(e.to, e.kind === "invokesAction" ? "calls" : "renders", next, e.conditions));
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

function parentRoute(s: Snapshot, index: GraphIndex, routeId: string): GraphNode | undefined {
  const e = (index.in.get(routeId) ?? []).find((x) => x.kind === "routeChild");
  return e ? s.nodes[e.from] : undefined;
}

/** For each element, the entry points whose stack holds it (the ledger's "Routes"). */
export function stacksReaching(s: Snapshot, index: GraphIndex, filter: LibraryFilter): Map<string, Set<string>> {
  const reach = new Map<string, Set<string>>();
  for (const r of stackRoots(s, index, filter)) {
    const walk = (n: StackNode) => {
      let set = reach.get(n.id);
      if (!set) reach.set(n.id, (set = new Set()));
      set.add(r.id);
      n.kids.forEach(walk);
    };
    walk(renderStack(s, index, r.id, filter).tree);
  }
  return reach;
}

/** The entry point to show first: the one with the biggest stack (of the first 60). */
export function biggestRoot(s: Snapshot, index: GraphIndex, roots: StackRoot[], filter: LibraryFilter): StackRoot | undefined {
  let best: StackRoot | undefined;
  let most = -1;
  for (const r of roots.slice(0, 60)) {
    const count = (n: StackNode): number => 1 + n.kids.reduce((sum, k) => sum + count(k), 0);
    const c = count(renderStack(s, index, r.id, filter).tree);
    if (c > most) [best, most] = [r, c];
  }
  return best;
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
