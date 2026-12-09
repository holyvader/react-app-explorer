import type { Completion, CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";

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
    const values = value && PROPERTY_VALUES[value[1]!.toLowerCase()];
    if (values) {
      const word = value![2]!;
      return {
        from: ctx.pos - word.length,
        options: [...values.map((label, i): Completion => ({ label, type: "keyword", boost: 50 - i })), ...GLOBAL.map((label): Completion => ({ label, type: "keyword", boost: -10 }))],
        validFor: /^[\w-]*$/,
      };
    }
    return base(ctx);
  };
}
