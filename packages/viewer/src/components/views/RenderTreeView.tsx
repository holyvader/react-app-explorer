import { ActionIconButton } from "@rae/design-system";
import { IconBack, IconChevronDown, IconChevronRight, IconChevronsDown, IconChevronsUp, IconExternal, IconForward, IconSelect } from "@rae/design-system/icons";
import type { GraphNode } from "@rae/schema";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { badgesOf, biggestRoot, renderStack, STACK_LIMIT, type StackBadge, type StackNode, stackRoots } from "../../graph/renderStack.ts";
import { boundaryOf } from "../../lib/boundary.ts";
import { formatCondition } from "../../lib/conditions.ts";
import { CHANGE_LETTER, CHANGE_WORD, changeOf } from "../../lib/diff.ts";
import { displayName } from "../../lib/displayName.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { goBack, goForward } from "../../lib/selectionHistory.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { showDetails } from "./showDetails.ts";
import { CodeActions } from "./ViewParts.tsx";
import "./views.css";

/** Levels open at first in a big tree (the entry point, its layouts and page, and a level under them); a tree of up to `OPEN_ALL` elements opens whole. */
const OPEN_DEPTH = 4;
const OPEN_ALL = 80;
/** Characters of a condition on a row before "…" (the whole of it in the row's tooltip). */
const COND_MAX = 60;
const BADGE_MARK: Record<StackBadge["kind"], string> = { function: "ƒ", type: "{}", hook: "⚓" };

/** A line under which siblings sharing a condition sit: not an element, not focusable. */
interface WhenRow {
  kind: "when";
  key: string;
  depth: number;
  text: string;
}

interface ElRow {
  kind: "el";
  node: StackNode;
  /** Child indexes from the top of the place shown: its key. */
  key: string;
  depth: number;
  el?: GraphNode;
  /** Something of the project's under it: it opens. A component rendering only libraries doesn't. */
  branch: boolean;
  /** What it renders when that's only libraries: chips after its name, no rows. */
  libs?: GraphNode[];
  /** What its condition adds to its parent's (and to the ◇ line it's under), if anything. */
  extra?: string;
  /** Where it runs, when that's not where its parent runs (a client boundary): only then a chip. */
  side?: string;
}

type Row = ElRow | WhenRow;

const keyOf = (path: readonly number[]) => path.join(".");

/**
 * The toolbar's View → Render tree: the same entry points, places, Back / Forward, tree-following,
 * badges and diff marks as the render stack (they share `stackPlace`), drawn as an indented tree like
 * the details' "Render tree": a row per element (its kind's icon, `<Name />` — in the diff colour with
 * its letter when changed — its role, where it runs, what it uses as counts), branches folded below
 * `OPEN_DEPTH`. Quiet by design: a row shows only what its condition adds to its parent's; siblings
 * under the same condition sit under one dim "◇ condition" line; a component rendering only libraries
 * shows them as chips and doesn't open. A click
 * shows the element's details; the chevron (or → / ←) opens and closes a branch.
 */
