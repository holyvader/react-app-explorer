import { ActionIconButton, ContextMenu, type MenuEntry, SearchSelect, Switch } from "@rae/design-system";
import { IconBack, IconChevronDown, IconChevronRight, IconCollapseAll, IconExpandAll, IconExternal, IconFile, IconForward, IconPin, IconRenderTree, IconSelect, IconWarning } from "@rae/design-system/icons";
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
import { type OwnRender, OwnRenderPopup } from "./OwnRenderPopup.tsx";
import { pinEntry, usesMenuEntries, viewMenuEntries } from "./viewMenu.tsx";
import "./views.css";

/** Levels open at first in a big tree (the entry point, its layouts and page, and a level under them); a tree of up to `OPEN_ALL` elements opens whole. */
const OPEN_DEPTH = 4;
const OPEN_ALL = 80;
/** Characters of a condition on a row before "…" (the whole of it in the row's tooltip). */
const COND_MAX = 60;
const BADGE_MARK: Record<StackBadge["kind"], string> = { function: "ƒ", type: "{}", hook: "⚓" };
const CHANGE_ORDER: ChangeKind[] = ["added", "changed", "removed"];
const CHANGE_BG: Record<ChangeKind, string> = { added: "diff.added.solid", changed: "diff.changed.solid", removed: "diff.removed.solid" };


/** A condition on its own line, above what it renders: not an element, not focusable. */
interface WhenRow {
  kind: "when";
  key: string;
  depth: number;
  text: string;
  /** One element's (the row right under it, same indent); else shared by the rows indented under it. */
  own?: boolean;
  /** "As written": a prop holding several elements, `text={…}`, they under it. */
  attr?: boolean;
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
  /** Handed to its parent as this prop (`switcher={<X />}`): a `{switcher}` badge before its name. */
  prop?: string;
  /** "As written": the prop drawn as the attribute it is, `switcher={<X />}`. */
  attr?: boolean;
  /** "As written", a component handed JSX: what it renders itself (the icon by its name opens it); that JSX its rows, always open. */
  ownRender?: StackNode[];
  /** "As written": handed JSX under it — open by default, at any depth. */
  handed?: boolean;
}

/** A closed branch that isn't an element: what no entry point reaches (`r`, at the end), or ("as written") a component's own render. */
interface SectionRow {
  kind: "section";
  key: string;
  depth: number;
  count: number;
  label: string;
}

type Row = ElRow | WhenRow | SectionRow;
type Item = { k: StackNode; i: number; conds: string[]; prop?: string };

