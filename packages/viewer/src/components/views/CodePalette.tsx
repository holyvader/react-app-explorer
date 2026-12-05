import type { GraphNode } from "@rae/schema";
import { useMemo, useRef, useState } from "react";
import { openCode, openPalette, useCodeEditor } from "../../lib/codeEditor.ts";
import { fuzzyScore } from "../../lib/fuzzy.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { hasCode } from "../../lib/nodeDiff.ts";
import { useExplorer } from "../../store.ts";

const LIMIT = 60;
const baseName = (file: string) => file.slice(file.lastIndexOf("/") + 1);

interface Item {
  key: string;
  label: string;
  detail?: string;
  run: () => void;
}

/**
 * The Code view's quick pickers, over the code's top: ⌘P a file (by name, its path too; the open
 * tabs first while empty), ⌃G a line (`42` or `42:7`), ⌘⇧O a symbol of the file shown (the
 * project's elements it declares, in source order). ↑ ↓ Enter, Esc closes.
 */
export function CodePalette({ file }: { file: string | undefined }) {
  const palette = useCodeEditor((s) => s.palette);
  // a new picker each time one opens: nothing typed in the last one carries over
  return palette ? <Picker key={palette} palette={palette} file={file} /> : null;
}

function Picker({ file, palette }: { file: string | undefined; palette: "files" | "line" | "symbols" }) {
  const tabs = useCodeEditor((s) => s.tabs);
  const snapshot = useExplorer((s) => s.snapshot);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const files = useMemo(() => (snapshot ? Object.values(snapshot.nodes).filter((n) => n.kind === "module" && hasCode(n)) : []), [snapshot]);
  const symbols = useMemo(() => {
    if (!snapshot || !file) return [] as GraphNode[];
    return Object.values(snapshot.nodes)
      .filter((n) => n.kind !== "module" && n.filePath === file && n.loc && hasCode(n))
      .sort((a, b) => a.loc!.line - b.loc!.line);
  }, [snapshot, file]);

  const items = useMemo((): Item[] => {
    const close = () => openPalette(undefined);
    if (palette === "files") {
      const q = query.trim();
      const scored = q
        ? files
            .map((n) => {
              // a match in the name beats one spread over the path
              const inName = fuzzyScore(baseName(n.filePath), q);
              return { n, s: inName >= 0 ? inName + 5 : fuzzyScore(n.filePath, q) };
            })
            .filter((x) => x.s >= 0)
            .sort((a, b) => b.s - a.s)
            .map((x) => x.n.filePath)
        : [...tabs.slice().reverse(), ...files.map((n) => n.filePath).filter((f) => !tabs.includes(f)).sort()];
      return scored.slice(0, LIMIT).map((f) => ({ key: f, label: baseName(f), detail: f.slice(0, -baseName(f).length - 1), run: () => (close(), openCode({ file: f, line: 1 })) }));
    }
    if (palette === "symbols") {
      const q = query.trim().replace(/^@/, "");
      const found = q ? symbols.filter((n) => fuzzyScore(n.name, q) >= 0).sort((a, b) => fuzzyScore(b.name, q) - fuzzyScore(a.name, q)) : symbols;
      return found.slice(0, LIMIT).map((n) => ({
        key: n.id,
        label: n.name,
        detail: `${KIND_META[n.kind].label.toLowerCase()} · :${n.loc!.line}`,
        run: () => (close(), file && openCode({ file, line: n.loc!.line, col: n.loc!.col - 1 })),
      }));
    }
    if (palette === "line") {
      const m = /^:?(\d+)(?::(\d+))?$/.exec(query.trim());
      if (!m || !file) return [];
      const line = Number(m[1]);
      const col = m[2] ? Number(m[2]) - 1 : undefined;
      return [{ key: "line", label: `Go to line ${line}${col !== undefined ? `, column ${col + 1}` : ""}`, run: () => (close(), openCode({ file, line, col })) }];
    }
    return [];
  }, [palette, query, files, tabs, symbols, file]);

  const pick = Math.min(at, Math.max(items.length - 1, 0));
  const placeholder = palette === "files" ? "Go to file…" : palette === "symbols" ? "Go to symbol in this file…" : "Line number (or line:column)…";
  return (
    <div className="rae-codev__palette" role="dialog" aria-label={placeholder}>
      <input
        // eslint-disable-next-line jsx-a11y/no-autofocus -- a picker opened by a key: typing goes there
        autoFocus
        className="rae-codev__palette-input"
        placeholder={placeholder}
        value={query}
        onChange={(e) => (setQuery(e.target.value), setAt(0))}
        onBlur={() => openPalette(undefined)}
        onKeyDown={(e) => {
          if (e.key === "Escape") openPalette(undefined);
          else if (e.key === "ArrowDown") setAt(Math.min(pick + 1, items.length - 1));
          else if (e.key === "ArrowUp") setAt(Math.max(pick - 1, 0));
          else if (e.key === "Enter") items[pick]?.run();
          else return;
          e.preventDefault();
          list.current?.querySelector(`[data-i="${e.key === "ArrowDown" ? pick + 1 : pick - 1}"]`)?.scrollIntoView({ block: "nearest" });
        }}
      />
      <div className="rae-codev__palette-list" ref={list} role="listbox">
        {items.map((it, i) => (
          <div
            key={it.key}
            role="option"
            aria-selected={i === pick}
            data-i={i}
            className="rae-codev__palette-item"
            // before the input's blur closes the picker
            onMouseDown={(e) => (e.preventDefault(), it.run())}
            onMouseMove={() => i !== pick && setAt(i)}
          >
            <span className="rae-codev__palette-label">{it.label}</span>
            {it.detail && <span className="rae-codev__palette-detail">{it.detail}</span>}
          </div>
        ))}
        {!items.length && (
          <div className="rae-codev__palette-empty">
            {palette === "line" ? (file ? "Type a line number" : "Open a file first") : palette === "symbols" ? (symbols.length ? "No symbol matches" : "This file declares no elements") : "No file matches"}
          </div>
        )}
      </div>
    </div>
  );
}
