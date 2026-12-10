import type { EditorState } from "@codemirror/state";
import { create } from "zustand";
import { changeCount } from "./codeMirror.ts";

/** The shown diff's changes and the caret's (the Code view's "change 2 of 5" and its arrows). */
export const useDiffChanges = create<{ file?: string; count: number; at: number }>(() => ({ count: 0, at: 0 }));
export function publishChanges(file: string, state: EditorState) {
  const c = changeCount(state);
  const now = useDiffChanges.getState();
  const next = c ? { file, ...c } : { file: undefined, count: 0, at: 0 };
  if (now.file !== next.file || now.count !== next.count || now.at !== next.at) useDiffChanges.setState(next);
}

