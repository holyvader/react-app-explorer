import { LanguageSupport } from "@codemirror/language";
import { highlightCode } from "@lezer/highlight";
import { highlightClasses, language } from "./codeHighlight.ts";
import type { EditorLanguage } from "./editorThemes.ts";

/*
 * A few lines of each language, highlighted the editor's way (its parser, its colours), for the
 * settings' previews: lines of [text, class] runs. Loaded on demand with the editor's languages.
 */

export const SAMPLES: Record<EditorLanguage, { file: string; code: string }> = {
  script: {
    file: "Greeting.tsx",
    code: `// Says hello to whoever is signed in
export function Greeting({ name }: { name: string }) {
  const [count, setCount] = useState(0);
  return <Button onClick={() => setCount(count + 1)}>Hi {name}</Button>;
}`,
  },
  json: { file: "package.json", code: `{\n  "name": "my-app",\n  "private": true,\n  "version": 1.2,\n  "scripts": { "dev": "next dev" }\n}` },
  css: { file: "app.css", code: `/* the page's card */\n.card:hover > h2 {\n  color: #3b82f6;\n  margin: 0 auto !important;\n}` },
  scss: { file: "app.scss", code: `// the page's card\n$gap: 8px;\n.card {\n  &:hover { padding: $gap * 2; }\n  @include rounded(4px);\n}` },
  less: { file: "app.less", code: `// the page's card\n@gap: 8px;\n.card {\n  padding: @gap;\n  .rounded(4px);\n}` },
};

/** A sample as lines of runs, each with its `rae-hl-*` class. */
export function highlightLines(lang: EditorLanguage): { text: string; cls: string }[][] {
  const { file, code } = SAMPLES[lang];
  const support = language(file);
  const lines: { text: string; cls: string }[][] = [[]];
  if (!(support instanceof LanguageSupport)) return [[{ text: code, cls: "" }]];
  const tree = support.language.parser.parse(code);
  highlightCode(
    code,
    tree,
    highlightClasses,
    (text, cls) => lines[lines.length - 1]!.push({ text, cls }),
    () => lines.push([]),
  );
  return lines;
}
