import { copyLineDown, cursorMatchingBracket, deleteLine, insertBlankLine, moveLineDown, moveLineUp, toggleBlockComment } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { nextDiagnostic, previousDiagnostic } from "@codemirror/lint";
import { selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import { Annotation, EditorSelection, type EditorState, type Extension } from "@codemirror/state";
import { type Command, EditorView, keymap } from "@codemirror/view";
import { isMac } from "./keymap.ts";

/*
 * IntelliJ's editing keys (its macOS keymap, and the Windows / Linux one elsewhere), when the
 * JetBrains keymap is picked: each command says no under the VS Code one, which leaves the key to
 * CodeMirror's own (VS Code's) binding.
 *
 * ⌥↑ / ⌥↓ (Ctrl+W / Ctrl+Shift+W)   extend / shrink selection, by the syntax tree
 * ⌥⇧↑ / ⌥⇧↓                          move line
 * ⌘⇧↑ / ⌘⇧↓ (Ctrl+Shift+↑ / ↓)      move statement (a line when it isn't one)
 * ⌘D (Ctrl+D)                         duplicate line or selection
 * ⌃G / ⌃⇧G / ⌘⌃G (Alt+J …)          add next occurrence / unselect it / select all
 * ⌘⌫ (Ctrl+Y)                        delete line
 * ⌘⌥/ (Ctrl+Shift+/)                 block comment
 * F2 / ⇧F2                            next / previous problem
 * ⇧↵, ⌘⌥↵ (Ctrl+Alt+↵)              start a new line below / above
 * ⌘⇧U (Ctrl+Shift+U)                 toggle case
 * ⌃⇧J (Ctrl+Shift+J)                 join lines
 * ⌘⇧M (Ctrl+Shift+M)                 matching bracket
 * Ctrl+↑ / ↓ (not macOS)              scroll a line, the caret where it is
 */

/** Marks extend / shrink's own selections (any other change forgets the way back). */
const stepped = Annotation.define<boolean>();
/** The selections extend went through, per editor: shrink walks back along them. */
const trail = new WeakMap<EditorView, readonly EditorSelection[]>();
const forget = EditorView.updateListener.of((u) => {
  if (u.transactions.some((tr) => !tr.annotation(stepped) && (tr.docChanged || tr.selection))) trail.delete(u.view);
});

type Node = { from: number; to: number; name: string; parent: Node | null; firstChild: Node | null; lastChild: Node | null };
const OPEN = new Set(["{", "(", "[", "<", '"', "'", "`"]);

/** The next larger range around `from`–`to`: a word, a bracket's or quote's inside, a node. */
export function growRange(state: EditorState, from: number, to: number): { from: number; to: number } | undefined {
  const tree = syntaxTree(state);
  const candidates: { from: number; to: number }[] = [];
  // a word first (a caret in one)
  const word = state.wordAt(from);
  if (word && from === to) candidates.push({ from: word.from, to: word.to });
  for (let node: Node | null = tree.resolveInner(from, 1) as unknown as Node; node; node = node.parent) {
    if (node.from > from || node.to < to) continue;
    const first = node.firstChild;
    const last = node.lastChild;
    const text = state.sliceDoc(node.from, Math.min(node.to, node.from + 1));
    // `{ a }`, `(a, b)`, `"text"`: the inside (trimmed), before the brackets / quotes too
    if (first && last && first !== last && OPEN.has(state.sliceDoc(first.from, first.to))) {
      const inner = trim(state, first.to, last.from);
      if (inner) candidates.push(inner);
    } else if ((text === '"' || text === "'" || text === "`") && node.to - node.from >= 2) {
      candidates.push({ from: node.from + 1, to: node.to - 1 });
    }
    candidates.push({ from: node.from, to: node.to });
  }
  candidates.push({ from: 0, to: state.doc.length });
  let best: { from: number; to: number } | undefined;
  for (const c of candidates) {
    if (c.from > from || c.to < to || (c.from === from && c.to === to)) continue;
    if (!best || c.to - c.from < best.to - best.from) best = c;
  }
  return best;
}

function trim(state: EditorState, from: number, to: number) {
  const text = state.sliceDoc(from, to);
  const lead = /^\s*/.exec(text)![0].length;
  const tail = /\s*$/.exec(text)![0].length;
  return lead + tail >= text.length ? undefined : { from: from + lead, to: to - tail };
}

export const extendSelection: Command = (view) => {
  const { state } = view;
  const next = state.selection.ranges.map((r) => {
    const g = growRange(state, r.from, r.to);
    return g ? EditorSelection.range(g.from, g.to) : r;
  });
  const sel = EditorSelection.create(next, state.selection.mainIndex);
  if (sel.eq(state.selection)) return true;
  const before = [...(trail.get(view) ?? []), state.selection];
  view.dispatch({ selection: sel, annotations: stepped.of(true), scrollIntoView: true, userEvent: "select.extend" });
  trail.set(view, before);
  return true;
};

export const shrinkSelection: Command = (view) => {
  const stack = trail.get(view);
  if (!stack?.length) return true;
  view.dispatch({ selection: stack[stack.length - 1]!, annotations: stepped.of(true), scrollIntoView: true, userEvent: "select.extend" });
  trail.set(view, stack.slice(0, -1));
  return true;
};

/** Statements a move swaps: the children of these. */
const LISTS = new Set(["Script", "Block", "ClassBody", "ObjectExpression", "ArrayExpression", "JSXElement", "SwitchBody", "StyleSheet"]);
const PUNCT = new Set(["{", "}", "(", ")", "[", "]", ",", ";", "JSXStartTag", "JSXEndTag", "JSXText", "LineComment", "BlockComment"]);

/** The statement (or object property, array item, JSX child) the caret is in, as whole lines, and its neighbour that way. */
export function statementSwap(state: EditorState, pos: number, dir: -1 | 1): { a: { from: number; to: number }; b: { from: number; to: number } } | undefined {
  let node = syntaxTree(state).resolveInner(pos, 1) as unknown as Node | null;
  for (; node && node.parent; node = node.parent) if (LISTS.has(node.parent.name) && !PUNCT.has(node.name)) break;
  if (!node || !node.parent) return undefined;
  const siblings: Node[] = [];
  for (let c = node.parent.firstChild; c; c = (c as Node & { nextSibling: Node | null }).nextSibling) {
    if (!PUNCT.has(c.name) || (c.name === "JSXText" && state.sliceDoc(c.from, c.to).trim())) siblings.push(c);
  }
  const i = siblings.findIndex((s) => s.from === node!.from && s.to === node!.to);
  const other = siblings[i + dir];
  if (i < 0 || !other) return undefined;
  const lines = (n: Node) => ({ from: state.doc.lineAt(n.from).from, to: state.doc.lineAt(n.to).to });
  const a = lines(node);
  const b = lines(other);
  // on one line together (`{ a, b }`): not as lines
  if (a.from === b.from || (dir < 0 ? b.to >= a.from : a.to >= b.from)) return undefined;
  return { a, b };
}

const moveStatement = (dir: -1 | 1): Command => (view) => {
  const { state } = view;
  const head = state.selection.main.head;
  const swap = statementSwap(state, head, dir);
  if (!swap) return (dir < 0 ? moveLineUp : moveLineDown)(view);
  const { a, b } = swap;
  const ta = state.sliceDoc(a.from, a.to);
  const tb = state.sliceDoc(b.from, b.to);
  const [first, second] = dir < 0 ? [b, a] : [a, b];
  const between = state.sliceDoc(first.to, second.from);
  const text = dir < 0 ? ta + between + tb : tb + between + ta;
  const offset = head - a.from;
  const at = dir < 0 ? first.from + offset : first.from + tb.length + between.length + offset;
  view.dispatch({ changes: { from: first.from, to: second.to, insert: text }, selection: { anchor: at }, scrollIntoView: true, userEvent: "move.line" });
  return true;
};

/** ⌘D: the selection again after it; none: the line again below. */
const duplicate: Command = (view) => {
  const { state } = view;
  if (state.selection.ranges.every((r) => r.empty)) return copyLineDown(view);
  view.dispatch(
    state.changeByRange((r) => {
      if (r.empty) return { range: r };
      const text = state.sliceDoc(r.from, r.to);
      return { changes: { from: r.to, insert: text }, range: EditorSelection.range(r.to, r.to + text.length) };
    }),
    { userEvent: "input.duplicate", scrollIntoView: true },
  );
  return true;
};

/** ⌃⇧G: drops the occurrence added last. */
const unselectOccurrence: Command = (view) => {
  const sel = view.state.selection;
  if (sel.ranges.length < 2) return false;
  const ranges = sel.ranges.filter((_, i) => i !== sel.mainIndex);
  view.dispatch({ selection: EditorSelection.create(ranges, ranges.length - 1), scrollIntoView: true });
  return true;
};

const toggleCase: Command = (view) => {
  const { state } = view;
  view.dispatch(
    state.changeByRange((r) => {
      const w = r.empty ? state.wordAt(r.head) : r;
      if (!w) return { range: r };
      const text = state.sliceDoc(w.from, w.to);
      const next = text === text.toUpperCase() ? text.toLowerCase() : text.toUpperCase();
      return { changes: { from: w.from, to: w.to, insert: next }, range: r.empty ? r : EditorSelection.range(w.from, w.to) };
    }),
    { userEvent: "input.case" },
  );
  return true;
};

/** ⌃⇧J: the next line (each selected line) onto this one, one space between. */
const joinLines: Command = (view) => {
  const { state } = view;
  const changes: { from: number; to: number; insert: string }[] = [];
  let caret = state.selection.main.head;
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    const start = state.doc.lineAt(r.from).number;
    const end = Math.max(start, state.doc.lineAt(r.to).number - (r.empty ? 0 : 1));
    for (let n = start; n <= end && n < state.doc.lines; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      const line = state.doc.line(n);
      const next = state.doc.line(n + 1);
      const tail = /\s*$/.exec(line.text)![0].length;
      const lead = /^\s*/.exec(next.text)![0].length;
      const rest = next.text.slice(lead);
      const sep = !rest || /^[)\]},;.]/.test(rest) || /[([{]$/.test(line.text.trimEnd()) ? "" : " ";
      changes.push({ from: line.to - tail, to: next.from + lead, insert: sep });
      if (r.empty) caret = line.to - tail;
    }
  }
  if (!changes.length) return false;
  view.dispatch({ changes, selection: { anchor: caret }, userEvent: "delete.join" });
  return true;
};

