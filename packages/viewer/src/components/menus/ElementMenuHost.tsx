import { ContextMenu } from "@rae/design-system";
import { useMemo } from "react";
import { elementMenuFor } from "../treeMenu.tsx";
import { closeElementMenu, useElementMenu } from "./elementMenuHost.ts";
import { ElementMenuTitle } from "./ElementMenuTitle.tsx";

/** The shared element menu for places without one of their own (elementMenuHost.ts). */
export function ElementMenuHost() {
  const { at, id } = useElementMenu();
  const entries = useMemo(() => (at && id ? elementMenuFor(id) : []), [at, id]);
  return <ContextMenu at={at ?? null} onClose={closeElementMenu} entries={entries} title={id ? <ElementMenuTitle id={id} /> : undefined} />;
}
