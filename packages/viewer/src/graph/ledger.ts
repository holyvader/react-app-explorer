import type { NodeKind, Snapshot } from "@rae/schema";
import { boundaryOf } from "../lib/boundary.ts";
import { displayName } from "../lib/displayName.ts";
import { isFiltered, type LibraryFilter } from "./packages.ts";
import type { GraphIndex } from "./relations.ts";

/**
 * The ledger (components/views/LedgerView.tsx): every element once — components, hooks,
 * functions, server actions, types — with how many elements use it, how many it uses, and how
 * many entry points' render stacks hold it. Structure edges (declares, route files, route tree)
 * don't count. Pure: tested in test/ledger.test.ts.
 */
export interface LedgerRow {
  id: string;
  name: string;
  kind: NodeKind;
  file: string;
  side: string;
  usedBy: number;
  uses: number;
  routes: number;
}

const STRUCTURE = new Set(["declares", "routeFile", "routeChild"]);
const LISTED = new Set<NodeKind>(["component", "hook", "function", "serverAction", "type"]);

export function ledgerRows(s: Snapshot, index: GraphIndex, filter: LibraryFilter, reach: ReadonlyMap<string, ReadonlySet<string>>): LedgerRow[] {
  const counted = (ids: string[]) => new Set(ids.filter((id) => !isFiltered(s.nodes[id], filter))).size;
  return Object.values(s.nodes)
    .filter((n) => LISTED.has(n.kind) && !isFiltered(n, filter))
    .map((n) => ({
      id: n.id,
      name: displayName(n),
      kind: n.kind,
      file: n.filePath,
      side: boundaryOf(n) ?? "",
      usedBy: counted((index.in.get(n.id) ?? []).filter((e) => !STRUCTURE.has(e.kind)).map((e) => e.from)),
      uses: counted((index.out.get(n.id) ?? []).filter((e) => !STRUCTURE.has(e.kind)).map((e) => e.to)),
      routes: reach.get(n.id)?.size ?? 0,
    }));
}

export type LedgerSort = { key: keyof LedgerRow; dir: 1 | -1 };

/** The ledger's order: by the chosen column, ties by weight (most used, then most routes), then name. */
export function sortLedger(rows: LedgerRow[], sort: LedgerSort): LedgerRow[] {
  const weight = (a: LedgerRow, b: LedgerRow) => b.usedBy - a.usedBy || b.routes - a.routes || a.name.localeCompare(b.name);
  return [...rows].sort((a, b) => {
    const x = a[sort.key], y = b[sort.key];
    const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return c * sort.dir || weight(a, b);
  });
}
