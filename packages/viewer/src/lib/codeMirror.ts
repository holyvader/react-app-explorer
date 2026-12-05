import { autocompletion, closeBrackets, closeBracketsKeymap, type Completion, type CompletionContext, type CompletionResult, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { bracketMatching, codeFolding, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { type Diagnostic, linter, lintKeymap } from "@codemirror/lint";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension, Facet, Prec, RangeSet, StateEffect, StateField, type Text } from "@codemirror/state";
import {
  crosshairCursor,
  Decoration,
  type DecorationSet,
  drawSelection,
  dropCursor,
  EditorView,
  GutterMarker,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  hoverTooltip,
  type KeyBinding,
  keymap,
  lineNumbers,
  rectangularSelection,
  WidgetType,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { CodeHover, CodeProblem } from "./api.ts";
import { lexSource } from "./syntax.ts";

/*
 * The Code view's editor (CodeMirror 6): TypeScript / JSX colours in the app's syntax tokens, folding,
 * history, search, brackets; the checker's answers wired in by the caller (`codeExtensions`' hooks):
 * hover, completions, problems while typing, and the IDE's keys on the name at the caret.
 */

/** The file a state holds (its extensions answer for it). */
export const fileFacet = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });

/** 1-based line, 0-based column of an offset. */
export function lineCol(doc: Text, pos: number): { line: number; col: number } {
  const l = doc.lineAt(pos);
  return { line: l.number, col: pos - l.from };
}

/** The offset of a 1-based line and 0-based column (clamped to the text). */
export function offsetOf(doc: Text, line: number, col = 0): number {
  const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
  return Math.min(l.from + Math.max(0, col), l.to);
}

const IDENT = /[A-Za-z_$][\w$]*/g;
/** Syntax nodes that are a name the checker may know (not keywords, strings or comments). */
const NAME_NODE = /Name|Definition|Identifier|^Label$/;

/** The name at an offset (also just before it: the caret at a name's end), when the syntax says it is one. */
export function nameAt(state: EditorState, pos: number): { from: number; to: number; name: string } | undefined {
  const line = state.doc.lineAt(pos);
  for (const m of line.text.matchAll(IDENT)) {
    const from = line.from + m.index;
    const to = from + m[0].length;
    if (pos < from || pos > to) continue;
    const node = syntaxTree(state).resolveInner(from, 1);
    if (!NAME_NODE.test(node.name) && node.name !== "⚠") {
      // a language without names in its tree (plain text): any identifier
      if (node.type.isTop && !node.firstChild) return { from, to, name: m[0] };
      continue;
    }
    return { from, to, name: m[0] };
  }
  return undefined;
}

const v = (n: string) => `var(--chakra-colors-syntax-${n})`;

