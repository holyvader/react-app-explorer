import type { ApiCall, GraphNode, HookUsage, Snapshot } from "@rae/schema";
import { contextOfCall, contextUses } from "../lib/contexts.ts";
import type { GraphIndex } from "./relations.ts";

/**
 * The call tree view (components/views/CallTreeView.tsx): what an element calls — its hooks, the
 * functions and server actions it invokes — down to where it talks to an API, which is a leaf: the
 * API may be another repo, another language, so nothing behind it is followed. React Query data
 * shows on the way: a query's key, what a mutation invalidates and which queries (and their
 * readers) that refreshes; so do the React contexts it reads (`useContext(X)`, `use(XContext)`), with
 * who provides them. Pure: tested in test/callTree.test.ts.
 */
/** Where a call is: the caller (its file) and the line. */
export interface CallSite {
  from: string;
  line: number;
}

export type CallRow =
  | { kind: "el"; id: string; via: "hook" | "call" | "action"; kids: CallRow[]; site?: CallSite }
  | { kind: "api"; call: ApiCall; owner: string }
  | { kind: "invalidates"; key: string[]; owner: string; kids: CallRow[] }
  | { kind: "query"; id: string; key: string[]; readers: string[]; line: number }
  | { kind: "context"; name: string; owner: string; providers: string[]; line?: number }
  /** A library's hook or function it calls (`useParams` from the router, `queryOptions`…); `lib`: the package's node, if known. */
  | { kind: "lib"; name: string; lib?: string; via: "hook" | "call"; owner: string; line?: number }
  | { kind: "helpers"; ids: string[] };

/** Boundaries only: hooks, server actions and what touches data (an API, a query, an invalidation); the pure helpers between them fold. All: every call. */
export type CallMode = "boundaries" | "all";

const CALLS: Record<string, "hook" | "call" | "action"> = { usesHook: "hook", invokes: "call", invokesAction: "action" };
const MAX_DEPTH = 14;
/** React's own: every component uses them, they'd only crowd the tree. */
const COMMON_LIBS = /^(react|react-dom|react-dom\/client|react\/jsx-runtime)$/;
const COMMON_HOOKS = new Set(["useState", "useEffect", "useLayoutEffect", "useInsertionEffect", "useMemo", "useCallback", "useRef", "useReducer", "useContext", "useId", "useTransition", "useDeferredValue", "useImperativeHandle", "useSyncExternalStore", "useDebugValue", "useOptimistic", "useActionState", "useFormStatus", "use"]);
const MAX_ROWS = 3000;

/** A library's hook worth a row: not React's own (useState…), not a context read (a CONTEXT row), not the project's (a call). */
function isLibraryHook(s: Snapshot, h: HookUsage): boolean {
  const target = h.targetId ? s.nodes[h.targetId] : undefined;
  if ((target && target.kind !== "external") || contextOfCall(h)) return false;
  if (target && COMMON_LIBS.test(target.name)) return false;
  return !(COMMON_HOOKS.has(h.hook.split(".").pop()!) && !target);
}

/** What can have a call tree: something that calls. */
export const CALLERS = new Set(["component", "hook", "function", "serverAction"]);

/**
 * Whether an element (or a file: any of its declarations, or its module-level code) has a call tree
 * to show — a call, a context read, an API call, an invalidation, a library's hook or function.
 * Cheap: one level, no tree built (the file tree greys out the rest in the call tree view).
 */
export function hasCallTree(s: Snapshot, index: GraphIndex, id: string): boolean {
  const n = s.nodes[id];
  if (!n) return false;
  const own = (x: GraphNode) =>
    calleesOf(s, index, x.id).length > 0 ||
    !!x.apiCalls?.length ||
    !!x.invalidatesQueries?.length ||
    !!x.hooksUsed?.some((h) => contextOfCall(h) || isLibraryHook(s, h)) ||
    !!x.libraryCalls?.some((c) => !COMMON_LIBS.test(s.nodes[c.lib]?.name ?? ""));
  if (n.kind === "module") return own(n) || (index.out.get(n.id) ?? []).some((e) => e.kind === "declares" && s.nodes[e.to] && CALLERS.has(s.nodes[e.to]!.kind) && own(s.nodes[e.to]!));
  return CALLERS.has(n.kind) && own(n);
}

/** Whether an element is a stop worth showing on its own: a hook, a server action, or anything that touches data. */
export function isBoundary(n: GraphNode | undefined): boolean {
  if (!n) return false;
  return n.kind === "hook" || n.kind === "serverAction" || !!n.apiCalls?.length || !!n.queries?.length || !!n.invalidatesQueries?.length;
}

/** What it calls (the project's own: hooks, functions, server actions; not libraries, not types), in source order. */
export function calleesOf(s: Snapshot, index: GraphIndex, id: string): { id: string; via: "hook" | "call" | "action"; line?: number }[] {
  const seen = new Set<string>();
  const out: { id: string; via: "hook" | "call" | "action"; line?: number }[] = [];
  for (const e of index.out.get(id) ?? []) {
    const via = CALLS[e.kind];
    const to = s.nodes[e.to];
    if (!via || !to || seen.has(e.to) || to.kind === "external" || to.kind === "type" || to.kind === "module") continue;
    seen.add(e.to);
    out.push({ id: e.to, via, line: e.line });
  }
  return out;
}

