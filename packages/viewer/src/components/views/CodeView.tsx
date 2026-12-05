import { ActionIconButton, ContextMenu, type MenuEntry, Spinner } from "@rae/design-system";
import { IconBack, IconClose, IconCopy, IconFolderTree, IconForward, IconInvokes, IconOpen, IconRelations, IconSearch, IconType } from "@rae/design-system/icons";
import type { Snapshot } from "@rae/schema";
import { memo, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { type CodeHover, fetchHover, fetchSource } from "../../lib/api.ts";
import {
  checkerAnswers,
  closeAllTabs,
  closeOtherTabs,
  closeTabsToTheRight,
  closeResults,
  closeTab,
  type CodePos,
  type CodeResults,
  codeBack,
  codeForward,
  elementAt,
  findUsages,
  goToDeclaration,
  goToTypeDefinition,
  openCode,
  openPalette,
  reopenClosedTab,
  setCaret,
  showTab,
  useCodeEditor,
} from "../../lib/codeEditor.ts";
import { changeOf, sourceOf } from "../../lib/diff.ts";
import { canOpenEditor, editorUrl, openInEditor } from "../../lib/editor.ts";
import { lexSource, type Tok, type TokLine } from "../../lib/syntax.ts";
import { useExplorer } from "../../store.ts";
import { CodeFind } from "../CodeFind.tsx";
import { CodePalette } from "./CodePalette.tsx";
import "../syntax.css";
import "./codeView.css";

/** Files bigger than this (characters) are shown without colours. */
const COLOUR_LIMIT = 400_000;
const IDENT = /^[A-Za-z_$][\w$]*$/;
/** Token kinds that may be a name the checker knows. */
const NAME_KINDS = new Set<Tok["k"]>(["type", "fn", "plain", "tag", "name", "attr"]);
const LETTER = { added: "A", changed: "M", removed: "D" } as const;
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl+";
const ALT = isMac ? "⌥" : "Alt+";

const HOVER_DELAY = 450;
const hoverCache = new Map<string, CodeHover>();

const baseName = (file: string) => file.slice(file.lastIndexOf("/") + 1);
const dirName = (file: string) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");

type Source = { key: string; text?: string; truncated?: boolean; missing?: boolean; error?: string };

/** A file's text for the version on screen; read again when the project is (another snapshot). */
function useSource(snapshot: Snapshot, file: string | undefined, rev: string | undefined): Source | undefined {
  const sha = sourceOf(snapshot).sha;
  const key = `${snapshot.rootDir}|${sha}|${file}|${rev}`;
  const [state, setState] = useState<Source>();
  useEffect(() => {
    if (!file) return;
    let live = true;
    fetchSource(snapshot.rootDir, sha, file)
      .then((r) => live && setState({ key, ...r }))
      .catch((e: Error) => live && setState({ key, error: e.message }));
    return () => {
      live = false;
    };
  }, [key, snapshot.rootDir, sha, file]);
  return state?.key === key ? state : undefined;
}

/**
 * The Code view (View menu → Code): the files opened, as an editor's tabs, and the one shown with
 * an IDE's moves on its names — ⌘ / Ctrl-click, F12 or ⌘B go to the declaration, ⇧F12 or ⌥F7 list
 * the usages under the code (lib/codeEditor.ts). A Project tree row opens its file here.
 */
export function CodeView() {
  const snapshot = useExplorer((s) => s.snapshot);
  const rev = useExplorer((s) => s.snapshotName);
  const dialogOpen = useExplorer((s) => !!s.codeView);
  const tabs = useCodeEditor((s) => s.tabs);
  const active = useCodeEditor((s) => s.active);
  const results = useCodeEditor((s) => s.results);
  const canBack = useCodeEditor((s) => s.past.length > 0);
  const canForward = useCodeEditor((s) => s.future.length > 0);
  const busy = useCodeEditor((s) => s.busy);
  const area = useRef<HTMLDivElement>(null);
  const [tabMenu, setTabMenu] = useState<{ at: { x: number; y: number }; file: string }>();

  // two tabs of the same name: their folder beside it
  const labels = useMemo(() => {
    const count = new Map<string, number>();
    for (const t of tabs) count.set(baseName(t), (count.get(baseName(t)) ?? 0) + 1);
    return new Map(tabs.map((t) => [t, count.get(baseName(t))! > 1 ? baseName(dirName(t)) : ""]));
  }, [tabs]);
  const fileIds = useMemo(() => {
    const m = new Map<string, string>();
    if (snapshot) for (const n of Object.values(snapshot.nodes)) if (n.kind === "module") m.set(n.filePath, n.id);
    return m;
  }, [snapshot]);

  // the view's own keys (VS Code's): ⌘P a file, ⌃G a line, ⌘⇧O a symbol, ⌘⇧T the tab closed last
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable]") || useExplorer.getState().codeView) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey && k === "p") openPalette("files");
      else if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && k === "g") openPalette("line");
      else if (mod && e.shiftKey && !e.altKey && k === "o") openPalette("symbols");
      else if (mod && e.shiftKey && !e.altKey && k === "t") reopenClosedTab();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!snapshot) return null;
  const source = sourceOf(snapshot);
  const exact = checkerAnswers(snapshot);
  return (
    <div className="rae-view rae-codev">
      <div className="rae-rtree__tabs">
        <div className="rae-rtree__tablist" role="tablist" aria-label="Open files">
          {tabs.map((file) => {
            const id = fileIds.get(file);
            const change = id ? changeOf(snapshot, id) : undefined;
            return (
              <div
                key={file}
                role="tab"
                aria-selected={file === active}
                className="rae-rtree__tab"
                data-change={change}
                onAuxClick={(e) => e.button === 1 && (e.preventDefault(), closeTab(file))}
                onContextMenu={(e) => (e.preventDefault(), setTabMenu({ at: { x: e.clientX, y: e.clientY }, file }))}
              >
                <button type="button" className="rae-rtree__tab-open" title={`${file} — middle click closes`} onClick={() => showTab(file)}>
                  <span className="rae-codev__tab-name">{baseName(file)}</span>
                  {labels.get(file) && <span className="rae-codev__tab-dir">{labels.get(file)}</span>}
                  {change && <span className="rae-codev__tab-change">{LETTER[change]}</span>}
                </button>
                <button type="button" className="rae-rtree__tab-close" aria-label={`Close ${baseName(file)}`} title="Close" onClick={() => closeTab(file)}>
                  ✕
                </button>
              </div>
            );
          })}
        </div>
        <div className="rae-rtree__tools">
          {busy && <Spinner size="xs" />}
          <ActionIconButton label={`Back (${MOD}[)`} icon={<IconBack />} size="2xs" disabled={!canBack} onClick={codeBack} />
          <ActionIconButton label={`Forward (${MOD}])`} icon={<IconForward />} size="2xs" disabled={!canForward} onClick={codeForward} />
        </div>
      </div>
      {active ? (
        <>
          <div className="rae-codev__path">
            <span className="rae-codev__crumbs">{active}</span>
            <span className="rae-codev__source">{source.label}</span>
            <span className="rae-codev__hint">
              {MOD}click or F12: declaration · ⇧F12: usages · {MOD}P file · {MOD}⇧O symbol{exact ? "" : " · approximate (not the working tree)"}
            </span>
          </div>
          <div className="rae-codev__main">
            <div className="rae-codev__scroll" ref={area}>
              <Editor key={active} snapshot={snapshot} file={active} rev={rev} />
            </div>
            {!dialogOpen && <CodeFind area={area} />}
            <CodePalette file={active} />
          </div>
          {results && <ResultsPanel results={results} />}
        </>
      ) : (
        <div className="rae-view--empty rae-codev__empty">
          <CodePalette file={undefined} />
          <p>Open a file from the Project tree (or {MOD}P): it opens here in a tab.</p>
          <p className="rae-codev__hint">
            {MOD}click a name (or F12) to go to its declaration · ⇧F12 or {ALT}F7 to find its usages · {MOD}[ / {MOD}] to go back and forward
          </p>
        </div>
      )}
      <ContextMenu
        at={tabMenu?.at ?? null}
        onClose={() => setTabMenu(undefined)}
        entries={
          tabMenu
            ? tabMenuEntries(snapshot, tabMenu.file, tabs)
            : []
        }
      />
    </div>
  );
}

