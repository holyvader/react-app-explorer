import type { AgentEvent, AgentStatus } from "@rae/schema";
import { useExplorer } from "../store.ts";
import { fetchSnapshot, readNdjson } from "./api.ts";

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
let queued: { file: string; files: Set<string> } | undefined;

/** Puts a `refresh` event's snapshot under the open diagram (ignored if another snapshot is open by then). */
export function followRefresh(e: Extract<AgentEvent, { type: "refresh" }>): Promise<void> {
  if (queued && queued.file === e.file) for (const f of e.files) queued.files.add(f);
  else queued = { file: e.file, files: new Set(e.files) };
  if (!loading)
    loading = (async () => {
      while (queued) {
        const { file, files } = queued;
        queued = undefined;
        try {
          const snapshot = await fetchSnapshot(file);
          useExplorer.getState().followSnapshot(snapshot, file, [...files]);
        } catch (err) {
          useExplorer.getState().notify(`Couldn't show Claude's changes: ${(err as Error).message}`);
        }
      }
      loading = undefined;
    })();
  return loading;
}
