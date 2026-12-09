import type { GraphNode, Snapshot } from "@rae/schema";
import type { ReactNode } from "react";
import { CHANGE_LETTER, CHANGE_WORD, changeOf } from "../../lib/diff.ts";
import { displayName } from "../../lib/displayName.ts";
import { useExplorer } from "../../store.ts";

/** A start's tab label: `<Name />` for a component, a route's URL, an entry file by its path. */
function startLabel(el: GraphNode): string {
  if (el.kind === "component") return `<${displayName(el)} />`;
  if (el.kind === "module") return el.filePath.replace(/^src\//, "");
  return displayName(el);
}

/**
 * The starts opened in tabs (store `treePins`, per project; `treeTab` the one shown), shared by the
 * Render tree and the Call tree: All, then each tab (its letter when it changed; ✕ or a middle click
 * closes it). `allLabel` names the first tab; `tools` go on the right.
 */
export function StartTabs({ snapshot, pins, active, allLabel = "All", tools }: { snapshot: Snapshot; pins: string[]; active?: string; allLabel?: string; tools?: ReactNode }) {
  const diffOverlay = useExplorer((s) => s.diffOverlay);
  return (
    <div className="rae-rtree__tabs">
      <div className="rae-rtree__tablist" role="tablist" aria-label="Starts">
        <button type="button" role="tab" aria-selected={!active} className="rae-rtree__tab" onClick={() => useExplorer.getState().setTreeTab(undefined)}>
          {allLabel}
        </button>
        {pins.map((id) => {
          const el = snapshot.nodes[id]!;
          const change = diffOverlay ? changeOf(snapshot, id) : undefined;
          const label = startLabel(el);
          const close = () => snapshot.rootDir && useExplorer.getState().unpinTreeStart(snapshot.rootDir, id);
          return (
            <span
              key={id}
              role="tab"
              aria-selected={active === id}
              className="rae-rtree__tab"
              data-change={change}
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => e.button === 1 && close()}
            >
              <button type="button" className="rae-rtree__tab-open" title={`${label} — middle click closes`} onClick={() => useExplorer.getState().setTreeTab(id)}>
                <span className="rae-rtree__tab-name">{label}</span>
                {change && (
                  <span className="rae-stack__change" data-change={change} title={`${CHANGE_WORD[change]} in this diff`}>
                    {CHANGE_LETTER[change]}
                  </span>
                )}
              </button>
              <button type="button" className="rae-rtree__tab-close" aria-label={`Close ${label}`} title="Close" onClick={close}>
                ✕
              </button>
            </span>
          );
        })}
      </div>
      {tools && <div className="rae-rtree__tools">{tools}</div>}
    </div>
  );
}
