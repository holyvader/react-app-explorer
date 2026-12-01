import { ActionIconButton, ContextMenu, type MenuEntry, Select } from "@rae/design-system";
import { IconBack, IconChevronDown, IconChevronRight, IconCollapseAll, IconExpandAll, IconExternal, IconForward, IconSelect, IconWarning } from "@rae/design-system/icons";
import type { GraphNode } from "@rae/schema";
import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { badgesOf, renderForest, STACK_LIMIT, type StackBadge, type StackNode } from "../../graph/renderStack.ts";
import { boundaryOf } from "../../lib/boundary.ts";
import { formatCondition } from "../../lib/conditions.ts";
import { CHANGE_LETTER, CHANGE_WORD, changeOf } from "../../lib/diff.ts";
import { displayName } from "../../lib/displayName.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { goBack, goForward } from "../../lib/selectionHistory.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { showDetails } from "./showDetails.ts";
import { CodeActions } from "./ViewParts.tsx";
import { usesMenuEntries, viewMenuEntries } from "./viewMenu.tsx";
import "./views.css";

/** Levels open at first in a big tree (the entry point, its layouts and page, and a level under them); a tree of up to `OPEN_ALL` elements opens whole. */
const OPEN_DEPTH = 4;
const OPEN_ALL = 80;
/** Characters of a condition on a row before "…" (the whole of it in the row's tooltip). */
const COND_MAX = 60;
const BADGE_MARK: Record<StackBadge["kind"], string> = { function: "ƒ", type: "{}", hook: "⚓" };

/** A condition on its own line, above what it renders: not an element, not focusable. */
interface WhenRow {
  kind: "when";
  key: string;
  depth: number;
  text: string;
  /** One element's (the row right under it, same indent); else shared by the rows indented under it. */
  own?: boolean;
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
  /** Where it runs, when that's not where its parent runs (a client boundary): only then a chip. */
  side?: string;
  /** Handed to its parent as this prop (`switcher={<X />}`): a `{switcher}` badge before its name. */
  prop?: string;
}

/** The closed branch at the end: what no entry point reaches (a library renders it). */
interface SectionRow {
  kind: "section";
  key: string;
  depth: number;
  count: number;
}

type Row = ElRow | WhenRow | SectionRow;
type Item = { k: StackNode; i: number; conds: string[]; prop?: string };

const keyOf = (path: readonly (number | string)[]) => path.join(".");
/** A child's conditions as text, the prop it's handed as left out (that's its badge). */
const itemOf = (k: StackNode, i: number): Item => {
  const conds = k.via === "renders" ? (k.conditions ?? []) : [];
  return { k, i, conds: conds.filter((c) => c.kind !== "prop").map(formatCondition), prop: conds.find((c) => c.kind === "prop")?.expr };
};

/**
 * The toolbar's View → Render tree: every entry point's render tree side by side (`renderForest`: the
 * route files and `main.tsx`, or a Next app's routes), what none of them reaches in a closed branch at
 * the end; Back / Forward, tree-following, badges and diff marks as in the render stack, drawn as an indented tree like
 * the details' "Render tree": a row per element (its kind's icon, `<Name />` — in the diff colour with
 * its letter when changed — its role, where it runs, what it uses as counts), branches folded below
 * `OPEN_DEPTH`. Quiet by design: a condition is a dim "◇ condition" line above the name, showing only
 * what it adds to its parent's; siblings under the same condition sit indented under one such line; a component rendering only libraries
 * shows them as chips and doesn't open. A click
 * shows the element's details; the chevron (or → / ←) opens and closes a branch.
 */
