import { readSetting, writeSetting } from "./settings.ts";
import { type LoopPhase, type SendOverrides, threadHooks, useAgent } from "./agent.ts";
import { useScripts } from "./scripts.ts";
import { create } from "zustand";

/*
 * Loops (the Claude panel's "Loop", in the page): repeat turns until a check passes, at most N times.
 * The check is a package.json script (passes when it exits 0) or a reviewer agent's turn (passes when
 * its last text gives `VERDICT: DONE`). `loopNext` is the pure step (test/agentLoop.test.ts); `runLoop`
 * drives it with the panel's `send` and the scripts store. One session at a time: steps are sequential.
 * Closing the tab ends the loop.
 */

export type LoopUntil = { kind: "script"; script: string } | { kind: "review"; agent: string };

export interface LoopConfig {
  until: LoopUntil;
  /** 1–10. */
  max: number;
}

export interface Scenario extends LoopConfig {
  name: string;
}

export const MAX_ITERATIONS = 10;
export const DEFAULT_MAX = 5;
/** Lines of a failed script's output the next worker turn gets. */
export const LOG_LINES = 150;

export interface LoopState {
  iteration: number;
  max: number;
}

export type LoopOutcome =
  /** A worker turn ended. */
  | { kind: "worked"; ok: boolean; stopped?: boolean }
  /** The check ran. */
  | { kind: "checked"; pass: boolean; stopped?: boolean }
  /** Stop loop was pressed. */
  | { kind: "stop" };

export type LoopAction = { kind: "check" } | { kind: "work"; iteration: number } | { kind: "end"; phase: Extract<LoopPhase, "passed" | "max" | "stopped">; iteration: number; reason?: "turn" };

/** What the loop does next. */
export function loopNext(s: LoopState, o: LoopOutcome): LoopAction {
  if (o.kind === "stop") return { kind: "end", phase: "stopped", iteration: s.iteration };
  if (o.kind === "worked") {
    if (o.stopped) return { kind: "end", phase: "stopped", iteration: s.iteration };
    if (!o.ok) return { kind: "end", phase: "stopped", iteration: s.iteration, reason: "turn" };
    return { kind: "check" };
  }
  if (o.stopped) return { kind: "end", phase: "stopped", iteration: s.iteration };
  if (o.pass) return { kind: "end", phase: "passed", iteration: s.iteration };
  if (s.iteration >= s.max) return { kind: "end", phase: "max", iteration: s.iteration };
  return { kind: "work", iteration: s.iteration + 1 };
}

/** A reviewer's verdict in its last text: the last `VERDICT:` line wins. */
export function verdictOf(text: string | undefined): "done" | "changes" | undefined {
  const all = [...(text ?? "").matchAll(/VERDICT:\s*(DONE|CHANGES)\b/g)];
  const last = all.at(-1)?.[1];
  return last === "DONE" ? "done" : last === "CHANGES" ? "changes" : undefined;
}

/** The last `n` lines of a log. */
export const tail = (log: string, n = LOG_LINES) => log.replace(/\n$/, "").split("\n").slice(-n).join("\n");

/** What the next worker turn is told after a failed check. */
export function fixPrompt(k: number, max: number, failure: string, detail: string, task: string): string {
  return `Iteration ${k} of ${max}. The check failed: ${failure}.\n\n${detail}\n\nFix it. Original task: ${task}`;
}

/** What a reviewer turn is asked. */
export function reviewPrompt(round: number, task: string, files: string[]): string {
  return `Review round ${round}\n\nThe task:\n${task}\n\nFiles changed so far:\n${files.length ? files.map((f) => `- ${f}`).join("\n") : "- (none)"}\n\nReview these changes. End with \`VERDICT: DONE\` or \`VERDICT: CHANGES\` and what must change.`;
}

/** How the loop is described on its chip and dividers. */
export const untilText = (u: LoopUntil) => (u.kind === "script" ? `\`${u.script}\` passes` : `${u.agent} approves`);

// ── Saved scenarios (per project, `rae.agentLoops`) ───────────────────────────────────────────────

const LOOPS_KEY = "rae.agentLoops";
export const savedScenarios = (root: string | undefined): Scenario[] => (root ? (readSetting<Record<string, Scenario[]>>(LOOPS_KEY, {})[root] ?? []) : []);
export function saveScenario(root: string, s: Scenario) {
  const all = readSetting<Record<string, Scenario[]>>(LOOPS_KEY, {});
  const list = [...(all[root] ?? []).filter((x) => x.name !== s.name), s].slice(-20);
  writeSetting(LOOPS_KEY, { ...all, [root]: list });
}

// ── The runner ───────────────────────────────────────────────────────────────────────────────────

interface LoopStore {
  /** Armed for the next Send (the chip); one-shot. */
  armed?: LoopConfig;
  arm: (c: LoopConfig | undefined) => void;
  /** A loop runs. */
  running: boolean;
  stopRequested: boolean;
}

export const useLoop = create<LoopStore>((set) => ({
  running: false,
  stopRequested: false,
  arm: (armed) => set({ armed }),
}));

