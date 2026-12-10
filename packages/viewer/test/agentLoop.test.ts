import { describe, expect, test } from "bun:test";
import { fixPrompt, loopNext, reviewPrompt, tail, untilText, verdictOf } from "../src/lib/agentLoop.ts";

describe("loopNext (the loop's state machine)", () => {
  const s = (iteration: number, max = 3) => ({ iteration, max });
  test("a finished worker turn is checked; a failed or stopped one ends the loop", () => {
    expect(loopNext(s(1), { kind: "worked", ok: true })).toEqual({ kind: "check" });
    expect(loopNext(s(1), { kind: "worked", ok: false })).toEqual({ kind: "end", phase: "stopped", iteration: 1, reason: "turn" });
    expect(loopNext(s(2), { kind: "worked", ok: false, stopped: true })).toEqual({ kind: "end", phase: "stopped", iteration: 2 });
  });
  test("a passing check ends it as passed; a failing one works again, up to max", () => {
    expect(loopNext(s(2), { kind: "checked", pass: true })).toEqual({ kind: "end", phase: "passed", iteration: 2 });
    expect(loopNext(s(1), { kind: "checked", pass: false })).toEqual({ kind: "work", iteration: 2 });
    expect(loopNext(s(3), { kind: "checked", pass: false })).toEqual({ kind: "end", phase: "max", iteration: 3 });
    expect(loopNext(s(1, 1), { kind: "checked", pass: false })).toEqual({ kind: "end", phase: "max", iteration: 1 });
  });
  test("Stop loop ends it wherever it is", () => {
    expect(loopNext(s(2), { kind: "stop" })).toEqual({ kind: "end", phase: "stopped", iteration: 2 });
    expect(loopNext(s(2), { kind: "checked", pass: true, stopped: true })).toEqual({ kind: "end", phase: "stopped", iteration: 2 });
  });
});

describe("verdictOf", () => {
  test("the last VERDICT line wins; none is undefined", () => {
    expect(verdictOf("Looks good.\nVERDICT: DONE")).toBe("done");
    expect(verdictOf("VERDICT: CHANGES\n- fix it")).toBe("changes");
    expect(verdictOf("At first VERDICT: CHANGES, but now VERDICT: DONE")).toBe("done");
    expect(verdictOf("verdict: done")).toBeUndefined();
    expect(verdictOf("VERDICT: DONEISH")).toBeUndefined();
    expect(verdictOf(undefined)).toBeUndefined();
  });
});

describe("prompts", () => {
  test("the fix prompt names the iteration, the failure, its log and the task", () => {
    const p = fixPrompt(2, 5, "`test` exited 1", "FAIL a.test.ts", "Make it pass");
    expect(p.startsWith("Iteration 2 of 5. The check failed: `test` exited 1.")).toBe(true);
    expect(p).toContain("FAIL a.test.ts");
    expect(p.endsWith("Original task: Make it pass")).toBe(true);
  });
  test("the review prompt names the round, the task and the files", () => {
    const p = reviewPrompt(1, "Do X", ["src/a.ts"]);
    expect(p.startsWith("Review round 1")).toBe(true);
    expect(p).toContain("- src/a.ts");
    expect(p).toContain("VERDICT: DONE");
    expect(reviewPrompt(1, "Do X", [])).toContain("- (none)");
  });
  test("tail keeps the last lines", () => {
    expect(tail("a\nb\nc\n", 2)).toBe("b\nc");
    expect(tail("one", 5)).toBe("one");
  });
  test("untilText", () => {
    expect(untilText({ kind: "script", script: "test" })).toBe("`test` passes");
    expect(untilText({ kind: "review", agent: "reviewer" })).toBe("reviewer approves");
  });
});
