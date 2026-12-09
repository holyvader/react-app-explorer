import type { AgentConversationRecord, AgentEvent, AgentHistory, AgentStatus } from "@rae/schema";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { fetchSnapshot, readNdjson } from "./api.ts";
import { applyDiff, isComparison } from "./diff.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { type AgentRef, refsOf, SELECTION_MAX, selectionKey, selectionRefs, withRefs } from "./agentRefs.ts";
import { openView, read } from "./projects.ts";

/**
 * Claude Code on the open project (both servers' /api/agent, scanner/src/agent.ts): a turn streams
 * AgentEvents; with `snapshot`, the server reads the open snapshot again as files change and sends
 * `refresh` events, which `followRefresh` puts under the diagram.
 */

export async function fetchAgentStatus(refresh = false): Promise<AgentStatus> {
  const res = await fetch(`/api/agent${refresh ? "?refresh=1" : ""}`);
  if (!res.ok) throw new Error(`Couldn't ask for Claude Code (${res.status})`);
  return (await res.json()) as AgentStatus;
}

export interface AgentTurn {
  /** The project folder (the open snapshot's rootDir). */
  path: string;
  prompt: string;
  /** Continues the session a `session` event named. */
  resume?: string;
  model?: string;
  /** The open snapshot's file: the diagram follows the edits. */
  snapshot?: string;
}

/** Runs one turn; resolves when the stream ends (after `done`). Aborting the signal stops the session. */
export async function runAgentTurn(turn: AgentTurn, onEvent: (e: AgentEvent) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch("/api/agent", { signal, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(turn) });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `Couldn't start Claude (${res.status})`);
  }
  await readNdjson<AgentEvent>(res.body, onEvent);
}

const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `${path} failed (${res.status})`);
  return data;
};

/** Answers a `permission` event. */
export const answerPermission = (id: string, allow: boolean, message?: string) => post("/api/agent/permission", { id, allow, message }).then(() => undefined);

/** Stops the running session (its stream then ends with `cancelled`, `done`). */
export const stopAgent = () => post("/api/agent/stop", {}).then((d) => (d as { stopped?: boolean }).stopped === true);

// Refreshes are loaded in order; while one loads, newer ones wait and are merged: only the newest
// snapshot is shown, with every changed file since the last one shown (new elements come from those).
let loading: Promise<void> | undefined;
let queued: { file: string; files: Set<string>; diff?: Extract<AgentEvent, { type: "refresh" }>["diff"] } | undefined;

/** Puts a `refresh` event's snapshot under the open diagram (ignored if another snapshot is open by then). */
export function followRefresh(e: Extract<AgentEvent, { type: "refresh" }>): Promise<void> {
  if (queued && queued.file === e.file) {
    for (const f of e.files) queued.files.add(f);
    queued.diff = e.diff;
  } else queued = { file: e.file, files: new Set(e.files), diff: e.diff };
  if (!loading)
    loading = (async () => {
      while (queued) {
        const { file, files, diff } = queued;
        queued = undefined;
        try {
          // Claude's changes since the conversation started, on the working tree (in memory only)
          const snapshot = await fetchSnapshot(file);
          if (diff) applyDiff(Object.assign(snapshot, { diff }));
          useExplorer.getState().followSnapshot(snapshot, file, [...files]);
        } catch (err) {
          useExplorer.getState().notify(`Couldn't show Claude's changes: ${(err as Error).message}`);
        }
      }
      loading = undefined;
    })();
  return loading;
}

// ── The conversation (the Claude panel, components/agent/AgentPanel.tsx) ─────────────────────────

/** One entry of the conversation, in order. */
export type AgentItem =
  | { kind: "user"; text: string; refs?: AgentRef[] }
  /** Something the app did (Keep, Discard), said in the conversation. */
  | { kind: "note"; text: string }
  /** Claude's text (whole: streamed text is `draft` until it is). */
  | { kind: "text"; text: string }
  | { kind: "tool"; id: string; name: string; summary: string; status: "running" | "done" | "failed" }
  /** A file changed outside Claude's edit tools (Bash: a codegen, sed…), seen by the server's watcher. */
  | { kind: "file"; path: string }
  | { kind: "permission"; id: string; tool: string; summary: string; input: string; truncated?: number; blockedPath?: string; state: "waiting" | "allowed" | "denied" }
  /** A turn ended: finished (`ok`), failed (`text` says why) or stopped. */
  | { kind: "end"; ok: boolean; stopped?: boolean; text?: string; costUsd?: number; ms?: number }
  | { kind: "error"; text: string };

