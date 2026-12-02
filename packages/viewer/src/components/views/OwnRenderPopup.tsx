import { Popover } from "@rae/design-system";
import { IconChevronDown, IconChevronRight } from "@rae/design-system/icons";
import type { GraphNode } from "@rae/schema";
import { useState } from "react";
import type { StackNode } from "../../graph/renderStack.ts";
import { formatCondition } from "../../lib/conditions.ts";
import { displayName } from "../../lib/displayName.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { useExplorer } from "../../store.ts";
import { showDetails } from "./showDetails.ts";

/** Levels open when the popup opens. */
const OPEN_LEVELS = 1;

export interface OwnRender {
  at: { x: number; y: number };
  /** The component whose render it is. */
  owner: StackNode;
  /** What it renders itself (not what the call handed it). */
  own: StackNode[];
}

/**
 * The render tree's "as written" mode: a component handed JSX shows that JSX under its row; what it
 * renders itself — its implementation — opens here, from the icon by its name, as a small tree (a
 * click on an element shows its details, the chevron opens it).
 */
export function OwnRenderPopup({ value, onClose }: { value: OwnRender | undefined; onClose: () => void }) {
  const snapshot = useExplorer((s) => s.snapshot);
  if (!snapshot) return null;
  const owner = value ? snapshot.nodes[value.owner.id] : undefined;
  return (
    <Popover open={!!value} onOpenChange={(o) => !o && onClose()} at={value?.at ?? null} placement="bottom-start" label="Its own render" width="420px">
      {value && (
        <div className="rae-ownrender">
          <div className="rae-ownrender__head">
            <span className="rae-rtree__name">
              <span className="rae-jsx">&lt;</span>
              {value.owner.tag ?? (owner ? displayName(owner) : value.owner.id)}
              <span className="rae-jsx"> /&gt;</span>
            </span>
            <span className="rae-ownrender__what">renders itself</span>
          </div>
          <div className="rae-ownrender__list" role="tree" aria-label="Its own render">
            {value.own.map((n, i) => (
              <Item key={i} node={n} depth={0} nodes={snapshot.nodes} />
            ))}
          </div>
        </div>
      )}
    </Popover>
  );
}

function Item({ node, depth, nodes }: { node: StackNode; depth: number; nodes: Record<string, GraphNode | undefined> }) {
  const [open, setOpen] = useState(depth < OPEN_LEVELS - 1);
  const el = nodes[node.id];
  const conds = node.via === "renders" ? (node.conditions ?? []) : [];
  const prop = conds.find((c) => c.kind === "prop")?.expr;
  const when = conds.filter((c) => c.kind !== "prop").map(formatCondition).join(" ∧ ");
  const tag = node.tag;
  const jsx = el?.kind === "component" || !!tag;
  const name = tag ?? (el ? (el.kind === "external" ? el.name : displayName(el)) : node.id);
  const Icon = el && !jsx ? KIND_META[el.kind].icon : undefined;
  return (
    <div role="treeitem" aria-expanded={node.kids.length ? open : undefined}>
      {when && (
        <div className="rae-ownrender__when" style={{ paddingLeft: 22 + depth * 16 }}>
          ◇ {when.length > 60 ? `${when.slice(0, 59)}…` : when}
        </div>
      )}
      <div className="rae-ownrender__row" data-kind={el?.kind} style={{ paddingLeft: 4 + depth * 16 }} title={el?.filePath}>
        <button type="button" className="rae-ownrender__chev" aria-label={open ? "Close" : "Open"} disabled={!node.kids.length} onClick={() => setOpen(!open)}>
          {node.kids.length ? open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} /> : null}
        </button>
        <button
          type="button"
          className="rae-ownrender__name"
          onClick={() => {
            if (!el || el.kind === "external") return;
            useExplorer.getState().setDetailsOpen(true);
            showDetails(el.id);
          }}
          onDoubleClick={() => node.kids.length && setOpen(!open)}
        >
          {Icon && <Icon size={12} aria-hidden />}
          {prop && <span className="rae-rtree__prop">{`{${prop}}`}</span>}
          <span className="rae-rtree__name">
            {jsx ? (
              <>
                <span className="rae-jsx">&lt;</span>
                {name}
                <span className="rae-jsx"> /&gt;</span>
              </>
            ) : (
              name
            )}
          </span>
          {tag && el && el.kind !== "component" && <span className="rae-ownrender__pkg">{el.kind === "external" ? el.name : el.filePath.split("/").pop()}</span>}
        </button>
      </div>
      {open && node.kids.map((k, i) => <Item key={i} node={k} depth={depth + 1} nodes={nodes} />)}
    </div>
  );
}