/** A tab's right-click menu: copy its path, find it in the tree, open it in your editor, close tabs. */
function tabMenuEntries(snapshot: Snapshot, file: string, tabs: string[]): MenuEntry[] {
  const st = useExplorer.getState();
  const abs = `${snapshot.rootDir.replace(/\/$/, "")}/${file}`;
  const fileNode = Object.values(snapshot.nodes).find((n) => n.kind === "module" && n.filePath === file);
  const at = tabs.indexOf(file);
  const closed = useCodeEditor.getState().closed.length;
  return [
    { type: "item", value: "close", label: "Close", onSelect: () => closeTab(file) },
    { type: "item", value: "others", label: "Close others", disabled: tabs.length < 2, onSelect: () => closeOtherTabs(file) },
    { type: "item", value: "right", label: "Close to the right", disabled: at === tabs.length - 1, onSelect: () => closeTabsToTheRight(file) },
    { type: "item", value: "all", label: "Close all", onSelect: closeAllTabs },
    { type: "item", value: "reopen", label: "Reopen closed tab", hint: `${MOD}⇧T`, disabled: !closed, onSelect: reopenClosedTab },
    { type: "separator" },
    { type: "item", value: "copy-rel", label: "Copy relative path", icon: <IconCopy size={14} />, onSelect: () => void navigator.clipboard?.writeText(file) },
    { type: "item", value: "copy-abs", label: "Copy path", icon: <IconCopy size={14} />, onSelect: () => void navigator.clipboard?.writeText(abs) },
    {
      type: "item",
      value: "reveal",
      label: "Reveal in Project tree",
      icon: <IconFolderTree size={14} />,
      disabled: !fileNode,
      onSelect: () => {
        st.setTreeView("project");
        st.setTreeOpen(true);
        st.select(undefined);
        st.inspect(fileNode!.id);
      },
    },
    ...(canOpenEditor(st.editors)
      ? [
          {
            type: "item" as const,
            value: "editor",
            label: "Open in editor",
            icon: <IconOpen size={14} />,
            onSelect: () => {
              const caret = useCodeEditor.getState().caret[file];
              void openInEditor(editorUrl(st.editor, abs, caret?.line, (caret?.col ?? 0) + 1)).catch((e: Error) => st.notify(e.message));
            },
          },
        ]
      : []),
  ];
}

