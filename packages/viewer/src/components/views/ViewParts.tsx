import { IconCode, IconCodeDiff } from "@rae/design-system/icons";
import { CHANGE_LETTER, CHANGE_WORD, changeOf, isComparison } from "../../lib/diff.ts";
import { hasCode } from "../../lib/nodeDiff.ts";
import { useExplorer } from "../../store.ts";

/** An element's change letter (A / M / D) while comparing with the diff view on. */
export function ChangeLetter({ id }: { id: string }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const overlay = useExplorer((s) => s.diffOverlay);
  const change = overlay ? changeOf(snapshot ?? undefined, id) : undefined;
  if (!change) return null;
  return (
    <span className="rae-view__change" data-change={change} title={`${CHANGE_WORD[change]} in this diff`}>
      {CHANGE_LETTER[change]}
    </span>
  );
}

/** Show the code / the code diff (a changed element in a comparison): the code dialog on its tab. */
export function CodeActions({ id }: { id: string }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const n = snapshot?.nodes[id];
  if (!n || !hasCode(n)) return null;
  const change = snapshot && isComparison(snapshot) ? changeOf(snapshot, id) : undefined;
  const { showCode, showCodeDiff } = useExplorer.getState();
  return (
    <span className="rae-view__acts">
      <button type="button" className="rae-view__act" aria-label={`Show the code of ${n.name}`} title="Show the code" onClick={(e) => (e.stopPropagation(), showCode(id))}>
        <IconCode size={13} />
      </button>
      {change && (
        <button type="button" className="rae-view__act" aria-label={`Show the code diff of ${n.name}`} title={`Show the code diff (${CHANGE_WORD[change]})`} onClick={(e) => (e.stopPropagation(), showCodeDiff(id))}>
          <IconCodeDiff size={13} />
        </button>
      )}
    </span>
  );
}