export interface Conversation {
  items: AgentItem[];
  /** Claude's text as it streams, until its `text` event. */
  draft: string;
  sessionId?: string;
  model?: string;
  /** Files Claude changed in this conversation (project-relative), newest last. */
  changed: string[];
  /** Why the diagram couldn't follow the last edits (cleared by the next refresh). */
  followError?: string;
  /** The project before Claude's first edit: later turns compare with it too. */
  baseline?: { id: string; at: string; sha?: string };
}

/** A conversation with nothing in it. Every field is listed (undefined too): zustand merges a `set`, so a field left out would keep the last conversation's value. */
export const EMPTY_CONVERSATION: Required<Pick<Conversation, "items" | "draft" | "changed">> & { [K in "sessionId" | "model" | "followError" | "baseline"]: undefined } = {
  items: [],
  draft: "",
  changed: [],
  sessionId: undefined,
  model: undefined,
  followError: undefined,
  baseline: undefined,
};

/** A conversation after one event (pure: the store and the tests use it). */
export function reduceAgent(c: Conversation, e: AgentEvent): Conversation {
  const update = <K extends AgentItem["kind"]>(kind: K, id: string, patch: Partial<Extract<AgentItem, { kind: K }>>) => ({
    ...c,
    items: c.items.map((it) => (it.kind === kind && "id" in it && it.id === id ? { ...it, ...patch } : it)),
  });
  switch (e.type) {
    case "session":
      return { ...c, sessionId: e.sessionId, model: e.model };
    case "delta":
      return { ...c, draft: c.draft + e.text };
    case "text":
      return { ...c, draft: "", items: [...c.items, { kind: "text", text: e.text }] };
    case "tool":
      return { ...c, items: [...c.items, { kind: "tool", id: e.id, name: e.name, summary: e.summary, status: "running" }] };
    case "tool_result":
      return update("tool", e.id, { status: e.error ? "failed" : "done" });
    case "file": {
      const changed = [...c.changed.filter((f) => f !== e.path), e.path];
      return e.tool === "watch" ? { ...c, changed, items: [...c.items, { kind: "file", path: e.path }] } : { ...c, changed };
    }
    case "permission":
      return { ...c, items: [...c.items, { kind: "permission", id: e.id, tool: e.tool, summary: e.summary, input: e.input, ...(e.truncated ? { truncated: e.truncated } : {}), ...(e.blockedPath ? { blockedPath: e.blockedPath } : {}), state: "waiting" }] };
    case "permission_done":
      return update("permission", e.id, { state: e.allowed ? "allowed" : "denied" });
    case "refresh":
      return c.followError ? { ...c, followError: undefined } : c;
    case "refresh_error":
      return { ...c, followError: e.message };
    case "baseline":
      return { ...c, baseline: { id: e.id, at: e.at, ...(e.sha ? { sha: e.sha } : {}) } };
    case "result":
      // a finished turn's text is already in the conversation; a failed one says why
      return { ...c, draft: "", items: [...c.items, { kind: "end", ok: e.ok, ...(e.ok ? {} : { text: e.text }), costUsd: e.costUsd, ms: e.ms }] };
    case "cancelled":
      return { ...c, draft: "", items: [...c.items, { kind: "end", ok: false, stopped: true }] };
    case "error":
      return { ...c, draft: "", items: [...c.items, { kind: "error", text: e.message }] };
    case "done":
      return c.draft ? { ...c, draft: "", items: [...c.items, { kind: "text", text: c.draft }] } : c;
  }
}

const OPEN_KEY = "rae.agentOpen";

