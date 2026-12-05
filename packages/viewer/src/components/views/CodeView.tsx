import { ActionIconButton, ContextMenu, type MenuEntry, Spinner } from "@rae/design-system";
import { IconBack, IconClose, IconCopy, IconFolderTree, IconForward, IconInvokes, IconOpen, IconRelations, IconSearch, IconType } from "@rae/design-system/icons";
import type { Snapshot } from "@rae/schema";
import { Fragment, memo, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { type CodeHover, type CodeProblem, fetchHover, fetchProblems, fetchSource } from "../../lib/api.ts";
import {
  checkerAnswers,
  closeAllTabs,
  closeOtherTabs,
  applyRename,
  cancelRename,
  closePeek,
  type CodePeek,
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
  goToImplementation,
  goToTypeDefinition,
  openCode,
  openPalette,
  openSearch,
  peekDeclaration,
  previewRename,
  startRename,
  reopenClosedTab,
  runSearch,
  setCaret,
  setProblems,
  showProblems,
  showTab,
  useCodeEditor,
} from "../../lib/codeEditor.ts";
import { changeOf, isComparison, sourceOf } from "../../lib/diff.ts";
import { diffLines } from "../../lib/lineDiff.ts";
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
  // files written here (a rename) are read again at once, before the project's next snapshot
  const written = useCodeEditor((s) => s.written);
  const key = `${snapshot.rootDir}|${sha}|${file}|${rev}|${written}`;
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
      else if (mod && !e.shiftKey && !e.altKey && k === "t") openPalette("project");
      else if (mod && e.shiftKey && !e.altKey && k === "f") openSearch(window.getSelection()?.toString().split("\n")[0] || caretName());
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
            <ProblemsCount file={active} />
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
            <RenameBox />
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

/** The name the caret is on in the file shown (for ⌘⇧F's first query). */
function caretName(): string {
  const { active, caret } = useCodeEditor.getState();
  return (active && caret[active]?.name) || "";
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
  const problems = useCodeEditor((s) => s.problems[file]);
  const peek = useCodeEditor((s) => (s.peek?.file === file ? s.peek : undefined));
  useProblems(snapshot, file, rev, canHover && loaded?.text !== undefined);
  const marks = useDiffMarks(snapshot, file, loaded?.text);
  // the problems' lines (the gutter) and their messages
  const problemLines = useMemo(() => {
    const m = new Map<number, { severity: "error" | "warning"; messages: string[] }>();
    for (const p of problems ?? []) {
      const known = m.get(p.line);
      if (known) {
        known.messages.push(p.message);
        if (p.severity === "error") known.severity = "error";
      } else m.set(p.line, { severity: p.severity, messages: [p.message] });
    }
    return m;
  }, [problems]);

  const lines = useMemo(() => {
    const text = loaded?.text;
    if (text === undefined) return [] as TokLine[];
    const all: TokLine[] = text.length <= COLOUR_LIMIT ? lexSource(text) : text.replace(/\r/g, "").split("\n").map((t) => [{ k: "plain" as const, t }]);
    if (all.length > 1 && all.at(-1)!.length === 0) all.pop();
    return all;
  }, [loaded?.text]);

  // squiggles: CSS highlights over the problems' text (no DOM changes)
  useEffect(() => paintProblems(box.current, problems ?? []), [problems, lines]);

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
      if (e.key === "Escape" && (useCodeEditor.getState().peek || useCodeEditor.getState().results)) {
        if (useCodeEditor.getState().peek) closePeek();
        else closeResults();
        e.preventDefault();
        return;
      }
      const peekKey = e.key === "F12" && e.altKey && !e.shiftKey;
      const impl = (e.key === "F12" && (e.metaKey || e.ctrlKey) && !e.shiftKey) || ((e.metaKey || e.ctrlKey) && e.altKey && e.code === "KeyB");
      const ren = (e.key === "F2" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) || (e.key === "F6" && e.shiftKey);
      const decl = impl ? false : e.key === "F12" && !e.shiftKey && !e.altKey ? true : (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b";
      const uses = (e.key === "F12" && e.shiftKey) || (e.altKey && e.code === "F7");
      const type = (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "b";
      if (!decl && !uses && !type && !peekKey && !impl && !ren) return;
      e.preventDefault();
      const caret = useCodeEditor.getState().caret[file];
      const at = caret?.col !== undefined ? tokenAt(linesRef.current[caret.line - 1], caret.col) : undefined;
      if (!caret || !at || !isName(at.tok)) return;
      const name = at.tok.t;
      const pos = { ...caret, col: at.col, endCol: at.col + name.length, name };
      if (ren) startRename(pos, name);
      else if (impl) void goToImplementation(pos, name);
      else if (peekKey) void peekDeclaration(pos, name);
      else if (decl) void goToDeclaration(pos, name);
      else if (type) void goToTypeDefinition(pos, name);
      else void findUsages(pos, name);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [file]);

  const menuEntries = (pos: CodePos): MenuEntry[] => [
    { type: "item", value: "decl", label: "Go to declaration", icon: <IconRelations size={14} />, hint: `F12 · ${MOD}B`, disabled: !pos.name, onSelect: () => void goToDeclaration(pos, pos.name!) },
    { type: "item", value: "peek", label: "Peek declaration", hint: `${ALT}F12`, disabled: !pos.name, onSelect: () => void peekDeclaration(pos, pos.name!) },
    { type: "item", value: "impl", label: "Go to implementation", hint: `${MOD}${ALT}B · ${MOD}F12`, disabled: !pos.name, onSelect: () => void goToImplementation(pos, pos.name!) },
    { type: "item", value: "type", label: "Go to type definition", icon: <IconType size={14} />, hint: `${MOD}⇧B`, disabled: !pos.name, onSelect: () => void goToTypeDefinition(pos, pos.name!) },
    { type: "item", value: "uses", label: "Find usages", icon: <IconSearch size={14} />, hint: `⇧F12 · ${ALT}F7`, disabled: !pos.name, onSelect: () => void findUsages(pos, pos.name!) },
    ...callTreeEntry(pos),
    { type: "separator" },
    { type: "item", value: "rename", label: "Rename…", hint: "F2 · ⇧F6", disabled: !pos.name || !checkerAnswers(snapshot), onSelect: () => startRename(pos, pos.name!) },
    { type: "separator" },
    { type: "item", value: "search", label: pos.name ? `Find "${pos.name}" in files` : "Find in files…", icon: <IconSearch size={14} />, hint: `${MOD}⇧F`, onSelect: () => openSearch(pos.name ?? "") },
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
        <Fragment key={n}>
          <Line
            toks={line}
            n={n + 1}
            caret={caret?.line === n + 1 ? (caretTok?.col ?? -1) : undefined}
            word={word}
            problem={problemLines.get(n + 1)?.severity}
            problemText={problemLines.get(n + 1)?.messages.join("\n\n")}
            mark={marks?.get(n + 1)}
          />
          {peek?.line === n + 1 && <PeekBox peek={peek} snapshot={snapshot} rev={rev} />}
        </Fragment>
      ))}
      {loaded.truncated && <div className="rae-code-view__more">The file is longer than shown here.</div>}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu ? menuEntries(menu.pos) : []} />
      {hover && <HoverCard {...hover} />}
    </div>
  );
}

