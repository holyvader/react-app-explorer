import { useAgent } from "../lib/agent.ts";
import { keyHint } from "../lib/keymap.ts";
import { useExplorer } from "../store.ts";
import "./sidebarTabs.css";

/**
 * The secondary sidebar's tabs (VS Code's): Details · Claude, the bar label of both panels that take
 * that place (DetailsPanel and its empty / folder forms, AgentPanel). Switching swaps the content
 * at once; the sidebar keeps its width. A dot on Claude while it works.
 */
export function SidebarTabs() {
  const claude = useAgent((s) => s.open);
  const running = useAgent((s) => s.running);
  const pick = (on: boolean) => {
    if (on) useExplorer.getState().setDetailsOpen(true);
    useAgent.getState().setOpen(on);
  };
  return (
    <span role="tablist" aria-label="Sidebar" className="rae-sidetabs">
      <button type="button" role="tab" aria-selected={!claude} className="rae-sidetabs__tab" onClick={() => pick(false)}>
        Details
      </button>
      <button type="button" role="tab" aria-selected={claude} className="rae-sidetabs__tab" title={`Claude (${keyHint("claude")})`} onClick={() => pick(true)}>
        Claude
        {running && <span className="rae-sidetabs__dot" aria-label="working" />}
      </button>
    </span>
  );
}
