import { randomUUID } from "node:crypto";
import { accessSync, constants, readFileSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { query as sdkQuery, type CanUseTool, type HookCallback, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent, AgentStatus, Snapshot } from "@rae/schema";
import { pickSnapshot, type RefreshResult } from "./refresh.ts";
import { createBaseline, getBaseline, sessionDiff, type Baseline } from "./sessionDiff.ts";

export type { AgentEvent, AgentStatus };

/**
 * Claude Code working on the open project, through the Agent SDK. Both servers (the desktop app's
 * sidecar and the Vite dev plugin) run this in-process and stream its `AgentEvent`s as NDJSON.
 *
 * - Runs the user's installed `claude` (their login, settings and CLAUDE.md), never a bundled one.
 * - `acceptEdits`: file edits inside the project go ahead; anything else that would prompt (Bash, edits
 *   elsewhere, web) becomes a `permission` event that the viewer answers (`answerPermission`).
 * - Every file Claude writes is reported (`file`, from a PostToolUse hook; edits made through Bash from a
 *   watcher), and with `snapshot` that snapshot is read again as they come (`refresh`): the diagram follows.
 * - One session at a time, like scans.
 */

/** Tools that write files, and where their input names the file. */
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** Told to Claude, after Claude Code's own system prompt. */
const APPEND_PROMPT = [
  "You are running inside React App Explorer, a desktop app that draws the user's React / Next.js project as a diagram of folders, files, components, hooks and their relations.",
  "The user watches that diagram update while you edit the project's files, so keep edits focused, and finish with a short summary of what you changed.",
].join(" ");

// Where `claude` usually lives. The desktop app starts with launchd's short PATH (no shell
// profile), so the common install folders are searched as well.
const CANDIDATE_DIRS = () => [
  join(homedir(), ".local", "bin"),
  join(homedir(), ".claude", "local"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  join(homedir(), ".npm-global", "bin"),
  join(homedir(), ".bun", "bin"),
  join(homedir(), ".volta", "bin"),
];

const isExecutable = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

let found: { claude: string | null; error?: string } | undefined;

/** The `claude` executable: `RAE_CLAUDE_PATH`, else the first on PATH or in the usual install folders. Cached; `refresh` looks again. */
export function findClaude(refresh = false): { claude: string | null; error?: string } {
  if (found && !refresh) return found;
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  const env = process.env.RAE_CLAUDE_PATH;
  if (env) {
    found = isExecutable(env) ? { claude: env } : { claude: null, error: `RAE_CLAUDE_PATH is not an executable file: ${env}` };
    return found;
  }
  const dirs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), ...CANDIDATE_DIRS()];
  const hit = dirs.map((d) => join(d, exe)).find(isExecutable);
  found = hit ? { claude: hit } : { claude: null, error: "Claude Code isn't installed (no `claude` on PATH or in ~/.local/bin). Install it from https://claude.com/claude-code, or set RAE_CLAUDE_PATH." };
  return found;
}

export interface AgentRequest {
  /** The project folder: Claude works there (its cwd). */
  path: string;
  prompt: string;
  /** A session id from an earlier `session` event: continues that conversation. */
  resume?: string;
  /** A model alias or id (`sonnet`, `opus`, `claude-opus-5-5`…); default: the user's Claude Code default. */
  model?: string;
  /** The snapshot open in the viewer (a file name): refreshed while Claude edits (needs `AgentRunOptions.refresh`). */
  snapshot?: string;
  /** The conversation's baseline (a `baseline` event's id): refreshes carry Claude's changes since then. */
  baseline?: string;
}

/** Reads the open snapshot's project again (the host's way: in-process, or the scanner CLI). */
export type Refresher = (types: boolean) => Promise<RefreshResult & { diff?: Snapshot["diff"] }>;

/** A file whose change can change the diagram: source files, package.json, tsconfigs. */
const WATCHED = /\.(tsx?|jsx?|mjs|cjs|mts|cts)$|(^|\/)(package\.json|tsconfig[^/]*\.json|jsconfig\.json)$/;
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "dist", "build", "out", "coverage", ".turbo", ".explorer"]);
const watched = (rel: string) => WATCHED.test(rel) && !rel.split("/").some((seg) => SKIP_DIRS.has(seg) || seg.startsWith("."));