/** The token at a column of a line. */
function tokenAt(line: TokLine | undefined, col: number): { tok: Tok; col: number; prev?: Tok } | undefined {
  let c = 0;
  for (let i = 0; i < (line?.length ?? 0); i++) {
    const tok = line![i]!;
    if (col >= c && col < c + tok.t.length) return { tok, col: c, prev: line![i - 1] };
    c += tok.t.length;
  }
  return undefined;
}

const isName = (tok: Tok) => NAME_KINDS.has(tok.k) && IDENT.test(tok.t);

/** One file's code: line numbers, coloured tokens; the caret's name and its other occurrences marked. */
function Editor({ snapshot, file, rev }: { snapshot: Snapshot; file: string; rev: string | undefined }) {
  const loaded = useSource(snapshot, file, rev);
  const caret = useCodeEditor((s) => s.caret[file]);
  const reveal = useCodeEditor((s) => s.reveal);
  const box = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; pos: CodePos }>();
  const [mod, setMod] = useState(false);
  const [hover, setHover] = useState<{ x: number; y: number; info: CodeHover }>();
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hoverOn = useRef<HTMLElement | null>(null);
  const canHover = checkerAnswers(snapshot);

  const lines = useMemo(() => {
    const text = loaded?.text;
    if (text === undefined) return [] as TokLine[];
    const all: TokLine[] = text.length <= COLOUR_LIMIT ? lexSource(text) : text.replace(/\r/g, "").split("\n").map((t) => [{ k: "plain" as const, t }]);
    if (all.length > 1 && all.at(-1)!.length === 0) all.pop();
    return all;
  }, [loaded?.text]);

  // a jump (or the tab shown again): its line in view, in the middle when it was out of sight
  useEffect(() => {
    if (!lines.length || !caret) return;
    const el = box.current?.querySelector<HTMLElement>(`[data-line="${caret.line}"]`);
    const scroller = box.current?.parentElement;
    if (!el || !scroller) return;
    const r = el.getBoundingClientRect();
    const s = scroller.getBoundingClientRect();
    if (r.top < s.top + 20 || r.bottom > s.bottom - 20) el.scrollIntoView({ block: "center" });
    // the caret's line is where the keys act: focus the code (not the tree) after a jump
    const focused = document.activeElement as HTMLElement | null;
    if (!focused?.closest("input, textarea, [contenteditable], [role=dialog]")) box.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on a jump or when the code arrives
  }, [reveal, lines]);

  // ⌘ / Ctrl held: names show they're links
  useEffect(() => {
    const on = (e: KeyboardEvent) => setMod(e.metaKey || e.ctrlKey);
    const off = () => setMod(false);
    window.addEventListener("keydown", on);
    window.addEventListener("keyup", on);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", on);
      window.removeEventListener("keyup", on);
      window.removeEventListener("blur", off);
    };
  }, []);

  const posAt = (target: EventTarget): CodePos | undefined => {
    const el = (target as HTMLElement).closest?.<HTMLElement>("[data-line]");
    if (!el) return undefined;
    const line = Number(el.dataset.line);
    const id = (target as HTMLElement).closest?.<HTMLElement>("[data-col]");
    if (!id) return { file, line };
    const col = Number(id.dataset.col);
    return { file, line, col, endCol: col + (id.textContent?.length ?? 0), name: id.textContent ?? undefined };
  };

  // hovering a name: its type and docs after a moment (TypeScript's checker; the working tree only)
  const endHover = () => {
    clearTimeout(hoverTimer.current);
    hoverOn.current = null;
    setHover(undefined);
  };
  const onMouseOver = (e: MouseEvent) => {
    if (!canHover || menu) return;
    const el = (e.target as HTMLElement).closest?.<HTMLElement>(".rae-codev__name");
    if (el === hoverOn.current) return;
    endHover();
    if (!el) return;
    hoverOn.current = el;
    const pos = posAt(el);
    if (!pos || pos.col === undefined) return;
    hoverTimer.current = setTimeout(() => {
      const key = `${snapshot.rootDir}|${rev}|${file}:${pos.line}:${pos.col}`;
      const known = hoverCache.get(key);
      const show = (info: CodeHover) => {
        if (hoverOn.current !== el || !info.type) return;
        const r = el.getBoundingClientRect();
        setHover({ x: r.left, y: r.bottom + 4, info });
      };
      if (known) return show(known);
      void fetchHover(snapshot.rootDir, file, pos.line, pos.col!, rev)
        .then((info) => {
          if (hoverCache.size > 500) hoverCache.clear();
          hoverCache.set(key, info);
          show(info);
        })
        .catch(() => {});
    }, HOVER_DELAY);
  };

  const onClick = (e: MouseEvent) => {
    if (window.getSelection()?.toString()) return; // selecting text
    const pos = posAt(e.target);
    if (!pos) return;
    setCaret(pos);
    if ((e.metaKey || e.ctrlKey) && pos.name) {
      e.preventDefault();
      void goToDeclaration(pos, pos.name);
    }
  };

  // the IDE's keys, wherever the focus is in the view (not in a text field): on the caret's name
  const linesRef = useRef(lines);
  useEffect(() => {
    linesRef.current = lines;
  }, [lines]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, [contenteditable]")) return;
      if (e.key === "Escape" && useCodeEditor.getState().results) {
        closeResults();
        e.preventDefault();
        return;
      }
      const decl = e.key === "F12" && !e.shiftKey && !e.altKey ? true : (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b";
      const uses = (e.key === "F12" && e.shiftKey) || (e.altKey && e.code === "F7");
      const type = (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "b";
      if (!decl && !uses && !type) return;
      e.preventDefault();
      const caret = useCodeEditor.getState().caret[file];
      const at = caret?.col !== undefined ? tokenAt(linesRef.current[caret.line - 1], caret.col) : undefined;
      if (!caret || !at || !isName(at.tok)) return;
      const name = at.tok.t;
      const pos = { ...caret, col: at.col, endCol: at.col + name.length, name };
      if (decl) void goToDeclaration(pos, name);
      else if (type) void goToTypeDefinition(pos, name);
      else void findUsages(pos, name);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [file]);

  const menuEntries = (pos: CodePos): MenuEntry[] => [
    { type: "item", value: "decl", label: "Go to declaration", icon: <IconRelations size={14} />, hint: `F12 · ${MOD}B`, disabled: !pos.name, onSelect: () => void goToDeclaration(pos, pos.name!) },
    { type: "item", value: "type", label: "Go to type definition", icon: <IconType size={14} />, hint: `${MOD}⇧B`, disabled: !pos.name, onSelect: () => void goToTypeDefinition(pos, pos.name!) },
    { type: "item", value: "uses", label: "Find usages", icon: <IconSearch size={14} />, hint: `⇧F12 · ${ALT}F7`, disabled: !pos.name, onSelect: () => void findUsages(pos, pos.name!) },
    ...callTreeEntry(pos),
    { type: "separator" },
    { type: "item", value: "symbol", label: "Go to symbol in file…", hint: `${MOD}⇧O`, onSelect: () => openPalette("symbols") },
    { type: "item", value: "line", label: "Go to line…", hint: "⌃G", onSelect: () => openPalette("line") },
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy path with line", icon: <IconCopy size={14} />, onSelect: () => void navigator.clipboard?.writeText(`${file}:${pos.line}`) },
  ];

  if (!loaded) return <div className="rae-codev__note"><Spinner size="xs" /> Reading {file}…</div>;
  if (loaded.error) return <div className="rae-codev__note">Couldn't read {file}: {loaded.error}</div>;
  if (loaded.missing) return <div className="rae-codev__note">{file} isn't there in the {sourceOf(snapshot).label}.</div>;
  const caretTok = caret?.col !== undefined ? tokenAt(lines[caret.line - 1], caret.col) : undefined;
  const word = caretTok && isName(caretTok.tok) && caretTok.prev?.t !== "." ? caretTok.tok.t : undefined;
  return (
    <div
      ref={box}
      className="rae-code-view rae-codev__code"
      data-mod={mod || undefined}
      tabIndex={0}
      role="textbox"
      aria-readonly
      aria-label={`Code of ${file}`}
      onClick={onClick}
      onMouseOver={onMouseOver}
      onMouseLeave={endHover}
      onWheel={endHover}
      onContextMenu={(e) => {
        const pos = posAt(e.target);
        if (!pos) return;
        e.preventDefault();
        endHover();
        setCaret(pos);
        setMenu({ at: { x: e.clientX, y: e.clientY }, pos });
      }}
    >
      {lines.map((line, n) => (
        <Line key={n} toks={line} n={n + 1} caret={caret?.line === n + 1 ? (caretTok?.col ?? -1) : undefined} word={word} />
      ))}
      {loaded.truncated && <div className="rae-code-view__more">The file is longer than shown here.</div>}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu ? menuEntries(menu.pos) : []} />
      {hover && <HoverCard {...hover} />}
    </div>
  );
}

