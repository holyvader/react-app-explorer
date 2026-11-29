import type { Edge, EdgeKind, Snapshot } from "@rae/schema";
import type { MenuEntry } from "@rae/design-system";
import type { ReactNode } from "react";
import {
  IconAgent,
  IconArrowDown,
  IconArrowUp,
  IconChevronsDown,
  IconChevronsUp,
  IconRenderedBy,
  IconCopy,
  IconFocus,
  IconFolder,
  IconFile,
  IconFolderTree,
  IconFolderUp,
  IconInvokes,
  IconRenders,
  IconRenderTree,
  IconRouteChain,
  IconRemove,
  IconLayout,
  IconOpen,
  IconRelations,
  IconSelect,
  IconUnwrap,
} from "@rae/design-system/icons";
import { FOLDER_PREFIX, isFolder, routeChain, routeOf } from "../graph/drawn.ts";
import { folderContents, folderExpansion, folderPath, foldersAbove, parentFolders } from "../graph/folder.ts";
import { isFiltered } from "../graph/packages.ts";
import { downKinds, hasUndrawn, INVOKES, reachable, type EdgeKinds } from "../graph/relations.ts";
import { fileOf } from "../lib/diff.ts";
import { canOpenEditor, editorUrl, openInEditor } from "../lib/editor.ts";
import { KIND_META } from "../lib/kinds.tsx";
import { displayName } from "../lib/displayName.ts";
import { relationFilterOf, useExplorer } from "../store.ts";
import { useAgent } from "../lib/agent.ts";

/** Each relation, read both ways: what the node points at, and what points at it. */
const RELATIONS: { kinds: EdgeKind[]; out: string; in: string }[] = [
  { kinds: ["imports"], out: "Imports", in: "Imported by" },
  { kinds: ["declares"], out: "Declares", in: "Declared in" },
  { kinds: ["renders"], out: "Components it renders", in: "Components rendering it" },
  { kinds: ["usesHook"], out: "Uses hooks", in: "Hook used by" },
  { kinds: ["invokes", "invokesAction"], out: "Functions it calls", in: "Invoked by" },
  { kinds: ["usesType"], out: "Uses types", in: "Type used by" },
  { kinds: ["navigates"], out: "Navigates to", in: "Navigated to from" },
  { kinds: ["fetches"], out: "Calls APIs", in: "API called by" },
  { kinds: ["revalidates"], out: "Revalidates", in: "Revalidated by" },
  { kinds: ["runsBefore"], out: "Runs before routes", in: "Middleware" },
  { kinds: ["invalidates"], out: "Invalidates caches", in: "Invalidated by" },
  { kinds: ["routeFile"], out: "Route files", in: "Route" },
  { kinds: ["routeChild"], out: "Nested routes", in: "Parent route" },
];

/** "Ask Claude about this": the element (or the whole selection it's part of) attached to the next message. */
function askClaude(id: string, selection: string[]): MenuEntry {
  const ids = selection.length > 1 && selection.includes(id) ? selection : [id];
  return { type: "item", value: "ask-claude", label: ids.length > 1 ? `Ask Claude about ${ids.length} selected` : "Ask Claude about this", icon: <IconAgent size={I} />, onSelect: () => useAgent.getState().attach(ids) };
}

/** Items listed per submenu before "Show all" is the way to get the rest. */
const MAX_ITEMS = 60;
const I = 14;

function relationMenu(label: string, edges: Edge[], side: "from" | "to", anchor: string, s: Snapshot, onCanvas: Set<string>): MenuEntry | null {
  const ids = [...new Set(edges.map((e) => e[side]))].filter((id) => s.nodes[id]);
  if (!ids.length) return null;
  const { addNodes, requestAdd } = useExplorer.getState();
  const missing = ids.filter((id) => !onCanvas.has(id));
  ids.sort((a, b) => Number(onCanvas.has(a)) - Number(onCanvas.has(b)) || displayName(s.nodes[a]!).localeCompare(displayName(s.nodes[b]!)));
  const items: MenuEntry[] = ids.slice(0, MAX_ITEMS).map((id) => {
    const n = s.nodes[id]!;
    const Icon = KIND_META[n.kind].icon;
    return {
      type: "item",
      value: `${label}:${id}`,
      label: displayName(n),
      icon: <Icon size={I} />,
      hint: onCanvas.has(id) ? "✓ shown" : n.kind === "external" ? "library" : n.filePath.split("/").slice(-2, -1)[0] ?? "",
      onSelect: () => addNodes([id], { anchor, select: id }),
    };
  });
  return {
    type: "submenu",
    value: label,
    label,
    icon: <IconRelations size={I} />,
    hint: `${ids.length}`,
    entries: [
      {
        type: "item",
        value: `${label}:all`,
        label: missing.length ? `Show all (${missing.length} not shown)` : "All shown",
        disabled: !missing.length,
        onSelect: () => requestAdd(missing, `${label} (${displayName(s.nodes[anchor]!)})`, anchor),
      },
      { type: "separator" },
      ...items,
      ...(ids.length > MAX_ITEMS ? [{ type: "label" as const, label: `…and ${ids.length - MAX_ITEMS} more (use Show all)` }] : []),
    ],
  };
}

