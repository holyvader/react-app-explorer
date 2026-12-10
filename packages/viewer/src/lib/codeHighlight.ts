import { css } from "@codemirror/lang-css";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { less } from "@codemirror/lang-less";
import { sass } from "@codemirror/lang-sass";
import { HighlightStyle, type LanguageSupport } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tagHighlighter, tags as t } from "@lezer/highlight";

/*
 * The editor's code colours and languages, shared by the editor (codeMirror.ts) and the settings'
 * previews (codePreview.ts). Each colour is the language's editor theme's (`--rae-ed-*`, set by
 * lib/editorThemes.ts on the editor's ground), else the app theme's `syntax.*` token.
 */

const c = (n: string, token: string) => `var(--rae-ed-${n}, var(--chakra-colors-syntax-${token}))`;

/** The tag groups, by colour (lib/syntax.ts's kinds), with their style. */
const GROUPS = [
  { name: "keyword", tags: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier, t.self, t.null, t.bool, t.atom], style: { color: c("keyword", "keyword") } },
  { name: "type", tags: [t.typeName, t.className, t.namespace, t.tagName, t.standard(t.tagName)], style: { color: c("type", "type") } },
  { name: "fn", tags: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))], style: { color: c("name", "name"), fontWeight: "500" } },
  { name: "name", tags: [t.propertyName, t.attributeName, t.definition(t.propertyName), t.labelName], style: { color: c("name", "name") } },
  { name: "literal", tags: [t.string, t.special(t.string), t.number, t.regexp, t.escape, t.attributeValue, t.character], style: { color: c("literal", "literal") } },
  { name: "punct", tags: [t.punctuation, t.bracket, t.separator, t.operator, t.angleBracket, t.derefOperator], style: { color: c("punct", "punct") } },
  { name: "comment", tags: [t.comment, t.lineComment, t.blockComment, t.docComment], style: { color: c("comment", "comment"), fontStyle: "italic" } },
  { name: "invalid", tags: [t.invalid], style: { color: "var(--chakra-colors-diff-removed-fg)" } },
];

/** The editor's code colours. */
export const highlight = HighlightStyle.define(GROUPS.map((g) => ({ tag: g.tags, ...g.style })));

/** The same colours as plain classes (`rae-hl-<group>`, styled in settings.css), for static previews. */
export const highlightClasses = tagHighlighter(GROUPS.flatMap((g) => g.tags.map((tag) => ({ tag, class: `rae-hl-${g.name}` }))));

/** The language of a file by its extension: TypeScript / JavaScript (JSX where it can be), JSON, CSS, SCSS / Sass, LESS. */
export function language(file: string): LanguageSupport | Extension {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "ts" || ext === "mts" || ext === "cts") return javascript({ typescript: true });
  if (ext === "tsx") return javascript({ typescript: true, jsx: true });
  if (ext === "js" || ext === "mjs" || ext === "cjs" || ext === "jsx") return javascript({ jsx: true });
  if (ext === "json" || ext === "jsonc") return json();
  if (ext === "css") return css();
  if (ext === "scss") return sass();
  if (ext === "sass") return sass({ indented: true });
  if (ext === "less") return less();
  return [];
}
