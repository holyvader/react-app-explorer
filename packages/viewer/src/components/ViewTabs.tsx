import { Tooltip } from "@rae/design-system";
import { MOD, VIEWS } from "../lib/views.tsx";
import { useExplorer } from "../store.ts";
import "./viewTabs.css";

/*
 * The main views as tabs in the toolbar's middle: icon and name each, the current one on a raised
 * background (eased in). Narrower than 1600px only the current one keeps its name (the others: icon,
 * name in the tooltip). ⌘1 – ⌘5 switch from anywhere (App.tsx, `viewByKey` in lib/views.tsx).
 */

export function ViewTabs() {
  const mode = useExplorer((s) => s.viewMode);
  return (
    <div className="rae-viewtabs" role="tablist" aria-label="View">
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
              onClick={() => useExplorer.getState().setViewMode(v.value)}
            >
              {v.icon}
              <span className="rae-viewtabs__label">{v.label}</span>
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
