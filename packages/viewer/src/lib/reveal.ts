/*
 * Text the user approves (a command Claude wants to run) shown as it will run: characters that
 * change or hide what is displayed become visible markers. Bidi controls can reorder a line
 * ("Trojan Source"), zero-width characters and control codes (\r, terminal escapes) can hide parts
 * of it, and long runs of blank lines can push the rest out of view.
 */

/** Control codes (but tab and newline), bidi controls, zero-width and other invisible characters, as code point ranges. */
const HIDDEN_RANGES: [number, number][] = [
  [0x00, 0x08], [0x0b, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x61c, 0x61c], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180e, 0x180e],
  [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xffa0, 0xffa0], [0xfff9, 0xfffb],
];
// built from numbers: the source itself stays plain ASCII (no invisible characters to review)
const cp = (n: number) => `\\u{${n.toString(16)}}`;
const HIDDEN = new RegExp(`[${HIDDEN_RANGES.map(([a, b]) => (a === b ? cp(a) : `${cp(a)}-${cp(b)}`)).join("")}]`, "gu");
/** More blank lines than this in a row are collapsed into one marker. */
const BLANK_RUN = 3;

export type RevealPart = { text: string } | { hidden: string; title: string };

export interface Revealed {
  parts: RevealPart[];
  /** How many hidden characters were made visible. */
  hidden: number;
  /** The text's lines, as it will run. */
  lines: number;
}

const code = (ch: string) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
const NAMES: Record<number, string> = {
  0x0d: "carriage return (can overwrite what came before it on a terminal)",
  0x1b: "escape (terminal control sequence)",
  0x202e: "right-to-left override (reorders how the text displays)",
  0x202d: "left-to-right override",
  0x2066: "left-to-right isolate",
  0x2067: "right-to-left isolate",
  0x2068: "first strong isolate",
  0x2069: "pop directional isolate",
  0x200b: "zero-width space",
  0x200d: "zero-width joiner",
  0xfeff: "zero-width no-break space",
};

export function reveal(text: string): Revealed {
  const parts: RevealPart[] = [];
  let hidden = 0;
  const push = (t: string) => {
    if (!t) return;
    const last = parts.at(-1);
    if (last && "text" in last) last.text += t;
    else parts.push({ text: t });
  };
  // blank-line runs first, then hidden characters inside each piece
  const pieces = text.split(new RegExp(`(\\n(?:[ \\t]*\\n){${BLANK_RUN},})`));
  for (const piece of pieces) {
    if (/^\n(?:[ \t]*\n){3,}$/.test(piece)) {
      const n = piece.split("\n").length - 2;
      parts.push({ hidden: `⟨${n} blank lines⟩`, title: `${n} blank lines in a row` });
      push("\n");
      continue;
    }
    let at = 0;
    for (const m of piece.matchAll(HIDDEN)) {
      push(piece.slice(at, m.index));
      const ch = m[0];
      hidden++;
      parts.push({ hidden: `⟨${code(ch)}⟩`, title: `${code(ch)}: ${NAMES[ch.codePointAt(0)!] ?? "an invisible character"}` });
      at = m.index + ch.length;
    }
    push(piece.slice(at));
  }
  return { parts, hidden, lines: text ? text.split("\n").length : 0 };
}