/** A name's hover: what it is and its type, as code; its docs and tags under it. */
function HoverCard({ x, y, info }: { x: number; y: number; info: CodeHover }) {
  const head = `${info.kind ? `(${info.kind}) ` : ""}${info.name}: ${info.type}`;
  const lines = useMemo(() => lexSource(head), [head]);
  return (
    <div className="rae-codev__hover" role="tooltip" style={{ left: Math.min(x, window.innerWidth - 520), top: y }}>
      <div className="rae-code rae-codev__hover-code">
        {lines.map((line, n) => (
          <div key={n}>
            {line.map((t, i) => (
              <span key={i} className={`rae-tok--${t.k}`}>
                {t.t}
              </span>
            ))}
          </div>
        ))}
      </div>
      {info.docs && <p className="rae-codev__hover-docs">{info.docs}</p>}
      {info.tags?.filter((t) => t.name !== "example").map((t, i) => (
        <p key={i} className="rae-codev__hover-tag">
          <b>@{t.name}</b> {t.text}
        </p>
      ))}
    </div>
  );
}

/** "Show in call tree" for the element declared around the line (the call hierarchy is the Call tree view's). */
function callTreeEntry(pos: CodePos): MenuEntry[] {
  const el = elementAt(pos.file, pos.line);
  if (!el || el.kind === "type") return [];
  return [
    {
      type: "item",
      value: "calls",
      label: `Show ${el.name} in the call tree`,
      icon: <IconInvokes size={14} />,
      onSelect: () => {
        const st = useExplorer.getState();
        st.select(undefined);
        st.inspect(el.id);
        st.setViewMode("calls");
      },
    },
  ];
}