/**
 * Refreshes while files change: `changed` waits for a quiet moment (`debounceMs`) but never longer
 * than `maxWaitMs` from the first change, so a long run of edits still shows; one refresh at a
 * time, and changes made during one get the next. `finish` runs the last one (typed, at a turn's end).
 */
export function createFollower(refresh: Refresher, emit: (e: AgentEvent) => void, { debounceMs = 400, maxWaitMs = 2000 } = {}) {
  let pending = new Set<string>();
  let any = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstAt: number | undefined;
  let running: Promise<void> | undefined;

  const run = async (types: boolean) => {
    const files = [...pending];
    pending = new Set();
    try {
      emit({ type: "refresh", files, ...(await refresh(types)) });
    } catch (e) {
      emit({ type: "refresh_error", message: (e as Error).message || String(e) });
    }
  };
  const fire = async () => {
    timer = undefined;
    firstAt = undefined;
    if (running || !pending.size) return; // the running one calls again when it ends
    running = run(false);
    await running;
    running = undefined;
    if (pending.size && !timer) void fire();
  };
  return {
    changed(path: string) {
      pending.add(path);
      any = true;
      const now = Date.now();
      firstAt ??= now;
      clearTimeout(timer);
      timer = setTimeout(() => void fire(), Math.max(0, Math.min(debounceMs, firstAt + maxWaitMs - now)));
    },
    /** The last refresh, after the turn: waits for one running, then runs if anything changed this turn. */
    async finish(types: boolean) {
      clearTimeout(timer);
      timer = undefined;
      await running;
      if (any) await run(types);
    },
    dispose() {
      clearTimeout(timer);
    },
  };
}

interface Pending {
  tool: string;
  settle: (allowed: boolean, message?: string) => void;
}

interface Session {
  dir: string;
  abort: AbortController;
  pending: Map<string, Pending>;
}

let current: Session | undefined;

export function agentStatus(): AgentStatus {
  return { ...findClaude(), ...(current ? { running: current.dir } : {}) };
}

/** The folder a session is running in, if one is (a second one is refused). */
export const agentRunning = (): string | undefined => current?.dir;

/** Answers a `permission` event. False when no such question is waiting. */
export function answerPermission(id: string, allow: boolean, message?: string): boolean {
  const p = current?.pending.get(id);
  if (!p) return false;
  p.settle(allow, message);
  return true;
}

/** Stops the running session (it emits `cancelled`, then `done`). False when none runs. */
export function stopAgent(): boolean {
  if (!current) return false;
  current.abort.abort();
  return true;
}

/** The most of a tool call's input a permission question carries (whole commands are far shorter). */
export const PERMISSION_INPUT_MAX = 50_000;

/** A tool call's whole input, as the user should see it before allowing it: a Bash command as written, else JSON. */
export function fullInput(tool: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (tool === "Bash" && typeof i.command === "string") return i.command;
  try {
    return JSON.stringify(input, null, 2) ?? "";
  } catch {
    return String(input);
  }
}

const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A path for display: relative to the project when inside it. */
function shown(dir: string, p: string): string {
  const abs = isAbsolute(p) ? p : resolve(dir, p);
  const rel = relative(dir, abs);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel.split(sep).join("/") : abs;
}

/** A short, readable form of a tool call's input: its file, command, pattern or URL. */
export function summarize(dir: string, tool: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof i[k] === "string" ? (i[k] as string) : undefined);
  const file = str("file_path") ?? str("notebook_path") ?? str("path");
  if (tool === "Bash") return clip(str("command") ?? "");
  if (tool === "Grep" || tool === "Glob") return clip([str("pattern"), file && shown(dir, file)].filter(Boolean).join(" in "));
  if (file) return shown(dir, file);
  const any = str("url") ?? str("query") ?? str("description") ?? str("prompt");
  if (any) return clip(any);
  try {
    return clip(JSON.stringify(input) ?? "");
  } catch {
    return "";
  }
}

