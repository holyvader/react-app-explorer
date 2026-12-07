import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { freePort, portListeners } from "../src/ports.ts";

test("lists what listens on a port and frees it (never this process)", async () => {
  // a process of its own holding a port
  const child = spawn(process.execPath, ["-e", "const s = Bun.serve({ port: 0, fetch: () => new Response('') }); console.log(s.port); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise<number>((ok) => child.stdout!.once("data", (d) => ok(Number(String(d).trim()))));
  const exited = new Promise((ok) => child.once("exit", ok));
  const found = await portListeners(port);
  if ("error" in found) throw new Error(found.error);
  expect(found.map((l) => l.pid)).toEqual([child.pid!]);
  expect(found[0]!.command).toContain(process.execPath.split("/").pop()!);
  // a pid that isn't on the port is left alone
  expect(await freePort(port, [process.pid])).toEqual({ killed: [] });
  expect(await freePort(port, [child.pid!])).toEqual({ killed: [child.pid!] });
  await exited;
  expect(await portListeners(port)).toEqual([]);
  expect(await portListeners(70000)).toHaveProperty("error");
}, 15000);