/** Code colours: the app's syntax tokens (lib/syntax.ts's kinds), light and dark. */
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier, t.self, t.null, t.bool, t.atom], color: v("keyword") },
  { tag: [t.typeName, t.className, t.namespace, t.tagName, t.standard(t.tagName)], color: v("type") },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))], color: v("name"), fontWeight: "500" },
  { tag: [t.propertyName, t.attributeName, t.definition(t.propertyName), t.labelName], color: v("name") },
  { tag: [t.string, t.special(t.string), t.number, t.regexp, t.escape, t.attributeValue, t.character], color: v("literal") },
  { tag: [t.punctuation, t.bracket, t.separator, t.operator, t.angleBracket, t.derefOperator], color: v("punct") },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--chakra-colors-fg-subtle)", fontStyle: "italic" },
  { tag: t.invalid, color: "var(--chakra-colors-diff-removed-fg)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--rae-codev-text)", backgroundColor: v("bg"), color: "var(--chakra-colors-fg)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--chakra-fonts-mono)", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--chakra-colors-fg)", padding: "10px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--chakra-colors-fg)", borderLeftWidth: "2px" },
  ".cm-gutters": { backgroundColor: v("bg"), color: "var(--chakra-colors-fg-subtle)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 6px 0 14px", fontVariantNumeric: "tabular-nums" },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-bg-muted) 70%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--chakra-colors-fg)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "color-mix(in srgb, var(--chakra-colors-selection-solid, #3b82f6) 28%, transparent) !important",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--chakra-colors-selection-row-bg, var(--chakra-colors-bg-emphasized))" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "transparent", outline: "1px solid var(--chakra-colors-border-emphasized)" },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "transparent", outline: "1px solid var(--chakra-colors-diff-removed-fg)" },
  ".cm-foldGutter .cm-gutterElement": { padding: "0 4px", cursor: "pointer", color: "var(--chakra-colors-fg-subtle)" },
  ".cm-raeFold[data-open]": { opacity: "0", transition: "opacity .12s" },
  ".cm-gutters:hover .cm-raeFold[data-open]": { opacity: "1" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--chakra-colors-bg-muted)", border: "none", color: "var(--chakra-colors-fg-muted)", padding: "0 4px", borderRadius: "3px", cursor: "pointer" },
  ".cm-tooltip": { border: "1px solid var(--chakra-colors-border)", backgroundColor: "var(--chakra-colors-panel-bg, var(--chakra-colors-bg))", borderRadius: "6px", boxShadow: "var(--chakra-shadows-popover, 0 6px 24px rgba(0,0,0,.25))", overflow: "hidden" },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--chakra-fonts-mono)", maxHeight: "16em" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "1px 8px 1px 4px" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--chakra-colors-selection-row-bg, var(--chakra-colors-bg-emphasized))", color: "var(--chakra-colors-fg)" },
  ".cm-completionDetail": { color: "var(--chakra-colors-fg-subtle)", fontStyle: "normal", marginLeft: "1em" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "700" },
  ".cm-tooltip-lint": { fontSize: "calc(12px * var(--rae-text-scale, 1))", maxWidth: "560px" },
  ".cm-diagnostic": { whiteSpace: "pre-wrap", padding: "4px 8px", borderLeftWidth: "3px" },
  ".cm-diagnostic-error": { borderLeftColor: "var(--chakra-colors-diff-removed-fg)" },
  ".cm-diagnostic-warning": { borderLeftColor: "var(--chakra-colors-diff-changed-fg)" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "wavy underline var(--chakra-colors-diff-removed-fg, #e5484d) 1px", textUnderlineOffset: "3px" },
  ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "wavy underline var(--chakra-colors-diff-changed-fg, #f5a524) 1px", textUnderlineOffset: "3px" },
  ".cm-panels": { backgroundColor: "var(--chakra-colors-panel-bg)", color: "var(--chakra-colors-fg)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--chakra-colors-border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--chakra-colors-border)" },
  ".cm-search": { fontSize: "calc(12px * var(--rae-text-scale, 1))", padding: "4px 8px" },
  ".cm-textfield": { border: "1px solid var(--chakra-colors-border)", borderRadius: "4px", backgroundColor: "transparent", color: "inherit", padding: "2px 6px" },
  ".cm-button": { backgroundImage: "none", backgroundColor: "transparent", border: "1px solid var(--chakra-colors-border)", borderRadius: "4px", color: "inherit" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-diff-changed-fg, #f5a524) 30%, transparent)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-diff-changed-fg, #f5a524) 55%, transparent)" },
  ".cm-raeLink": { textDecoration: "underline", textUnderlineOffset: "3px", color: "var(--sel)", cursor: "pointer" },
  ".cm-raeDiffGutter": { width: "3px" },
  ".cm-raeDiffGutter .cm-gutterElement": { padding: "0" },
  ".cm-raeDiff": { width: "3px", height: "100%" },
  ".cm-raeDiff[data-diff=added]": { backgroundColor: "var(--chakra-colors-diff-added-solid, var(--chakra-colors-diff-added-fg))" },
  ".cm-raeDiff[data-diff=changed]": { backgroundColor: "var(--chakra-colors-diff-changed-solid, var(--chakra-colors-diff-changed-fg))" },
  ".cm-raeDiff[data-diff=removed]": { height: "2px", backgroundColor: "var(--chakra-colors-diff-removed-solid, var(--chakra-colors-diff-removed-fg))" },
});

/** The language of a file by its extension: TypeScript / JavaScript, with JSX where it can be. */
function language(file: string): Extension {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "ts" || ext === "mts" || ext === "cts") return javascript({ typescript: true });
  if (ext === "tsx") return javascript({ typescript: true, jsx: true });
  if (ext === "js" || ext === "mjs" || ext === "cjs" || ext === "jsx") return javascript({ jsx: true });
  if (ext === "json") return javascript();
  return [];
}