/** A line: its number and tokens; names carry their column (`data-col`) for the caret and the checker. */
const Line = memo(function Line({ toks, n, caret, word }: { toks: TokLine; n: number; caret?: number; word?: string }) {
  const starts = useMemo(() => {
    const at: number[] = [];
    let c = 0;
    for (const t of toks) {
      at.push(c);
      c += t.t.length;
    }
    return at;
  }, [toks]);
  return (
    <div className="rae-code-view__line" data-line={n} data-at={caret !== undefined || undefined}>
      <span className="rae-code-view__no" aria-hidden>
        {n}
      </span>
      <span className="rae-code">
        {toks.map((t, i) => {
          const c = starts[i]!;
          if (!isName(t)) return <span key={i} className={`rae-tok--${t.k}`}>{t.t}</span>;
          return (
            <span key={i} className={`rae-tok--${t.k} rae-codev__name`} data-col={c} data-caret={caret === c || undefined} data-same={(word === t.t && caret !== c) || undefined}>
              {t.t}
            </span>
          );
        })}
        {toks.length === 0 && "​"}
      </span>
    </div>
  );
});

/** Usages (or several declarations) of a name, by file, under the code: a row opens it there. */
function ResultsPanel({ results }: { results: CodeResults }) {
  const busy = useCodeEditor((s) => s.busy);
  const groups = useMemo(() => {
    const m = new Map<string, NonNullable<CodeResults["locations"]>>();
    for (const l of results.locations ?? []) m.set(l.file, [...(m.get(l.file) ?? []), l]);
    return [...m];
  }, [results.locations]);
  const count = results.locations?.length ?? 0;
  const what = results.kind === "usages" ? "Usages" : results.kind === "types" ? "Type definitions" : "Declarations";
  return (
    <section className="rae-codev__results" aria-label={`${what} of ${results.name}`}>
      <header className="rae-codev__results-bar">
        <b>
          {what} of <code>{results.name}</code>
        </b>
        {results.locations && count > 0 && (
          <span className="rae-codev__results-count">
            {count} in {groups.length} {groups.length === 1 ? "file" : "files"}
            {results.approximate ? " · from the project's relations (approximate)" : ""}
          </span>
        )}
        {busy && <Spinner size="xs" />}
        <span className="rae-rtree__tools-gap" />
        <ActionIconButton label="Close (Esc)" icon={<IconClose />} size="2xs" onClick={closeResults} />
      </header>
      <div className="rae-codev__results-list">
        {results.error && <p className="rae-codev__note">Couldn't ask TypeScript: {results.error}</p>}
        {results.locations && !count && !results.error && (
          <p className="rae-codev__note">{results.kind === "usages" ? `Nothing uses ${results.name}.` : results.kind === "types" ? `No declared type for ${results.name} (a primitive, or inferred).` : `No declaration found for ${results.name} (a global, a keyword, or not in a TypeScript project).`}</p>
        )}
        {groups.map(([file, locs]) => (
          <div key={file} className="rae-codev__group">
            <div className="rae-codev__group-file" title={file}>
              <span>{baseName(file)}</span> <span className="rae-codev__tab-dir">{dirName(file)}</span> <span className="rae-codev__results-count">{locs.length}</span>
            </div>
            {locs.map((l) => (
              <button
                type="button"
                key={`${l.line}:${l.col}`}
                className="rae-codev__hit"
                disabled={l.outside}
                title={l.outside ? "In a library: its code isn't shown here" : `${file}:${l.line}`}
                onClick={() => openCode({ file: l.file, line: l.line, col: l.endCol > l.col ? l.col : undefined, endCol: l.endCol > l.col ? l.endCol : undefined, name: l.endCol > l.col ? results.name : undefined })}
              >
                <span className="rae-codev__hit-no">{l.line}</span>
                <span className="rae-codev__hit-text">
                  {l.endCol > l.col ? (
                    <>
                      {l.text.slice(0, l.col).trimStart()}
                      <mark>{l.text.slice(l.col, l.endCol)}</mark>
                      {l.text.slice(l.endCol)}
                    </>
                  ) : (
                    l.text
                  )}
                </span>
                {l.role && l.role !== "usage" && <span className="rae-codev__hit-role">{l.role}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
