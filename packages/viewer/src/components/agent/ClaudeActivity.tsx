import { Spinner } from "@rae/design-system";
import { IconLocate } from "@rae/design-system/icons";
import { useEffect, useRef, useState } from "react";
import { useAgent } from "../../lib/agent.ts";
import { screenKey, threadSummary, threadsWithState, useThreads } from "../../lib/threads.ts";
import { PILL_DWELL_MS } from "../../lib/followClaude.ts";
import { StatusIcon } from "../StatusBar.tsx";

/** What Claude is doing, in a few words: nothing when it isn't. */
function useActivityText(): { text: string; waiting: boolean } {
  return useAgent((s) => {
    const waiting = s.running && s.items.some((it) => it.kind === "permission" && it.state === "waiting");
    if (waiting) return WAITING;
    if (s.loopRun) return loopText(s.loopRun.iteration, s.loopRun.max, s.loopRun.phase === "check" ? "checking" : "working");
    if (s.running) return s.activeFile ? editing(s.activeFile) : WORKING;
    return IDLE;
  });
}
// stable values for the selector (a fresh object each call would re-render forever)
const WAITING = { text: "Waiting for you", waiting: true };
const WORKING = { text: "Claude is working", waiting: false };
const IDLE = { text: "", waiting: false };
const cache = new Map<string, { text: string; waiting: boolean }>();
const memo = (text: string) => {
  let v = cache.get(text);
  if (!v) cache.set(text, (v = { text, waiting: false }));
  return v;
};
const editing = (file: string) => memo(`Claude is editing ${file.split("/").pop()}`);
const loopText = (i: number, max: number, phase: string) => memo(`Loop ${i}/${max} · ${phase}`);

/** Keeps each value on screen at least `ms` (a quick edit after another doesn't flicker). */
function useDwell<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const since = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const t = setTimeout(
      () => {
        since.current = Date.now();
        setShown(value);
      },
      Math.max(0, since.current + ms - Date.now()),
    );
    return () => clearTimeout(t);
  }, [value, shown, ms]);
  return shown;
}

/**
 * The status bar's Claude pill, in every view: while a turn or a loop runs, what Claude is doing (a
 * click opens the Claude tab) and the Follow Claude toggle; otherwise only the toggle, and only when
 * the conversation has changes. It never counts files (the changes list does) and isn't a live region.
 */
/** "Claude · 1 working · 3 idle" for the project on screen, once it has more than its main thread. */
function useSummary(): string | undefined {
  useThreads((s) => s.byProject);
  useAgent((s) => s.running);
  useAgent((s) => s.items);
  const key = screenKey();
  if (!key) return undefined;
  const states = threadsWithState(key.root);
  return states.length > 1 ? threadSummary(states) : undefined;
}

export function ClaudeActivity() {
  const summary = useSummary();
  const follow = useAgent((s) => s.follow);
  const hasChanges = useAgent((s) => s.changed.length > 0);
  const busy = useAgent((s) => s.running || !!s.loopRun);
  const now = useActivityText();
  const shown = useDwell(now, PILL_DWELL_MS);
  if (!busy && !hasChanges && !shown.text && !summary) return null;
  return (
    <div role="group" aria-label="Claude activity" className="rae-status__ai">
      {shown.text && (
        <button type="button" className="rae-status__ai-text" data-waiting={shown.waiting || undefined} title="Show the Claude tab" onClick={() => useAgent.getState().setOpen(true)}>
          {!shown.waiting && <Spinner size="xs" />}
          <span className="rae-status__clip">{shown.text}</span>
        </button>
      )}
      {summary && (
        <button type="button" className="rae-status__ai-text" data-summary="" title="Show Claude's threads" onClick={() => useAgent.getState().setOpen(true)}>
          <span className="rae-status__clip">{summary}</span>
        </button>
      )}
      <StatusIcon label="Follow Claude" icon={<IconLocate />} pressed={follow} onClick={() => useAgent.getState().setFollow(!follow)} />
    </div>
  );
}
