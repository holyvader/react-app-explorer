import { SearchInput, Select } from "@rae/design-system";
import { useEffect, useMemo, useRef, useState } from "react";
import { type LedgerRow, ledgerRows, type LedgerSort, sortLedger } from "../../graph/ledger.ts";
import { stackRoots, stacksReaching } from "../../graph/renderStack.ts";
import { changeOf, isComparison } from "../../lib/diff.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { showDetails } from "./showDetails.ts";
import { ChangeLetter, CodeActions } from "./ViewParts.tsx";
import "./views.css";

/** Rows drawn before "Show all" (big apps have thousands). */
const FIRST = 200;

/**
 * Settings → View → Ledger: every element once in a sortable table — what it is, where it runs, how
 * many elements use it and it uses, how many routes' render stacks hold it. A row shows the
 * element's details (Uses / Used by are there).
 */
export function LedgerView() {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const selectedId = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [sort, setSort] = useState<LedgerSort>({ key: "usedBy", dir: -1 });
  const [all, setAll] = useState(false);
  const [changedOnly, setChangedOnly] = useState(false);
  const overlay = useExplorer((s) => s.diffOverlay);
  const comparing = !!snapshot && isComparison(snapshot) && overlay;

  // a tree click lands here: a folder or a file filters to what's in it; an element hidden by the
  // filters clears them; the rows all show, and its row is scrolled to (below)
  const focus = useExplorer((s) => s.viewFocus);
  const [seen, setSeen] = useState(focus?.n);
  if (focus && focus.n !== seen && snapshot) {
    setSeen(focus.n);
    const n = snapshot.nodes[focus.id];
    if (focus.id.startsWith("dir:")) setQuery(`${focus.id.slice(4)}/`);
    else if (n?.kind === "module") setQuery(n.filePath);
    else setQuery("");
    setKind("");
    setChangedOnly(false);
    setAll(true);
  }

  const { rows, byRoute } = useMemo(() => {
    if (!snapshot || !index) return { rows: [] as LedgerRow[], byRoute: true };
    const reach = stacksReaching(snapshot, index, filter);
    const byRoute = stackRoots(snapshot, index, filter).some((r) => snapshot.nodes[r.id]?.kind === "route");
    return { rows: ledgerRows(snapshot, index, filter, reach), byRoute };
  }, [snapshot, index, filter]);
  const kinds = useMemo(() => [...new Set(rows.map((r) => r.kind))], [rows]);
  const list = useMemo(() => {
    const term = query.trim().toLowerCase();
    return sortLedger(
      rows.filter((r) => (!kind || r.kind === kind) && (!changedOnly || !!changeOf(snapshot ?? undefined, r.id)) && (!term || r.name.toLowerCase().includes(term) || r.file.toLowerCase().includes(term))),
      sort,
    );
  }, [rows, query, kind, sort, changedOnly, snapshot]);
  const table = useRef<HTMLTableElement>(null);
  const scrolled = useRef(focus?.n);
  useEffect(() => {
    if (!focus || focus.n === scrolled.current) return;
    const row = table.current?.querySelector<HTMLElement>('tr[aria-selected="true"]');
    if (!row) return;
    scrolled.current = focus.n;
    row.scrollIntoView({ block: "center" });
  }, [focus, list]);
  const max = useMemo(() => ({ usedBy: Math.max(1, ...rows.map((r) => r.usedBy)), uses: Math.max(1, ...rows.map((r) => r.uses)) }), [rows]);
  if (!snapshot) return null;

  const shown = all ? list : list.slice(0, FIRST);
  // a file picked in the tree: its declarations' rows marked
  const picked = selectedId ? snapshot.nodes[selectedId] : undefined;
  const fileOf = picked?.kind === "module" ? picked.filePath : undefined;
  const head = (key: keyof LedgerRow, label: string, numeric = false, className?: string) => (
    <th
      className={className}
      aria-sort={sort.key === key ? (sort.dir > 0 ? "ascending" : "descending") : undefined}
      onClick={() => setSort({ key, dir: sort.key === key ? (-sort.dir as 1 | -1) : numeric ? -1 : 1 })}
    >
      {label}
    </th>
  );
  return (
    <div className="rae-view rae-ledger" aria-label="Ledger">
      <div className="rae-view__bar rae-ledger__tools">
        <div className="rae-ledger__search">
          <SearchInput value={query} onValueChange={setQuery} placeholder="Filter by name or file" aria-label="Filter the ledger" size="sm" />
        </div>
        <Select value={kind} onValueChange={setKind} label="Kind" size="sm" width="190px" options={[{ value: "", label: `All kinds (${rows.length})` }, ...kinds.map((k) => ({ value: k, label: `${KIND_META[k].label} (${rows.filter((r) => r.kind === k).length})` }))]} />
        {comparing && (
          <button type="button" className="rae-view__chip" aria-pressed={changedOnly} onClick={() => setChangedOnly(!changedOnly)}>
            Changed only
          </button>
        )}
        <span className="rae-view__summary">
          {list.length} of {rows.length} elements
        </span>
      </div>
      <div className="rae-view__scroll">
        <table className="rae-ledger__table" ref={table}>
          <thead>
            <tr>
              {head("name", "Element")}
              {head("kind", "Kind", false, "rae-ledger__wide")}
              {head("file", "File", false, "rae-ledger__wide")}
              {head("side", "Runs on")}
              {head("usedBy", "Used by", true)}
              {head("uses", "Uses", true)}
              {head("routes", byRoute ? "Routes" : "Entry points", true)}
              <th aria-label="Code" />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const Icon = KIND_META[r.kind].icon;
              return (
                <tr key={r.id} data-kind={r.kind} aria-selected={r.id === selectedId || (!!fileOf && r.file === fileOf)} onClick={() => showDetails(r.id)}>
                  <td className="rae-ledger__name">
                    <Icon size={13} />
                    <span>{r.name}</span>
                    {comparing && <ChangeLetter id={r.id} />}
                  </td>
                  <td className="rae-ledger__wide">{KIND_META[r.kind].label}</td>
                  <td className="rae-ledger__wide rae-ledger__file" title={r.file}>
                    {/* cut from the left: the file name is what tells them apart */}
                    <bdi>{r.file}</bdi>
                  </td>
                  <td>{r.side && <span className="rae-ledger__side" data-side={r.side}>{r.side}</span>}</td>
                  <td>
                    <span className="rae-ledger__bar">
                      <i style={{ width: (r.usedBy / max.usedBy) * 64 }} />
                      {r.usedBy}
                    </span>
                  </td>
                  <td>
                    <span className="rae-ledger__bar rae-ledger__bar--out">
                      <i style={{ width: (r.uses / max.uses) * 64 }} />
                      {r.uses}
                    </span>
                  </td>
                  <td className="rae-ledger__num">{r.routes || ""}</td>
                  <td className="rae-ledger__code">
                    <CodeActions id={r.id} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {shown.length < list.length && (
          <button type="button" className="rae-view__chip rae-ledger__more" onClick={() => setAll(true)}>
            Show all {list.length} elements
          </button>
        )}
      </div>
    </div>
  );
}
