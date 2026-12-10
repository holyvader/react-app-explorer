import type { GraphNode } from "@rae/schema";
import { useMemo, useRef, useState } from "react";
import { type CodePos, openCode, openPalette, useCodeEditor } from "../../lib/codeEditor.ts";
import { openLinked } from "./follow.ts";
import { fuzzyScore } from "../../lib/fuzzy.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { hasCode } from "../../lib/nodeDiff.ts";
import { insideProject, opensInCode } from "../../lib/codeFiles.ts";
import { useExplorer } from "../../store.ts";

const LIMIT = 60;
const baseName = (file: string) => file.slice(file.lastIndexOf("/") + 1);

/** Show a file or element in the view shown: Code opens it at `pos`, another view shows the element. */
function reach(id: string | undefined, pos: CodePos) {
  if (useExplorer.getState().viewMode === "code" || !id) {
    if (useExplorer.getState().viewMode !== "code") useExplorer.getState().setViewMode("code");
    openCode(pos);
  } else openLinked(id);
}

interface Item {
  key: string;
  label: string;
  detail?: string;
  /** Its kind's icon, in its colour (VS Code's file and symbol icons). */
  kind?: GraphNode["kind"];
  run: () => void;
}

/**
 * Quick open, in every view (VS Code's): under the title bar's middle, opened by the title bar's
 * command center or the keys (QuickOpen.tsx): ⌘P a file (by name, its path too; the open tabs first
 * while empty; `#` a symbol in the project, `@` in the file shown, `:` a line), ⌘T a symbol in
 * the project, ⌃G a line (`42` or `42:7`), ⌘⇧O a symbol of the file shown (in source order).
 * ↑ ↓ Enter, Esc closes. What's picked is shown in the view you're in (`reach`): the Code view opens
 * it at its line; the others show the element there (`openLinked`). A line is code: it opens Code.
 */
export function CodePalette({ file }: { file: string | undefined }) {
  const palette = useCodeEditor((s) => s.palette);
  // a new picker each time one opens: nothing typed in the last one carries over
  return palette ? <Picker key={palette} palette={palette} file={file} /> : null;
}

function Picker({ file, palette: opened }: { file: string | undefined; palette: "files" | "line" | "symbols" | "project" }) {
  const tabs = useCodeEditor((s) => s.tabs);
  const snapshot = useExplorer((s) => s.snapshot);
  const [typed, setQuery] = useState("");
  // VS Code's prefixes in the file picker: `#` a symbol in the project, `@` in this file, `:` a line
  const prefix = opened === "files" ? ({ "#": "project", "@": "symbols", ":": "line" } as const)[typed[0] as "#" | "@" | ":"] : undefined;
  const palette = prefix ?? opened;
  const query = prefix ? typed.slice(1) : typed;
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const files = useMemo(() => (snapshot ? Object.values(snapshot.nodes).filter((n) => n.kind === "module" && opensInCode(n) && insideProject(n.filePath)) : []), [snapshot]);
  const fileIds = useMemo(() => new Map(files.map((n) => [n.filePath, n.id])), [files]);
  const symbols = useMemo(() => {
    if (!snapshot || !file) return [] as GraphNode[];
    return Object.values(snapshot.nodes)
      .filter((n) => n.kind !== "module" && n.filePath === file && n.loc && hasCode(n))
      .sort((a, b) => a.loc!.line - b.loc!.line);
  }, [snapshot, file]);

  const declarations = useMemo(() => {
    if (!snapshot || palette !== "project") return [] as GraphNode[];
    return Object.values(snapshot.nodes).filter((n) => n.kind !== "module" && n.kind !== "external" && n.kind !== "route" && n.loc && hasCode(n) && insideProject(n.filePath));
  }, [snapshot, palette]);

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
      return scored.slice(0, LIMIT).map((f) => ({ key: f, label: baseName(f), kind: "module" as const, detail: f.slice(0, -baseName(f).length - 1), run: () => (close(), reach(fileIds.get(f), { file: f, line: 1 })) }));
    }
    if (palette === "symbols") {
      const q = query.trim();
      const found = q ? symbols.filter((n) => fuzzyScore(n.name, q) >= 0).sort((a, b) => fuzzyScore(b.name, q) - fuzzyScore(a.name, q)) : symbols;
      return found.slice(0, LIMIT).map((n) => ({
        key: n.id,
        label: n.name,
        kind: n.kind,
        detail: `${KIND_META[n.kind].label.toLowerCase()} · :${n.loc!.line}`,
        run: () => (close(), file && reach(n.id, { file, line: n.loc!.line, col: n.loc!.col - 1 })),
      }));
    }
    if (palette === "project") {
      const q = query.trim();
      const found = q
        ? declarations
            .map((n) => ({ n, s: fuzzyScore(n.name, q) }))
            .filter((x) => x.s >= 0)
            .sort((a, b) => b.s - a.s)
            .map((x) => x.n)
        : declarations.slice().sort((a, b) => a.name.localeCompare(b.name));
      return found.slice(0, LIMIT).map((n) => ({
        key: n.id,
        label: n.name,
        kind: n.kind,
        detail: `${KIND_META[n.kind].label.toLowerCase()} · ${n.filePath}:${n.loc!.line}`,
        run: () => (close(), reach(n.id, { file: n.filePath, line: n.loc!.line, col: n.loc!.col - 1 })),
      }));
    }
    if (palette === "line") {
      const m = /^:?(\d+)(?::(\d+))?$/.exec(query.trim());
      if (!m || !file) return [];
      const line = Number(m[1]);
      const col = m[2] ? Number(m[2]) - 1 : undefined;
      return [{ key: "line", label: `Go to line ${line}${col !== undefined ? `, column ${col + 1}` : ""}`, run: () => (close(), reach(undefined, { file, line, col })) }];
    }
    return [];
  }, [palette, query, files, fileIds, tabs, symbols, declarations, file]);

  const pick = Math.min(at, Math.max(items.length - 1, 0));
  const placeholder = opened === "files" ? "Go to file…  (# symbol, @ symbol in this file, : line)" : palette === "symbols" ? "Go to symbol in this file…" : palette === "project" ? "Go to symbol in the project…" : "Line number (or line:column)…";
  return (
    <div className="rae-codev__palette rae-quickopen" role="dialog" aria-label={placeholder}>
      <input
        // eslint-disable-next-line jsx-a11y/no-autofocus -- a picker opened by a key: typing goes there
        autoFocus
        className="rae-codev__palette-input"
        placeholder={placeholder}
        value={typed}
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
            {it.kind && <PaletteIcon kind={it.kind} />}
            <span className="rae-codev__palette-label">{it.label}</span>
            {it.detail && <span className="rae-codev__palette-detail">{it.detail}</span>}
          </div>
        ))}
        {!items.length && (
          <div className="rae-codev__palette-empty">
            {palette === "line" ? (file ? "Type a line number" : "Open a file first") : palette === "symbols" ? (symbols.length ? "No symbol matches" : "This file declares no elements") : palette === "project" ? "No symbol matches" : "No file matches"}
          </div>
        )}
      </div>
    </div>
  );
}

function PaletteIcon({ kind }: { kind: GraphNode["kind"] }) {
  const Icon = KIND_META[kind].icon;
  return (
    <span className="rae-codev__palette-icon" data-kind={kind} aria-hidden>
      <Icon size={14} />
    </span>
  );
}
