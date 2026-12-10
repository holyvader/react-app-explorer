import { openView } from "./projects.ts";
import { canExit, exitWorkspace, isAway } from "./workspace.ts";
import { useExplorer } from "../store.ts";

/**
 * Exit compare (the bar's button, Esc Esc, Stop comparing): back to the project as it was left, or
 * (opened straight into a comparison, nothing kept) to the project's working tree.
 */
export function leaveWorkspace() {
  if (canExit()) return exitWorkspace();
  const s = useExplorer.getState().snapshot;
  if (s && isAway(s)) void openView(s.rootDir, { kind: "worktree" });
}

let lastEscape = 0;
/** Esc twice (within 400 ms) leaves a read-only workspace, unless a field, menu or dialog has the key (the read-only editor may). */
export function onWorkspaceEscape(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  const s = useExplorer.getState().snapshot;
  if (!s || !isAway(s)) return;
  const t = e.target as HTMLElement | null;
  if (t?.closest("input, textarea, [role=dialog], [role=menu], [role=listbox]")) return;
  const now = performance.now();
  if (now - lastEscape < 400) {
    lastEscape = 0;
    // this Escape is spent: it doesn't also clear the selection that comes back
    e.preventDefault();
    e.stopImmediatePropagation();
    leaveWorkspace();
  } else lastEscape = now;
}