/** Everything that can be done to a node, for its right-click menu. */
export function nodeMenuEntries(id: string): MenuEntry[] {
  const st = useExplorer.getState();
  const { snapshot: s, index, editor, editors } = st;
  if (!s || !index) return [];
  const { expand, hideNode, hideNodes, arrange, addNodes } = st;
  const node = s.nodes[id];
  const holds = st.graph.elements.some((e) => e.parent === id);
  const entries: MenuEntry[] = [];

  if (isFolder(id)) {
    const path = folderPath(id);
    const drawnNow = new Set(st.graph.elements.map((e) => e.id));
    return [
      { type: "item", value: "select", label: "Select", icon: <IconSelect size={I} />, onSelect: () => st.selectMany([id]) },
      { type: "item", value: "center", label: "Center on canvas", icon: <IconFocus size={I} />, onSelect: () => addNodes([], { focus: id }) },
      askClaude(id, st.selection),
      { type: "separator" },
      {
        type: "item",
        value: "parent",
        label: "Show the parent folder",
        icon: <IconFolderUp size={I} />,
        disabled: !parentFolders(id, false).some((x) => !drawnNow.has(x)),
        onSelect: () => st.showParentFolders(id, false),
      },
      {
        type: "item",
        value: "parents",
        label: "Show all parent folders up to the root",
        icon: <IconFolderTree size={I} />,
        disabled: parentFolders(id, true).filter((x) => !drawnNow.has(x)).length < 2,
        onSelect: () => st.showParentFolders(id, true),
      },
      countedItem("files", "Show the files inside", <IconArrowDown size={I} />, folderExpansion(s, path, false), drawnNow, () => st.expandFolder(id, false)),
      countedItem("all", "Show everything inside", <IconChevronsDown size={I} />, folderExpansion(s, path, true), drawnNow, () => st.expandFolder(id, true)),
      ...subfolderMenu(id, path, drawnNow),
      { type: "separator" },
      { type: "item", value: "tidy", label: "Tidy up inside", icon: <IconLayout size={I} />, onSelect: () => void arrange(id) },
      ...(holds
        ? [{ type: "item", value: "hide-only", label: "Remove only this folder, keep what it holds", icon: <IconUnwrap size={I} />, onSelect: () => hideNode(id, { keepContents: true }) } satisfies MenuEntry]
        : []),
      { type: "item", value: "hide", label: holds ? "Remove with everything inside" : "Remove from the diagram", icon: <IconRemove size={I} />, hint: "⌫", onSelect: () => hideNode(id) },
    ];
  }
  if (!node) return [];

  const multi = st.selection.length > 1 && st.selection.includes(id);
  entries.push({ type: "item", value: "select", label: "Select", icon: <IconSelect size={I} />, onSelect: () => st.selectMany([id]) });
  if (node.absPath) {
    if (canOpenEditor(editors))
      entries.push({
        type: "item",
        value: "open",
        label: "Open in editor",
        icon: <IconOpen size={I} />,
        onSelect: () => void openInEditor(editorUrl(editor, node.absPath!, node.loc?.line, node.loc?.col)).catch((e: Error) => useExplorer.getState().notify(e.message)),
      });
    entries.push({
      type: "item",
      value: "copy",
      label: "Copy path",
      icon: <IconCopy size={I} />,
      onSelect: () => void navigator.clipboard.writeText(`${node.absPath}:${node.loc?.line ?? 1}`),
    });
  }
  entries.push({ type: "item", value: "center", label: "Center on canvas", icon: <IconFocus size={I} />, onSelect: () => addNodes([id], { focus: id }) });
  if (node.kind !== "external") entries.push(askClaude(id, st.selection));

  // Expand actions that would add nothing (no parents/children, or all drawn) are disabled.
  const drawnNow = new Set(st.graph.elements.map((e) => e.id));
  const rf = relationFilterOf(st);
  const can = (dir: "parents" | "children", deep: boolean, only?: EdgeKinds) => hasUndrawn(s, index, id, dir, deep, rf, drawnNow, only);
  const isComponent = node?.kind === "component";
  const down = downKinds(node?.kind);
  entries.push({ type: "separator" });
  {
    const route = routeOf(s, id);
    if (route) {
      const drawnIds = new Set(st.graph.elements.map((e) => e.id));
      entries.push({
        type: "item",
        value: "routeChain",
        label: "Show route chain",
        icon: <IconRouteChain size={I} />,
        hint: s.nodes[route]!.route!.url,
        disabled: !routeChain(s, route).some((x) => !drawnIds.has(x)),
        onSelect: () => st.showRouteChain(id),
      });
    }
  }
  entries.push({ type: "item", value: "parents", label: node?.kind === "component" ? "Rendered by" : "Show parents", icon: node?.kind === "component" ? <IconRenderedBy size={I} /> : <IconArrowUp size={I} />, disabled: !can("parents", false), onSelect: () => expand(id, "parents", false) });
  entries.push(
    countedItem("parents-all", isComponent ? "Rendered by, up to the route" : "Show all parents up to the root", <IconChevronsUp size={I} />, reachable(s, index, id, "parents", true, rf), drawnNow, () =>
      expand(id, "parents", true),
    ),
  );
  entries.push({
    type: "item",
    value: "children",
    label: isComponent ? "Renders" : "Show children",
    icon: isComponent ? <IconRenders size={I} /> : <IconArrowDown size={I} />,
    disabled: !can("children", false, down),
    onSelect: () => expand(id, "children", false, down),
  });
  entries.push(
    countedItem(
      "children-all",
      isComponent ? "Show the render tree" : "Show all children down to the leaves",
      isComponent ? <IconRenderTree size={I} /> : <IconChevronsDown size={I} />,
      reachable(s, index, id, "children", true, rf, down),
      drawnNow,
      () => expand(id, "children", true, down),
    ),
  );
  {
    const file = fileOf(s, id);
    if (file)
      entries.push({ type: "item", value: "file", label: "Show its file", icon: <IconFile size={I} />, hint: s.nodes[file]!.name, disabled: drawnNow.has(file), onSelect: () => addNodes([file, id], { anchor: id, select: id, focus: file }) });
  }
  if (node.kind === "module") {
    const drawnIds = new Set(st.graph.elements.map((e) => e.id));
    const own = foldersAbove(s, id, false)[0];
    const above = foldersAbove(s, id, true).filter((x) => !drawnIds.has(x));
    if (own) {
      entries.push({ type: "item", value: "folder", label: "Show its folder", icon: <IconFolderUp size={I} />, hint: folderPath(own), disabled: drawnIds.has(own), onSelect: () => st.showParentFolders(id, false) });
      entries.push({ type: "item", value: "folders-all", label: "Show all its folders up to the root", icon: <IconFolderTree size={I} />, disabled: above.length < 2, onSelect: () => st.showParentFolders(id, true) });
    }
  }
  if (isComponent && (index.out.get(id) ?? []).some((e) => INVOKES.includes(e.kind)))
    entries.push({ type: "item", value: "invokes", label: "Invokes", icon: <IconInvokes size={I} />, disabled: !can("children", false, INVOKES), onSelect: () => expand(id, "children", false, INVOKES) });

  // Relations, both ways, with "show all" or one by one. Libraries hidden by the filter stay hidden.
  const { libraries } = relationFilterOf(st);
  const onCanvas = new Set(st.graph.elements.map((e) => e.id));
  const keep = (other: string) => !isFiltered(s.nodes[other], libraries);
  const relations: MenuEntry[] = [];
  for (const r of RELATIONS) {
    const out = (index.out.get(id) ?? []).filter((e) => r.kinds.includes(e.kind) && keep(e.to));
    const inc = (index.in.get(id) ?? []).filter((e) => r.kinds.includes(e.kind) && keep(e.from));
    const a = relationMenu(r.out, out, "to", id, s, onCanvas);
    const b = relationMenu(r.in, inc, "from", id, s, onCanvas);
    if (a) relations.push(a);
    if (b) relations.push(b);
  }
  // Declarations don't import themselves: their file does. Show the file's imports, and who imports
  // this declaration specifically (importers naming its export, or the whole module via `* as`).
  if (node.kind !== "module" && node.kind !== "external" && node.moduleId) {
    const names = node.exportNames ?? [];
    const namesIt = (e: { specifiers?: string[] }) =>
      (e.specifiers ?? []).some((sp) => sp.startsWith("* as ") || names.some((n) => sp === n || sp.startsWith(`${n} as `)));
    const fileImports = (index.out.get(node.moduleId) ?? []).filter((e) => e.kind === "imports" && keep(e.to));
    const importedBy = names.length ? (index.in.get(node.moduleId) ?? []).filter((e) => e.kind === "imports" && keep(e.from) && namesIt(e)) : [];
    const a = relationMenu("Imports (its file)", fileImports, "to", id, s, onCanvas);
    const b = relationMenu("Imported by", importedBy, "from", id, s, onCanvas);
    relations.unshift(...[a, b].filter((x): x is MenuEntry => !!x));
  }
  if (relations.length) {
    entries.push({ type: "separator" });
    entries.push({ type: "label", label: "Relations" });
    entries.push(...relations);
  }

  entries.push({ type: "separator" });
  if (holds) {
    // a file's rows have their fixed order: nothing to tidy
    if (node.kind !== "module") entries.push({ type: "item", value: "tidy", label: "Tidy up inside", icon: <IconLayout size={I} />, onSelect: () => void arrange(id) });
    if (node.kind === "module") {
      entries.push({ type: "item", value: "hide-only", label: "Remove only this file, keep what it holds", icon: <IconUnwrap size={I} />, onSelect: () => hideNode(id, { keepContents: true }) });
    }
  }
  if (multi) {
    entries.push({ type: "item", value: "hide-selected", label: `Remove ${st.selection.length} selected`, icon: <IconRemove size={I} />, hint: "⌫", onSelect: () => hideNodes(st.selection) });
  }
  entries.push({ type: "item", value: "hide", label: holds ? "Remove with everything inside" : "Remove from the diagram", icon: <IconRemove size={I} />, hint: multi ? undefined : "⌫", onSelect: () => hideNode(id) });
  return entries;
}


