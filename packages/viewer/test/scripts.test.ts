import { describe, expect, test } from "bun:test";
import type { RunSummary } from "@rae/schema";
import { runWords, scriptPort, type RunView } from "../src/lib/scripts.ts";

const summary = (s: Partial<RunSummary>): RunSummary => ({ id: "r", dir: "/p", script: "dev", command: "vite", status: "running", exitCode: null, startedAt: 0, endedAt: 1000, url: null, ...s });
const view = (s: Partial<RunSummary>, log = ""): RunView => ({ summary: summary(s), log, next: 0 });

describe("scripts", () => {
  test("a run ended by a signal says so", () => {
    expect(runWords(summary({ status: "failed", exitCode: 0, signal: "SIGTERM" }))).toBe("failed · SIGTERM · 1s");
    expect(runWords(summary({ status: "failed", exitCode: 3 }))).toBe("failed · exit 3 · 1s");
  });
  test("the port a script serves on: its address, a port-in-use error, its command", () => {
    expect(scriptPort("vite", view({ url: "http://localhost:5173/" }))).toBe(5173);
    expect(scriptPort("vite", view({ status: "failed" }, "error when starting dev server:\nError: Port 5173 is in use"))).toBe(5173);
    expect(scriptPort("node server.js", view({ status: "failed" }, "Error: listen EADDRINUSE: address already in use :::3000"))).toBe(3000);
    expect(scriptPort("next dev -p 3001")).toBe(3001);
    expect(scriptPort("vite --port 5199 --strictPort")).toBe(5199);
    expect(scriptPort("PORT=8080 node server.js")).toBe(8080);
    expect(scriptPort("tsc -w")).toBeUndefined();
  });
});
