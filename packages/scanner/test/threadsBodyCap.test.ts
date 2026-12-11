import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** F4.2.e: the desktop server caps a threads request's body while reading it (the Vite plugin: e2e/workspace.ts). */
const tmp = mkdtempSync(join(tmpdir(), "rae-cap-"));
const server = spawn("bun", [join(import.meta.dir, "../../server/src/server.ts"), "--port", "0", "--snapshots", join(tmp, "snapshots")], { env: { ...process.env, RAE_THREADS_DIR: join(tmp, "threads") }, stdio: ["pipe", "pipe", "pipe"] });
afterAll(() => {
  server.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
});

test("a 10 MB body to /api/threads/attachment answers 413 and writes no file", async () => {
  const url = await new Promise<string>((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (d) => {
      out += d;
      const m = /RAE_SERVER_URL=(\S+)/.exec(out);
      if (m) ok(m[1]!);
    });
    setTimeout(() => fail(new Error("server didn't start")), 15000);
  });
  const res = await fetch(`${url}/api/threads/attachment`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: tmp, id: "main", png: "A".repeat(10 * 1024 * 1024) }) });
  expect(res.status).toBe(413);
  const att = join(tmp, "thread-attachments");
  expect(existsSync(att) ? readdirSync(att).length : 0).toBe(0);
}, 20000);
