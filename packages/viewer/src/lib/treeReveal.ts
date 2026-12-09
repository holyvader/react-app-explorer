import { create } from "zustand";
import { useExplorer } from "../store.ts";

/**
 * "Reveal in project tree" from elsewhere (a component picked in Live preview): the file tree opens
 * on its Project tab, its folders open down to the element shown, and the row is centred. `n` bumps
 * per request (FileTree passes it on as the tree's reveal nonce).
 */
export const useTreeReveal = create<{ n: number }>(() => ({ n: 0 }));

export function revealInTree() {
  const st = useExplorer.getState();
  if (!st.treeOpen) st.setTreeOpen(true);
  if (st.treeView !== "project") st.setTreeView("project");
  useTreeReveal.setState((s) => ({ n: s.n + 1 }));
}