/** The file's "+" menu: what it declares that isn't drawn — all at once, then each. */
export function containsEntries(id: string): MenuEntry[] {
  const st = useExplorer.getState();
  const { snapshot: s, index } = st;
  if (!s || !index) return [];
  const drawn = new Set(st.graph.elements.map((e) => e.id));
  const missing = (index.out.get(id) ?? []).filter((e) => e.kind === "declares" && !drawn.has(e.to)).map((e) => e.to);
  if (!missing.length) return [{ type: "label", label: "Everything inside is drawn" }];
  return [
    { type: "item", value: "all", label: `Show all ${missing.length}`, onSelect: () => st.requestAdd(missing, `Everything ${displayName(s.nodes[id]!)} declares`, id) },
    { type: "separator" },
    ...missing.map((m): MenuEntry => {
      const n = s.nodes[m]!;
      const Icon = KIND_META[n.kind].icon;
      return { type: "item", value: m, label: displayName(n), icon: <Icon size={I} />, hint: KIND_META[n.kind].label, onSelect: () => st.addNodes([m], { anchor: id }) };
    }),
  ];
}

/** A folder's "Subfolders" submenu: add all of them, or any one (as folders on the diagram). */
function subfolderMenu(id: string, path: string, drawn: ReadonlySet<string>): MenuEntry[] {
  const st = useExplorer.getState();
  if (!st.snapshot) return [];
  const subs = folderContents(st.snapshot, path).subfolders;
  if (!subs.length) return [];
  const missing = subs.filter((f) => !drawn.has(`${FOLDER_PREFIX}${f.path}`)).map((f) => `${FOLDER_PREFIX}${f.path}`);
  return [
    {
      type: "submenu",
      value: "subfolders",
      label: "Subfolders",
      icon: <IconFolder size={I} />,
      hint: `${subs.length}`,
      entries: [
        {
          type: "item",
          value: "subfolders:all",
          label: missing.length ? `Add all (${missing.length} not shown)` : "All shown",
          disabled: !missing.length,
          onSelect: () => st.requestAdd(missing, `The subfolders of ${path}`, id),
        },
        { type: "separator" },
        ...subs.map(
          (f): MenuEntry => ({
            type: "item",
            value: `subfolders:${f.path}`,
            label: f.name,
            icon: <IconFolder size={I} />,
            hint: drawn.has(`${FOLDER_PREFIX}${f.path}`) ? "✓ shown" : `${f.count}`,
            onSelect: () => st.addNodes([`${FOLDER_PREFIX}${f.path}`], { anchor: id }),
          }),
        ),
      ],
    },
  ];
}

/**
 * A batch add ("up to the root", "everything inside"…) with how many it would add as its hint;
 * past the confirmation limit the hint says it will ask first. Disabled when it would add nothing.
 */
function countedItem(value: string, label: string, icon: ReactNode, ids: string[], drawn: ReadonlySet<string>, onSelect: () => void): MenuEntry {
  const fresh = ids.filter((x) => !drawn.has(x)).length;
  const asks = fresh > useExplorer.getState().confirmAbove;
  return { type: "item", value, label, icon, hint: fresh ? `${asks ? "⚠ " : ""}${fresh}` : undefined, disabled: !fresh, onSelect };
}
