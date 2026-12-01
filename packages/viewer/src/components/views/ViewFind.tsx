import { useEffect, useMemo, useRef, useState } from "react";
import { FOLDER_PREFIX } from "../../graph/drawn.ts";
import { folderPath } from "../../graph/folder.ts";
import { biggestRoot, renderForest, renderStack, type StackNode, stackRoots } from "../../graph/renderStack.ts";
import { displayName } from "../../lib/displayName.ts";
import { findRanges, isFindKey, paintRanges } from "../../lib/findText.ts";
import { relationFilterOf, useExplorer } from "../../store.ts";
import { FindBar } from "../FindBar.tsx";
import { followInView } from "./follow.ts";
import { showDetails } from "./showDetails.ts";

/** Where each view writes an element's name: what's marked on the page. */
const NAME_SCOPES = { diagram: ".react-flow__node .rae-name, .react-flow__node .rae-card__big", stack: ".rae-stack__name", tree: ".rae-rtree__name" } as const;
/** The element a mark is in is the current one: the selected node, or the row / block marked as shown. */
const CURRENT = '.react-flow__node.selected, [aria-current="true"]';
/** Typing waits this long before going to the first match (moving a view at every key is a lot). */
const TYPE_DELAY = 250;

/**
 * ⌘F in the main area: find an element in the view shown — the diagram's drawn elements, the render
 * stack's entry point, every entry point of the render tree (folded branches too). Enter / ⇧Enter
 * go to the next / previous: on the diagram it's selected and centred; in the stack and tree its
 * details open and the view goes there (the tree opens the branches down to it). The names matching
 * are marked where they're drawn; the current one stronger. Not while the code dialog is open: it
 * has its own.
 */
export function ViewFind() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState<number>();
  const input = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const mode = useExplorer((s) => s.viewMode);
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const graph = useExplorer((s) => s.graph);
  // the stack's entry point (going to a match may change it: the list follows)
  const root = useExplorer((s) => (s.viewMode === "stack" ? s.stackPlace.root : undefined));
  const entry = useExplorer((s) => s.treeEntry);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useExplorer.getState();
      if (!isFindKey(e) || st.codeView || !st.snapshot) return;
      e.preventDefault();
      setOpen(true);
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // what can be found in this view, in its order (an element once)
  const candidates = useMemo(() => {
    if (!open || !snapshot || !index) return [];
    const st = useExplorer.getState();
    const filter = relationFilterOf(st).libraries;
    if (mode === "diagram") return graph.elements.map((e) => e.id);
    const out = new Set<string>();
    const walk = (n: StackNode) => {
      if (snapshot.nodes[n.id]?.kind !== "external") out.add(n.id);
      n.kids.forEach(walk);
    };
    if (mode === "tree") {
      // the entry point picked, if any: only in it
      const f = renderForest(snapshot, index, filter);
      const all = [...f.entries, ...f.rest];
      const only = all.find((e) => e.id === entry);
      (only ? [only] : all).forEach(walk);
    } else {
      const roots = stackRoots(snapshot, index, filter);
      const id = roots.find((r) => r.id === root)?.id ?? biggestRoot(snapshot, index, roots, filter)?.id;
      if (id) walk(renderStack(snapshot, index, id, filter).tree);
    }
    return [...out];
  }, [open, mode, snapshot, index, graph, root, entry]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !snapshot) return [];
    const label = (id: string) => (id.startsWith(FOLDER_PREFIX) ? folderPath(id).split("/").pop()! : snapshot.nodes[id] ? displayName(snapshot.nodes[id]!) : id);
    return candidates.filter((id) => label(id).toLowerCase().includes(q));
  }, [query, candidates, snapshot]);

  const go = (id: string) => {
    const st = useExplorer.getState();
    if (st.viewMode === "diagram") {
      st.inspect(undefined);
      st.select(id);
      st.addNodes([], { focus: id });
    } else {
      showDetails(id);
      followInView(id);
    }
  };
  const step = (by: 1 | -1) => {
    if (!matches.length) return;
    const next = at === undefined ? (by === 1 ? 0 : matches.length - 1) : (at + by + matches.length) % matches.length;
    setAt(next);
    go(matches[next]!);
  };
  // typing: the first match, once the typing stops (a new query only: going somewhere doesn't start over)
  const latest = useRef(matches);
  useEffect(() => {
    latest.current = matches;
  });
  useEffect(() => {
    const t = setTimeout(() => {
      const first = latest.current[0];
      if (!first) return;
      setAt(0);
      go(first);
    }, TYPE_DELAY);
    return () => clearTimeout(t);
  }, [query, mode]);

  // the marks: every matching name drawn, the current element's stronger; again when the view redraws
  useEffect(() => {
    const area = anchor.current?.parentElement;
    if (!open || !area) return;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const ranges = query.trim() ? findRanges(area, query.trim(), NAME_SCOPES[mode]) : [];
      const isCurrent = (r: Range) => !!r.startContainer.parentElement?.closest(CURRENT);
      paintRanges("rae-find", ranges.filter((r) => !isCurrent(r)));
      paintRanges("rae-find-current", ranges.filter(isCurrent));
    };
    paint();
    const watch = new MutationObserver(() => (frame ||= requestAnimationFrame(paint)));
    watch.observe(area, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-current", "class"] });
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
      paintRanges("rae-find", []);
      paintRanges("rae-find-current", []);
    };
  }, [open, query, mode]);

  return (
    <>
      <span ref={anchor} hidden />
      {open && (
        <FindBar
          query={query}
          onQuery={(q) => {
            setQuery(q);
            setAt(undefined);
          }}
          count={matches.length}
          at={at}
          onStep={step}
          onClose={() => setOpen(false)}
          placeholder={mode === "diagram" ? "Find on the diagram" : mode === "stack" ? "Find in the render stack" : "Find in the render tree"}
          inputRef={input}
        />
      )}
    </>
  );
}
