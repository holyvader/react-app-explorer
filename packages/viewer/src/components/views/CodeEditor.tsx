import { forceLinting } from "@codemirror/lint";
import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ActionIconButton, ContextMenu, type MenuEntry, Spinner } from "@rae/design-system";
import { IconClose, IconCopy, IconInvokes, IconRelations, IconSearch, IconType } from "@rae/design-system/icons";
import type { Snapshot } from "@rae/schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fetchSource } from "../../lib/api.ts";
import {
  checkerAnswers,
  closePeek,
  type CodePeek,
  type CodePos,
  elementAt,
  type GroupSide,
  findUsages,
  goToDeclaration,
  goToImplementation,
  goToTypeDefinition,
  openCode,
  openPalette,
  openSearch,
  peekDeclaration,
  startRename,
  useCodeEditor,
} from "../../lib/codeEditor.ts";
import { editorHooks, FROM_DISK, keyOf, minimalChange, session, stateKey } from "../../lib/codeEditorSession.ts";
import { codeExtensions, type DiffMark, indentConf, indentExtensions, offsetOf, setDiffMarks, setPeek } from "../../lib/codeMirror.ts";
import { readOnlyFile } from "../../lib/codeFiles.ts";
import { DEFAULT_FORMATTER, formatterKnown, loadFormatter } from "../../lib/formatter.ts";
import { isComparison, sourceOf } from "../../lib/diff.ts";
import { diffLines } from "../../lib/lineDiff.ts";
import { lexSource } from "../../lib/syntax.ts";
import { useExplorer } from "../../store.ts";
import { ReadOnlyBadge, type ReadOnlyWhy } from "./ReadOnlyBadge.tsx";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl+";
const ALT = isMac ? "⌥" : "Alt+";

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

const TOO_LONG: ReadOnlyWhy = {
  why: "The file is over 2 MB: only its first 2 MB are shown, and saving them would cut off the rest.",
  fix: "To edit it, open it in your own editor (Open in editor, in its tab's right-click menu).",
};

/**
 * The file shown, editable (the working tree; a commit or a comparison's base read only): one
 * CodeMirror view, each tab's state swapped in. Problems while typing, completions, hover, the IDE's
 * keys and ⌘-click on its names (lib/codeEditor.ts), ⌘S saves.
 */