/** ⌘⌥↵: a blank line above this one, indented as it. */
const newLineAbove: Command = (view) => {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const indent = /^\s*/.exec(line.text)![0];
  view.dispatch({ changes: { from: line.from, insert: `${indent}\n` }, selection: { anchor: line.from + indent.length }, scrollIntoView: true, userEvent: "input" });
  return true;
};

const scrollBy = (lines: number): Command => (view) => {
  view.scrollDOM.scrollTop += lines * view.defaultLineHeight;
  return true;
};

/** The IntelliJ layer; `active()` says whether the JetBrains keymap is the one picked. */
export function intellijKeys(active: () => boolean, extra: { optimizeImports?: Command } = {}): Extension {
  const jb = (run: Command): Command => (view) => active() && run(view);
  // (one that edits: not in a read-only file)
  const ed = (run: Command): Command => jb((view) => !view.state.readOnly && run(view));
  return [
    forget,
    keymap.of([
      { key: "Ctrl-w", mac: "Alt-ArrowUp", run: jb(extendSelection) },
      { key: "Ctrl-Shift-w", mac: "Alt-ArrowDown", run: jb(shrinkSelection) },
      { key: "Shift-Alt-ArrowUp", run: ed(moveLineUp) },
      { key: "Shift-Alt-ArrowDown", run: ed(moveLineDown) },
      { key: "Mod-Shift-ArrowUp", run: ed(moveStatement(-1)) },
      { key: "Mod-Shift-ArrowDown", run: ed(moveStatement(1)) },
      { key: "Mod-d", run: ed(duplicate) },
      { key: "Alt-j", mac: "Ctrl-g", run: jb(selectNextOccurrence) },
      { key: "Shift-Alt-j", mac: "Shift-Ctrl-g", run: jb(unselectOccurrence) },
      { key: "Ctrl-Alt-Shift-j", mac: "Mod-Ctrl-g", run: jb(selectSelectionMatches) },
      { key: "Ctrl-y", mac: "Mod-Backspace", run: ed(deleteLine) },
      { key: "Mod-Shift-/", mac: "Mod-Alt-/", run: ed(toggleBlockComment) },
      { key: "F2", run: jb(nextDiagnostic) },
      { key: "Shift-F2", run: jb(previousDiagnostic) },
      { key: "Shift-Enter", run: ed(insertBlankLine) },
      { key: "Ctrl-Alt-Enter", mac: "Mod-Alt-Enter", run: ed(newLineAbove) },
      { key: "Mod-Shift-u", run: ed(toggleCase) },
      { key: "Ctrl-Shift-j", run: ed(joinLines) },
      { key: "Mod-Shift-m", run: jb(cursorMatchingBracket) },
      ...(isMac ? [] : [{ key: "Ctrl-ArrowUp", run: jb(scrollBy(-1)) }, { key: "Ctrl-ArrowDown", run: jb(scrollBy(1)) }]),
      ...(extra.optimizeImports ? [{ key: "Ctrl-Alt-o", mac: "Mod-Alt-o", run: jb(extra.optimizeImports) }] : []),
    ]),
  ];
}