/** The script the loop is running now, to stop it. */
let checking: string | undefined;
/** The thread the loop runs in: bound when it starts, whatever is shown later (S6). */
let bound: { root: string; thread: string } | undefined;

/** Stop loop: the turn or the script going on stops, and the loop with it. */
export async function stopLoop() {
  useLoop.setState({ stopRequested: true });
  if (bound && threadHooks.get(bound.root, bound.thread).running) await useAgent.getState().stop(bound);
  if (checking) await useScripts.getState().stop(checking);
}

/** Runs a script and waits for it to end: its exit code and output. */
async function runCheckScript(script: string): Promise<{ code: number | null; log: string; stopped: boolean }> {
  const before = useScripts.getState().runs[script]?.summary.id;
  checking = script;
  try {
    await useScripts.getState().run(script);
    for (;;) {
      const run = useScripts.getState().runs[script];
      if (run && run.summary.id !== before && run.summary.status !== "running") return { code: run.summary.exitCode, log: run.log, stopped: run.summary.status === "stopped" };
      if (!useLoop.getState().running) return { code: null, log: "", stopped: true };
      await new Promise((r) => setTimeout(r, 150));
    }
  } finally {
    checking = undefined;
  }
}

/** Runs a loop: the user's prompt, then check → fix turns until it passes, the maximum, a stop or a failed turn. */
export async function runLoop(config: LoopConfig, prompt: string, workerAgent?: string) {
  const key = threadHooks.key();
  if (!key) return;
  // the loop's thread, on screen or not: every turn, item and session goes to it (S6)
  const a = () => threadHooks.get(key.root, key.thread);
  const send = (text: string, over: SendOverrides) => useAgent.getState().send(text, { ...over, target: key });
  if (useLoop.getState().running || a().running) return;
  bound = key;
  const max = Math.min(MAX_ITERATIONS, Math.max(1, Math.round(config.max)));
  useLoop.setState({ running: true, stopRequested: false, armed: undefined });
  let state: LoopState = { iteration: 1, max };
  const show = (phase: LoopPhase, detail?: string) => {
    useAgent.setState({ loopRun: { iteration: state.iteration, max, phase } });
    threadHooks.update(key.root, key.thread, (s) => ({ items: [...s.items, { kind: "loop", iteration: state.iteration, max, phase, ...(detail ? { detail } : {}) }] }));
  };
  const stopped = () => useLoop.getState().stopRequested;
  // the worker changes things in the mode picked (Ask before edits, Auto…); from Read only or Plan, in Accept edits
  const workMode = a().mode === "ask" || a().mode === "plan" ? "edit" : a().mode;
  const work = (text: string) => send(text, { mode: workMode, ...(workerAgent ? { agent: workerAgent } : {}) });
  try {
    show("work");
    const r = await work(prompt);
    let action = loopNext(state, stopped() ? { kind: "stop" } : { kind: "worked", ok: r.ok, stopped: r.stopped });
    /** Why the last check failed, for the next worker turn. */
    let failure = "";
    let detail = "";
    while (action.kind !== "end") {
      if (action.kind === "check") {
        show("check", config.until.kind === "script" ? `checking \`${config.until.script}\`…` : `${config.until.agent} is reviewing…`);
        let pass = false;
        let halted = false;
        if (config.until.kind === "script") {
          const res = await runCheckScript(config.until.script);
          halted = res.stopped || stopped();
          pass = res.code === 0;
          failure = `\`${config.until.script}\` exited ${res.code ?? "without a code"}`;
          detail = tail(res.log);
          if (!pass && !halted) show("failed", `\`${config.until.script}\` failed (exit ${res.code ?? "?"})`);
        } else {
          // a separate session (the reviewer's), then the worker's goes on where it was
          const worker = a().sessionId;
          const review = await send(reviewPrompt(state.iteration, prompt, a().changed), { resume: null, agent: config.until.agent, mode: "ask" });
          threadHooks.update(key.root, key.thread, () => ({ sessionId: worker }));
          halted = review.stopped || stopped() || !review.ok;
          pass = verdictOf(review.lastText) === "done";
          failure = "the reviewer asked for changes";
          detail = review.lastText ?? "";
          if (!pass && !halted) show("failed", "reviewer asked for changes");
        }
        action = loopNext(state, { kind: "checked", pass, stopped: halted });
      } else {
        state = { ...state, iteration: action.iteration };
        show("work");
        const next = await work(fixPrompt(state.iteration, max, failure, detail, prompt));
        action = loopNext(state, stopped() ? { kind: "stop" } : { kind: "worked", ok: next.ok, stopped: next.stopped });
      }
    }
    const end = action;
    show(
      end.phase,
      end.phase === "passed" ? `Passed after ${end.iteration} ${end.iteration === 1 ? "iteration" : "iterations"}` : end.phase === "max" ? `Stopped at the maximum of ${max} iterations` : end.reason === "turn" ? "Loop stopped: Claude's turn didn't finish" : "Loop stopped",
    );
  } finally {
    useAgent.setState({ loopRun: undefined });
    useLoop.setState({ running: false, stopRequested: false });
    bound = undefined;
  }
}
