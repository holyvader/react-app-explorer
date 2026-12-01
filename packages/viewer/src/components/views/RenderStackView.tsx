import type { GraphNode } from "@rae/schema";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { biggestRoot, renderStack, STACK_LIMIT, type StackNode, stackRoots } from "../../graph/renderStack.ts";
import { boundaryOf } from "../../lib/boundary.ts";
import { summarize } from "../../lib/conditions.ts";
import { changeOf } from "../../lib/diff.ts";
import { displayName } from "../../lib/displayName.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { showDetails } from "./showDetails.ts";
import { CodeActions } from "./ViewParts.tsx";
import "./views.css";

interface Block {
  node: StackNode;
  /** Where it sits in the whole stack: child indexes from its top (its key, so a zoom slides it into place). */
  path: number[];
  el?: GraphNode;
  x: number;
  y: number;
  w: number;
  /** Client code starting here: a client element under a server one. */
  crosses: boolean;
}

const ROW = 46;

/**
 * Settings → View → Render stack: one entry point (a route, or a component nothing renders) as an
 * icicle — its layouts, page and everything under them, a row per level; width is how many leaves
 * sit under a block, colour where it runs, hatching a conditional render, a bar where client code
 * starts. A click shows the element's details and zooms into its block: the stack from it down,
 * a breadcrumb back up (its top block, or Esc, goes up a level).
 */
