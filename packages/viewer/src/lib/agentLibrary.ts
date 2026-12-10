import type { AgentLibrary } from "@rae/schema";
import { create } from "zustand";

/*
 * The agents and skills Claude Code reads for the open project (both servers' /api/agent/library,
 * scanner/src/agentLibrary.ts): listed by the Library page and the composer's Agent picker, saved and
 * deleted as the project's `.claude` files.
 */

/** An agent's or skill's name (also its file's). */
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface EntryForm {
  kind: "agent" | "skill";
  create: boolean;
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
  remove: (kind: "agent" | "skill", name: string) => Promise<void>;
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
  remove: async (kind, name) => {
    const root = get().root;
    if (!root) return;
    await post("/api/agent/library/delete", { path: root, kind, name });
    await get().load(root, true);
  },
}));
