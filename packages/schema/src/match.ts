/**
 * Completion matching and ranking, shared by the server (which filters TypeScript's thousands of
 * entries before sending) and the editor (which narrows the list as you type): the same names, in
 * the same order, on both.
 *
 * Tiers, best first: 0 a prefix (`use` → useState), 1 camel humps from the start (`uSH` →
 * useSelectionHistory), 2 humps from a later hump (`SH`, `History`), 3 the word anywhere in the name.
 * Letters scattered through a name (t…e…s…t in DOMTokenList) are no match; a capital typed only
 * matches where a hump starts.
 */
export interface NameMatch {
  tier: 0 | 1 | 2 | 3;
  /** The matched characters, as from / to pairs (for bold). */
  ranges: number[];
}

/** Longer names (a deep message key) match by prefix or as a word inside only. */
const MAX_NAME = 120;
const MAX_VALUE = 400;
/** Typed past this, a word matches as a word inside a name only. */
const MAX_HUMPS = 40;
/** What splits a string value into parts (`home.title`, `aria-label`, `/docs/intro`): a letter after one starts a hump. */
const SEPARATOR = /[./:-]/;

/** Where a name's humps start: its first character, a capital after a lower-case letter or digit, a letter after `_` `$` or a digit. */
function humpStarts(name: string): boolean[] {
  const out = new Array<boolean>(name.length).fill(false);
  for (let i = 0; i < name.length; i++) {
    const c = name[i]!;
    const p = name[i - 1];
    if (i === 0) out[i] = true;
    else if (/[A-Z]/.test(c) && p !== undefined && /[a-z0-9]/.test(p)) out[i] = true;
    else if (/[A-Za-z]/.test(c) && p !== undefined && (/[_$0-9]/.test(p) || SEPARATOR.test(p))) out[i] = true;
  }
  return out;
}

function toRanges(idx: number[]): number[] {
  const r: number[] = [];
  for (const i of idx) {
    if (r.length && r[r.length - 1] === i) r[r.length - 1] = i + 1;
    else r.push(i, i + 1);
  }
  return r;
}

/** Camel humps from `start`: each typed letter continues the current hump or starts a later one. */
function humps(word: string, name: string, starts: boolean[], start: number, dead = new Set<number>()): number[] | undefined {
  const w = word.toLowerCase();
  const n = name.toLowerCase();
  const go = (wi: number, ni: number, idx: number[]): number[] | undefined => {
    if (wi === w.length) return idx;
    // (failing from here once fails always: whether it matches doesn't depend on the path taken)
    const key = wi * 1024 + ni;
    if (dead.has(key)) return undefined;
    // the next letter of this hump (a capital typed starts a hump: `uSH` is u‧S‧H, not us‧H)
    const capital = word[wi] !== w[wi];
    if (ni < n.length && n[ni] === w[wi] && (!capital || starts[ni])) {
      const r = go(wi + 1, ni + 1, [...idx, ni]);
      if (r) return r;
    }
    // or the start of a later hump (a separator typed: its next one, `res.fut` → reservation.future)
    for (let h = ni + 1; h < n.length; h++)
      if ((starts[h] || SEPARATOR.test(w[wi]!)) && n[h] === w[wi]) {
        const r = go(wi + 1, h + 1, [...idx, h]);
        if (r) return r;
      }
    dead.add(key);
    return undefined;
  };
  if (n[start] !== w[0]) return undefined;
  return go(1, start + 1, [start]);
}

/** How `name` matches what was typed, or undefined. An empty word matches everything (tier 0). */
export function matchName(word: string, name: string): NameMatch | undefined {
  if (!word) return { tier: 0, ranges: [] };
  if (name.length > MAX_VALUE || word.length > name.length) return undefined;
  const lw = word.toLowerCase();
  const ln = name.toLowerCase();
  if (ln.startsWith(lw)) return { tier: 0, ranges: [0, word.length] };
  if (name.length > MAX_NAME) {
    const at = ln.indexOf(lw);
    return at >= 0 ? { tier: 3, ranges: [at, at + word.length] } : undefined;
  }
  // camel humps (a long word, a pasted value: as a word inside only)
  if (word.length <= MAX_HUMPS) {
    const starts = humpStarts(name);
    // shared: a dead end is one whichever hump the match started at (O(word · name²) at worst)
    const dead = new Set<number>();
    const fromStart = humps(word, name, starts, 0, dead);
    if (fromStart) return { tier: 1, ranges: toRanges(fromStart) };
    for (let h = 1; h < name.length; h++) {
      if (!starts[h]) continue;
      const later = humps(word, name, starts, h, dead);
      if (later) return { tier: 2, ranges: toRanges(later) };
    }
  }
  const at = ln.indexOf(lw);
  if (at >= 0) return { tier: 3, ranges: [at, at + word.length] };
  return undefined;
}

/** Where a completion comes from: your code, a library, the language's globals. */
export type CompletionGroup = "project" | "library" | "global";

/** What ranking needs of an entry. */
export interface Rankable {
  label: string;
  group: CompletionGroup;
  /** In scope here (declared, imported, a member); else a global or a name to import. */
  scope: boolean;
  /** TypeScript's sortText. */
  sort?: string;
  /** A member declared by the object's own type (not inherited): first, as IntelliJ's bold ones. */
  own?: boolean;
  /** How much it's used (picked before, written in this file): more first. */
  uses?: number;
}

/**
 * The list's sections, in order: what's in scope (your code, then libraries), then what an import
 * would bring in (your code, then libraries), then globals and keywords.
 */
export const SECTIONS = ["In this project", "From libraries", "Import from this project", "Import from a library", "Globals and keywords"] as const;
export function sectionOf(item: Rankable): number {
  if (item.group === "global") return 4;
  return (item.scope ? 0 : 2) + (item.group === "library" ? 1 : 0);
}

/**
 * The entries that match `word`, best first, each with its match: by section (`sectionOf`), then
 * tier, use and own members (`weight`), TypeScript's order, shorter names. Out of scope (globals, names to import) only a prefix or
 * humps from the start count, unless `more` (⌃Space again).
 */
/**
 * How far up use and ownership put a name: an own member is worth `OWN_WEIGHT` (a pick counts 4,
 * each time it's written in the file 1), so a base's member picked twice passes the own ones.
 */
export const OWN_WEIGHT = 6;
const weight = (item: Rankable) => (item.uses ?? 0) + (item.own ? OWN_WEIGHT : 0);

export function rankCompletions<T extends Rankable>(items: readonly T[], word: string, more: boolean): { item: T; match: NameMatch }[] {
  const out: { item: T; match: NameMatch }[] = [];
  for (const item of items) {
    const match = matchName(word, item.label);
    if (!match) continue;
    if (!more && !item.scope && match.tier > 1) continue;
    out.push({ item, match });
  }
  return out.sort(
    (a, b) =>
      sectionOf(a.item) - sectionOf(b.item) ||
      a.match.tier - b.match.tier ||
      weight(b.item) - weight(a.item) ||
      // in scope TypeScript's order says how near (a local, a member); a name to import: shorter first
      (a.item.scope ? (a.item.sort ?? "").localeCompare(b.item.sort ?? "") : 0) ||
      a.item.label.length - b.item.label.length ||
      a.item.label.localeCompare(b.item.label),
  );
}