/** Turns one SDK message into the events the viewer gets (the main agent's only). */
export function toEvents(dir: string, m: SDKMessage): AgentEvent[] {
  if (m.type === "system" && m.subtype === "init") return [{ type: "session", sessionId: m.session_id, model: m.model, cwd: m.cwd, permissionMode: m.permissionMode }];
  if (m.type === "stream_event") {
    if (m.parent_tool_use_id) return [];
    const e = m.event;
    return e.type === "content_block_delta" && e.delta.type === "text_delta" ? [{ type: "delta", text: e.delta.text }] : [];
  }
  if (m.type === "assistant") {
    if (m.parent_tool_use_id) return [];
    const out: AgentEvent[] = [];
    for (const b of m.message.content) {
      if (b.type === "text" && b.text) out.push({ type: "text", text: b.text });
      else if (b.type === "tool_use") out.push({ type: "tool", id: b.id, name: b.name, summary: summarize(dir, b.name, b.input) });
    }
    return out;
  }
  if (m.type === "user") {
    if (m.parent_tool_use_id || typeof m.message.content === "string") return [];
    return m.message.content.flatMap((b): AgentEvent[] => (b.type === "tool_result" ? [{ type: "tool_result", id: b.tool_use_id, error: !!b.is_error }] : []));
  }
  if (m.type === "result") {
    const text = m.subtype === "success" ? m.result : m.errors.join("\n") || m.subtype;
    return [{ type: "result", ok: m.subtype === "success" && !m.is_error, text, sessionId: m.session_id, turns: m.num_turns, costUsd: m.total_cost_usd, ms: m.duration_ms }];
  }
  return [];
}

export interface AgentRunOptions {
  /** Stops the session (as `stopAgent`): the request went away. */
  signal?: AbortSignal;
  onLog?: (msg: string) => void;
  /** For tests: stands in for the SDK's `query`. */
  query?: typeof sdkQuery;
  /** Reads `req.snapshot` again (`rootDir`: the project, for when that file was replaced); without it, edits are only reported. */
  refresh?: (snapshot: string, types: boolean, rootDir: string) => Promise<RefreshResult>;
  /** For tests: the follower's timings. */
  follow?: { debounceMs?: number; maxWaitMs?: number };
  /** Watch the folder for edits made outside Claude's edit tools (default on). */
  watch?: boolean;
  /** Where snapshots are: with it, a conversation gets a baseline and refreshes carry the diff since then. */
  snapshotsDir?: string;
}

