import type { AgentLibrary } from "@rae/schema";
import { create } from "zustand";

/*
 * The agents and skills Claude Code reads for the open project (both servers' /api/agent/library,
 * scanner/src/agentLibrary.ts): listed by the Library page and the composer's Agent picker, saved and
 * deleted as the project's `.claude` files.
 */

/** An agent's or skill's name (also its file's). */
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** A name a turn may send Claude Code (`agent`, `skillsOff`): the servers refuse any other (scanner agentLibrary.ts ENTRY_NAME). */
export const ENTRY_NAME = /^[a-z0-9][a-z0-9:_-]{0,63}$/;

/** The skills switched off that a turn can send: names the servers would refuse (an old setting, a renamed skill) are left out. */
export const sendableSkillsOff = (off: readonly string[]): string[] => off.filter((n) => ENTRY_NAME.test(n));
/** An agent name a turn can send, if it is one. */
export const sendableAgent = (name: string | undefined): string | undefined => (name && ENTRY_NAME.test(name) ? name : undefined);

export interface EntryForm {
  kind: "agent" | "skill";
  create: boolean;
  /** An edit's file (agents) or folder (skills), as listed: what the server writes, whatever `name` says. */
  id?: string;
  name: string;
  description: string;
  prompt: string;
  model?: string;
  tools?: string[];
}

/** A failed write: its status (409 exists, 404 gone…) and why. */
export class LibraryError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface LibraryState {
  /** The project listed. */
  root?: string;
  lib?: AgentLibrary;
  loading: boolean;
  error?: string;
  load: (root: string, again?: boolean) => Promise<void>;
  save: (form: EntryForm) => Promise<void>;
  /** `id`: the entry's file (agents) or folder (skills) name, as listed. */
  remove: (kind: "agent" | "skill", id: string) => Promise<void>;
}

const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new LibraryError(data.error ?? `${path} failed (${res.status})`, res.status);
  return data;
};

export const useLibrary = create<LibraryState>((set, get) => ({
  loading: false,
  load: async (root, again) => {
    if (!again && get().root === root && (get().lib || get().loading)) return;
    set({ root, loading: true, error: undefined, ...(get().root !== root ? { lib: undefined } : {}) });
    try {
      const res = await fetch(`/api/agent/library?path=${encodeURIComponent(root)}`);
      const data = (await res.json()) as AgentLibrary | { error: string };
      if (get().root !== root) return;
      if ("error" in data) set({ error: data.error, loading: false });
      else set({ lib: data, loading: false });
    } catch (e) {
      if (get().root === root) set({ error: (e as Error).message, loading: false });
    }
  },
  save: async (form) => {
    const root = get().root;
    if (!root) return;
    await post("/api/agent/library/save", { path: root, ...form });
    await get().load(root, true);
  },
  remove: async (kind, id) => {
    const root = get().root;
    if (!root) return;
    await post("/api/agent/library/delete", { path: root, kind, id });
    await get().load(root, true);
  },
}));