/** Who calls it: the elements using it as a hook or invoking it. */
export function callersOf(s: Snapshot, index: GraphIndex, id: string): string[] {
  const seen = new Set<string>();
  for (const e of index.in.get(id) ?? []) if (CALLS[e.kind] && s.nodes[e.from] && s.nodes[e.from]!.kind !== "module" && !seen.has(e.from)) seen.add(e.from);
  return [...seen];
}

/** A key prefix matches a query's key: each part equal, or either a variable (`{x}`). */
export function keyMatches(prefix: string[], key: string[]): boolean {
  if (prefix.length > key.length) return false;
  return prefix.every((p, i) => p === key[i] || p.startsWith("{") || key[i]!.startsWith("{"));
}

/** The queries an invalidated key refreshes, each with the elements reading it (its definer's callers). */
function refreshed(s: Snapshot, index: GraphIndex, key: string[]): CallRow[] {
  const rows: CallRow[] = [];
  for (const n of Object.values(s.nodes)) {
    for (const q of n.queries ?? []) {
      if (q.kind === "query" && q.key && keyMatches(key, q.key)) rows.push({ kind: "query", id: n.id, key: q.key, readers: callersOf(s, index, n.id), line: q.line });
    }
  }
  return rows;
}

/** The call tree under an element. */
export function callTree(s: Snapshot, index: GraphIndex, rootId: string, mode: CallMode): { rows: CallRow[]; truncated: boolean } {
  let count = 0;
  let truncated = false;
  const grow = (id: string, path: ReadonlySet<string>, depth: number): CallRow[] => {
    const n = s.nodes[id];
    const rows: CallRow[] = [];
    if (!n || path.has(id) || depth > MAX_DEPTH) return rows;
    const next = new Set(path).add(id);
    // what it reads itself: React contexts (a context read through a hook shows under that hook)
    const read = new Set<string>();
    for (const h of n.hooksUsed ?? []) {
      const name = contextOfCall(h);
      if (!name || read.has(name)) continue;
      read.add(name);
      rows.push({ kind: "context", name, owner: id, providers: contextUses(s).get(name)?.providers ?? [], line: h.loc?.line });
    }
    // what it does with data itself: its API calls (leaves), what it invalidates
    for (const call of n.apiCalls ?? []) rows.push({ kind: "api", call, owner: id });
    for (const key of n.invalidatesQueries ?? []) rows.push({ kind: "invalidates", key, owner: id, kids: refreshed(s, index, key) });
    // libraries' hooks and functions it calls (leaves: a library isn't followed), React's own left out
    const libs = new Set<string>();
    const lib = (name: string, libId: string | undefined, via: "hook" | "call", line?: number) => {
      const pkg = libId ? s.nodes[libId] : undefined;
      if ((pkg && COMMON_LIBS.test(pkg.name)) || libs.has(name)) return;
      libs.add(name);
      rows.push({ kind: "lib", name, lib: libId, via, owner: id, line });
    };
    // (the project's own hooks are calls, rows of their own; a context read is a CONTEXT row)
    for (const h of n.hooksUsed ?? []) if (isLibraryHook(s, h)) lib(h.hook, h.targetId, "hook", h.loc?.line);
    for (const c of n.libraryCalls ?? []) lib(c.name, c.lib, "call", c.line);
    const helpers: string[] = [];
    const add = (to: string, via: "hook" | "call" | "action", site?: CallSite) => {
      if (++count > MAX_ROWS) {
        truncated = true;
        return;
      }
      rows.push({ kind: "el", id: to, via, kids: grow(to, next, depth + 1), site });
    };
    for (const c of calleesOf(s, index, id)) {
      if (mode === "all" || isBoundary(s.nodes[c.id])) {
        add(c.id, c.via, c.line ? { from: id, line: c.line } : undefined);
        continue;
      }
      // a pure helper: the boundaries under it (through other helpers) lifted here, the helpers counted
      const stack = [c.id];
      const passed = new Set<string>();
      while (stack.length) {
        const h = stack.pop()!;
        if (passed.has(h) || next.has(h)) continue;
        passed.add(h);
        helpers.push(h);
        for (const d of calleesOf(s, index, h)) {
          if (isBoundary(s.nodes[d.id])) {
            // (called inside the helper: that's where its line is)
            if (!rows.some((r) => r.kind === "el" && r.id === d.id)) add(d.id, d.via, d.line ? { from: h, line: d.line } : undefined);
          } else stack.push(d.id);
        }
      }
    }
    if (helpers.length) rows.push({ kind: "helpers", ids: [...new Set(helpers)] });
    return rows;
  };
  const rows = grow(rootId, new Set(), 0);
  return { rows, truncated };
}