/** Runs one turn of a session (a new one, or `resume`d), emitting events; resolves after `done`. Never throws. */
export async function runAgent(req: AgentRequest, emit: (e: AgentEvent) => void, opts: AgentRunOptions = {}): Promise<void> {
  const log = opts.onLog ?? (() => {});
  if (current) {
    emit({ type: "error", message: `Claude is already working in ${current.dir}: stop it first` });
    return emit({ type: "done" });
  }
  const { claude, error } = findClaude();
  if (!claude) {
    emit({ type: "error", message: error ?? "Claude Code not found" });
    return emit({ type: "done" });
  }
  let dir: string;
  try {
    dir = realpathSync(req.path);
    if (!statSync(dir).isDirectory()) throw new Error(`Not a folder: ${req.path}`);
  } catch (e) {
    emit({ type: "error", message: (e as Error).message });
    return emit({ type: "done" });
  }

  const session: Session = { dir, abort: new AbortController(), pending: new Map() };
  current = session;
  const onOuterAbort = () => session.abort.abort();
  opts.signal?.addEventListener("abort", onOuterAbort);
  if (opts.signal?.aborted) session.abort.abort();

  // Questions the permission mode leaves to the user: asked in the viewer, answered over HTTP.
  const canUseTool: CanUseTool = (toolName, input, { signal, toolUseID, blockedPath, title }) =>
    new Promise((ok) => {
      const id = toolUseID || randomUUID();
      const settle = (allowed: boolean, message?: string) => {
        if (!session.pending.delete(id)) return;
        signal.removeEventListener("abort", onAbort);
        emit({ type: "permission_done", id, allowed });
        log(`agent: ${toolName} ${allowed ? "allowed" : "denied"}`);
        ok(allowed ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: message || "The user denied this in React App Explorer." });
      };
      const onAbort = () => settle(false, "Stopped");
      session.pending.set(id, { tool: toolName, settle });
      signal.addEventListener("abort", onAbort);
      const whole = fullInput(toolName, input);
      const extra = whole.length - PERMISSION_INPUT_MAX;
      emit({
        type: "permission",
        id,
        tool: toolName,
        summary: title ?? summarize(dir, toolName, input),
        input: extra > 0 ? whole.slice(0, PERMISSION_INPUT_MAX) : whole,
        ...(extra > 0 ? { truncated: extra } : {}),
        ...(blockedPath ? { blockedPath } : {}),
      });
    });

  // The open snapshot, read again as files change. Followed by name: when the viewer replaces it
  // (its own refresh), the refresh names the new one and the next ones follow that.
  // the snapshot to follow: the one named, else (none named: the view on screen wasn't the working
  // tree) the project's newest working-tree snapshot, so the diagram can still follow when it's opened
  let snapshot = req.snapshot;
  if (!snapshot && opts.refresh && opts.snapshotsDir) {
    try {
      snapshot = pickSnapshot(opts.snapshotsDir, "", dir);
    } catch {
      /* the project has no working-tree snapshot yet: edits are only reported */
    }
  }
  // Claude's changes as a comparison: the conversation's baseline (taken before its first edit), and
  // with every refresh the diff since then
  let baseline: Baseline | undefined;
  if (snapshot && opts.refresh && opts.snapshotsDir) {
    baseline = req.baseline ? getBaseline(req.baseline, dir) : undefined;
    if (!baseline) {
      try {
        const path = join(opts.snapshotsDir, pickSnapshot(opts.snapshotsDir, snapshot, dir));
        baseline = await createBaseline(dir, path, (m) => log(`agent: ${m}`));
        log(`agent: baseline ${baseline.id}${baseline.sha ? ` at ${baseline.sha.slice(0, 10)}` : " (no git: no code diffs)"}`);
      } catch (e) {
        log(`agent: no baseline: ${(e as Error).message}`);
      }
    }
    if (baseline) emit({ type: "baseline", id: baseline.id, at: baseline.at, ...(baseline.sha ? { sha: baseline.sha } : {}) });
  }
  const follower =
    snapshot && opts.refresh
      ? createFollower(
          async (types) => {
            const r = await opts.refresh!(snapshot!, types, dir);
            snapshot = r.file;
            if (!baseline || !opts.snapshotsDir) return r;
            try {
              const head = JSON.parse(readFileSync(join(opts.snapshotsDir, r.file), "utf8")) as Snapshot;
              return { ...r, diff: await sessionDiff(baseline, head) };
            } catch (e) {
              log(`agent: no diff for this refresh: ${(e as Error).message}`);
              return r;
            }
          },
          emit,
          opts.follow,
        )
      : undefined;
  /** When each file was last reported (the hook and the watcher both see an edit tool's writes). */
  const reported = new Map<string, number>();
  const report = (absPath: string, tool: string) => {
    reported.set(absPath, Date.now());
    const path = shown(dir, absPath);
    emit({ type: "file", path, absPath, tool });
    follower?.changed(path);
  };

  // Files Claude wrote: the hook names them exactly.
  const onEdited: HookCallback = async (input) => {
    if (input.hook_event_name === "PostToolUse" && EDIT_TOOLS.has(input.tool_name)) {
      const i = (input.tool_input ?? {}) as Record<string, unknown>;
      const p = (typeof i.file_path === "string" && i.file_path) || (typeof i.notebook_path === "string" && i.notebook_path);
      if (p) report(isAbsolute(p) ? p : resolve(dir, p), input.tool_name);
    }
    return { continue: true };
  };

  // Edits made some other way (Bash: sed, mv, a code generator…): the watcher reports them a moment
  // later, unless the hook already did (its PostToolUse runs after the write the watcher saw).
  let watcher: FSWatcher | undefined;
  /** Watcher sightings waiting for the hook: run now when the turn ends. */
  const late = new Map<ReturnType<typeof setTimeout>, () => void>();
  if (opts.watch !== false) {
    try {
      watcher = watch(dir, { recursive: true }, (_event, name) => {
        const rel = name?.toString().split(sep).join("/");
        if (!rel || !watched(rel)) return;
        const absPath = join(dir, rel);
        const check = () => {
          late.delete(t);
          if (Date.now() - (reported.get(absPath) ?? 0) > 3000) report(absPath, "watch");
        };
        const t = setTimeout(check, 1000);
        late.set(t, check);
      });
      watcher.on("error", (e) => log(`agent: watcher stopped: ${e.message}`));
    } catch (e) {
      log(`agent: can't watch ${dir}: ${(e as Error).message}`);
    }
  }

  const options: Options = {
    cwd: dir,
    pathToClaudeCodeExecutable: claude,
    abortController: session.abort,
    permissionMode: "acceptEdits",
    canUseTool,
    hooks: { PostToolUse: [{ matcher: [...EDIT_TOOLS].join("|"), hooks: [onEdited] }] },
    includePartialMessages: true,
    systemPrompt: { type: "preset", preset: "claude_code", append: APPEND_PROMPT },
    // Claude's questions need a UI of their own (not there yet): it asks in its reply instead.
    disallowedTools: ["AskUserQuestion"],
    ...(req.resume ? { resume: req.resume } : {}),
    ...(req.model ? { model: req.model } : {}),
    stderr: (line: string) => log(`agent stderr: ${line.trimEnd()}`),
  };

  log(`agent: start in ${dir}${req.resume ? ` (resume ${req.resume})` : ""} with ${claude}`);
  const t0 = Date.now();
  let resulted = false;
  try {
    for await (const m of (opts.query ?? sdkQuery)({ prompt: req.prompt, options })) {
      for (const e of toEvents(dir, m)) {
        if (e.type === "result") resulted = true;
        emit(e);
      }
    }
    if (session.abort.signal.aborted) emit({ type: "cancelled" });
  } catch (e) {
    if (session.abort.signal.aborted) emit({ type: "cancelled" });
    // after an error result the SDK throws too: the result already said why
    else if (resulted) log(`agent: ended with an error result: ${(e as Error).message}`);
    else {
      log(`agent: failed: ${(e as Error).stack ?? e}`);
      emit({ type: "error", message: (e as Error).message || String(e) });
    }
  } finally {
    for (const p of [...session.pending.values()]) p.settle(false, "The session ended");
    watcher?.close();
    for (const [t, check] of [...late]) {
      clearTimeout(t);
      check();
    }
    // The diagram catches up: typed after a finished turn, structure only after a stop; nothing
    // when the page went away (no one to show it to).
    if (follower) {
      if (opts.signal?.aborted) follower.dispose();
      else await follower.finish(!session.abort.signal.aborted);
    }
    opts.signal?.removeEventListener("abort", onOuterAbort);
    current = undefined;
    log(`agent: ended after ${Date.now() - t0}ms`);
    emit({ type: "done" });
  }
}

