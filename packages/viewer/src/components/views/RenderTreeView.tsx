import { ActionIconButton, ContextMenu, type MenuEntry, Switch } from "@rae/design-system";
import { IconBack, IconChevronDown, IconChevronRight, IconCollapseAll, IconExpandAll, IconExternal, IconFile, IconForward, IconRenderTree, IconSelect, IconWarning } from "@rae/design-system/icons";
import type { ChangeKind, GraphNode } from "@rae/schema";
import { type KeyboardEvent, type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { badgesOf, type FileChanges, pinnedTree, renderForest, STACK_LIMIT, type StackBadge, type StackNode, treeFileChanges } from "../../graph/renderStack.ts";
import { boundaryOf } from "../../lib/boundary.ts";
import { formatCondition } from "../../lib/conditions.ts";
import { CHANGE_LETTER, CHANGE_WORD, changeOf } from "../../lib/diff.ts";
import { displayName } from "../../lib/displayName.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { goBack, goForward } from "../../lib/selectionHistory.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { showDetails } from "./showDetails.ts";
import { CodeActions } from "./ViewParts.tsx";
import { pinEntry, usesMenuEntries, viewMenuEntries } from "./viewMenu.tsx";
import "./views.css";
import { StatusSlot, StatusText } from "../StatusBar.tsx";

/** Levels open at first in a big tree (the entry point, its layouts and page, and a level under them); a tree of up to `OPEN_ALL` elements opens whole. */
const OPEN_DEPTH = 4;
const OPEN_ALL = 80;
/** Characters of a condition on a row before "…" (the whole of it in the row's tooltip). */
const COND_MAX = 60;
const BADGE_MARK: Record<StackBadge["kind"], string> = { function: "ƒ", type: "{}", hook: "⚓" };
const CHANGE_ORDER: ChangeKind[] = ["added", "changed", "removed"];


/** A condition: a `when …` pill over what renders when it holds, which it folds like a branch. */
interface WhenRow {
  kind: "when";
  key: string;
  depth: number;
  text: string;
  /** Rows under it, folded or not. */
  count: number;
  /** Inside the own render shown of a component above: marked so. */
  own?: boolean;
}

interface ElRow {
  kind: "el";
  node: StackNode;
  /** Child indexes from the top of the place shown: its key. */
  key: string;
  depth: number;
  el?: GraphNode;
  /** Anything under it: it opens. */
  branch: boolean;
  /** All it renders is libraries' elements: a branch like any other, closed at first. */
  libOnly: boolean;
  /** Where it runs, when that's not where its parent runs (a client boundary): only then a chip. */
  side?: string;
  /** Handed in as this prop (as written where it's written: `header={<Header />}`): a badge before its name. */
  prop?: string;
  /** Inside the own render shown of a component above (not what that component was handed): marked so. */
  own?: boolean;
  /** A component handed JSX that also renders things of its own: its "renders itself" button, and whether that's shown. */
  ownToggle?: { on: boolean };
  /** The branches it's under (elements and pills): opened to reveal it. */
  up: string[];
}

/** A closed branch that isn't an element: what no entry point reaches (`r`, at the end). */
interface SectionRow {
  kind: "section";
  key: string;
  depth: number;
  count: number;
  label: string;
}

/** Where the tree stopped at `STACK_LIMIT` elements: a quiet line after the kids that were listed. */
interface CutRow {
  kind: "cut";
  key: string;
  depth: number;
}

type Row = ElRow | WhenRow | SectionRow | CutRow;
/** A kid to draw: its node, its path from the top (lifted out of an own render, it keeps its own), its conditions, its badge. */
type Item = { k: StackNode; path: (number | string)[]; conds: string[]; prop?: string };

const NONE: ReadonlySet<string> = new Set();
const keyOf = (path: readonly (number | string)[]) => path.join(".");
/** A child's conditions as text, the prop it's handed as left out (that's its badge: where it was written). */
const itemOf = (k: StackNode, path: (number | string)[]): Item => {
  const conds = k.via === "renders" ? (k.conditions ?? []) : [];
  // a layout's page is its children too
  return { k, path, conds: conds.filter((c) => c.kind !== "prop").map(formatCondition), prop: k.handedAs?.[0]?.prop ?? (k.via === "children" ? "children" : conds.find((c) => c.kind === "prop")?.expr) };
};
/** Handed to the component with this id (in its slots, or after its own render). */
const handedTo = (k: StackNode, uid: number) => !!k.handedAs?.some((h) => h.uid === uid);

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
  // comparing: per entry point (and each "not reached" one), the changed files its tree holds
  const changes = useMemo(() => {
    const m = new Map<string, FileChanges>();
    if (!forest || !snapshot?.diff) return m;
    for (const top of [...forest.entries, ...forest.rest]) {
      const by = treeFileChanges(snapshot, top);
      if (by) m.set(top.id, by);
    }
    return m;
  }, [forest, snapshot]);
  // comparing, "Changed only" (the bar): only the entry points whose tree holds a changed file
  const changedOnlySetting = useExplorer((s) => s.treeChangedOnly);
  const changedOnly = !!snapshot?.diff && changedOnlySetting;
  const shows = useCallback((id: string) => !changedOnly || changes.has(id), [changedOnly, changes]);
  // pinned starts: tabs over the tree (per project); a pin's tab shows its tree alone
  const allPins = useExplorer((s) => s.treePins);
  const tab = useExplorer((s) => s.treeTab);
  const pins = useMemo(() => (snapshot?.rootDir ? (allPins[snapshot.rootDir] ?? []).filter((id) => snapshot.nodes[id]) : []), [allPins, snapshot]);
  const pinned = useMemo(() => (snapshot && index && tab && pins.includes(tab) ? pinnedTree(snapshot, index, filter, tab) : undefined), [snapshot, index, filter, tab, pins]);
  // the components whose own render is shown around what they were handed ("renders itself"), per tab
  const [ownShown, setOwnShown] = useState<ReadonlySet<string>>(new Set());
  const tabKey = pinned ? `pin:${tab}` : "all";
  // one menu for the view: a row's right-click, or what a ƒ / {} / ⚓ count stands for
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; entries: MenuEntry[]; title?: ReactNode }>();

  // every row of the tree (folded or not), in order
  const all = useMemo(() => {
    const out: Row[] = [];
    if (!forest || !snapshot) return out;
    /**
     * `ownOf`: the component whose own render this is inside (shown by its "renders itself"): what it
     * wasn't handed is marked own. `up`: the branches above.
     */
    const walk = (n: StackNode, path: (number | string)[], depth: number, up: string[], above?: string, prop?: string, ownOf?: number) => {
      const el = snapshot.nodes[n.id];
      const side = el && el.kind !== "external" ? boundaryOf(el) : above;
      const key = keyOf(path);
      // a component handed JSX: what it was handed, in the order it renders it — its own render
      // (around it: where it renders each) only while its "renders itself" is on
      // (a route isn't a call: its pending / error components aren't handed JSX, its routes not its own render)
      const uid = el?.kind !== "route" ? n.uid : undefined;
      const hasOwn = uid !== undefined && n.kids.some((k) => !handedTo(k, uid));
      const showOwn = hasOwn && ownShown.has(`${tabKey}|${key}`);
      let items: Item[];
      if (uid === undefined || showOwn) items = n.kids.map((k, i) => itemOf(k, [...path, i]));
      else {
        // its own render folded away: what it was handed, lifted out of it (in place, in order)
        items = [];
        const lift = (kids: StackNode[], at: (number | string)[]) =>
          kids.forEach((k, i) => (handedTo(k, uid) ? items.push(itemOf(k, [...at, i])) : lift(k.kids, [...at, i])));
        lift(n.kids, path);
      }
      const own = ownOf !== undefined && !handedTo(n, ownOf);
      // only libraries' elements under it: they open like anything else, but start closed
      const libOnly = items.length > 0 && items.every((x) => snapshot.nodes[x.k.id]?.kind === "external");
      out.push({
        kind: "el",
        node: n,
        key,
        depth,
        el,
        branch: items.length > 0 || !!n.cut,
        libOnly,
        side: side !== (above ?? "server") ? side : undefined,
        prop,
        own,
        ownToggle: hasOwn ? { on: showOwn } : undefined,
        up,
      });
      // (what it was handed isn't its own render: the marks start over under it)
      const kidsOwnOf = showOwn ? uid : own ? ownOf : undefined;
      emit(items, depth + 1, side, [...up, key], kidsOwnOf);
      // (where the tree stopped: said after what was listed, only to who opens this far)
      if (n.cut) out.push({ kind: "cut", key: `${key}~cut`, depth: depth + 1 });
    };
    // every condition is a `when …` pill over what it holds (siblings in a row whose next condition is
    // the same share one, with what's left of theirs under it); folded like a branch
    const emit = (items: Item[], depth: number, above: string | undefined, up: string[], ownOf?: number) => {
      for (let a = 0; a < items.length; ) {
        const head = items[a]!.conds[0];
        let b = a + 1;
        while (head !== undefined && b < items.length && items[b]!.conds[0] === head) b++;
        const x = items[a]!;
        if (head === undefined) {
          walk(x.k, x.path, depth, up, above, x.prop, ownOf);
        } else {
          const group = items.slice(a, b);
          // one element: all its conditions on one pill; several: the shared one, the rest under it
          const text = b - a > 1 ? head : x.conds.join(" ∧ ");
          const key = `${keyOf(x.path)}~w${b - a > 1 ? `${depth}` : ""}`;
          const own = ownOf !== undefined && group.every((g) => !handedTo(g.k, ownOf));
          const at = out.length;
          out.push({ kind: "when", key, depth, text, count: 0, own });
          emit(b - a > 1 ? group.map((g) => ({ ...g, conds: g.conds.slice(1) })) : [{ ...x, conds: [] }], depth + 1, above, [...up, key], ownOf);
          (out[at] as WhenRow).count = out.length - at - 1;
        }
        a = b;
      }
    };
    if (pinned) {
      walk(pinned, ["p"], 0, []);
      return out;
    }
    // (keys keep each entry point's index, whichever are left out)
    forest.entries.forEach((e, i) => shows(e.id) && walk(e, [i], 0, []));
    const rest = forest.rest.filter((e) => shows(e.id));
    if (rest.length) {
      out.push({ kind: "section", key: "r", depth: 0, count: rest.length, label: "Not reached from an entry point" });
      forest.rest.forEach((e, i) => shows(e.id) && walk(e, ["r", i], 1, ["r"]));
    }
    return out;
  }, [forest, snapshot, pinned, shows, ownShown, tabKey]);
  const elements = useMemo(() => all.filter((r): r is ElRow => r.kind === "el"), [all]);
  // what's open, per tree (a new snapshot or filter starts over); the "not reached" branch starts closed
  // (each tab keeps its own: back on a tab, it's as you left it)
  // (what the open rows belong to: the tab's tree and how it's drawn — not the row list, rebuilt on every switch)
  const source: object | undefined = pinned ?? forest;
  const variant = `${changedOnly}`;
  const [openByTab, setOpen] = useState<Record<string, { of?: object; variant: string; keys: ReadonlySet<string> }>>({});
  const open = openByTab[tabKey];
  const openKeys = useMemo(
    () => (open && open.of === source && open.variant === variant ? open.keys : new Set(elements.filter((r) => r.branch && (r.node.uid !== undefined || (!r.libOnly && (pinned || !r.key.startsWith("r.")) && (elements.length <= OPEN_ALL || r.key.split(".").length <= OPEN_DEPTH - 1)))).map((r) => r.key))),
    [open, source, variant, elements, pinned],
  );
  const setKeys = (keys: ReadonlySet<string>) => setOpen((o) => ({ ...o, [tabKey]: { of: source, variant, keys } }));
  // `when` pills start open, any that shows up later too: the ones folded are kept instead
  const [foldedByTab, setFoldedByTab] = useState<Record<string, ReadonlySet<string>>>({});
  const folded = foldedByTab[tabKey] ?? NONE;
  const setFolded = (keys: ReadonlySet<string>) => setFoldedByTab((f) => ({ ...f, [tabKey]: keys }));
  const isPill = (key: string) => key.includes("~w");
  const isOpenKey = (key: string) => (isPill(key) ? !folded.has(key) : openKeys.has(key));
  const toggle = (key: string, to?: boolean) => {
    const open = to ?? !isOpenKey(key);
    const next = new Set(isPill(key) ? folded : openKeys);
    if (open !== isPill(key)) next.add(key);
    else next.delete(key);
    if (isPill(key)) setFolded(next);
    else setKeys(next);
  };
  // a line that isn't an element opens on a click — and on a double-click (its second click doesn't close it again)
  const lastToggle = useRef<{ key: string; at: number }>(undefined);
  const toggleOnce = (key: string, now: number) => {
    if (lastToggle.current?.key === key && now - lastToggle.current.at < 400) return;
    lastToggle.current = { key, at: now };
    toggle(key);
  };
  const marks = (r: ElRow) => !!selectedId && (r.node.id === selectedId || r.el?.moduleId === selectedId);

  // a tree click lands here: the branches down to its rows open (once per click), then scrolled to
  const [seenFocus, setSeenFocus] = useState(focus?.n);
  // (not in the open tab's tree: back to All, then it's looked for again)
  const elsewhere = !!focus && focus.n !== seenFocus && !!pinned && !elements.some(marks);
  useEffect(() => {
    if (elsewhere) useExplorer.getState().setTreeTab(undefined);
  }, [elsewhere]);
  if (focus && focus.n !== seenFocus && !elsewhere) {
    setSeenFocus(focus.n);
    const hits = elements.filter(marks);
    if (hits.length) {
      // every branch above it: the elements opened, the pills unfolded
      const next = new Set(openKeys);
      const unfold = new Set(folded);
      for (const h of hits)
        for (const up of h.up) {
          if (isPill(up)) unfold.delete(up);
          else next.add(up);
        }
      setKeys(next);
      setFolded(unfold);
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
      if ((r.kind === "el" ? r.branch : r.kind === "section" || r.kind === "when") && !(r.kind === "when" ? !folded.has(r.key) : openKeys.has(r.key))) skipBelow = r.depth;
    }
    return out;
  }, [all, openKeys, folded]);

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
  const branches = [...elements.filter((r) => r.branch).map((r) => r.key), ...all.filter((r) => r.kind === "section").map((r) => r.key)];
  const rowMenu = (e: MouseEvent, r: ElRow) => {
    e.preventDefault();
    const branch: MenuEntry[] = r.branch
      ? [{ type: "item", value: "toggle", label: openKeys.has(r.key) ? "Close the branch" : "Open the branch", onSelect: () => toggle(r.key) }]
      : [];
    // a component, route or file: pinned as a start (a tab), or unpinned
    const pin = pinEntry(r.node.id);
    setMenu({ at: { x: e.clientX, y: e.clientY }, entries: viewMenuEntries(r.node.id, [...(pin ? [pin] : []), ...branch]) });
  };
  const usesMenu = (e: MouseEvent, kind: StackBadge["kind"], ids: string[]) => {
    e.stopPropagation();
    setMenu({ at: { x: e.clientX, y: e.clientY }, entries: usesMenuEntries(ids), title: `${KIND_META[kind].label}s it uses` });
  };
  const guides = (depth: number) => Array.from({ length: depth }, (_, i) => <span key={i} className="rae-rtree__guide" style={{ left: 16 + i * 18 }} aria-hidden />);

  return (
    <div className="rae-view rae-rtree" aria-label="Render tree">
      {missing && (
        <div className="rae-view__bar">
          <p className="rae-view__note" role="status">
            <b>{displayName(missing)}</b> isn't in any {isRoutes ? "route's" : "entry point's"} render tree: its details are on the right.
          </p>
        </div>
      )}

      {/* tabs: All, then each start opened in a tab (its tree alone; its letter when it changed); a middle click closes one */}
      <div className="rae-rtree__tabs">
        <div className="rae-rtree__tablist" role="tablist" aria-label="Starts">
          <button type="button" role="tab" aria-selected={!pinned} className="rae-rtree__tab" onClick={() => useExplorer.getState().setTreeTab(undefined)}>
            All
          </button>
          {pins.map((id) => {
            const el = snapshot.nodes[id]!;
            const change = diffOverlay ? changeOf(snapshot, id) : undefined;
            const label = el.kind === "component" ? `<${displayName(el)} />` : nameOf(el, id, true);
            const close = () => snapshot.rootDir && useExplorer.getState().unpinTreeStart(snapshot.rootDir, id);
            return (
              <span
                key={id}
                role="tab"
                aria-selected={pinned?.id === id}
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
        <div className="rae-rtree__tools">
          {/* comparing: only what changed, or everything */}
          {snapshot.diff && (
            <Switch size="xs" checked={changedOnlySetting} onCheckedChange={(on) => useExplorer.getState().setTreeChangedOnly(on)} label="Only entry points with changes">
              <span className="rae-rtree__switch">Changed only</span>
            </Switch>
          )}
          {/* everything open is a lot across every entry point: only within a tab */}
          <ActionIconButton
            label={pinned ? "Expand all" : "Expand all: open a start in a tab first"}
            icon={<IconExpandAll />}
            size="xs"
            w="28px"
            h="28px"
            minW="28px"
            color="kind.module.fg"
            disabled={!pinned}
            onClick={() => (setKeys(new Set(branches)), setFolded(NONE))}
          />
          <ActionIconButton label="Collapse all" icon={<IconCollapseAll />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" onClick={() => setKeys(new Set(pinned ? ["p"] : []))} />
        </div>
      </div>

      <div className="rae-view__scroll">
        <div className="rae-rtree__list" role="tree" aria-label="Render tree" ref={list}>
          {rows.length === 0 && changedOnly && (
            <p className="rae-view__note rae-rtree__empty" role="status">
              No entry point's tree holds a changed file. Turn off "Changed only" to see them all.
            </p>
          )}
          {rows.map((r) => {
            const branchKeys = (e: KeyboardEvent<HTMLDivElement>) => (e.key === "Enter" || e.key === " " || e.key === "ArrowRight" || e.key === "ArrowLeft") && (e.preventDefault(), toggle(r.key, e.key === "ArrowLeft" ? false : e.key === "ArrowRight" ? true : undefined));
            if (r.kind === "section") {
              const isOpen = openKeys.has(r.key);
              return (
                <div key={r.key} role="treeitem" aria-level={r.depth + 1} aria-expanded={isOpen} tabIndex={0} className="rae-rtree__row rae-rtree__section" onClick={(e) => toggleOnce(r.key, e.timeStamp)} onKeyDown={branchKeys} title="Components nothing in the project renders: a library does (a router's object, a nodeTypes map…)">
                  <span className="rae-rtree__chev" aria-hidden>{isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}</span>
                  <span className="rae-rtree__line">
                    <span className="rae-rtree__section-name">{r.label}</span>
                    <span className="rae-rtree__count">{r.count}</span>
                  </span>
                </div>
              );
            }
            if (r.kind === "cut")
              return (
                <div key={r.key} role="none" className="rae-rtree__group" style={{ paddingLeft: 8 + r.depth * 18 }} title={`The tree is listed up to its first ${STACK_LIMIT} elements: what else renders here isn't shown`}>
                  {guides(r.depth)}
                  <span className="rae-rtree__warn">
                    <IconWarning size={13} aria-hidden />
                    More not listed: cut at {STACK_LIMIT} elements
                  </span>
                </div>
              );
            if (r.kind === "when") {
              // a condition: a pill over what renders when it holds, folded like a branch
              const isOpen = !folded.has(r.key);
              return (
                <div key={r.key} role="treeitem" aria-level={r.depth + 1} aria-expanded={isOpen} tabIndex={0} className="rae-rtree__row rae-rtree__when" data-own={r.own || undefined} style={{ paddingLeft: 8 + r.depth * 18 }} onClick={(e) => toggleOnce(r.key, e.timeStamp)} onKeyDown={branchKeys} title={`What's under it renders when ${r.text}`}>
                  {guides(r.depth)}
                  <span className="rae-rtree__line">
                    <span className="rae-rtree__pill">
                      {isOpen ? <IconChevronDown size={12} aria-hidden /> : <IconChevronRight size={12} aria-hidden />}
                      when {clip(r.text)}
                    </span>
                    {r.own && <span className="rae-rtree__own">own</span>}
                    {!isOpen && <span className="rae-rtree__count">{r.count} inside</span>}
                  </span>
                </div>
              );
            }
            const el = r.el;
            const name = nameOf(el, r.node.id, r.depth === 0);
            // a library's element written as a tag (`<Link />`), or JSX only resolved to a file
            // (`<SomeContext.Provider />`): the tag is its name, the package / file a chip
            const libTag = el?.kind === "external" || el?.kind === "module" ? r.node.tag : undefined;
            // a compound's part (`<AppShell.Main />`): its own tag, the component it belongs to
            const partTag = el?.kind === "component" ? r.node.tag : undefined;
            const Icon = el ? KIND_META[el.kind].icon : undefined;
            const isOpen = openKeys.has(r.key);
            const conds = r.node.via === "renders" ? r.node.conditions?.filter((c) => c.kind !== "prop") : undefined;
            // a TanStack route by its id as written (`/_shell/wiki`), its URL beside when it differs
            const role = el?.nextRole ?? (el?.kind === "serverAction" ? "server action" : el?.kind === "route" && el.route && el.route.url !== el.name ? el.route.url : undefined);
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
                data-own={r.own || undefined}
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
                {Icon && el?.kind !== "component" && !libTag && <Icon size={13} className="rae-rtree__icon" aria-hidden />}
                {/* handed in as a prop: its name first, as it's written (`header={<Header />}`) */}
                {r.prop && (
                  <span className="rae-rtree__prop" title={`handed in as the prop "${r.prop}"`}>
                    {r.prop}
                  </span>
                )}
                <span className="rae-rtree__name">
                  {el?.kind === "component" || libTag ? (
                    <>
                      <span className="rae-jsx">&lt;</span>
                      {libTag ?? partTag ?? name}
                      <span className="rae-jsx"> /&gt;</span>
                    </>
                  ) : (
                    name
                  )}
                </span>
                {r.own && <span className="rae-rtree__own" title="Part of the own render shown above, not what it was handed">own</span>}
                {/* a component handed JSX: its own render around it, or not */}
                {r.ownToggle && (
                  <button
                    type="button"
                    className="rae-rtree__ownbtn"
                    aria-pressed={r.ownToggle.on}
                    title={`What ${name} renders itself: ${r.ownToggle.on ? "hide it" : "show it around what this call handed it, where it renders each"}`}
                    aria-label={`What ${name} renders itself`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const k = `${tabKey}|${r.key}`;
                      setOwnShown((o) => {
                        const next = new Set(o);
                        if (!next.delete(k)) next.add(k);
                        return next;
                      });
                      // (opened, to show it)
                      if (!openKeys.has(r.key)) toggle(r.key, true);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <IconRenderTree size={12} aria-hidden />
                    renders itself
                  </button>
                )}
                {/* a library's element: <Link /> and the package it's from */}
                {libTag && el?.kind === "external" && (
                  <span className="rae-rtree__lib" data-kind="external" title={`${libTag} from ${name} (a library)`}>
                    <IconExternal size={11} aria-hidden />
                    {name}
                  </span>
                )}
                {libTag && el?.kind === "module" && (
                  <span className="rae-rtree__lib" data-kind="module" title={`${libTag}, from ${el.filePath} (not a component the scan found: a context, a constant…)`}>
                    <IconFile size={11} aria-hidden />
                    {name}
                  </span>
                )}
                {role && <span className="rae-stack__role">{role}</span>}
                {r.side && (
                  <span className="rae-chip" data-boundary={r.side} title={`runs on the ${r.side === "client" ? "client" : r.side} from here down`}>
                    {r.side}
                  </span>
                )}
                {/* a top-level one: what its tree's files went through, one badge per kind */}
                {diffOverlay && (r.depth === 0 || /^r\.\d+$/.test(r.key)) && changes.get(r.node.id) && <FileChangeBadges by={changes.get(r.node.id)!} snapshot={snapshot} />}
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

      <StatusSlot side="left">
        <StatusText icon={<IconSelect size={13} aria-hidden />}>
          Click an item to open it · double-click (or the chevron, → / ←) opens a branch · a "when" pill folds what renders when it holds · "renders itself" shows a component's own render around what it was handed
        </StatusText>
      </StatusSlot>
      <StatusSlot side="right">
        <ActionIconButton label="Back: the previous place (⌘ [)" icon={<IconBack />} size="xs" w="26px" h="26px" minW="26px" color="fg.muted" disabled={!canBack} onClick={goBack} />
        <ActionIconButton label="Forward: the next place (⌘ ])" icon={<IconForward />} size="xs" w="26px" h="26px" minW="26px" color="fg.muted" disabled={!canForward} onClick={goForward} />
      </StatusSlot>
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu?.entries ?? []} title={menu?.title} />
    </div>
  );
}

/** One pill per kind of change: "A 3", "M 5"; the files in its tooltip. */
function FileChangeBadges({ by, snapshot }: { by: FileChanges; snapshot: { nodes: Record<string, GraphNode | undefined> } }) {
  return (
    <span className="rae-rtree__changes">
      {CHANGE_ORDER.filter((c) => by[c].length).map((c) => (
        <span key={c} className="rae-rtree__chg" data-change={c} title={`${CHANGE_WORD[c]} files in its tree: ${by[c].map((f) => snapshot.nodes[f]?.filePath ?? f).join(", ")}`}>
          {CHANGE_LETTER[c]} {by[c].length}
        </span>
      ))}
    </span>
  );
}

const clip = (s: string) => (s.length > COND_MAX ? s.slice(0, COND_MAX - 1) + "…" : s);

/** Elements under a branch (all levels). */
function countBelow(n: StackNode): number {
  return n.kids.reduce((sum, k) => sum + 1 + countBelow(k), 0);
}