export function RenderTreeView() {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const canBack = useExplorer((s) => s.stackPast.length > 0);
  const canForward = useExplorer((s) => s.stackFuture.length > 0);
  const selectedId = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const diffOverlay = useExplorer((s) => s.diffOverlay);
  const focus = useExplorer((s) => s.viewFocus);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const forest = useMemo(() => (snapshot && index ? renderForest(snapshot, index, filter) : undefined), [snapshot, index, filter]);
  // the entry point picked to stay in: its tree alone (a "not reached" one too); none, or gone: all
  const entryId = useExplorer((s) => s.treeEntry);
  const picked = useMemo(() => {
    if (!forest || !entryId) return undefined;
    const i = forest.entries.findIndex((e) => e.id === entryId);
    if (i >= 0) return { node: forest.entries[i]!, path: [i] as (number | string)[] };
    const r = forest.rest.findIndex((e) => e.id === entryId);
    return r >= 0 ? { node: forest.rest[r]!, path: ["r", r] as (number | string)[] } : undefined;
  }, [forest, entryId]);
  // one menu for the view: a row's right-click, or what a ƒ / {} / ⚓ count stands for
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; entries: MenuEntry[]; title?: ReactNode }>();

  // every row of the tree (folded or not), in order
  const all = useMemo(() => {
    const out: Row[] = [];
    if (!forest || !snapshot) return out;
    const walk = (n: StackNode, path: (number | string)[], depth: number, extra?: string, above?: string, prop?: string) => {
      const el = snapshot.nodes[n.id];
      const side = el && el.kind !== "external" ? boundaryOf(el) : above;
      // only libraries under it: they're chips on its row, it has nothing to open
      const libOnly = n.kids.length > 0 && n.kids.every((k) => snapshot.nodes[k.id]?.kind === "external");
      const libs = libOnly ? [...new Map(n.kids.map((k) => [k.id, snapshot.nodes[k.id]!])).values()] : undefined;
      if (extra) out.push({ kind: "when", key: `${keyOf(path)}~own`, depth, text: extra, own: true });
      out.push({ kind: "el", node: n, key: keyOf(path), depth, el, branch: n.kids.length > 0 && !libOnly, libs, side: side !== (above ?? "server") ? side : undefined, prop });
      if (!libOnly) emit(n.kids.map(itemOf), path, depth + 1, side);
    };
    // siblings in a row whose next condition is the same go under one ◇ line, with what's left of theirs
    const emit = (items: Item[], path: (number | string)[], depth: number, above?: string) => {
      for (let a = 0; a < items.length; ) {
        const head = items[a]!.conds[0];
        let b = a + 1;
        while (head !== undefined && b < items.length && items[b]!.conds[0] === head) b++;
        if (b - a > 1) {
          out.push({ kind: "when", key: `${keyOf(path)}~${items[a]!.i}~${depth}`, depth, text: head! });
          emit(items.slice(a, b).map((x) => ({ ...x, conds: x.conds.slice(1) })), path, depth + 1, above);
        } else {
          const x = items[a]!;
          walk(x.k, [...path, x.i], depth, x.conds.length ? x.conds.join(" ∧ ") : undefined, above, x.prop);
        }
        a = b;
      }
    };
    if (picked) {
      walk(picked.node, picked.path, 0);
      return out;
    }
    forest.entries.forEach((e, i) => walk(e, [i], 0));
    if (forest.rest.length) {
      out.push({ kind: "section", key: "r", depth: 0, count: forest.rest.length });
      forest.rest.forEach((e, i) => walk(e, ["r", i], 1));
    }
    return out;
  }, [forest, snapshot, picked]);
  const elements = useMemo(() => all.filter((r): r is ElRow => r.kind === "el"), [all]);
  // what's open, per tree (a new snapshot or filter starts over); the "not reached" branch starts closed
  const [open, setOpen] = useState<{ of?: Row[]; keys: ReadonlySet<string> }>({ keys: new Set() });
  const openKeys = useMemo(
    () => (open.of === all ? open.keys : new Set(elements.filter((r) => r.branch && (picked || !r.key.startsWith("r.")) && (elements.length <= OPEN_ALL || r.key.split(".").length <= OPEN_DEPTH - 1)).map((r) => r.key))),
    [open, all, elements, picked],
  );
  const setKeys = (keys: ReadonlySet<string>) => setOpen({ of: all, keys });
  const toggle = (key: string, to?: boolean) => {
    const next = new Set(openKeys);
    if (to ?? !next.has(key)) next.add(key);
    else next.delete(key);
    setKeys(next);
  };
  const marks = (r: ElRow) => !!selectedId && (r.node.id === selectedId || r.el?.moduleId === selectedId);

  // a tree click lands here: the branches down to its rows open (once per click), then scrolled to
  const [seenFocus, setSeenFocus] = useState(focus?.n);
  // (not in the entry point picked: all of them come back first, then it's looked for again)
  const elsewhere = !!focus && focus.n !== seenFocus && !!picked && !elements.some(marks);
  useEffect(() => {
    if (elsewhere) useExplorer.getState().setTreeEntry(undefined);
  }, [elsewhere]);
  if (focus && focus.n !== seenFocus && !elsewhere) {
    setSeenFocus(focus.n);
    const hits = elements.filter(marks);
    if (hits.length) {
      const next = new Set(openKeys);
      for (const h of hits) {
        const parts = h.key ? h.key.split(".") : [];
        for (let i = 0; i < parts.length; i++) next.add(parts.slice(0, i).join("."));
      }
      setKeys(next);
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
      if ((r.kind === "el" ? r.branch : r.kind === "section") && !openKeys.has(r.key)) skipBelow = r.depth;
    }
    return out;
  }, [all, openKeys]);

  if (!snapshot) return null;
  if (!forest?.entries.length)
    return (
      <div className="rae-view rae-view--empty">
        <p>Nothing renders anything here: no routes with a page, and no component renders another.</p>
      </div>
    );

  const missing = focus && focus.id === selectedId && !focus.id.startsWith("dir:") && !elements.some(marks) ? snapshot.nodes[focus.id] : undefined;
  const isRoutes = snapshot.nodes[forest.entries[0]!.id]?.kind === "route";
  // an entry file by its path (`routes/_shell/wiki.tsx`): they're told apart by where they are
  const nameOf = (el: GraphNode | undefined, id: string, entry: boolean) => (el ? (el.kind === "external" ? el.name.replace(/^next\//, "") : entry && el.kind === "module" ? el.filePath.replace(/^src\//, "") : displayName(el)) : id);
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
  // the trees cut at STACK_LIMIT among those shown
  const cut = picked ? forest.cut.filter((id) => id === picked.node.id) : forest.cut;
  const branches = [...elements.filter((r) => r.branch).map((r) => r.key), ...(forest.rest.length ? ["r"] : [])];
  const rowMenu = (e: MouseEvent, r: ElRow) => {
    e.preventDefault();
    const branch: MenuEntry[] = r.branch
      ? [{ type: "item", value: "toggle", label: openKeys.has(r.key) ? "Close the branch" : "Open the branch", onSelect: () => toggle(r.key) }]
      : [];
    setMenu({ at: { x: e.clientX, y: e.clientY }, entries: viewMenuEntries(r.node.id, branch) });
  };
  const usesMenu = (e: MouseEvent, kind: StackBadge["kind"], ids: string[]) => {
    e.stopPropagation();
    setMenu({ at: { x: e.clientX, y: e.clientY }, entries: usesMenuEntries(ids), title: `${KIND_META[kind].label}s it uses` });
  };
  const guides = (depth: number) => Array.from({ length: depth }, (_, i) => <span key={i} className="rae-rtree__guide" style={{ left: 16 + i * 18 }} aria-hidden />);

  return (
    <div className="rae-view rae-rtree" aria-label="Render tree">
      <div className="rae-view__bar">
        {missing && (
          <p className="rae-view__note" role="status">
            <b>{displayName(missing)}</b> isn't in any {isRoutes ? "route's" : "entry point's"} render tree: its details are on the right.
          </p>
        )}
        <div className="rae-rtree__tools">
          {/* a tree too big to list whole: said once, small, the entry points cut in its tooltip */}
          {cut.length > 0 && (
            <span className="rae-rtree__warn" role="status" title={`Listed up to the first ${STACK_LIMIT} elements: ${cut.map((id) => nameOf(snapshot.nodes[id], id, true)).join(", ")}`}>
              <IconWarning size={13} aria-hidden />
              {picked ? "Cut" : cut.length === 1 ? "1 entry point cut" : `${cut.length} entry points cut`} at {STACK_LIMIT} elements
            </span>
          )}
          <span className="rae-rtree__tools-gap" />
          {/* stay in one entry point: its tree alone, Find in it alone */}
          <Select
            label="Entry point"
            size="xs"
            width="260px"
            value={picked ? entryId! : ""}
            onValueChange={(v) => useExplorer.getState().setTreeEntry(v || undefined)}
            options={[
              { value: "", label: isRoutes ? "All routes" : "All entry points" },
              ...forest.entries.map((e) => ({ value: e.id, label: nameOf(snapshot.nodes[e.id], e.id, true) })),
              ...forest.rest.map((e) => ({ value: e.id, label: nameOf(snapshot.nodes[e.id], e.id, true), group: "Not reached from an entry point" })),
            ]}
          />
          {/* everything open is a lot across every entry point: only within one */}
          <ActionIconButton
            label={picked ? "Expand all" : "Expand all: pick an entry point first"}
            icon={<IconExpandAll />}
            size="xs"
            w="28px"
            h="28px"
            minW="28px"
            color="kind.module.fg"
            disabled={!picked}
            onClick={() => setKeys(new Set(branches))}
          />
          <ActionIconButton label="Collapse all" icon={<IconCollapseAll />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" onClick={() => setKeys(new Set(picked ? [picked.path.join(".")] : []))} />
        </div>
      </div>

      <div className="rae-view__scroll">
        <div className="rae-rtree__list" role="tree" aria-label="Render tree" ref={list}>
          {rows.map((r, i) => {
            if (r.kind === "section") {
              const isOpen = openKeys.has(r.key);
              return (
                <div key={r.key} role="treeitem" aria-level={1} aria-expanded={isOpen} tabIndex={0} className="rae-rtree__row rae-rtree__section" onClick={() => toggle(r.key)} onKeyDown={(e) => (e.key === "Enter" || e.key === " " || e.key === "ArrowRight" || e.key === "ArrowLeft") && (e.preventDefault(), toggle(r.key, e.key === "ArrowLeft" ? false : e.key === "ArrowRight" ? true : undefined))} title="Components nothing in the project renders: a library does (a router's object, a nodeTypes map…)">
                  <span className="rae-rtree__chev" aria-hidden>{isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}</span>
                  <span className="rae-rtree__line">
                    <span className="rae-rtree__section-name">Not reached from an entry point</span>
                    <span className="rae-rtree__count">{r.count}</span>
                  </span>
                </div>
              );
            }
            if (r.kind === "when") {
              // one element's condition: part of its item (a click opens it)
              const owner = r.own ? rows[i + 1] : undefined;
              return (
                <div key={r.key} role="none" className="rae-rtree__group" data-own={r.own || undefined} data-change={owner?.kind === "el" && diffOverlay ? changeOf(snapshot, owner.node.id) : undefined} onClick={owner?.kind === "el" ? () => openRow(owner) : undefined} style={{ paddingLeft: 8 + r.depth * 18 }} title={r.own ? `rendered when ${r.text}` : `the rows under this line render when ${r.text}`}>
                  {guides(r.depth)}
                  <span className="rae-rtree__group-text">◇ {clip(r.text)}</span>
                </div>
              );
            }
            const el = r.el;
            const name = nameOf(el, r.node.id, r.depth === 0);
            const Icon = el ? KIND_META[el.kind].icon : undefined;
            const isOpen = openKeys.has(r.key);
            const conds = r.node.via === "renders" ? r.node.conditions?.filter((c) => c.kind !== "prop") : undefined;
            const role = el?.nextRole ?? (el?.kind === "serverAction" ? "server action" : undefined);
            const side = el && el.kind !== "external" ? boundaryOf(el) : undefined;
            const change = diffOverlay ? changeOf(snapshot, r.node.id) : undefined;
            const badges = snapshot && index ? badgesOf(snapshot, index, r.node.id, filter) : [];
            const uses = (["function", "type", "hook"] as const).map((k) => ({ k, ids: badges.filter((x) => x.kind === k).map((x) => x.id) })).filter((u) => u.ids.length);
            return (
              <div
                key={r.key}
                role="treeitem"
                aria-level={r.key.split(".").length}
                aria-expanded={r.branch ? isOpen : undefined}
                aria-current={marks(r) || undefined}
                tabIndex={0}
                className="rae-rtree__row"
                data-kind={el?.kind}
                data-change={change}
                style={{ paddingLeft: 8 + r.depth * 18 }}
                title={[name, el ? KIND_META[el.kind].label.toLowerCase() : "", side, r.prop ? `passed as the prop ${r.prop}` : undefined, conds?.length ? `rendered ${conds.map(formatCondition).join(" ∧ ")}` : undefined].filter(Boolean).join(" · ")}
                onClick={() => openRow(r)}
                onDoubleClick={() => r.branch && toggle(r.key)}
                onContextMenu={(e) => rowMenu(e, r)}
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
                {/* handed to its parent as a prop: the prop's name first */}
                {r.prop && (
                  <span className="rae-rtree__prop" title={`passed to its parent as the prop "${r.prop}"`}>
                    {`{${r.prop}}`}
                  </span>
                )}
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
                {/* what it uses, as counts: a click lists them (a pick shows its details) */}
                {uses.length > 0 && (
                  <span className="rae-rtree__uses">
                    {uses.map((u) => (
                      <button
                        key={u.k}
                        type="button"
                        data-kind={u.k}
                        title={`${KIND_META[u.k].label}s it uses: ${u.ids.map((id) => snapshot.nodes[id]?.name ?? id).join(", ")}`}
                        onClick={(e) => usesMenu(e, u.k, u.ids)}
                      >
                        {BADGE_MARK[u.k]}
                        {u.ids.length}
                      </button>
                    ))}
                  </span>
                )}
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
          Click an item to open it · double-click (or the chevron, → / ←) opens a branch · ◇ is when the rows under it render
        </span>
        <ActionIconButton label="Back: the previous place (⌘ [)" icon={<IconBack />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" disabled={!canBack} onClick={goBack} />
        <ActionIconButton label="Forward: the next place (⌘ ])" icon={<IconForward />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" disabled={!canForward} onClick={goForward} />
      </div>
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu?.entries ?? []} title={menu?.title} />
    </div>
  );
}

const clip = (s: string) => (s.length > COND_MAX ? s.slice(0, COND_MAX - 1) + "…" : s);

/** Elements under a branch (all levels). */
function countBelow(n: StackNode): number {
  return n.kids.reduce((sum, k) => sum + 1 + countBelow(k), 0);
}