export function RenderStackView() {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const picked = useExplorer((s) => s.stackRoot);
  const selectedId = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const diffOverlay = useExplorer((s) => s.diffOverlay);
  const focus = useExplorer((s) => s.viewFocus);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const roots = useMemo(() => (snapshot && index ? stackRoots(snapshot, index, filter) : []), [snapshot, index, filter]);
  // until one is picked: the entry point with the most under it
  const first = useMemo(() => (snapshot && index ? biggestRoot(snapshot, index, roots, filter) : undefined), [snapshot, index, roots, filter]);
  const current = roots.find((r) => r.id === picked) ?? first;
  const stack = useMemo(() => (snapshot && index && current ? renderStack(snapshot, index, current.id, filter) : undefined), [snapshot, index, current, filter]);

  // zoomed into a block: its path from the top of this entry point's stack (another entry point, or a
  // tree click landing here, starts from the top again)
  const [zoom, setZoom] = useState<{ root?: string; path: number[] }>({ path: [] });
  const [seenFocus, setSeenFocus] = useState(focus?.n);
  if (focus && focus.n !== seenFocus) {
    setSeenFocus(focus.n);
    if (zoom.path.length) setZoom({ path: [] });
  }
  const { top, trail } = useMemo(() => {
    const trail: { node: StackNode; path: number[] }[] = [];
    let node = stack?.tree;
    const path = zoom.root === current?.id ? zoom.path : [];
    for (let i = 0; node && i < path.length; i++) {
      const next: StackNode | undefined = node.kids[path[i]!];
      if (!next) break;
      trail.push({ node, path: path.slice(0, i) });
      node = next;
    }
    return { top: node && { node, path: path.slice(0, trail.length) }, trail };
  }, [stack, zoom, current]);
  const zoomTo = (path: number[]) => setZoom({ root: current?.id, path });

  // the drawing's width follows its box
  // (a callback ref: the box comes and goes with the empty state)
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!box) return;
    const ro = new ResizeObserver(() => setWidth(box.clientWidth));
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);

  const { blocks, depth } = useMemo(() => {
    const out: Block[] = [];
    let deepest = 0;
    if (!top || !snapshot || width <= 0) return { blocks: out, depth: 0 };
    const unit = width / top.node.leaves;
    const place = (n: StackNode, path: number[], x: number, d: number, parent?: GraphNode) => {
      const el = snapshot.nodes[n.id];
      deepest = Math.max(deepest, d + 1);
      out.push({ node: n, path, el, x, y: d, w: n.leaves * unit, crosses: !!el && boundaryOf(el) === "client" && (!parent || boundaryOf(parent) !== "client") && el.kind !== "external" });
      let left = x;
      n.kids.forEach((k, i) => {
        place(k, [...path, i], left, d + 1, el);
        left += k.leaves * unit;
      });
    };
    const above = trail.at(-1)?.node;
    place(top.node, top.path, 0, 0, above ? snapshot.nodes[above.id] : undefined);
    return { blocks: out, depth: deepest };
  }, [top, trail, snapshot, width]);

  // the shown element (from the tree, or picked here): its blocks marked — a file's are its declarations'
  const marks = (b: Block) => !!selectedId && (b.node.id === selectedId || b.el?.moduleId === selectedId);
  // a tree click lands here: its block scrolled into sight
  const plot = useRef<HTMLDivElement | null>(null);
  const scrolled = useRef(focus?.n);
  useEffect(() => {
    if (!focus || focus.n === scrolled.current) return;
    const el = plot.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!el) return;
    scrolled.current = focus.n;
    el.scrollIntoView({ block: "nearest", inline: "center" });
  }, [focus, blocks]);

  if (!snapshot) return null;
  if (!current)
    return (
      <div className="rae-view rae-view--empty">
        <p>Nothing renders anything here: no routes with a page, and no component renders another.</p>
      </div>
    );

  const starts = [...new Set(blocks.filter((b) => b.crosses).map((b) => displayName(b.el!)))];
  const actions = [...new Set(blocks.filter((b) => b.el?.kind === "serverAction").map((b) => displayName(b.el!)))];
  const client = blocks.filter((b) => b.el && boundaryOf(b.el) === "client").length;
  // asked for from the tree, but no route renders it
  const missing = focus && focus.id === selectedId && !focus.id.startsWith("dir:") && !blocks.some(marks) ? snapshot.nodes[focus.id] : undefined;
  const nameOf = (n: StackNode) => {
    const el = snapshot.nodes[n.id];
    return el ? (el.kind === "external" ? el.name.replace(/^next\//, "") : displayName(el)) : n.id;
  };
  // a click: its details, and the stack from it (its top block: a level up)
  const pick = (b: Block) => {
    if (b.el && b.el.kind !== "external") showDetails(b.el.id);
    if (b.y === 0) {
      if (b.path.length) zoomTo(b.path.slice(0, -1));
    } else if (b.node.kids.length) zoomTo(b.path);
  };
  const open = (e: KeyboardEvent, b: Block) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick(b);
    }
  };
  return (
    <div
      className="rae-view rae-stack"
      aria-label="Render stack"
      onKeyDown={(e) => {
        // Esc: a level up when zoomed
        if (e.key === "Escape" && top?.path.length) {
          e.stopPropagation();
          zoomTo(top.path.slice(0, -1));
        }
      }}
    >
      <div className="rae-view__bar">
        <div className="rae-stack__roots" role="radiogroup" aria-label={roots.some((r) => r.rendering !== undefined || r.label.startsWith("/")) ? "Route" : "Component"}>
          {roots.map((r) => (
            <button key={r.id} type="button" role="radio" aria-checked={r.id === current.id} className="rae-view__chip" onClick={() => useExplorer.getState().setStackRoot(r.id)}>
              {r.label}
            </button>
          ))}
        </div>
        <p className="rae-view__summary">
          <b>{top && top.path.length ? nameOf(top.node) : current.label}</b>: {client} of {blocks.length} blocks run on the client
          {starts.length ? <> · client code starts at <b>{starts.join(", ")}</b></> : " · all on the server"}
          {actions.length ? <> · calls <b>{actions.join(", ")}</b></> : null}
          {current.rendering ? <> · {current.rendering}</> : null}
          {stack?.truncated ? <> · cut at {STACK_LIMIT} blocks</> : null}
          {" · click a block to zoom in"}
        </p>
        {trail.length > 0 && top && (
          <nav className="rae-stack__crumbs" aria-label="Zoomed into">
            {trail.map((t, i) => (
              <span key={i}>
                <button type="button" className="rae-stack__crumb" onClick={() => zoomTo(t.path)}>
                  {i === 0 ? current.label : nameOf(t.node)}
                </button>
                <span aria-hidden> › </span>
              </span>
            ))}
            <b aria-current="location">{nameOf(top.node)}</b>
          </nav>
        )}
        {missing && (
          <p className="rae-view__note" role="status">
            <b>{displayName(missing)}</b> isn't in any {roots.some((r) => snapshot.nodes[r.id]?.kind === "route") ? "route's" : "entry point's"} render tree: its details are on the right.
          </p>
        )}
      </div>
      <div className="rae-view__scroll">
        <div
          className="rae-stack__plot"
          ref={(el) => {
            plot.current = el;
            setBox(el);
          }} style={{ height: `calc(${depth * ROW}px * var(--rae-text-scale, 1))` }}>
          {blocks.map((b) => {
            const el = b.el;
            const name = nameOf(b.node);
            const cond = b.node.via === "renders" ? summarize(b.node.conditions) : undefined;
            const role = el?.nextRole ?? (el?.kind === "serverAction" ? "server action" : undefined);
            const zoomHint = b.y === 0 ? (b.path.length ? "click: a level up" : undefined) : b.node.kids.length ? "click: zoom in" : undefined;
            const tip = [name, el ? KIND_META[el.kind].label.toLowerCase() : "", el && boundaryOf(el), role !== "server action" ? role : undefined, cond ? `rendered ${cond}` : undefined, zoomHint].filter(Boolean).join(" · ");
            return (
              <div
                key={b.path.join(".")}
                role="button"
                tabIndex={0}
                className="rae-stack__block"
                data-kind={el?.kind}
                data-side={el ? (el.kind === "external" ? "library" : (boundaryOf(el) ?? "server")) : undefined}
                data-cond={cond ? "" : undefined}
                data-crosses={b.crosses ? "" : undefined}
                data-change={diffOverlay ? changeOf(snapshot, b.node.id) : undefined}
                aria-current={marks(b) || undefined}
                title={tip}
                style={{ left: b.x, width: Math.max(1, b.w - 2), top: `calc(${b.y * ROW}px * var(--rae-text-scale, 1))` }}
                onClick={() => pick(b)}
                onKeyDown={(e) => open(e, b)}
              >
                {b.w > 36 && <span className="rae-stack__name">{name}</span>}
                {b.w > 90 && role && <span className="rae-stack__role">{role}</span>}
                {/* the code dialog from here: code, or what changed */}
                {b.w > 150 && el && <CodeActions id={el.id} />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