interface AgentState extends Conversation {
  open: boolean;
  /** Whether Claude Code can be started here (asked when the panel first opens). */
  status?: AgentStatus;
  statusError?: string;
  /** The project this conversation is about (a snapshot's rootDir): another one starts a new conversation. */
  project?: string;
  /** A turn is running. */
  running: boolean;
  setOpen: (open: boolean) => void;
  checkStatus: (refresh?: boolean) => Promise<void>;
  /** Sends a message about the open project: a new session, or the same one continued. */
  send: (prompt: string) => Promise<void>;
  stop: () => Promise<void>;
  answer: (id: string, allow: boolean) => Promise<void>;
  /** A new conversation (not while a turn runs). */
  reset: () => void;
  /** Diagram elements attached to the next message ("Ask Claude about this"). */
  refs: AgentRef[];
  /** Bumped when the message box should take the focus (something was attached). */
  focusToken: number;
  /** Attaches elements to the next message and opens the panel on it. */
  attach: (ids: string[]) => void;
  /** Attaches lines of a file (the Code view's "Ask Claude about selection"). */
  attachLines: (file: string, from: number, to: number) => void;
  detach: (id: string) => void;
  /** Keep Claude's changes: they stay, and the next turn compares with the project as it is then. */
  keep: () => void;
  /** Discard Claude's changes: the files put back as they were when the conversation started. */
  discard: () => Promise<void>;
  /** A discard is in progress. */
  discarding: boolean;
  /** The selection the user left out of the next message (its key): a new selection comes back in. */
  selectionOff?: string;
  /** This conversation's id and when it started (kept with the project). */
  conversationId: string;
  startedAt?: string;
  /** The project's conversations before this one, newest first (read-only, the History tab). */
  past: AgentConversationRecord[];
  /** The project whose history is loaded (saves go to it). */
  historyFor?: string;
  /** The panel shows the History (and, when set, that past conversation). */
  historyOpen: boolean;
  viewing?: string;
  showHistory: (open: boolean, viewing?: string) => void;
  /** Loads a project's conversations: the one going on comes back, the ones before it go to History. */
  loadHistory: (rootDir: string) => Promise<void>;
  /** Leaves the current selection out of the next message (or takes it back in). */
  toggleSelection: () => void;
}

let turn: AbortController | undefined;

