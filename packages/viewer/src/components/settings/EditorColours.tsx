import { useEffect, useState } from "react";
import type { EditorLanguage } from "../../lib/editorThemes.ts";

type Lines = { text: string; cls: string }[][];

/**
 * A few lines of a language in the colours its code will have: the editor's own parser and
 * highlight classes, on an element carrying the language (so its editor theme's variables apply).
 */
export function EditorPreview({ lang, appColours }: { lang: EditorLanguage; /** In the app theme's code colours, whatever the language's editor colours. */ appColours?: boolean }) {
  const [lines, setLines] = useState<Lines>();
  useEffect(() => {
    let live = true;
    void import("../../lib/codePreview.ts").then((m) => live && setLines(m.highlightLines(lang)));
    return () => {
      live = false;
    };
  }, [lang]);
  return (
    <pre className="rae-editor-preview" data-rae-lang={appColours ? undefined : lang} aria-label={`Preview of ${lang} code`}>
      {lines?.map((line, i) => (
        <div key={i} className="rae-editor-preview__line">
          <span className="rae-editor-preview__no">{i + 1}</span>
          <span>
            {line.length ? line.map((r, j) => (r.cls ? <span key={j} className={r.cls}>{r.text}</span> : r.text)) : " "}
          </span>
        </div>
      ))}
    </pre>
  );
}
