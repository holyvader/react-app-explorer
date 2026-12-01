import { FOLDER_PREFIX } from "../../graph/drawn.ts";
import { biggestRoot, placeHolds, rootHolding, stackRoots } from "../../graph/renderStack.ts";
import { isStackView, relationFilterOf, useExplorer } from "../../store.ts";

/**
 * A tree row clicked while the render stack is the main view: go there in it. Already in the part
 * shown (the block zoomed into): it's marked where it is, the stack doesn't move. Else an entry
 * point holding it (the one shown, if it does), from the top — a step Back returns from. A folder
 * doesn't move the stack.
 */
export function followInView(id: string) {
  const st = useExplorer.getState();
  if (!isStackView(st.viewMode) || !st.snapshot || !st.index) return;
  if (id.startsWith(FOLDER_PREFIX)) return;
  const filter = relationFilterOf(st).libraries;
  const place = st.stackPlace;
  const shown = place.root ?? biggestRoot(st.snapshot, st.index, stackRoots(st.snapshot, st.index, filter), filter)?.id;
  if (shown && placeHolds(st.snapshot, st.index, shown, place.path, id, filter)) {
    st.focusInView(id, undefined, false);
    return;
  }
  st.focusInView(id, rootHolding(st.snapshot, st.index, id, filter, shown));
}