/** Reads an /api/agent request body: the fields checked, or an error to send back (400). */
export function parseAgentRequest(body: unknown): AgentRequest | { error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (typeof b.path !== "string" || !b.path) return { error: "path is required" };
  if (typeof b.prompt !== "string" || !b.prompt.trim()) return { error: "prompt is required" };
  // both end up as `claude` arguments: never one that starts with a dash (an option)
  if (b.resume !== undefined && (typeof b.resume !== "string" || !/^[0-9a-f][0-9a-f-]{7,63}$/i.test(b.resume))) return { error: "resume must be a session id" };
  if (b.model !== undefined && (typeof b.model !== "string" || !/^\w[\w.[\]-]{0,99}$/.test(b.model))) return { error: "model must be a model name" };
  if (b.snapshot !== undefined && (typeof b.snapshot !== "string" || !/^[\w.-]+\.json$/.test(b.snapshot) || b.snapshot === "index.json")) return { error: "snapshot must be a snapshot file name" };
  if (b.baseline !== undefined && (typeof b.baseline !== "string" || !/^[0-9a-f-]{36}$/.test(b.baseline))) return { error: "baseline must be a baseline id" };
  return {
    path: b.path,
    prompt: b.prompt,
    ...(b.resume ? { resume: b.resume as string } : {}),
    ...(b.model ? { model: b.model as string } : {}),
    ...(b.snapshot ? { snapshot: b.snapshot as string } : {}),
    ...(b.baseline ? { baseline: b.baseline as string } : {}),
  };
}
