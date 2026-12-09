import type { MenuEntry } from "@rae/design-system";
import { IconFocus, IconModule, IconPlus, IconRoute } from "@rae/design-system/icons";
import { isFolder } from "../graph/drawn.ts";
import { impactOf } from "../graph/impact.ts";
import type { TreeNode } from "../graph/tree.ts";
import { useExplorer } from "../store.ts";
import { diagramOwn, folderOwn, relationsGroup } from "./nodeMenu.tsx";
import { elementMenu } from "./menus/elementMenu.tsx";
import { pinEntry } from "./views/viewMenu.tsx";

const I = 14;

/**
 * A file-tree row's right-click menu: the shared element menu (menus/elementMenu.tsx), with the main
 * view's own group. The diagram: add it (with its file) or go to it, its parents / children / folders,
 * Uses ▸ / Used by ▸, and the routes (every route in the Files view, the ones the diff affects in the
 * Changes view). Render tree / Call tree: "Open in new tab".
 */
export function treeMenuEntries(n: TreeNode, changesView: boolean): MenuEntry[] {
  const id = n.id ?? (n.kind === "folder" ? n.key : undefined);
  const routes = routesEntry(changesView);
  if (!id) return routes ? [routes] : [];
  return elementMenuFor(id, routes);
}

/**
 * An element's menu wherever it's shown outside the diagram itself (a tree row, a link in the
 * details, a breadcrumb, a mention), by the main view.
 */
export function elementMenuFor(id: string, routes?: MenuEntry | null): MenuEntry[] {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return [];
  if (st.viewMode !== "diagram") {
    if (!s.nodes[id] && !isFolder(id)) return [];
    const pin = pinEntry(id);
    return elementMenu(id, { own: pin ? [pin] : [] });
  }
  const onDiagram = st.graph.elements.some((e) => e.id === id);
  const node = s.nodes[id];
  const own: MenuEntry[] = [];
  if (onDiagram) own.push({ type: "item", value: "reveal", label: "Go to on diagram", icon: <IconFocus size={I} />, onSelect: () => st.addNodes([id], { select: id, focus: id }) });
  else {
    own.push({ type: "item", value: "add", label: "Add to diagram", icon: <IconPlus size={I} />, onSelect: () => st.addNodes([id], { select: id, focus: id }) });
    // a declaration: with the file it's in, as a row of that file (already so with Settings → "Add with their file")
    const file = node && node.kind !== "module" && !node.file && !st.addWithFile ? node.moduleId : undefined;
    if (file && s.nodes[file]) own.push({ type: "item", value: "add-file", label: "Add with its file", icon: <IconModule size={I} />, hint: s.nodes[file]!.name, onSelect: () => st.addNodes([file, id], { select: id, focus: id }) });
  }
  own.push(...(isFolder(id) ? folderOwn(id, false) : diagramOwn(id, false)));
  return elementMenu(id, { own, relations: isFolder(id) ? undefined : relationsGroup(id), extra: routes ? [routes] : undefined });
}

/** "Show all routes" (Files view), or "Show the routes this diff affects" (Changes view); asks first when many. */
export function routesEntry(changesView: boolean): MenuEntry | null {
  const st = useExplorer.getState();
  const { snapshot: s, index } = st;
  if (!s || !index) return null;
  const all = Object.values(s.nodes).filter((n) => n.kind === "route").map((n) => n.id);
  if (!all.length) return null;
  const drawn = new Set(st.graph.elements.map((e) => e.id));
  if (changesView && s.diff) {
    const affected = impactOf(s, index).routes.map((r) => r.id);
    const fresh = affected.filter((x) => !drawn.has(x));
    return {
      type: "item",
      value: "routes-affected",
      label: affected.length ? "Show the routes this diff affects" : "No route is affected",
      icon: <IconRoute size={I} />,
      hint: affected.length ? `${fresh.length} of ${affected.length}` : undefined,
      disabled: !fresh.length,
      onSelect: () => st.requestAdd(fresh, "The routes this diff affects"),
    };
  }
  const fresh = all.filter((x) => !drawn.has(x));
  return {
    type: "item",
    value: "routes-all",
    label: "Show all routes",
    icon: <IconRoute size={I} />,
    hint: `${fresh.length} of ${all.length}`,
    disabled: !fresh.length,
    onSelect: () => st.requestAdd(fresh, "All routes"),
  };
}
