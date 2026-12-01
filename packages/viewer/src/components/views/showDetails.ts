import { useExplorer } from "../../store.ts";

/** An element picked in a view other than the diagram: selected if it's drawn, else shown in the details (as the file tree does). */
export function showDetails(id: string) {
  const st = useExplorer.getState();
  if (st.graph.elements.some((e) => e.id === id)) {
    st.inspect(undefined);
    st.select(id);
  } else {
    st.select(undefined);
    st.inspect(id);
  }
}