/* ——— the ⌘ / Ctrl link: the name under the mouse underlined while the key is held ——— */

export const setLink = StateEffect.define<{ from: number; to: number } | null>();
const linkMark = Decoration.mark({ class: "cm-raeLink" });
export const linkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const e of tr.effects) if (e.is(setLink)) next = e.value ? Decoration.set([linkMark.range(e.value.from, e.value.to)]) : Decoration.none;
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/* ——— diff marks: while comparing, a bar by each changed line (VS Code's gutter) ——— */

export type DiffMark = "added" | "changed" | "removed";
export const setDiffMarks = StateEffect.define<Map<number, DiffMark> | null>();
class DiffMarker extends GutterMarker {
  constructor(readonly mark: DiffMark) {
    super();
  }
  eq(other: DiffMarker) {
    return other.mark === this.mark;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-raeDiff";
    el.dataset.diff = this.mark;
    return el;
  }
}
const MARKERS = { added: new DiffMarker("added"), changed: new DiffMarker("changed"), removed: new DiffMarker("removed") };
const diffField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setDiffMarks)) continue;
      if (!e.value) {
        next = RangeSet.empty;
        continue;
      }
      const doc = tr.state.doc;
      const ranges = [...e.value].filter(([n]) => n <= doc.lines).sort((a, b) => a[0] - b[0]);
      next = RangeSet.of(ranges.map(([n, m]) => MARKERS[m].range(doc.line(n).from)));
    }
    return next;
  },
});
const diffGutter = [diffField, gutter({ class: "cm-raeDiffGutter", markers: (view) => view.state.field(diffField) })];

/* ——— peek declaration: a block under a line, its content rendered by React (a portal) ——— */

export const setPeek = StateEffect.define<{ line: number; dom: HTMLElement } | null>();
class PeekWidget extends WidgetType {
  constructor(readonly dom: HTMLElement) {
    super();
  }
  eq(other: PeekWidget) {
    return other.dom === this.dom;
  }
  toDOM() {
    return this.dom;
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return 280;
  }
}
const peekField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setPeek)) continue;
      next = e.value ? Decoration.set([Decoration.widget({ widget: new PeekWidget(e.value.dom), block: true, side: 1 }).range(tr.state.doc.line(Math.min(e.value.line, tr.state.doc.lines)).to)]) : Decoration.none;
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** A problem's range in the text (one past a line's end → its last character). */
function problemRange(doc: Text, p: CodeProblem): { from: number; to: number } {
  const from = offsetOf(doc, p.line, p.col);
  let to = offsetOf(doc, p.endLine ?? p.line, p.endCol ?? p.col);
  if (to <= from) to = Math.min(from + 1, doc.length);
  if (from === to && from > 0) return { from: from - 1, to };
  return { from, to };
}

/** TypeScript's problems as the editor's diagnostics. */
export function toDiagnostics(doc: Text, problems: CodeProblem[]): Diagnostic[] {
  return problems.map((p) => ({ ...problemRange(doc, p), severity: p.severity, message: p.message, source: p.code ? `ts(${p.code})` : undefined }));
}

/** A hover's card: what the name is and its type, as code; its docs and tags under it. */
export function hoverDom(info: CodeHover): HTMLElement {
  const box = document.createElement("div");
  box.className = "rae-codev__hover";
  const code = document.createElement("div");
  code.className = "rae-code rae-codev__hover-code";
  const head = `${info.kind ? `(${info.kind}) ` : ""}${info.name}${info.type === info.name ? "" : `: ${info.type}`}`;
  for (const line of lexSource(head)) {
    const row = document.createElement("div");
    for (const tok of line) {
      const span = document.createElement("span");
      span.className = `rae-tok--${tok.k}`;
      span.textContent = tok.t;
      row.append(span);
    }
    code.append(row);
  }
  box.append(code);
  if (info.docs) {
    const p = document.createElement("p");
    p.className = "rae-codev__hover-docs";
    p.textContent = info.docs;
    box.append(p);
  }
  for (const tag of info.tags ?? []) {
    if (tag.name === "example") continue;
    const p = document.createElement("p");
    p.className = "rae-codev__hover-tag";
    const b = document.createElement("b");
    b.textContent = `@${tag.name}`;
    p.append(b, ` ${tag.text ?? ""}`);
    box.append(p);
  }
  return box;
}

