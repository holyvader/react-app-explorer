import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "@rae/schema";
import { type Conversation, EMPTY_CONVERSATION, reduceAgent } from "../src/lib/agent.ts";
import { parseBlocks } from "../src/lib/markdown.ts";

const play = (events: AgentEvent[], from: Conversation = EMPTY_CONVERSATION) => events.reduce(reduceAgent, from);

describe("reduceAgent (the Claude panel's conversation)", () => {
  test("streamed text becomes one reply; tool calls and their outcome in order", () => {
    const c = play([
      { type: "session", sessionId: "s1", model: "claude-opus-5-5", cwd: "/p", permissionMode: "acceptEdits" },
      { type: "delta", text: "Let me " },
      { type: "delta", text: "look." },
      { type: "text", text: "Let me look." },
      { type: "tool", id: "t1", name: "Edit", summary: "src/App.tsx" },
      { type: "file", path: "src/App.tsx", absPath: "/p/src/App.tsx", tool: "Edit" },
      { type: "tool_result", id: "t1", error: false },
      { type: "tool", id: "t2", name: "Bash", summary: "npm test" },
      { type: "tool_result", id: "t2", error: true },
      { type: "result", ok: true, text: "Done.", sessionId: "s1", turns: 2, costUsd: 0.02, ms: 3000 },
      { type: "done" },
    ]);
    expect(c.sessionId).toBe("s1");
    expect(c.draft).toBe("");
    expect(c.items).toEqual([
      { kind: "text", text: "Let me look." },
      { kind: "tool", id: "t1", name: "Edit", summary: "src/App.tsx", status: "done" },
      { kind: "tool", id: "t2", name: "Bash", summary: "npm test", status: "failed" },
      { kind: "end", ok: true, costUsd: 0.02, ms: 3000 },
    ]);
    expect(c.changed).toEqual(["src/App.tsx"]);
  });

  test("edits seen by the watcher are listed; permissions wait, then show the answer", () => {
    const c = play([
      { type: "file", path: "src/gen.ts", absPath: "/p/src/gen.ts", tool: "watch" },
      { type: "permission", id: "t3", tool: "Bash", summary: "rm -rf build", input: "rm -rf build" },
    ]);
    expect(c.items).toEqual([
      { kind: "file", path: "src/gen.ts" },
      { kind: "permission", id: "t3", tool: "Bash", summary: "rm -rf build", input: "rm -rf build", state: "waiting" },
    ]);
    expect(play([{ type: "permission_done", id: "t3", allowed: false }], c).items[1]).toMatchObject({ state: "denied" });
  });

  test("failures, stops, and the diagram not following", () => {
    const c = play([
      { type: "delta", text: "half a sen" },
      { type: "cancelled" },
      { type: "refresh_error", message: "A project is opening" },
      { type: "result", ok: false, text: "Not logged in", sessionId: "s", turns: 1, costUsd: 0, ms: 5 },
    ]);
    expect(c.items).toEqual([
      { kind: "end", ok: false, stopped: true },
      { kind: "end", ok: false, text: "Not logged in", costUsd: 0, ms: 5 },
    ]);
    expect(c.followError).toBe("A project is opening");
    expect(play([{ type: "refresh", file: "s.json", files: [], typed: false, ms: 1, nodeCount: 1 }], c).followError).toBeUndefined();
    // a stream that ends mid-reply keeps what was written
    expect(play([{ type: "delta", text: "partial" }, { type: "done" }]).items).toEqual([{ kind: "text", text: "partial" }]);
  });
});

describe("parseBlocks (Claude's Markdown)", () => {
  test("paragraphs, lists, code blocks, headings", () => {
    const md = "I changed two files:\n\n- **src/App.tsx**: renders `Button`\n- src/Button.tsx\n  (new)\n\n1. one\n2. two\n\n```tsx\nexport const x = 1;\n```\n## Next\nRun it.";
    expect(parseBlocks(md)).toEqual([
      { kind: "p", text: "I changed two files:" },
      { kind: "list", ordered: false, items: ["**src/App.tsx**: renders `Button`", "src/Button.tsx (new)"] },
      { kind: "list", ordered: true, items: ["one", "two"] },
      { kind: "code", lang: "tsx", text: "export const x = 1;" },
      { kind: "h", text: "Next" },
      { kind: "p", text: "Run it." },
    ]);
  });
  test("an unclosed code block runs to the end (a reply still streaming)", () => {
    expect(parseBlocks("Here:\n```\nline 1\nline 2")).toEqual([
      { kind: "p", text: "Here:" },
      { kind: "code", lang: "", text: "line 1\nline 2" },
    ]);
  });
});