export const useAgent = create<AgentState>((set, get) => ({
  ...EMPTY_CONVERSATION,
  open: readSetting(OPEN_KEY, false),
  running: false,
  refs: [],
  focusToken: 0,
  discarding: false,
  conversationId: newId(),
  past: [],
  historyOpen: false,

  showHistory: (historyOpen, viewing) => set({ historyOpen, viewing: historyOpen ? viewing : undefined }),

  loadHistory: async (rootDir) => {
    if (get().running) return; // a turn is going on: its conversation stays (loaded once it ends)
    // what's waiting to be saved goes to its own project first
    if (saveTimer) saveNow();
    try {
      const res = await fetch(`/api/agent/history?path=${encodeURIComponent(rootDir)}`);
      const h = (await res.json()) as AgentHistory;
      if (get().running || useExplorer.getState().snapshot?.rootDir !== rootDir) return;
      const c = h.current;
      set({
        ...EMPTY_CONVERSATION,
        ...(c ? fromRecord(c) : { conversationId: newId(), startedAt: undefined }),
        past: h.past ?? [],
        project: rootDir,
        historyFor: rootDir,
        viewing: undefined,
      });
    } catch {
      // the history can't be read: a fresh conversation, saved from now on
      set({ ...EMPTY_CONVERSATION, conversationId: newId(), startedAt: undefined, past: [], project: rootDir, historyFor: rootDir });
    }
  },

  setOpen: (open) => {
    writeSetting(OPEN_KEY, open || undefined);
    set({ open });
    if (open && !get().status) void get().checkStatus();
  },

  checkStatus: async (refresh) => {
    try {
      set({ status: await fetchAgentStatus(refresh), statusError: undefined });
    } catch (e) {
      set({ statusError: (e as Error).message });
    }
  },

  send: async (prompt) => {
    const text = prompt.trim();
    const first = useExplorer.getState().snapshot;
    if (!text || !first || get().running) return;
    // another project: its own conversation (kept with it) comes back first
    if (get().historyFor !== first.rootDir) await get().loadHistory(first.rootDir);
    if (!get().startedAt) set({ startedAt: new Date().toISOString() });
    // Claude edits the working tree: a branch or a comparison on screen can't show its edits, so the
    // working tree opens first (its cached snapshot at once) and the diagram follows from there
    if (isComparison(first) || first.commit) {
      set((s) => ({ items: [...s.items, { kind: "note", text: "Opened the working tree: Claude edits it, and the diagram follows its edits there." }] }));
      await openView(first.rootDir, { kind: "worktree" }, { refresh: false }).catch(() => {});
    }
    const { snapshot, snapshotName } = useExplorer.getState();
    if (!snapshot) return;
    const follow = !isComparison(snapshot) && !snapshot.commit;
    turn = new AbortController();
    // what's attached, then what's selected on the diagram (unless left out), each once
    const selection = useExplorer.getState().selection;
    const selected = get().selectionOff === selectionKey(selection) ? [] : selectionRefs(snapshot, selection, get().refs).slice(0, SELECTION_MAX);
    const refs = [...get().refs, ...selected];
    set((s) => ({ running: true, refs: [], selectionOff: undefined, items: [...s.items, { kind: "user", text, ...(refs.length ? { refs } : {}) }] }));
    try {
      await runAgentTurn(
        { path: snapshot.rootDir, prompt: withRefs(text, refs), resume: get().sessionId, ...(follow && snapshotName ? { snapshot: snapshotName, baseline: get().baseline?.id } : {}) },
        (e) => {
          if (e.type === "refresh") void followRefresh(e);
          set((s) => reduceAgent(s, e));
        },
        turn.signal,
      );
    } catch (e) {
      if (!turn?.signal.aborted) set((s) => reduceAgent(s, { type: "error", message: (e as Error).message }));
    } finally {
      turn = undefined;
      set((s) => ({ running: false, ...(s.draft ? reduceAgent(s, { type: "done" }) : {}) }));
    }
  },

  // the server stops the session; the stream then ends by itself (cancelled, done)
  stop: async () => {
    try {
      if (!(await stopAgent())) turn?.abort();
    } catch {
      turn?.abort();
    }
  },

  answer: async (id, allow) => {
    try {
      await answerPermission(id, allow);
    } catch (e) {
      set((s) => reduceAgent(s, { type: "error", message: (e as Error).message }));
    }
  },

  attach: (ids) => {
    const { snapshot } = useExplorer.getState();
    if (!snapshot) return;
    const have = new Set(get().refs.map((r) => r.id));
    const add = refsOf(snapshot, ids).filter((r) => !have.has(r.id));
    set((s) => ({ refs: [...s.refs, ...add], focusToken: s.focusToken + 1 }));
    if (!get().open) get().setOpen(true);
    if (!add.length && !get().refs.length) useExplorer.getState().notify("Claude can't open that (a library, or a deleted file)");
  },

  attachLines: (file, from, to) => {
    const id = `code:${file}:${from}-${to}`;
    const name = file.split("/").pop() ?? file;
    const ref: AgentRef = { id, kind: "code", label: from === to ? `${name}:${from}` : `${name}:${from}-${to}`, path: file, lines: [from, to] };
    set((s) => ({ refs: s.refs.some((r) => r.id === id) ? s.refs : [...s.refs, ref], focusToken: s.focusToken + 1 }));
    if (!get().open) get().setOpen(true);
  },

  detach: (id) => set((s) => ({ refs: s.refs.filter((r) => r.id !== id) })),

  toggleSelection: () => {
    const key = selectionKey(useExplorer.getState().selection);
    set((s) => ({ selectionOff: s.selectionOff === key ? undefined : key }));
  },

  keep: () => {
    const n = get().changed.length;
    set((s) => ({ baseline: undefined, changed: [], items: [...s.items, { kind: "note", text: `Kept Claude's changes to ${n} ${n === 1 ? "file" : "files"}. The diagram compares with the project as it is now from the next message on.` }] }));
    void clearChanges();
  },

  discard: async () => {
    const { baseline, running } = get();
    const dir = useExplorer.getState().snapshot?.rootDir;
    if (!baseline || running || !dir || get().discarding) return;
    set({ discarding: true });
    try {
      const res = await fetch("/api/agent/discard", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: dir, baseline: baseline.id }) });
      const data = (await res.json().catch(() => ({}))) as { restored?: string[]; error?: string };
      if (!res.ok || !data.restored) throw new Error(data.error ?? `Discard failed (${res.status})`);
      const n = data.restored.length;
      const time = new Date(baseline.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      set((s) => ({ changed: [], items: [...s.items, { kind: "note", text: n ? `Discarded Claude's changes: ${n} ${n === 1 ? "file" : "files"} put back as they were at ${time}.` : "Nothing to discard: the files are as they were." }] }));
      // the files changed on disk: the project read again (quietly), without Claude's changes on it
      void read(dir, {}, true);
    } catch (e) {
      set((s) => reduceAgent(s, { type: "error", message: (e as Error).message }));
    } finally {
      set({ discarding: false });
    }
  },

  reset: () => {
    if (get().running) return;
    // the conversation goes to the History (read-only), a new one begins
    const s = get();
    const done = s.items.length ? [{ ...toRecord(s), endedAt: new Date().toISOString() }] : [];
    set({ ...EMPTY_CONVERSATION, refs: [], conversationId: newId(), startedAt: undefined, past: [...done, ...s.past].slice(0, HISTORY_KEPT), project: useExplorer.getState().snapshot?.rootDir });
    void clearChanges();
  },
}));

