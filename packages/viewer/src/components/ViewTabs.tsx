import { ContextMenu, type MenuEntry, Tooltip } from "@rae/design-system";
import { useState } from "react";
import { MOD, VIEWS } from "../lib/views.tsx";
import { isBesideView, useExplorer, type ViewMode } from "../store.ts";
import "./viewTabs.css";

/*
 * The main views as tabs: the first tabs of every view's editor tab strip (`strip`, the views are
 * editor tabs), formerly in the toolbar's middle: icon and name each, the current one on a raised
 * background (eased in). Narrower than 1600px only the current one keeps its name (the others: icon,
 * name in the tooltip). ⌘1 – ⌘5 switch from anywhere (App.tsx, `viewByKey` in lib/views.tsx).
 */

export function ViewTabs({ strip }: { strip?: boolean }) {
  const mode = useExplorer((s) => s.viewMode);
  const beside = useExplorer((s) => s.beside);
  // right-click Code or Live preview: open it beside the view (VS Code's "Open to the Side")
  const [menu, setMenu] = useState<{ view: ViewMode; at: { x: number; y: number } }>();
  const menuEntries = (v: ViewMode): MenuEntry[] => {
    const st = useExplorer.getState();
    if (!isBesideView(v)) return [];
    return v === beside
      ? [
          { type: "item", value: "main", label: "Make it the main view", onSelect: () => st.setViewMode(v) },
          { type: "item", value: "close", label: "Close it beside", onSelect: () => st.setBeside(undefined) },
        ]
      : [{ type: "item", value: "side", label: "Open to the side", hint: v === "code" ? `${MOD}\\` : undefined, onSelect: () => st.setBeside(v) }];
  };
  return (
    <div className={strip ? "rae-viewtabs rae-viewtabs--strip" : "rae-viewtabs"} role="tablist" aria-label="View">
      {VIEWS.map((v, i) => {
        const on = v.value === mode;
        return (
          <Tooltip
            key={v.value}
            content={
              <span>
                <b>{v.label}</b> · {MOD}
                {i + 1}
                <br />
                {v.hint}
              </span>
            }
          >
            <button
              type="button"
              role="tab"
              aria-selected={on}
              aria-label={v.label}
              className="rae-viewtabs__tab"
              data-on={on || undefined}
              data-beside={v.value === beside || undefined}
              onClick={() => useExplorer.getState().setViewMode(v.value)}
              onContextMenu={(e) => {
                if (!isBesideView(v.value)) return;
                e.preventDefault();
                setMenu({ view: v.value, at: { x: e.clientX, y: e.clientY } });
              }}
            >
              {v.icon}
              <span className="rae-viewtabs__label rae-narrow-hide">{v.label}</span>
            </button>
          </Tooltip>
        );
      })}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu ? menuEntries(menu.view) : []} />
    </div>
  );
}