const keyOf = (path: readonly (number | string)[]) => path.join(".");
/** A child's conditions as text, the prop it's handed as left out (that's its badge). */
const itemOf = (k: StackNode, i: number): Item => {
  const conds = k.via === "renders" ? (k.conditions ?? []) : [];
  // a layout's page is its children too
  return { k, i, conds: conds.filter((c) => c.kind !== "prop").map(formatCondition), prop: k.via === "children" ? "children" : conds.find((c) => c.kind === "prop")?.expr };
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
  const asWritten = useExplorer((s) => s.treeAsWritten);
  // the entry point picked to stay in: its tree alone (a "not reached" one too); none, or gone: all
  const entryId = useExplorer((s) => s.treeEntry);
  const picked = useMemo(() => {
    if (!forest || !entryId) return undefined;
    const i = forest.entries.findIndex((e) => e.id === entryId);
    if (i >= 0) return { node: forest.entries[i]!, path: [i] as (number | string)[] };
    const r = forest.rest.findIndex((e) => e.id === entryId);
    return r >= 0 ? { node: forest.rest[r]!, path: ["r", r] as (number | string)[] } : undefined;
  }, [forest, entryId]);
  // pinned starts: tabs over the tree (per project); a pin's tab shows its tree alone
  const allPins = useExplorer((s) => s.treePins);
  const tab = useExplorer((s) => s.treeTab);
  const pins = useMemo(() => (snapshot?.rootDir ? (allPins[snapshot.rootDir] ?? []).filter((id) => snapshot.nodes[id]) : []), [allPins, snapshot]);
  const pinned = useMemo(() => (snapshot && index && tab && pins.includes(tab) ? pinnedTree(snapshot, index, filter, tab) : undefined), [snapshot, index, filter, tab, pins]);
  // one menu for the view: a row's right-click, or what a ƒ / {} / ⚓ count stands for
  // "as written": a component's own render, from the icon by its name
  const [ownPopup, setOwnPopup] = useState<OwnRender>();
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; entries: MenuEntry[]; title?: ReactNode }>();

  // every row of the tree (folded or not), in order
  const all = useMemo(() => {
    const out: Row[] = [];
    if (!forest || !snapshot) return out;
    const walk = (n: StackNode, path: (number | string)[], depth: number, extra?: string, above?: string, prop?: string, attr?: boolean) => {
      const el = snapshot.nodes[n.id];
      const side = el && el.kind !== "external" ? boundaryOf(el) : above;
      // only libraries' elements under it: they open like anything else, but start closed
      const libOnly = n.kids.length > 0 && n.kids.every((k) => snapshot.nodes[k.id]?.kind === "external");
      if (extra) out.push({ kind: "when", key: `${keyOf(path)}~own`, depth, text: extra, own: true });
      const items = n.kids.map(itemOf);
      // as written, a component handed JSX: that JSX is what's under it (each prop as its attribute,
      // then its children) — always shown; what it renders itself opens from the icon by its name
      // (a route isn't a call: its pending / error components aren't handed JSX, its routes not its own render)
      const handed = asWritten && el?.kind !== "route" ? items.filter((x) => x.prop) : [];
      const own = items.filter((x) => !handed.includes(x));
      // only a component has a render of its own to tuck away; anything else lists the rest after
      const ownRender = handed.length && own.length && el?.kind === "component" ? own.map((x) => x.k) : undefined;
      out.push({
        kind: "el",
        node: n,
        key: keyOf(path),
        depth,
        el,
        branch: handed.length ? true : n.kids.length > 0,
        libOnly: !handed.length && libOnly,
        side: side !== (above ?? "server") ? side : undefined,
        prop,
        attr,
        ownRender,
        handed: handed.length > 0,
      });
      if (!handed.length) return emit(items, path, depth + 1, side);
      for (const name of [...new Set(handed.filter((x) => x.prop !== "children").map((x) => x.prop!))]) {
        const mine = handed.filter((x) => x.prop === name);
        if (mine.length === 1) {
          const x = mine[0]!;
          walk(x.k, [...path, x.i], depth + 1, x.conds.length ? x.conds.join(" ∧ ") : undefined, side, name, true);
        } else {
          out.push({ kind: "when", key: `${keyOf(path)}~p~${name}`, depth: depth + 1, text: name, attr: true });
          emit(mine.map((x) => ({ ...x, prop: undefined })), path, depth + 2, side);
        }
      }
      emit(handed.filter((x) => x.prop === "children").map((x) => ({ ...x, prop: undefined })), path, depth + 1, side);
      if (!ownRender) emit(own, path, depth + 1, side);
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
    if (pinned) {
      walk(pinned, ["p"], 0);
      return out;
    }
    if (picked) {
      walk(picked.node, picked.path, 0);
      return out;
    }
    // (keys keep each entry point's index, whichever are left out)
    forest.entries.forEach((e, i) => shows(e.id) && walk(e, [i], 0));
    const rest = forest.rest.filter((e) => shows(e.id));
    if (rest.length) {
      out.push({ kind: "section", key: "r", depth: 0, count: rest.length, label: "Not reached from an entry point" });
      forest.rest.forEach((e, i) => shows(e.id) && walk(e, ["r", i], 1));
    }
    return out;
  }, [forest, snapshot, picked, pinned, shows, asWritten]);
  const elements = useMemo(() => all.filter((r): r is ElRow => r.kind === "el"), [all]);
  // what's open, per tree (a new snapshot or filter starts over); the "not reached" branch starts closed
  // (each tab keeps its own: back on a tab, it's as you left it)
  const tabKey = pinned ? `pin:${tab}` : "all";
  // (what the open rows belong to: the tab's tree and how it's drawn — not the row list, rebuilt on every switch)
  const source: object | undefined = pinned ?? picked?.node ?? forest;
  const variant = `${asWritten}|${changedOnly}`;
  const [openByTab, setOpen] = useState<Record<string, { of?: object; variant: string; keys: ReadonlySet<string> }>>({});
  const open = openByTab[tabKey];
  const openKeys = useMemo(
    () => (open && open.of === source && open.variant === variant ? open.keys : new Set(elements.filter((r) => r.branch && (!!r.handed || (!r.libOnly && (picked || pinned || !r.key.startsWith("r.")) && (elements.length <= OPEN_ALL || r.key.split(".").length <= OPEN_DEPTH - 1)))).map((r) => r.key))),
    [open, source, variant, elements, picked, pinned],
  );
  const setKeys = (keys: ReadonlySet<string>) => setOpen((o) => ({ ...o, [tabKey]: { of: source, variant, keys } }));
  const toggle = (key: string, to?: boolean) => {
    const next = new Set(openKeys);
    if (to ?? !next.has(key)) next.add(key);
    else next.delete(key);
    setKeys(next);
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
  // (not in the entry point picked: all of them come back first, then it's looked for again)
  // (nor in the pinned start's tab: back to All)
  const elsewhere = !!focus && focus.n !== seenFocus && (!!picked || !!pinned) && !elements.some(marks);
  useEffect(() => {
    if (!elsewhere) return;
    const st = useExplorer.getState();
    if (st.treeTab) st.setTreeTab(undefined);
    else st.setTreeEntry(undefined);
  }, [elsewhere]);
  if (focus && focus.n !== seenFocus && !elsewhere) {
    setSeenFocus(focus.n);
    const hits = elements.filter(marks);
    if (hits.length) {
      const next = new Set(openKeys);
      for (const h of hits) {
        const parts = h.key ? h.key.split(".") : [];
        for (let i = 0; i < parts.length; i++) {
          const up = parts.slice(0, i).join(".");
          // (and, as written, an ancestor's folded own render it's in)
          next.add(up).add(`${up}~render`);
        }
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
  // a picker row: its name, and what changed in its tree's files (comparing)
  const entryOption = (id: string) => {
    const by = diffOverlay ? changes.get(id) : undefined;
    return {
      value: id,
      label: nameOf(snapshot.nodes[id], id, true),
      badges: by
        ? CHANGE_ORDER.filter((c) => by[c].length).map((c) => ({ text: `${CHANGE_LETTER[c]} ${by[c].length}`, bg: CHANGE_BG[c], title: `${by[c].length} ${CHANGE_WORD[c]} file${by[c].length > 1 ? "s" : ""}` }))
        : undefined,
    };
  };
  // the trees cut at STACK_LIMIT among those shown
  const cut = pinned ? [] : picked ? forest.cut.filter((id) => id === picked.node.id) : forest.cut.filter(shows);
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
          {/* JSX handed to a component as written (props as attributes, then children), or where it renders */}
          <Switch size="xs" checked={asWritten} onCheckedChange={(on) => useExplorer.getState().setTreeAsWritten(on)} label="Show what a component is handed as written: props, then children">
            <span className="rae-rtree__switch">As written</span>
          </Switch>
          {/* comparing: only what changed, or everything */}
          {snapshot.diff && (
            <Switch size="xs" checked={changedOnlySetting} onCheckedChange={(on) => useExplorer.getState().setTreeChangedOnly(on)} label="Only entry points with changes">
              <span className="rae-rtree__switch">Changed only</span>
            </Switch>
          )}
          {/* stay in one entry point: its tree alone, Find in it alone */}
          <SearchSelect
            label="Entry point"
            size="xs"
            width="440px"
            placeholder="Filter entry points…"
            value={picked ? entryId! : ""}
            disabled={!!pinned}
            onValueChange={(v) => useExplorer.getState().setTreeEntry(v || undefined)}
            options={[
              { value: "", label: `All${changedOnly ? " changed" : ""} ${isRoutes ? "routes" : "entry points"}` },
              ...forest.entries.filter((e) => shows(e.id)).map((e) => entryOption(e.id)),
              ...forest.rest.filter((e) => shows(e.id)).map((e) => ({ ...entryOption(e.id), group: "Not reached from an entry point" })),
            ]}
          />
          {/* everything open is a lot across every entry point: only within one */}
          <ActionIconButton
            label={picked || pinned ? "Expand all" : "Expand all: pick an entry point first"}
            icon={<IconExpandAll />}
            size="xs"
            w="28px"
            h="28px"
            minW="28px"
            color="kind.module.fg"
            disabled={!picked && !pinned}
            onClick={() => setKeys(new Set(branches))}
          />
          <ActionIconButton label="Collapse all" icon={<IconCollapseAll />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" onClick={() => setKeys(new Set(pinned ? ["p"] : picked ? [picked.path.join(".")] : []))} />
        </div>
      </div>

      {/* pinned starts: All, then each pin (its tree alone; its letter when it changed) */}
      {pins.length > 0 && (
        <div className="rae-rtree__tabs" role="tablist" aria-label="Starts">
          <button type="button" role="tab" aria-selected={!pinned} className="rae-rtree__tab" onClick={() => useExplorer.getState().setTreeTab(undefined)}>
            All
          </button>
          {pins.map((id) => {
            const el = snapshot.nodes[id]!;
            const change = diffOverlay ? changeOf(snapshot, id) : undefined;
            const label = el.kind === "component" ? `<${displayName(el)} />` : nameOf(el, id, true);
            return (
              <span key={id} role="tab" aria-selected={pinned?.id === id} className="rae-rtree__tab" data-change={change}>
                <button type="button" className="rae-rtree__tab-open" title={`${label} — a pinned start`} onClick={() => useExplorer.getState().setTreeTab(id)}>
                  <IconPin size={12} aria-hidden />
                  <span className="rae-rtree__tab-name">{label}</span>
                  {change && (
                    <span className="rae-stack__change" data-change={change} title={`${CHANGE_WORD[change]} in this diff`}>
                      {CHANGE_LETTER[change]}
                    </span>
                  )}
                </button>
                <button type="button" className="rae-rtree__tab-close" aria-label={`Unpin ${label}`} title="Unpin" onClick={() => snapshot.rootDir && useExplorer.getState().unpinTreeStart(snapshot.rootDir, id)}>
                  ✕
                </button>
              </span>
            );
          })}
        </div>
      )}

      <div className="rae-view__scroll">
        <div className="rae-rtree__list" role="tree" aria-label="Render tree" ref={list}>
          {rows.length === 0 && changedOnly && (
            <p className="rae-view__note rae-rtree__empty" role="status">
              No entry point's tree holds a changed file. Turn off "Changed only" to see them all.
            </p>
          )}
          {rows.map((r, i) => {
            if (r.kind === "section") {
              const isOpen = openKeys.has(r.key);
              const nested = r.key !== "r";
              return (
                <div key={r.key} role="treeitem" aria-level={r.depth + 1} aria-expanded={isOpen} tabIndex={0} className={`rae-rtree__row ${nested ? "rae-rtree__render" : "rae-rtree__section"}`} style={nested ? { paddingLeft: 8 + r.depth * 18 } : undefined} onClick={(e) => toggleOnce(r.key, e.timeStamp)} onKeyDown={(e) => (e.key === "Enter" || e.key === " " || e.key === "ArrowRight" || e.key === "ArrowLeft") && (e.preventDefault(), toggle(r.key, e.key === "ArrowLeft" ? false : e.key === "ArrowRight" ? true : undefined))} title={nested ? "What the component renders itself (its implementation), besides what this call handed it" : "Components nothing in the project renders: a library does (a router's object, a nodeTypes map…)"}>
                  {nested && guides(r.depth)}
                  <span className="rae-rtree__chev" aria-hidden>{isOpen ? <IconChevronDown size={13} /> : <IconChevronRight size={13} />}</span>
                  <span className="rae-rtree__line">
                    <span className="rae-rtree__section-name">{r.label}</span>
                    <span className="rae-rtree__count">{r.count}</span>
                  </span>
                </div>
              );
            }
            if (r.kind === "when") {
              // one element's condition: part of its item (a click opens it)
              const owner = r.own ? rows[i + 1] : undefined;
              return (
                <div key={r.key} role="none" className="rae-rtree__group" data-own={r.own || undefined} data-change={owner?.kind === "el" && diffOverlay ? changeOf(snapshot, owner.node.id) : undefined} onClick={owner?.kind === "el" ? () => openRow(owner) : undefined} style={{ paddingLeft: 8 + r.depth * 18 }} title={r.attr ? `passed as the prop ${r.text}: the elements under this line` : r.own ? `rendered when ${r.text}` : `the rows under this line render when ${r.text}`}>
                  {guides(r.depth)}
                  {r.attr ? (
                    <span className="rae-rtree__group-text rae-rtree__attr-line">
                      <span className="rae-rtree__attr">{r.text}</span>={"{…}"}
                    </span>
                  ) : (
                    <span className="rae-rtree__group-text">◇ {clip(r.text)}</span>
                  )}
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
                {/* handed to its parent as a prop: the prop's name first */}
                {r.prop && r.attr && (
                  <span className="rae-rtree__attr" title={`passed to its parent as the prop "${r.prop}"`}>
                    {r.prop}
                    <span className="rae-jsx">={"{"}</span>
                  </span>
                )}
                {r.prop && !r.attr && (
                  <span className="rae-rtree__prop" title={`passed to its parent as the prop "${r.prop}"`}>
                    {`{${r.prop}}`}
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
                {r.prop && r.attr && <span className="rae-rtree__attr-close">{"}"}</span>}
                {/* as written: what it renders itself, beside what this call handed it (under its row) */}
                {r.ownRender && (
                  <button
                    type="button"
                    className="rae-rtree__ownbtn"
                    title={`What ${name} renders itself (${r.ownRender.length}): its implementation, besides what this call handed it`}
                    aria-label={`What ${name} renders itself`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const box = e.currentTarget.getBoundingClientRect();
                      setOwnPopup({ at: { x: box.left, y: box.bottom }, owner: r.node, own: r.ownRender! });
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <IconRenderTree size={12} aria-hidden />
                    {r.ownRender.length}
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

      <div className="rae-stack__foot" role="toolbar" aria-label="Render tree">
        <span className="rae-stack__hint">
          <IconSelect size={13} aria-hidden />
          Click an item to open it · double-click (or the chevron, → / ←) opens a branch · ◇ is when the rows under it render
        </span>
        <ActionIconButton label="Back: the previous place (⌘ [)" icon={<IconBack />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" disabled={!canBack} onClick={goBack} />
        <ActionIconButton label="Forward: the next place (⌘ ])" icon={<IconForward />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" disabled={!canForward} onClick={goForward} />
      </div>
      <OwnRenderPopup value={ownPopup} onClose={() => setOwnPopup(undefined)} />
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
