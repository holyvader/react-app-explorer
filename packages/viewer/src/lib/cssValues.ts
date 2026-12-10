import { type Completion, type CompletionContext, type CompletionResult, type CompletionSource, startCompletion } from "@codemirror/autocomplete";

/*
 * Stylesheet completion beyond the language's own (lang-css / lang-sass / lang-less, which list the
 * same values after every property): the values a common property takes, offered right after its
 * `:`, and SCSS / Sass `$` variables as soon as `$` is typed. Anything else is the language's.
 */

const GLOBAL = ["inherit", "initial", "unset", "revert"];
const ALIGN = ["flex-start", "flex-end", "center", "baseline", "stretch", "start", "end", "normal"];
const JUSTIFY = ["flex-start", "flex-end", "center", "space-between", "space-around", "space-evenly", "start", "end", "stretch", "normal"];
const OVERFLOW = ["visible", "hidden", "clip", "scroll", "auto"];
const BORDER_STYLE = ["none", "solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset", "hidden"];
const BREAK = ["auto", "avoid", "always", "page", "column"];

/** The values a property takes (keywords only: lengths, colours and numbers are typed). */
export const PROPERTY_VALUES: Record<string, string[]> = {
  display: ["block", "inline", "inline-block", "flex", "inline-flex", "grid", "inline-grid", "contents", "none", "table", "table-row", "table-cell", "list-item", "flow-root"],
  position: ["static", "relative", "absolute", "fixed", "sticky"],
  "flex-direction": ["row", "row-reverse", "column", "column-reverse"],
  "flex-wrap": ["nowrap", "wrap", "wrap-reverse"],
  "justify-content": JUSTIFY,
  "justify-items": ["start", "end", "center", "stretch", "normal", "baseline"],
  "justify-self": ["auto", "start", "end", "center", "stretch", "normal", "baseline"],
  "align-items": ALIGN,
  "align-self": ["auto", ...ALIGN],
  "align-content": JUSTIFY,
  "place-items": ["start", "end", "center", "stretch", "baseline", "normal"],
  "place-content": JUSTIFY,
  "text-align": ["left", "right", "center", "justify", "start", "end"],
  "text-transform": ["none", "uppercase", "lowercase", "capitalize"],
  "text-decoration": ["none", "underline", "overline", "line-through"],
  "text-overflow": ["clip", "ellipsis"],
  "white-space": ["normal", "nowrap", "pre", "pre-wrap", "pre-line", "break-spaces"],
  "word-break": ["normal", "break-all", "keep-all", "break-word"],
  "overflow-wrap": ["normal", "break-word", "anywhere"],
  "font-weight": ["normal", "bold", "bolder", "lighter", "100", "200", "300", "400", "500", "600", "700", "800", "900"],
  "font-style": ["normal", "italic", "oblique"],
  "vertical-align": ["baseline", "top", "middle", "bottom", "text-top", "text-bottom", "sub", "super"],
  overflow: OVERFLOW,
  "overflow-x": OVERFLOW,
  "overflow-y": OVERFLOW,
  visibility: ["visible", "hidden", "collapse"],
  "box-sizing": ["border-box", "content-box"],
  cursor: ["auto", "default", "pointer", "text", "move", "grab", "grabbing", "not-allowed", "wait", "progress", "help", "crosshair", "col-resize", "row-resize", "ew-resize", "ns-resize", "zoom-in", "zoom-out", "none"],
  "pointer-events": ["auto", "none"],
  "user-select": ["auto", "none", "text", "all"],
  float: ["left", "right", "none", "inline-start", "inline-end"],
  clear: ["left", "right", "both", "none"],
  "object-fit": ["fill", "contain", "cover", "none", "scale-down"],
  "background-repeat": ["repeat", "no-repeat", "repeat-x", "repeat-y", "space", "round"],
  "background-size": ["auto", "cover", "contain"],
  "background-position": ["center", "top", "bottom", "left", "right"],
  "background-attachment": ["scroll", "fixed", "local"],
  "border-style": BORDER_STYLE,
  "outline-style": ["auto", ...BORDER_STYLE],
  "list-style-type": ["none", "disc", "circle", "square", "decimal", "lower-alpha", "upper-alpha", "lower-roman", "upper-roman"],
  "list-style-position": ["inside", "outside"],
  "table-layout": ["auto", "fixed"],
  "border-collapse": ["collapse", "separate"],
  resize: ["none", "both", "horizontal", "vertical"],
  "grid-auto-flow": ["row", "column", "dense", "row dense", "column dense"],
  isolation: ["auto", "isolate"],
  "mix-blend-mode": ["normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "difference", "exclusion"],
  "scroll-behavior": ["auto", "smooth"],
  "overscroll-behavior": ["auto", "contain", "none"],
  appearance: ["none", "auto"],
  "will-change": ["auto", "transform", "opacity", "scroll-position", "contents"],
  "break-before": BREAK,
  "break-after": BREAK,
  "break-inside": ["auto", "avoid", "avoid-page", "avoid-column"],
};

/** A custom property (`--accent: #3b82f6`) declared in a stylesheet. */
export interface CssVariable {
  name: string;
  value: string;
  /** Where (another file of the project); none: this one. */
  file?: string;
}

/** The custom properties a stylesheet's text declares, first value of each. */
export function cssVariablesIn(text: string, file?: string): CssVariable[] {
  const out = new Map<string, CssVariable>();
  for (const m of text.matchAll(/(?:^|[{;\s])(--[A-Za-z0-9_-]+)\s*:\s*([^;{}\n]*)/g)) {
    const name = m[1]!;
    if (!out.has(name)) out.set(name, { name, value: m[2]!.trim(), ...(file ? { file } : {}) });
  }
  return [...out.values()];
}

/** `var(--ac|`, `var(|`: inside a var(), the name typed so far. */
const IN_VAR = /var\(\s*(--[\w-]*)?$/;

/** `display: fl|`: the property, and the word typed so far (none right after `: `). */
const VALUE_AT = /(?:^|[{;\s])([a-z-]+)\s*:\s*([\w-]*)$/i;

/** `border: 1px s|`: the property and its value so far (one line; not inside a function's parentheses). */
const DECL_AT = /(?:^|[{;\s])(-{0,2}[a-z][a-z0-9-]*)\s*:(?!:)([^;{}()]*(?:\([^()]*\)[^;{}()]*)*)$/i;

/** What a property's value takes: its keywords (common first), and whether it is a length, a colour, a number or a time. */
export interface PropertyValues {
  keywords: string[];
  length: boolean;
  number: boolean;
  time: boolean;
  color: boolean;
}

let data: Promise<typeof import("./cssData.generated.ts")> | undefined;
const resolved = new Map<string, PropertyValues | undefined>();
/** The values a property takes (csstype's, loaded on first use); an unknown property: none. */
export async function propertyValues(property: string): Promise<PropertyValues | undefined> {
  if (resolved.has(property)) return resolved.get(property);
  const { TYPES, PROPS } = await (data ??= import("./cssData.generated.ts"));
  const spec = PROPS[property];
  if (spec === undefined) {
    resolved.set(property, undefined);
    return undefined;
  }
  const out: PropertyValues = { keywords: [], length: false, number: false, time: false, color: false };
  const seen = new Set<string>();
  const walk = (s: string, depth: number) => {
    for (const part of s.split("|")) {
      if (!part) continue;
      if (part === "#L") out.length = true;
      else if (part === "#N") out.number = true;
      else if (part === "#T") out.time = true;
      else if (part.startsWith("@")) {
        if (part === "@Color" || part === "@ColorBase") out.color = true;
        if (depth < 8 && TYPES[part.slice(1)] !== undefined) walk(TYPES[part.slice(1)]!, depth + 1);
      } else if (!seen.has(part)) {
        seen.add(part);
        out.keywords.push(part);
      }
    }
  };
  walk(spec, 0);
  // the hand-picked order (the common ones first), else `none` / `auto` first, then as they come
  out.keywords = out.keywords.filter((k) => !NON_STANDARD.has(k));
  out.keywords.sort((a, b) => Number(!FIRST.has(a)) - Number(!FIRST.has(b)));
  const common = PROPERTY_VALUES[property];
  if (common) out.keywords = [...common, ...out.keywords.filter((k) => !common.includes(k))];
  resolved.set(property, out);
  return out;
}

const FIRST = new Set(["none", "auto", "normal"]);
/** Old WebKit-only keywords csstype still lists. */
const NON_STANDARD = new Set(["intrinsic", "min-intrinsic"]);
const LENGTH_UNITS = ["px", "rem", "em", "%", "vh", "vw", "dvh", "svh", "vmin", "vmax", "ch", "ex", "cqw", "cqh", "pt"];
const GRID = /^grid-(?:template-(?:columns|rows)|auto-(?:columns|rows))$/;
const LENGTH_FUNCTIONS = ["calc", "min", "max", "clamp"];
const COLOR_FUNCTIONS = ["rgb", "hsl", "oklch", "color-mix", "light-dark"];

/** `name()`, the caret between the parentheses. */
function fn(name: string, boost: number): Completion {
  return {
    label: `${name}()`,
    type: "function",
    boost,
    apply: (view, _c, from, to) => view.dispatch({ changes: { from, to, insert: `${name}()` }, selection: { anchor: from + name.length + 1 } }),
  };
}

/** The options at a value's last word (a number: its units; `!`: `!important`). */
function valueCompletion(ctx: CompletionContext, property: string, value: string, v: PropertyValues): CompletionResult | null {
  const bang = /!\w*$/.exec(value);
  if (bang) return { from: ctx.pos - bang[0].length, options: [{ label: "!important", type: "keyword" }], validFor: /^!\w*$/ };
  // `10|`, `1.5r|`: the units the property takes
  const num = /(?:^|[\s,(/])(-?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/i.exec(value);
  if (num) {
    const units = [...(v.length ? LENGTH_UNITS : []), ...(GRID.test(property) ? ["fr"] : []), ...(v.time ? ["ms", "s"] : [])];
    if (!units.length) return null;
    return { from: ctx.pos - num[2]!.length, options: units.map((label, i): Completion => ({ label, type: "unit", boost: 50 - i })), validFor: /^[a-z%]*$/i };
  }
  const word = /[\w-]*$/.exec(value)![0];
  // (a word typed so far: as you type; nothing typed: only when asked, or right after `:`)
  if (!word && !ctx.explicit && !/^\s*$/.test(value)) return null;
  const options: Completion[] = v.keywords.map((label, i) => ({ label, type: "keyword", boost: 50 - Math.min(i, 99) }));
  if (v.length) LENGTH_FUNCTIONS.forEach((f, i) => options.push(fn(f, -20 - i)));
  // a colour: currentColor, transparent and the functions before the named colours
  if (v.color) {
    for (const o of options) if (o.label === "currentColor" || o.label === "transparent") o.boost = o.label === "currentColor" ? 81 : 80;
    COLOR_FUNCTIONS.forEach((f, i) => options.push(fn(f, 70 - i)));
  }
  options.push(fn("var", v.color ? 75 : -10));
  for (const label of GLOBAL) options.push({ label, type: "keyword", boost: -60 });
  if (value.trim()) options.push({ label: "!important", type: "keyword", boost: -70 });
  // (a digit typed: asked again, for its units)
  return { from: ctx.pos - word.length, options, validFor: /^(?:[a-z-][\w-]*)?$/i };
}

/** Completion for a stylesheet: the language's own source, with a property's values and `$` variables first. */
export function styleCompletion(base: CompletionSource, file: string, projectVariables?: () => Promise<CssVariable[]>): CompletionSource {
  const dollars = /\.(?:scss|sass)$/i.test(file);
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(0, ctx.pos - line.from);
    // SCSS / Sass: `$`, `$ga`: the variables this file declares
    const dollar = dollars ? /\$[\w-]*$/.exec(before) : null;
    if (dollar) {
      const names = new Set<string>();
      for (const m of ctx.state.doc.toString().matchAll(/\$([\w-]+)\s*:/g)) names.add(`$${m[1]}`);
      const word = dollar[0];
      names.delete(word);
      if (!names.size) return null;
      return { from: ctx.pos - word.length, options: [...names].map((label): Completion => ({ label, type: "variable" })), validFor: /^\$[\w-]*$/ };
    }
    // custom properties: inside var(), or `--` typed as a value (offered as `var(--name)`)
    const inVar = IN_VAR.exec(before);
    const value = VALUE_AT.exec(before);
    const dashes = !inVar && value?.[2]?.startsWith("--") ? value[2] : undefined;
    if (inVar || dashes !== undefined) {
      const word = inVar ? (inVar[1] ?? "") : dashes!;
      const here = cssVariablesIn(ctx.state.doc.toString());
      const others = (await projectVariables?.().catch(() => []))?.filter((v) => v.file !== file && !here.some((h) => h.name === v.name)) ?? [];
      const seen = new Set<string>();
      const options = [...here, ...others]
        .filter((v) => !seen.has(v.name) && seen.add(v.name) && v.name !== word)
        .map(
          (v, i): Completion => ({
            label: v.name,
            ...(dashes !== undefined ? { apply: `var(${v.name})` } : {}),
            type: "variable",
            detail: v.value.length > 28 ? `${v.value.slice(0, 27)}…` : v.value,
            ...(v.file ? { info: v.file } : {}),
            boost: v.file ? -1 : 0,
            sortText: String(i),
          }),
        );
      if (!options.length) return null;
      return { from: ctx.pos - word.length, options, validFor: /^[\w-]*$/ };
    }
    // a property's value (any word of it: `border: 1px s|`): what that property takes, never the
    // property names the language would list
    const decl = DECL_AT.exec(before);
    if (decl && !decl[1]!.startsWith("--")) {
      const values = await propertyValues(decl[1]!.toLowerCase());
      if (values) return valueCompletion(ctx, decl[1]!.toLowerCase(), decl[2]!, values);
      // a vendor property (`-webkit-user-drag: `): no table, and never the language's selectors
      if (decl[1]!.startsWith("-")) return null;
    }
    return propertyNames(await base(ctx), /-[\w-]*$/.test(before) && /(?:^|[\s{;])-[\w-]*$/.test(before));
  };
}

const VENDOR = /^-?(?:webkit|moz|ms|o|epub)-/;

/**
 * The language's own list: a property picked writes `name: ` and lists its values at once (as
 * IntelliJ does); prefixed ones (`-webkit-…`) after the standard ones.
 */
function propertyNames(r: CompletionResult | null, prefixed: boolean): CompletionResult | null {
  if (!r) return r;
  return {
    ...r,
    // vendor ones (the browser's style object names them `webkit-…`): only once `-` is typed, as `-webkit-…`
    options: r.options.flatMap((o): Completion[] => {
      if (o.type !== "property") return [o];
      const vendor = VENDOR.test(o.label);
      if (vendor && !prefixed) return [];
      const label = vendor && !o.label.startsWith("-") ? `-${o.label}` : o.label;
      return [{
        ...o,
        label,
        apply: (view, _c, from, to) => {
          // (renaming a property, the caret in its name: the rest of the name too, and the colon is there already)
          to += /^[\w-]*/.exec(view.state.sliceDoc(to, to + 60))![0].length;
          const colon = /^\s*:/.test(view.state.sliceDoc(to, to + 40));
          view.dispatch({ changes: { from, to, insert: colon ? label : `${label}: ` }, selection: { anchor: from + label.length + (colon ? 0 : 2) }, userEvent: "input.complete" });
          if (!colon) startCompletion(view);
        },
      }];
    }),
  };
}
