import type { MenuEntry } from "@rae/design-system";
import { IconNewTab } from "@rae/design-system/icons";
import { nodeIcon } from "../../lib/kinds.tsx";
import { useExplorer } from "../../store.ts";
import { elementMenu, reveal } from "../menus/elementMenu.tsx";

const I = 14;

/**
 * An element's right-click menu in the render tree and call tree: the shared element menu
 * (menus/elementMenu.tsx) with the view's own group (opening a branch, a tab…). Nothing about the
 * diagram: there's none to change here.
 */
export function viewMenuEntries(id: string, own: MenuEntry[] = []): MenuEntry[] {
  return elementMenu(id, { own });
}

/**
 * "Open in new tab" / "Close its tab" (the render tree's tabs) — only while the render tree is the
 * main view, for a component, route or file; from the tree's rows and the file tree alike.
 */
export function pinEntry(id: string): MenuEntry | undefined {
  const st = useExplorer.getState();
  const dir = st.snapshot?.rootDir;
  const kind = st.snapshot?.nodes[id]?.kind;
  if ((st.viewMode !== "tree" && st.viewMode !== "calls") || !dir || (kind !== "component" && kind !== "route" && kind !== "module")) return undefined;
  const isPinned = (st.treePins[dir] ?? []).includes(id);
  return {
    type: "item",
    value: "pin",
    label: isPinned ? "Close its tab" : "Open in new tab",
    icon: <IconNewTab size={I} />,
    onSelect: () => (isPinned ? st.unpinTreeStart(dir, id) : st.pinTreeStart(dir, id)),
  };
}

/** What a ƒ / {} / ⚓ count stands for, as a menu: a click shows one's details. */
export function usesMenuEntries(ids: string[]): MenuEntry[] {
  const s = useExplorer.getState().snapshot;
  return ids.map((id) => {
    const n = s?.nodes[id];
    const Icon = n ? nodeIcon(n) : undefined;
    return { type: "item", value: id, label: n?.name ?? id, icon: Icon ? <Icon size={I} /> : undefined, hint: n?.filePath.split("/").pop(), onSelect: () => reveal(id) };
  });
}
