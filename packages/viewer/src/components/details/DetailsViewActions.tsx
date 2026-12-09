import { ActionIconButton, ContextMenu } from "@rae/design-system";
import { IconCode, IconViewOptions } from "@rae/design-system/icons";
import { useState } from "react";
import { hasCode } from "../../lib/nodeDiff.ts";
import { useExplorer } from "../../store.ts";
import { openInViewEntries } from "../views/viewMenu.tsx";

/**
 * The details bar's own actions for the element shown: its code in a dialog, and "Open in" the
 * other main views (lib/views.tsx: not the one on screen), as Live preview's menu offers them.
 */
export function DetailsViewActions({ id }: { id: string }) {
  const node = useExplorer((s) => s.snapshot?.nodes[id]);
  const viewMode = useExplorer((s) => s.viewMode);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number }>();
  if (!node) return null;
  // (the view on screen is left out of the list: asked for when the menu opens)
  void viewMode;
  const views = openInViewEntries(id);
  return (
    <>
      {hasCode(node) && <ActionIconButton label="Show the code" icon={<IconCode />} size="2xs" color="fg.subtle" onClick={() => useExplorer.getState().showCode(id)} />}
      {views.length > 0 && (
        <ActionIconButton
          label="Open in another view"
          icon={<IconViewOptions />}
          size="2xs"
          color="fg.subtle"
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenuAt({ x: r.left, y: r.bottom + 2 });
          }}
        />
      )}
      <ContextMenu at={menuAt ?? null} onClose={() => setMenuAt(undefined)} title="Open in" entries={menuAt ? views : []} />
    </>
  );
}