export function RenderTreeView() {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const place = useExplorer((s) => s.stackPlace);
  const canBack = useExplorer((s) => s.stackPast.length > 0);
  const canForward = useExplorer((s) => s.stackFuture.length > 0);
  const selectedId = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const diffOverlay = useExplorer((s) => s.diffOverlay);
  const focus = useExplorer((s) => s.viewFocus);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const roots = useMemo(() => (snapshot && index ? stackRoots(snapshot, index, filter) : []), [snapshot, index, filter]);
  const first = useMemo(() => (snapshot && index ? biggestRoot(snapshot, index, roots, filter) : undefined), [snapshot, index, roots, filter]);
  const current = roots.find((r) => r.id === place.root) ?? first;
  const stack = useMemo(() => (snapshot && index && current ? renderStack(snapshot, index, current.id, filter) : undefined), [snapshot, index, current, filter]);
  // the part shown: the block the stack was zoomed into (from the stack view), else the whole
  const top = useMemo(() => {
    let node = stack?.tree;
    for (const i of place.root === current?.id ? place.path : []) node = node?.kids[i] ?? node;
    return node;
  }, [stack, place, current]);

  // every row of the tree (folded or not), in order; what's open is per place
  const all = useMemo(() => {
    const out: Row[] = [];
    if (!top || !snapshot) return out;
    const walk = (n: StackNode, path: number[], depth: number, extra?: string, above?: string) => {
      const el = snapshot.nodes[n.id];
      const side = el && el.kind !== "external" ? boundaryOf(el) : above;
      // only libraries under it: they're chips on its row, it has nothing to open
      const libOnly = n.kids.length > 0 && n.kids.every((k) => snapshot.nodes[k.id]?.kind === "external");
      const libs = libOnly ? [...new Map(n.kids.map((k) => [k.id, snapshot.nodes[k.id]!])).values()] : undefined;
      out.push({ kind: "el", node: n, key: keyOf(path), depth, el, branch: n.kids.length > 0 && !libOnly, libs, extra, side: side !== (above ?? "server") ? side : undefined });
      if (!libOnly) emit(n.kids.map((k, i) => ({ k, i, conds: k.via === "renders" ? (k.conditions ?? []).map(formatCondition) : [] })), path, depth + 1, false, side);
    };
    // siblings in a row whose next condition is the same go under one ◇ line, with what's left of theirs
    const emit = (items: { k: StackNode; i: number; conds: string[] }[], path: number[], depth: number, grouped: boolean, above?: string) => {
      for (let a = 0; a < items.length; ) {
        const head = items[a]!.conds[0];
        let b = a + 1;
        while (head !== undefined && b < items.length && items[b]!.conds[0] === head) b++;
        if (b - a > 1) {
          out.push({ kind: "when", key: `${keyOf(path)}~${items[a]!.i}~${depth}`, depth, text: head! });
          emit(items.slice(a, b).map((x) => ({ ...x, conds: x.conds.slice(1) })), path, depth + 1, true, above);
        } else {
          const x = items[a]!;
          walk(x.k, [...path, x.i], depth, x.conds.length ? `${grouped ? "∧" : "◇"} ${x.conds.join(" ∧ ")}` : undefined, above);
        }
        a = b;
      }
    };
    walk(top, [], 0);
    return out;
  }, [top, snapshot]);
  const elements = useMemo(() => all.filter((r): r is ElRow => r.kind === "el"), [all]);
  const placeKey = `${current?.id}|${place.path.join(".")}`;
  const [open, setOpen] = useState<{ place: string; keys: ReadonlySet<string> }>({ place: "", keys: new Set() });
  const openKeys = useMemo(
    () => (open.place === placeKey ? open.keys : new Set(elements.filter((r) => r.branch && (elements.length <= OPEN_ALL || r.key.split(".").length <= OPEN_DEPTH - 1)).map((r) => r.key))),
    [open, placeKey, elements],
  );
  const toggle = (key: string, to?: boolean) => {
    const next = new Set(openKeys);
    if (to ?? !next.has(key)) next.add(key);
    else next.delete(key);
    setOpen({ place: placeKey, keys: next });
  };
  const marks = (r: ElRow) => !!selectedId && (r.node.id === selectedId || r.el?.moduleId === selectedId);

  // a tree click lands here: the branches down to its rows open (once per click), then scrolled to
  const [seenFocus, setSeenFocus] = useState(focus?.n);
  if (focus && focus.n !== seenFocus) {
    setSeenFocus(focus.n);
    const hits = elements.filter(marks);
    if (hits.length) {
      const next = new Set(openKeys);
      for (const h of hits) {
        const parts = h.key ? h.key.split(".") : [];
        for (let i = 0; i < parts.length; i++) next.add(parts.slice(0, i).join("."));
      }
      setOpen({ place: placeKey, keys: next });
    }
  }
  const list = useRef<HTMLDivElement>(null);
  const scrolled = useRef(focus?.n);
  useEffect(() => {
    if (!focus || focus.n === scrolled.current) return;
    const row = list.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!row) return;
    scrolled.current = focus.n;
    row.scrollIntoView({ block: "center" });
  }, [focus, openKeys]);

  // the rows shown: those whose every parent is open
  const rows = useMemo(() => {
    const out: Row[] = [];
    let skipBelow = Infinity;
    for (const r of all) {
      if (r.depth > skipBelow) continue;
      skipBelow = Infinity;
      out.push(r);
      if (r.kind === "el" && r.branch && !openKeys.has(r.key)) skipBelow = r.depth;
    }
    return out;
  }, [all, openKeys]);

  if (!snapshot) return null;
  if (!current)
    return (
      <div className="rae-view rae-view--empty">
        <p>Nothing renders anything here: no routes with a page, and no component renders another.</p>
      </div>
    );

  const missing = focus && focus.id === selectedId && !focus.id.startsWith("dir:") && !elements.some(marks) ? snapshot.nodes[focus.id] : undefined;
  const isRoutes = roots.some((r) => snapshot.nodes[r.id]?.kind === "route");
  const nameOf = (el: GraphNode | undefined, id: string) => (el ? (el.kind === "external" ? el.name.replace(/^next\//, "") : displayName(el)) : id);
  const openRow = (r: ElRow) => r.el && r.el.kind !== "external" && showDetails(r.el.id);
  const onKey = (e: KeyboardEvent, r: ElRow) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openRow(r);
    } else if (e.key === "ArrowRight" && r.branch) toggle(r.key, true);
    else if (e.key === "ArrowLeft" && r.branch) toggle(r.key, false);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      // the next element's row, past ◇ lines
      let el = e.currentTarget as Element | null;
      do el = e.key === "ArrowDown" ? el!.nextElementSibling : el!.previousElementSibling;
      while (el && el.getAttribute("role") !== "treeitem");
      (el as HTMLElement | null)?.focus();
    }
  };
  const branches = elements.filter((r) => r.branch).map((r) => r.key);
  const guides = (depth: number) => Array.from({ length: depth }, (_, i) => <span key={i} className="rae-rtree__guide" style={{ left: 16 + i * 18 }} aria-hidden />);

  return (
    <div className="rae-view rae-rtree" aria-label="Render tree">
      <div className="rae-view__bar">
        <div className="rae-stack__roots" role="radiogroup" aria-label={isRoutes ? "Route" : "Component"}>
          {roots.map((r) => (
            <button key={r.id} type="button" role="radio" aria-checked={r.id === current.id} className="rae-view__chip" onClick={() => useExplorer.getState().stackGo({ root: r.id, path: [] })}>
              {r.label}
            </button>
          ))}
        </div>
        {missing && (
          <p className="rae-view__note" role="status">
            <b>{displayName(missing)}</b> isn't in any {isRoutes ? "route's" : "entry point's"} render tree: its details are on the right.
          </p>
        )}
        {stack?.truncated && (
          <p className="rae-view__note" role="status">
            Only the first {STACK_LIMIT} elements are listed.
          </p>
        )}
      </div>

      <div className="rae-view__scroll">
        <div className="rae-rtree__list" role="tree" aria-label={`Render tree of ${current.label}`} ref={list}>
          {rows.map((r) => {
            if (r.kind === "when")
              return (
                <div key={r.key} role="none" className="rae-rtree__group" style={{ paddingLeft: 8 + r.depth * 18 }} title={`the rows under this line render when ${r.text}`}>
                  {guides(r.depth)}
                  <span className="rae-rtree__group-text">◇ {clip(r.text)}</span>
                </div>
              );
            const el = r.el;
            const name = nameOf(el, r.node.id);
            const Icon = el ? KIND_META[el.kind].icon : undefined;
            const isOpen = openKeys.has(r.key);
            const conds = r.node.via === "renders" ? r.node.conditions : undefined;
            const role = el?.nextRole ?? (el?.kind === "serverAction" ? "server action" : undefined);
            const side = el && el.kind !== "external" ? boundaryOf(el) : undefined;
            const change = diffOverlay ? changeOf(snapshot, r.node.id) : undefined;
            const badges = snapshot && index ? badgesOf(snapshot, index, r.node.id, filter) : [];
            const uses = (["function", "type", "hook"] as const).map((k) => ({ k, names: badges.filter((x) => x.kind === k).map((x) => snapshot.nodes[x.id]?.name ?? x.id) })).filter((u) => u.names.length);
            return (
              <div
                key={r.key}
                role="treeitem"
                aria-level={r.key ? r.key.split(".").length + 1 : 1}
                aria-expanded={r.branch ? isOpen : undefined}
                aria-current={marks(r) || undefined}
                tabIndex={0}
                className="rae-rtree__row"
                data-kind={el?.kind}
                data-change={change}
                style={{ paddingLeft: 8 + r.depth * 18 }}
                title={[name, el ? KIND_META[el.kind].label.toLowerCase() : "", side, conds?.length ? `rendered ${conds.map(formatCondition).join(" ∧ ")}` : undefined].filter(Boolean).join(" · ")}
                onClick={() => openRow(r)}
                onKeyDown={(e) => onKey(e, r)}
              >
                {/* indent guides, one per level */}
                {guides(r.depth)}
                <span
                  className="rae-rtree__chev"
                  aria-hidden
                  onClick={(e) => {
                    if (!r.branch) return;
                    e.stopPropagation();
                    toggle(r.key);
                  }}
                >
                  {r.branch ? isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} /> : null}
                </span>
                <span className="rae-rtree__line">
                {change && (
                  <span className="rae-stack__change" data-change={change} title={`${CHANGE_WORD[change]} in this diff`}>
                    {CHANGE_LETTER[change]}
                  </span>
                )}
                {Icon && el?.kind !== "component" && <Icon size={13} className="rae-rtree__icon" aria-hidden />}
                <span className="rae-rtree__name">
                  {el?.kind === "component" ? (
                    <>
                      <span className="rae-jsx">&lt;</span>
                      {name}
                      <span className="rae-jsx"> /&gt;</span>
                    </>
                  ) : (
                    name
                  )}
                </span>
                {role && <span className="rae-stack__role">{role}</span>}
                {r.side && (
                  <span className="rae-chip" data-boundary={r.side} title={`runs on the ${r.side === "client" ? "client" : r.side} from here down`}>
                    {r.side}
                  </span>
                )}
                {/* it renders only libraries: they're here, nothing to open */}
                {r.libs?.map((lib) => (
                  <span key={lib.id} className="rae-rtree__lib" data-kind="external" title={`renders ${lib.name} (a library) and nothing of the project's`}>
                    <IconExternal size={11} aria-hidden />
                    {lib.name}
                  </span>
                ))}
                {!isOpen && r.branch && <span className="rae-rtree__count">{countBelow(r.node)} inside</span>}
                {/* what it uses, as counts: the names in the tooltip, all of them in the details */}
                {uses.length > 0 && (
                  <span className="rae-rtree__uses">
                    {uses.map((u) => (
                      <span key={u.k} data-kind={u.k} title={`${KIND_META[u.k].label}s it uses: ${u.names.join(", ")}`}>
                        {BADGE_MARK[u.k]}
                        {u.names.length}
                      </span>
                    ))}
                  </span>
                )}
                {r.extra && <span className="rae-rtree__extra">{clip(r.extra)}</span>}
                </span>
                {el && <CodeActions id={el.id} />}
              </div>
            );
          })}
        </div>
      </div>

      <div className="rae-stack__foot" role="toolbar" aria-label="Render tree">
        <span className="rae-stack__hint">
          <IconSelect size={13} aria-hidden />
          Click an item to open it · the chevron (or → / ←) opens a branch · ◇ is when the rows under it render
        </span>
        <ActionIconButton label="Back: the previous place (⌘ [)" icon={<IconBack />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" disabled={!canBack} onClick={goBack} />
        <ActionIconButton label="Forward: the next place (⌘ ])" icon={<IconForward />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" disabled={!canForward} onClick={goForward} />
        <span className="rae-stack__divider" aria-hidden />
        <ActionIconButton label="Expand all" icon={<IconChevronsDown />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" onClick={() => setOpen({ place: placeKey, keys: new Set(branches) })} />
        <ActionIconButton label="Collapse all" icon={<IconChevronsUp />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" onClick={() => setOpen({ place: placeKey, keys: new Set([""]) })} />
      </div>
    </div>
  );
}

const clip = (s: string) => (s.length > COND_MAX ? s.slice(0, COND_MAX - 1) + "…" : s);

/** Elements under a branch (all levels). */
function countBelow(n: StackNode): number {
  return n.kids.reduce((sum, k) => sum + 1 + countBelow(k), 0);
}
