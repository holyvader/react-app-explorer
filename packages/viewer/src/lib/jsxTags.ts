/**
 * Paired JSX tags renamed together (WebStorm's default, VS Code's linked editing): typing in the
 * name of `<div>` changes `</div>` the same way, and back. One undo step for both.
 */
import { syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, type Transaction, type TransactionSpec } from "@codemirror/state";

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
  const element = tag.parent;
  const other = element?.name === "JSXElement" ? element.getChild(tag.name === "JSXFragmentTag" ? "JSXCloseTag" : "JSXFragmentTag") : null;
  const otherStart = other?.getChild(other.name === "JSXCloseTag" ? "JSXStartCloseTag" : "JSXStartTag");
  if (!other || !otherStart || tagName(other)) return undefined;
  return { name: from, partner: otherStart.to };
}

function mirror(tr: Transaction): TransactionSpec | readonly TransactionSpec[] | Transaction {
  if (!tr.docChanged || tr.isUserEvent("undo") || tr.isUserEvent("redo") || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;
  const changes: { fromA: number; toA: number; text: string }[] = [];
  tr.changes.iterChanges((fromA, toA, _b, _c, inserted) => changes.push({ fromA, toA, text: inserted.toString() }));
  // one edit, a name's characters only
  if (changes.length !== 1) return tr;
  const [c] = changes as [{ fromA: number; toA: number; text: string }];
  if (!/^[\w$.:-]*$/.test(c.text)) return tr;
  const pair = pairedName(tr.startState, c.fromA, c.toA);
  if (!pair) return tr;
  const at = pair.partner + (c.fromA - pair.name);
  const end = at + (c.toA - c.fromA);
  // the partner's place after this edit (it is before or after it)
  const mapped = { from: tr.changes.mapPos(at, 1), to: tr.changes.mapPos(end, 1) };
  return [tr, { changes: { from: mapped.from, to: mapped.to, insert: c.text }, sequential: true }];
}

export function pairedTags(): Extension {
  return EditorState.transactionFilter.of(mirror);
}
