/**
 * Paired JSX tags renamed together (WebStorm's default, VS Code's linked editing): typing in the
 * name of `<div>` changes `</div>` the same way, and back. One undo step for both.
 */
import { syntaxTree } from "@codemirror/language";
import { Annotation, EditorState, type Extension, StateField, type Transaction, type TransactionSpec } from "@codemirror/state";

type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;

const NAME = new Set(["JSXIdentifier", "JSXMemberExpression", "JSXNamespacedName", "JSXBuiltin"]);

/** The name node of a JSX open / close tag (`div`, `motion.div`). */
function tagName(tag: SyntaxNode | null | undefined): SyntaxNode | null {
  for (let c = tag?.firstChild; c; c = c.nextSibling) if (NAME.has(c.name)) return c;
  return null;
}

/** The tag whose name holds `from…to`: where its name starts, and where its pair's does. */
export function pairedName(state: EditorState, from: number, to: number): { name: number; partner: number } | undefined {
  const tree = syntaxTree(state);
  // (typed at a name's start the node before is the `<`: the one after too)
  for (const side of from === to ? ([-1, 1] as const) : ([1] as const)) {
    let n: SyntaxNode | null = tree.resolveInner(from, side);
    // up to the whole name (`motion.div`'s parts), then its tag
    while (n && !(NAME.has(n.name) && n.parent && (n.parent.name === "JSXOpenTag" || n.parent.name === "JSXCloseTag"))) n = n.parent;
    if (!n || from < n.from || to > n.to) continue;
    const tag = n.parent!;
    const element = tag.parent;
    if (element?.name !== "JSXElement") return undefined;
    const other = element.getChild(tag.name === "JSXOpenTag" ? "JSXCloseTag" : "JSXOpenTag");
    const partner = tagName(other);
    if (!partner || partner.from === n.from) return undefined;
    // the two must read the same before the edit (an unclosed or mismatched pair is left alone)
    if (state.sliceDoc(partner.from, partner.to) !== state.sliceDoc(n.from, n.to)) return undefined;
    return { name: n.from, partner: partner.from };
  }
  // a name emptied (`<>…</>`): typing in either names both again
  if (from !== to) return undefined;
  const at = tree.resolveInner(from, -1);
  const start = at.name === "JSXStartTag" || at.name === "JSXStartCloseTag" ? at : null;
  const tag = start?.parent;
  if (!start || start.to !== from || !tag || (tag.name !== "JSXFragmentTag" && tag.name !== "JSXCloseTag") || tagName(tag)) return undefined;
  // a whole `<>` / `</>` with the caret inside it (a `<` just typed before other code is a new tag)
  if (state.sliceDoc(from, from + 1) !== ">") return undefined;
  const element = tag.parent;
  const other = element?.name === "JSXElement" ? element.getChild(tag.name === "JSXFragmentTag" ? "JSXCloseTag" : "JSXFragmentTag") : null;
  const otherStart = other?.getChild(other.name === "JSXCloseTag" ? "JSXStartCloseTag" : "JSXStartTag");
  if (!other || !otherStart || tagName(other) || state.sliceDoc(otherStart.to, otherStart.to + 1) !== ">") return undefined;
  return { name: from, partner: otherStart.to };
}

/**
 * The pair being renamed: where both names start and how long they are, kept while you edit one of
 * them (a name emptied in a tag with attributes, `< className="a">`, no longer parses as a tag).
 * Dropped by any other edit.
 */
interface Link {
  name: number;
  partner: number;
  len: number;
}
const linked = Annotation.define<Link>();
const linkField = StateField.define<Link | null>({
  create: () => null,
  update(v, tr) {
    const set = tr.annotation(linked);
    if (set) return set;
    return tr.docChanged ? null : v;
  },
});

function mirror(tr: Transaction): TransactionSpec | readonly TransactionSpec[] | Transaction {
  if (!tr.docChanged || tr.isUserEvent("undo") || tr.isUserEvent("redo") || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;
  const changes: { fromA: number; toA: number; text: string }[] = [];
  tr.changes.iterChanges((fromA, toA, _b, _c, inserted) => changes.push({ fromA, toA, text: inserted.toString() }));
  // one edit, a name's characters only
  if (changes.length !== 1) return tr;
  const [c] = changes as [{ fromA: number; toA: number; text: string }];
  if (!/^[\w$.:-]*$/.test(c.text)) return tr;
  // the pair renamed just now (either name, edited again), else the tags around the edit
  const link = tr.startState.field(linkField, false);
  const inside = (start: number, len: number) => c.fromA >= start && c.toA <= start + len;
  let pair: { name: number; partner: number; len: number } | undefined;
  if (link && inside(link.name, link.len)) pair = link;
  else if (link && inside(link.partner, link.len)) pair = { name: link.partner, partner: link.name, len: link.len };
  else {
    const found = pairedName(tr.startState, c.fromA, c.toA);
    if (found) pair = { ...found, len: nameLength(tr.startState, found.name) };
  }
  if (!pair) return tr;
  const at = pair.partner + (c.fromA - pair.name);
  const end = at + (c.toA - c.fromA);
  // the partner's place after this edit (it is before or after it)
  const mapped = { from: tr.changes.mapPos(at, 1), to: tr.changes.mapPos(end, 1) };
  const mirrored = tr.startState.changes([{ from: c.fromA, to: c.toA, insert: c.text }, { from: at, to: end, insert: c.text }]);
  const next: Link = { name: mirrored.mapPos(pair.name, -1), partner: mirrored.mapPos(pair.partner, -1), len: pair.len - (c.toA - c.fromA) + c.text.length };
  return [tr, { changes: { from: mapped.from, to: mapped.to, insert: c.text }, sequential: true, annotations: linked.of(next) }];
}

/** A tag name's length from where it starts (`motion.div`). */
function nameLength(state: EditorState, from: number): number {
  return /^[\w$.:-]*/.exec(state.sliceDoc(from, from + 200))![0].length;
}

export function pairedTags(): Extension {
  return [linkField, EditorState.transactionFilter.of(mirror)];
}
