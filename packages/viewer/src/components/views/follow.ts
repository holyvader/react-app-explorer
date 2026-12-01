import { rootHolding } from "../../graph/renderStack.ts";
import { relationFilterOf, useExplorer } from "../../store.ts";

/**
 * A tree row clicked while the render stack or the ledger is the main view: go there in it. The
 * stack switches to an entry point holding it (the one shown, if it does); the ledger brings its
 * row (a file: its declarations; a folder: what's in it) into sight.
 */
export function followInView(id: string) {
  const st = useExplorer.getState();
  if (st.viewMode === "diagram" || !st.snapshot || !st.index) return;
  const root = st.viewMode === "stack" ? rootHolding(st.snapshot, st.index, id, relationFilterOf(st).libraries, st.stackRoot) : undefined;
  st.focusInView(id, root);
}