/** What the editor asks the caller for (the checker's answers, the store's moves). */
export interface CodeHooks {
  /** The checker answers here (the working tree): hover, completions, problems. */
  checker: () => boolean;
  hover: (file: string, line: number, col: number) => Promise<CodeHover | undefined>;
  completions: (file: string, line: number, col: number, signal: AbortSignal) => Promise<Completion[]>;
  problems: (file: string, doc: Text) => Promise<CodeProblem[] | undefined>;
  /** The IDE's keys and the ⌘-click, on the name at an offset. */
  keys: KeyBinding[];
  dom: Parameters<typeof EditorView.domEventHandlers>[0];
  changed: Parameters<typeof EditorView.updateListener.of>[0];
}

const KINDS: Record<string, string> = { method: "method", function: "function", property: "property", variable: "variable", class: "class", interface: "interface", namespace: "namespace", enum: "enum", keyword: "keyword", constant: "constant", type: "type" };

/** The completions TypeScript gives (CodeMirror's shape), best first. */
export function toCompletions(items: { label: string; kind?: string; detail?: string; sort?: string; insert?: string }[]): Completion[] {
  return items.map((i) => {
    const sort = Number.parseInt(i.sort ?? "", 10);
    return { label: i.label, type: i.kind ? KINDS[i.kind] : undefined, detail: i.detail, apply: i.insert, boost: Number.isFinite(sort) ? Math.max(-99, 50 - sort * 5) : 0 };
  });
}

/** Every extension of a file's state. */
export function codeExtensions(file: string, readOnly: boolean, hooks: CodeHooks): Extension[] {
  const complete = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    if (!hooks.checker()) return null;
    const word = ctx.matchBefore(/[\w$]*/);
    if (!word) return null;
    const before = ctx.state.sliceDoc(Math.max(0, word.from - 1), word.from);
    if (!ctx.explicit && word.from === word.to && before !== ".") return null;
    const node = syntaxTree(ctx.state).resolveInner(ctx.pos, -1);
    if (/String|Comment/.test(node.name) && !ctx.explicit) return null;
    const ctl = new AbortController();
    ctx.addEventListener("abort", () => ctl.abort());
    const { line, col } = lineCol(ctx.state.doc, ctx.pos);
    const options = await hooks.completions(file, line, col, ctl.signal).catch(() => [] as Completion[]);
    if (ctx.aborted || !options.length) return null;
    return { from: word.from, options, validFor: /^[\w$]*$/ };
  };
  return [
    fileFacet.of(file),
    language(file),
    syntaxHighlighting(highlight),
    theme,
    EditorState.tabSize.of(2),
    indentUnit.of("  "),
    EditorState.readOnly.of(readOnly),
    lineNumbers(),
    diffGutter,
    foldGutter({
      markerDOM: (open) => {
        const el = document.createElement("span");
        el.className = "cm-raeFold";
        el.textContent = open ? "⌄" : "›";
        if (open) el.dataset.open = "";
        return el;
      },
    }),
    codeFolding(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches({ highlightWordAroundCursor: true, minSelectionLength: 2 }),
    search({ top: true }),
    autocompletion({ override: [complete], activateOnTypingDelay: 60, maxRenderedOptions: 80, icons: false }),
    linter(
      async (view) => {
        if (!hooks.checker()) return [];
        const doc = view.state.doc;
        const problems = await hooks.problems(file, doc);
        return problems ? toDiagnostics(doc, problems) : [];
      },
      { delay: 250 },
    ),
    hoverTooltip(
      async (view, pos) => {
        if (!hooks.checker()) return null;
        const at = nameAt(view.state, pos);
        if (!at) return null;
        const { line, col } = lineCol(view.state.doc, at.from);
        const info = await hooks.hover(file, line, col);
        if (!info?.type) return null;
        return { pos: at.from, end: at.to, above: false, create: () => ({ dom: hoverDom(info) }) };
      },
      { hoverTime: 350 },
    ),
    linkField,
    peekField,
    Prec.high(keymap.of(hooks.keys)),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap, indentWithTab]),
    EditorView.domEventHandlers(hooks.dom),
    EditorView.updateListener.of(hooks.changed),
  ];
}

