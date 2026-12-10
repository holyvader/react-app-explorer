import { IconClose, IconCode, IconViewPreview } from "@rae/design-system/icons";
import { VIEWS } from "../../lib/views.tsx";
import { useExplorer } from "../../store.ts";
import { ToolIcon } from "../StatusBar.tsx";

/**
 * Showing two views side by side (VS Code's editor groups across views, store `beside`): the main
 * view's strip offers its companion beside it (Code beside the live preview, the live preview beside
 * Code, Code beside the diagram and the trees); the view beside names itself and closes.
 */
export function BesideToggle() {
  const mode = useExplorer((s) => s.viewMode);
  const beside = useExplorer((s) => s.beside);
  const target = mode === "code" ? "preview" : "code";
  const on = beside === target;
  const name = target === "code" ? "Code" : "Live preview";
  return (
    <ToolIcon
      label={on ? `Close ${name} beside` : `Show ${name} beside`}
      icon={target === "code" ? <IconCode /> : <IconViewPreview />}
      pressed={on}
      onClick={() => useExplorer.getState().setBeside(on ? undefined : target)}
    />
  );
}

/** The view beside's first tab: its name (a click makes it the main view, the two swap). */
export function BesideTab() {
  const beside = useExplorer((s) => s.beside);
  const v = VIEWS.find((x) => x.value === beside);
  if (!v) return null;
  return (
    <div className="rae-viewtabs rae-viewtabs--strip" role="tablist" aria-label="View beside">
      <button type="button" role="tab" aria-selected className="rae-viewtabs__tab" data-on="" title="Make it the main view" onClick={() => useExplorer.getState().setViewMode(v.value)}>
        {v.icon}
        <span className="rae-viewtabs__label">{v.label}</span>
      </button>
    </div>
  );
}

export function BesideClose() {
  return <ToolIcon label="Close the view beside" icon={<IconClose />} onClick={() => useExplorer.getState().setBeside(undefined)} />;
}