export function Editor({ snapshot, file, rev, side, focused }: { snapshot: Snapshot; file: string; rev: string | undefined; side: GroupSide; focused: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView>(undefined);
  const loaded = useSource(snapshot, file, rev);
  const sha = sourceOf(snapshot).sha;
  const key = keyOf(snapshot.rootDir, sha, file);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; pos: CodePos }>();
  const reveal = useCodeEditor((s) => s.reveal);
  const peek = useCodeEditor((s) => (s.peek?.file === file ? s.peek : undefined));
  const marks = useDiffMarks(snapshot, file, loaded?.text);
  const editable = checkerAnswers(snapshot);

  // one view per editor group
  useEffect(() => {
    const view = new EditorView({ parent: host.current! });
    viewRef.current = view;
    session.views.set(view, { side, menu: (at, pos) => setMenu({ at, pos }) });
    return () => {
      if (session.current?.view === view) session.current = undefined;
      session.views.delete(view);
      view.destroy();
    };
  }, [side]);
  const skey = stateKey(side, key);

  // the file's state on screen: kept from before (instant), else made when its text arrives (or
  // from the other group's, when it has the file open: the same text, kept in step)
  useEffect(() => {
    const view = viewRef.current!;
    const entry = session.views.get(view)!;
    let f = session.files.get(skey);
    const text = loaded?.text;
    const twin = session.files.get(stateKey(side === "left" ? "right" : "left", key));
    if (!f && (text !== undefined || twin)) {
      // (stylesheets: read only for now)
      const readOnly = !editable || !!loaded?.truncated || readOnlyFile(file);
      // indentation: the project formatter's when known, else asked and set when it answers
      const fmt = formatterKnown(snapshot.rootDir, file);
      const state = EditorState.create({ doc: twin?.state.doc ?? text, selection: twin?.state.selection, extensions: codeExtensions(file, readOnly, editorHooks, (fmt ?? DEFAULT_FORMATTER).indent) });
      f = { root: snapshot.rootDir, file, key, side, state };
      session.files.set(skey, f);
      if (!fmt)
        void loadFormatter(snapshot.rootDir, file).then((info) => {
          const now = session.files.get(skey);
          if (!now || info.indent.tabs === DEFAULT_FORMATTER.indent.tabs && info.indent.width === DEFAULT_FORMATTER.indent.width) return;
          const effects = indentConf.reconfigure(indentExtensions(info.indent));
          const shown = [...session.views].find(([, e]) => e.skey === skey)?.[0];
          if (shown) shown.dispatch({ effects });
          else now.state = now.state.update({ effects }).state;
        });
      if (!session.bases.has(key)) session.bases.set(key, { base: text ?? state.doc.toString(), baseDoc: state.doc });
    }
    if (!f) {
      // reading it (or it can't be read): an empty page meanwhile
      entry.skey = undefined;
      if (view.state.doc.length || view.state.facet(EditorState.readOnly) === false) view.setState(EditorState.create({ doc: "", extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false)] }));
      return;
    }
    entry.skey = skey;
    if (view.state !== f.state) view.setState(f.state);
    // the disk's text changed (saved elsewhere, a rename, git): taken unless there are unsaved changes
    // (the other group's editor follows: the change is mirrored)
    const b = session.bases.get(key)!;
    if (text !== undefined && text !== b.base) {
      const clean = f.state.doc.eq(b.baseDoc);
      b.base = text;
      if (clean) {
        view.dispatch({ changes: minimalChange(f.state.doc.toString(), text), annotations: [Transaction.userEvent.of(FROM_DISK), Transaction.addToHistory.of(false)] });
        b.baseDoc = view.state.doc;
      }
    }
  }, [skey, key, side, loaded, editable, file, snapshot.rootDir]);
  const shown = () => !!viewRef.current && session.views.get(viewRef.current)?.skey === skey;

  // the focused group's editor is the one ⌘S, ⌘F and the moves act on
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !focused || !shown()) return;
    session.current = { view, key: skey };
    if (import.meta.env.DEV) (window as unknown as { __raeEditor?: EditorView }).__raeEditor = view;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [focused, skey, loaded]);

  // another snapshot (files changed elsewhere): problems asked again
  useEffect(() => {
    const view = viewRef.current;
    if (view && shown() && editable) forceLinting(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [snapshot, loaded, skey, editable]);

  // diff marks while comparing
  useEffect(() => {
    const view = viewRef.current;
    if (view && shown()) view.dispatch({ effects: setDiffMarks.of(marks ?? null) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [marks, loaded, skey]);

  // a jump (or the tab shown again) in this group: the caret there, its line in view (in the middle when out of sight)
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !shown() || !focused) return;
    const caret = useCodeEditor.getState().caret[file];
    if (caret) {
      const pos = offsetOf(view.state.doc, caret.line, caret.col ?? 0);
      const coords = view.coordsAtPos(pos);
      const box = view.scrollDOM.getBoundingClientRect();
      const visible = !!coords && coords.top >= box.top + 20 && coords.bottom <= box.bottom - 20;
      const sel = view.state.selection.main;
      view.dispatch({
        selection: sel.empty && sel.head === pos ? undefined : EditorSelection.cursor(pos),
        effects: visible ? [] : EditorView.scrollIntoView(pos, { y: "center" }),
      });
    }
    // the keys act on the code: focus it (not the tree) — unless typing elsewhere
    const active = document.activeElement as HTMLElement | null;
    if (!active?.closest("input, textarea, [role=dialog]") || active.closest(".cm-editor")) view.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on a jump, the tab shown or its text arriving
  }, [reveal, loaded, skey, file]);

  // peek declaration: a block under the line, filled by React (in the focused group)
  const peekHere = focused ? peek : undefined;
  const peekDom = useMemo(() => (peekHere ? document.createElement("div") : undefined), [peekHere]);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !shown()) return;
    view.dispatch({ effects: setPeek.of(peekHere && peekDom ? { line: peekHere.line, dom: peekDom } : null) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [peekHere, peekDom, loaded, skey]);

  const menuEntries = (pos: CodePos): MenuEntry[] => [
    { type: "item", value: "decl", label: "Go to declaration", icon: <IconRelations size={14} />, hint: `F12 · ${MOD}B`, disabled: !pos.name, onSelect: () => void goToDeclaration(pos, pos.name!) },
    { type: "item", value: "peek", label: "Peek declaration", hint: `${ALT}F12`, disabled: !pos.name, onSelect: () => void peekDeclaration(pos, pos.name!) },
    { type: "item", value: "impl", label: "Go to implementation", hint: `${MOD}${ALT}B · ${MOD}F12`, disabled: !pos.name, onSelect: () => void goToImplementation(pos, pos.name!) },
    { type: "item", value: "type", label: "Go to type definition", icon: <IconType size={14} />, hint: `${MOD}⇧B`, disabled: !pos.name, onSelect: () => void goToTypeDefinition(pos, pos.name!) },
    { type: "item", value: "uses", label: "Find usages", icon: <IconSearch size={14} />, hint: `⇧F12 · ${ALT}F7`, disabled: !pos.name, onSelect: () => void findUsages(pos, pos.name!) },
    ...callTreeEntry(pos),
    { type: "separator" },
    { type: "item", value: "rename", label: "Rename…", hint: "F2 · ⇧F6", disabled: !pos.name || !editable, onSelect: () => startRename(pos, pos.name!) },
    { type: "separator" },
    { type: "item", value: "search", label: pos.name ? `Find "${pos.name}" in files` : "Find in files…", icon: <IconSearch size={14} />, hint: `${MOD}⇧F`, onSelect: () => openSearch(pos.name ?? "") },
    { type: "item", value: "symbol", label: "Go to symbol in file…", hint: `${MOD}⇧O`, onSelect: () => openPalette("symbols") },
    { type: "item", value: "line", label: "Go to line…", hint: "⌃G", onSelect: () => openPalette("line") },
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy path with line", icon: <IconCopy size={14} />, onSelect: () => void navigator.clipboard?.writeText(`${file}:${pos.line}`) },
  ];

  const note = !session.files.has(skey) && !session.files.has(stateKey(side === "left" ? "right" : "left", key))
    ? !loaded
      ? <><Spinner size="xs" /> Reading {file}…</>
      : loaded.error
        ? `Couldn't read ${file}: ${loaded.error}`
        : loaded.missing
          ? `${file} isn't there in the ${sourceOf(snapshot).label}.`
          : undefined
    : undefined;
  return (
    <div className="rae-codev__code" data-readonly={!editable || undefined} aria-label={`Code of ${file}`}>
      <div ref={host} className="rae-codev__cm" hidden={!!note} />
      {note && <div className="rae-codev__note">{note}</div>}
      {loaded?.truncated && (
        <div className="rae-codev__note">
          <ReadOnlyBadge why={TOO_LONG} /> The file is longer than shown here.
        </div>
      )}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu ? menuEntries(menu.pos) : []} />
      {peekHere && peekDom && createPortal(<PeekBox peek={peekHere} snapshot={snapshot} rev={rev} />, peekDom)}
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
    <div className="rae-codev__peek">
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