/** A name's hover: what it is and its type, as code; its docs and tags under it. */
function HoverCard({ x, y, info }: { x: number; y: number; info: CodeHover }) {
  const head = `${info.kind ? `(${info.kind}) ` : ""}${info.name}${info.type === info.name ? "" : `: ${info.type}`}`;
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

/** A file's problems, asked once its code is on screen (again for another snapshot: the files changed). */
function useProblems(snapshot: Snapshot, file: string, rev: string | undefined, on: boolean) {
  const written = useCodeEditor((s) => s.written);
  useEffect(() => {
    if (!on) return;
    let live = true;
    fetchProblems(snapshot.rootDir, file, rev)
      .then((r) => live && setProblems(file, r.problems))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [snapshot.rootDir, file, rev, on, written]);
}

/** A range over a line's code from column `from` to `to` (its text spread over token spans). */
function rangeIn(code: Element, from: number, to: number): Range | undefined {
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let at = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const len = node.textContent?.length ?? 0;
    if (!started && from < at + len) {
      range.setStart(node, from - at);
      started = true;
    }
    if (started && to <= at + len) {
      range.setEnd(node, Math.max(to - at, 0));
      return range;
    }
    at += len;
  }
  if (!started) return undefined;
  range.setEndAfter(code.lastChild ?? code);
  return range;
}

/** Squiggles under the problems' text: the CSS Custom Highlight API (`::highlight(rae-problem-error)`). */
function paintProblems(box: HTMLElement | null, problems: CodeProblem[]) {
  const highlights = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights;
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (!highlights || !HighlightCtor) return;
  const ranges = { error: [] as Range[], warning: [] as Range[] };
  for (const p of box ? problems : []) {
    const code = box!.querySelector(`[data-line="${p.line}"] > .rae-code`);
    if (!code) continue;
    const len = code.textContent?.length ?? 0;
    // a problem at a line's end (a missing `}`): the last character
    const from = Math.min(p.col, Math.max(len - 1, 0));
    const to = p.endLine === p.line ? Math.max(p.endCol, from + 1) : len;
    const r = rangeIn(code, from, Math.min(to, len));
    if (r) ranges[p.severity].push(r);
  }
  highlights.set("rae-problem-error", new HighlightCtor(...ranges.error));
  highlights.set("rae-problem-warning", new HighlightCtor(...ranges.warning));
  return () => {
    highlights.delete("rae-problem-error");
    highlights.delete("rae-problem-warning");
  };
}

/** The path bar's problem count: a click lists them under the code. */
function ProblemsCount({ file }: { file: string }) {
  const problems = useCodeEditor((s) => s.problems[file]);
  if (!problems?.length) return null;
  const errors = problems.filter((p) => p.severity === "error").length;
  const warnings = problems.length - errors;
  return (
    <button type="button" className="rae-codev__problems" data-severity={errors ? "error" : "warning"} onClick={() => showProblems(file)} title="TypeScript's problems in this file">
      {errors ? `${errors} ${errors === 1 ? "error" : "errors"}` : ""}
      {errors && warnings ? " · " : ""}
      {warnings ? `${warnings} ${warnings === 1 ? "warning" : "warnings"}` : ""}
    </button>
  );
}

/** How a line changed in the comparison shown (the gutter's bar). `removed`: lines were deleted just above it. */
type DiffMark = "added" | "changed" | "removed";

/** While comparing: each head line's change against the base (the file's version compared against). */
function useDiffMarks(snapshot: Snapshot, file: string, text: string | undefined): Map<number, DiffMark> | undefined {
  const diff = snapshot.diff;
  const comparing = isComparison(snapshot) && !!diff;
  const baseSha = diff?.compared;
  const [base, setBase] = useState<{ key: string; text?: string; missing?: boolean }>();
  const key = `${snapshot.rootDir}|${baseSha}|${file}`;
  useEffect(() => {
    if (!comparing || !baseSha) return;
    let live = true;
    fetchSource(snapshot.rootDir, baseSha, file)
      .then((r) => live && setBase({ key, text: r.text, missing: r.missing }))
      .catch(() => live && setBase({ key, missing: true }));
    return () => {
      live = false;
    };
  }, [comparing, baseSha, key, snapshot.rootDir, file]);
  return useMemo(() => {
    if (!comparing || text === undefined || base?.key !== key) return undefined;
    const head = text.replace(/\r/g, "").split("\n");
    const marks = new Map<number, DiffMark>();
    // a file the base didn't have: all of it added
    if (base.missing || base.text === undefined) {
      head.forEach((_, i) => marks.set(i + 1, "added"));
      return marks;
    }
    const rows = diffLines(base.text.replace(/\r/g, "").split("\n"), head);
    let dels = 0;
    for (const r of rows) {
      if (r.type === "del") dels++;
      else if (r.type === "add") {
        marks.set(r.b, dels > 0 ? "changed" : "added");
        if (dels > 0) dels--;
      } else {
        if (dels > 0) marks.set(r.b, "removed");
        dels = 0;
      }
    }
    return marks;
  }, [comparing, text, base, key]);
}

const PEEK_BEFORE = 3;
const PEEK_LINES = 14;

/** Peek declaration: the declaration's lines in a box under the line asked from; Open goes there, Esc or ✕ closes. */
function PeekBox({ peek, snapshot, rev }: { peek: CodePeek; snapshot: Snapshot; rev: string | undefined }) {
  const { target } = peek;
  const loaded = useSource(snapshot, target.file, rev);
  const text = loaded?.text;
  const lines = useMemo(() => (text === undefined ? [] : lexSource(text)), [text]);
  const from = Math.max(1, target.line - PEEK_BEFORE);
  const shown = lines.slice(from - 1, from - 1 + PEEK_LINES);
  return (
    <div className="rae-codev__peek" onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <div className="rae-codev__peek-bar">
        <b>{peek.name}</b>
        <span className="rae-codev__tab-dir">
          {target.file}:{target.line}
        </span>
        <span className="rae-rtree__tools-gap" />
        <button type="button" className="rae-codev__peek-open" onClick={() => (closePeek(), openCode({ file: target.file, line: target.line, col: target.col, endCol: target.endCol, name: peek.name }))}>
          Open
        </button>
        <ActionIconButton label="Close (Esc)" icon={<IconClose />} size="2xs" onClick={closePeek} />
      </div>
      {!loaded ? (
        <div className="rae-codev__note">
          <Spinner size="xs" /> Reading {target.file}…
        </div>
      ) : (
        <div className="rae-codev__peek-code">
          {shown.map((toks, i) => (
            <div key={i} className="rae-code-view__line" data-at={from + i === target.line || undefined}>
              <span className="rae-code-view__no" aria-hidden>
                {from + i}
              </span>
              <span className="rae-code">
                {toks.map((t, j) => (
                  <span key={j} className={`rae-tok--${t.k}`}>
                    {t.t}
                  </span>
                ))}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Rename: the new name, and what it changes (places by file) before Enter writes them. */
function RenameBox() {
  const rename = useCodeEditor((s) => s.rename);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  if (!rename) return null;
  const { plan } = rename;
  const files = new Set(plan?.edits.map((e) => e.file));
  const valid = /^[A-Za-z_$][\w$]*$/.test(rename.to);
  return (
    <div className="rae-codev__palette rae-codev__rename" role="dialog" aria-label={`Rename ${rename.name}`}>
      <div className="rae-codev__rename-title">
        Rename <code>{rename.name}</code>
        {rename.busy && <Spinner size="xs" />}
      </div>
      <input
        // eslint-disable-next-line jsx-a11y/no-autofocus -- opened by F2: typing the new name goes there
        autoFocus
        className="rae-codev__palette-input"
        aria-label="New name"
        defaultValue={rename.name}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          const to = e.target.value;
          useCodeEditor.setState({ rename: { ...rename, to } });
          clearTimeout(timer.current);
          timer.current = setTimeout(() => void previewRename(to), 250);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") cancelRename();
          else if (e.key === "Enter" && valid && !plan?.refused && !rename.busy) void applyRename(rename.to);
          else return;
          e.preventDefault();
        }}
      />
      <div className="rae-codev__palette-list">
        {!valid && <div className="rae-codev__palette-empty">Not a valid name</div>}
        {plan?.refused && <div className="rae-codev__palette-empty">{plan.refused}</div>}
        {plan?.error && <div className="rae-codev__palette-empty">Couldn't rename: {plan.error}</div>}
        {valid && plan && !plan.refused && !plan.error && (
          <>
            <div className="rae-codev__palette-empty">
              {plan.edits.length} {plan.edits.length === 1 ? "place" : "places"} in {files.size} {files.size === 1 ? "file" : "files"} · Enter renames, Esc cancels
            </div>
            {[...files].map((f) => (
              <div key={f} className="rae-codev__palette-item">
                <span className="rae-codev__palette-label">{baseName(f)}</span>
                <span className="rae-codev__palette-detail">
                  {plan.edits.filter((e) => e.file === f).length} · {dirName(f)}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/** Find in files' bar: the query and VS Code's three switches (case, whole word, regex), then a folder / extension filter. */
function SearchBar({ results }: { results: CodeResults }) {
  const [query, setQuery] = useState(results.name);
  const [include, setInclude] = useState(results.search?.include ?? "");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const opts = results.search ?? {};
  const run = (q: string, o: typeof opts, delay = 250) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void runSearch(q, o), delay);
  };
  const toggle = (k: "caseSensitive" | "word" | "regex", label: string, text: string) => (
    <button type="button" className="rae-codev__search-opt" aria-pressed={!!opts[k]} title={label} onClick={() => run(query, { ...opts, [k]: !opts[k] }, 0)}>
      {text}
    </button>
  );
  return (
    <div className="rae-codev__search">
      <input
        // eslint-disable-next-line jsx-a11y/no-autofocus -- opened by ⌘⇧F: typing goes there
        autoFocus
        className="rae-codev__search-input"
        placeholder="Find in files"
        aria-label="Find in files"
        value={query}
        onChange={(e) => (setQuery(e.target.value), run(e.target.value, opts))}
        onKeyDown={(e) => {
          if (e.key === "Enter") run(query, opts, 0);
          if (e.key === "Escape") closeResults();
        }}
      />
      {toggle("caseSensitive", "Match case", "Aa")}
      {toggle("word", "Match whole word", "ab")}
      {toggle("regex", "Use regular expression", ".*")}
      <input
        className="rae-codev__search-input rae-codev__search-include"
        placeholder="in paths containing…"
        aria-label="Only paths containing"
        value={include}
        onChange={(e) => (setInclude(e.target.value), run(query, { ...opts, include: e.target.value || undefined }))}
        onKeyDown={(e) => e.key === "Escape" && closeResults()}
      />
    </div>
  );
}

/** A line: its number and tokens; names carry their column (`data-col`) for the caret and the checker. */
const Line = memo(function Line({
  toks,
  n,
  caret,
  word,
  problem,
  problemText,
  mark,
}: {
  toks: TokLine;
  n: number;
  caret?: number;
  word?: string;
  problem?: "error" | "warning";
  problemText?: string;
  mark?: DiffMark;
}) {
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
    <div className="rae-code-view__line" data-line={n} data-at={caret !== undefined || undefined} data-diff={mark}>
      <span className="rae-code-view__no" aria-hidden={!problem} data-problem={problem} title={problemText}>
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
  const what = { usages: "Usages", types: "Type definitions", implementations: "Implementations", declarations: "Declarations", search: "Find in files", problems: "Problems" }[results.kind];
  return (
    <section className="rae-codev__results" aria-label={`${what} of ${results.name}`}>
      <header className="rae-codev__results-bar">
        <b>
          {what}
          {results.kind === "search" ? "" : results.kind === "problems" ? " in " : " of "}
          {results.kind !== "search" && <code>{results.name}</code>}
        </b>
        {results.locations && count > 0 && (
          <span className="rae-codev__results-count">
            {count} in {groups.length} {groups.length === 1 ? "file" : "files"}
            {results.truncated ? " (more not listed)" : ""}
            {results.approximate ? " · from the project's relations (approximate)" : ""}
          </span>
        )}
        {busy && <Spinner size="xs" />}
        <span className="rae-rtree__tools-gap" />
        <ActionIconButton label="Close (Esc)" icon={<IconClose />} size="2xs" onClick={closeResults} />
      </header>
      {results.kind === "search" && <SearchBar results={results} />}
      <div className="rae-codev__results-list">
        {results.error && <p className="rae-codev__note">{results.kind === "search" ? results.error : `Couldn't ask TypeScript: ${results.error}`}</p>}
        {results.locations && !count && !results.error && results.name && (
          <p className="rae-codev__note">{results.kind === "search" ? `No match for "${results.name}".` : results.kind === "problems" ? "No problems." : results.kind === "usages" ? `Nothing uses ${results.name}.` : results.kind === "types" ? `No declared type for ${results.name} (a primitive, or inferred).` : `No declaration found for ${results.name} (a global, a keyword, or not in a TypeScript project).`}</p>
        )}
        {groups.map(([file, locs]) => (
          <div key={file} className="rae-codev__group">
            <div className="rae-codev__group-file" title={file}>
              <span>{baseName(file)}</span> <span className="rae-codev__tab-dir">{dirName(file)}</span> <span className="rae-codev__results-count">{locs.length}</span>
            </div>
            {locs.map((l, i) => (
              <button
                type="button"
                key={`${l.line}:${l.col}:${i}`}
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
                {l.severity && <span className="rae-codev__hit-role" data-severity={l.severity}>{l.severity}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
