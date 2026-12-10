import { openSearch } from "./codeEditor.ts";
import { type TreeView, useExplorer } from "../store.ts";

/* The side panel's views (the activity bar, ⌘⇧E / ⌘⇧F / ⌃⇧G): picking one, and the Search view's field. */

/** Shows a side view; its own icon (or key) again folds the side panel away. Search focuses its field. */
export function pickSideView(v: TreeView) {
  const s = useExplorer.getState();
  if (v === s.treeView && s.treeOpen) return s.setTreeOpen(false);
  s.setTreeView(v);
  if (v === "search") focusSideSearch();
}

/** Shows a side view without folding (the keys: VS Code's ⌘⇧E / ⌘⇧F / ⌃⇧G focus theirs); Search with `query`. */
export function showSideView(v: TreeView, query?: string) {
  useExplorer.getState().setTreeView(v);
  if (v === "search") focusSideSearch(query);
}


/** Focuses the Search view's field (once it's mounted), its text selected. */
export function focusSideSearch(query?: string) {
  if (query) openSearch(query);
  let tries = 0;
  const go = () => {
    const input = document.querySelector<HTMLInputElement>(".rae-sidesearch input");
    if (input) return (input.focus(), input.select());
    if (++tries < 10) requestAnimationFrame(go);
  };
  requestAnimationFrame(go);
}