/** A new conversation: the open working tree without the last one's changes on it (read again, no diff). */
async function clearChanges() {
  const { snapshot, snapshotName } = useExplorer.getState();
  if (!snapshot?.diff?.session || !snapshotName) return;
  try {
    useExplorer.getState().followSnapshot(await fetchSnapshot(snapshotName), snapshotName, []);
  } catch {
    /* the next refresh or open replaces it anyway */
  }
}

/** A mention in the panel clicked: the element on the diagram (added if it isn't), selected and centred. */
export function showOnDiagram(id: string) {
  const st = useExplorer.getState();
  if (!st.snapshot?.nodes[id] && !id.startsWith("dir:")) return;
  st.addNodes([id], { select: id, focus: id });
}

// ── Kept with the project (the servers' /api/agent/history) ──────────────────────────────────────

/** Past conversations kept per project (as the server keeps them). */
const HISTORY_KEPT = 50;

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** A conversation's title in the History: its first message, short. */
export function titleOf(items: readonly AgentItem[]): string {
  const first = items.find((it) => it.kind === "user");
  const text = first?.kind === "user" ? first.text.replace(/\s+/g, " ").trim() : "";
  return text.length > 80 ? `${text.slice(0, 79)}…` : text || "Conversation";
}

/** The conversation going on, as kept with the project. */
export function toRecord(s: Conversation & { conversationId: string; startedAt?: string }): AgentConversationRecord {
  return {
    id: s.conversationId,
    startedAt: s.startedAt ?? new Date().toISOString(),
    title: titleOf(s.items),
    // the text still streaming is kept as text (a reload mid-turn keeps what was written)
    items: s.draft ? [...s.items, { kind: "text", text: s.draft }] : s.items,
    ...(s.sessionId ? { sessionId: s.sessionId } : {}),
    ...(s.baseline ? { baseline: s.baseline } : {}),
    ...(s.changed.length ? { changed: s.changed } : {}),
  };
}

/** A kept conversation back in the panel. A question that was waiting when it was saved can't be answered any more: denied. */
export function fromRecord(r: AgentConversationRecord) {
  const items = (r.items as AgentItem[]).map((it) => (it.kind === "permission" && it.state === "waiting" ? { ...it, state: "denied" as const } : it.kind === "tool" && it.status === "running" ? { ...it, status: "failed" as const } : it));
  return { conversationId: r.id, startedAt: r.startedAt, items, sessionId: r.sessionId, baseline: r.baseline, changed: r.changed ?? [] };
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** Saves the project's conversations now. */
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const s = useAgent.getState();
  if (!s.historyFor) return;
  const history: AgentHistory = { ...(s.items.length ? { current: toRecord(s) } : {}), past: s.past };
  void fetch("/api/agent/history", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: s.historyFor, history }) }).catch(() => {});
}
/** Saves a moment after a change (a turn's events come in bursts). */
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 600);
}

useAgent.subscribe((s, prev) => {
  if (s.historyFor && (s.items !== prev.items || s.past !== prev.past || s.sessionId !== prev.sessionId || s.baseline !== prev.baseline || s.changed !== prev.changed)) scheduleSave();
  // a turn ended while another project was opened: that one's conversation comes now
  if (prev.running && !s.running) {
    const root = useExplorer.getState().snapshot?.rootDir;
    if (root && root !== s.historyFor) void s.loadHistory(root);
  }
});

// a project opened (or the page loaded on one): its conversations come back
useExplorer.subscribe((s, prev) => {
  const root = s.snapshot?.rootDir;
  if (root && root !== prev.snapshot?.rootDir && root !== useAgent.getState().historyFor) void useAgent.getState().loadHistory(root);
});

// the module came after the project (rare): load it now
{
  const root = useExplorer.getState().snapshot?.rootDir;
  if (root) void useAgent.getState().loadHistory(root);
}
// the panel was left open last time: whether Claude Code is there is asked now (opening it asks otherwise)
if (useAgent.getState().open) void useAgent.getState().checkStatus();
