/**
 * Headless end-to-end test of several projects, Claude threads, AI settings and preview comments,
 * against the fake agent (RAE_FAKE_AGENT=1): no login, no network.
 * It sets everything up itself: copies of packages/fixtures/next-app and react-app in a temp folder
 * (git repos; next-app gets `rae-sleep` and `rae-serve` scripts and a second commit, so a comparison
 * exists), scanned with --no-merge, and a dev server on PORT (default 5198) with RAE_FAKE_AGENT=1,
 * RAE_SNAPSHOTS and RAE_THREADS_DIR in the temp folder — stopped at the end (its process group).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/workspace.ts [outDir]
 * Fails on any console error. KEEP=1 leaves the server and the folder for a look afterwards.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5198);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup (F0.3): two fixture copies, their scans, the server ──────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-ws-e2e-")));
const next = join(tmp, "next-app");
const react = join(tmp, "react-app");
const snapshots = join(tmp, "snapshots");
const threadsDir = join(tmp, "threads");
const gitIn = (cwd: string) => (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
for (const [from, to] of [["next-app", next], ["react-app", react]] as const) {
  cpSync(join(repo, "packages/fixtures", from), to, { recursive: true, filter: (src) => !src.includes(".explorer") });
  writeFileSync(join(to, ".gitignore"), ".explorer/\nnode_modules/\n");
}
{
  const pkg = JSON.parse(readFileSync(join(next, "package.json"), "utf8"));
  writeFileSync(join(next, "package.json"), JSON.stringify({ ...pkg, packageManager: "bun@1", scripts: { ...pkg.scripts, "rae-sleep": "sleep 600", "rae-serve": "node rae-serve.mjs" } }, null, 2) + "\n");
  writeFileSync(
    join(next, "rae-serve.mjs"),
    [
      `import { createServer } from "node:http";`,
      `const s = createServer((_, res) => { res.setHeader("Content-Type", "text/html"); res.end("<!doctype html><html><body><h1>rae-serve</h1><p id=cwd>" + process.cwd() + "</p></body></html>"); });`,
      `s.listen(0, "127.0.0.1", () => console.log("Local: http://localhost:" + s.address().port + "/"));`,
    ].join("\n") + "\n",
  );
}
for (const dir of [next, react]) {
  const git = gitIn(dir);
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "init");
}
{
  // a second commit in next-app (one changed component): a comparison exists
  const file = join(next, "components/Header.tsx");
  writeFileSync(file, readFileSync(file, "utf8") + "\nexport const HeaderNote = () => null;\n");
  gitIn(next)("commit", "-qam", "second");
}
for (const dir of [react, next]) execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), dir, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, RAE_FAKE_AGENT: "1", RAE_SNAPSHOTS: snapshots, RAE_THREADS_DIR: threadsDir },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
const stopServer = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stopServer);
for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(`${url}api/agent`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const allowed: RegExp[] = [];
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const i = allowed.findIndex((r) => r.test(m.text()));
  if (i >= 0) allowed.splice(i, 1);
  else errors.push(m.text());
});
/** Every request the page made (F1.1.b, F1.1.d). */
const requests: string[] = [];
page.on("request", (r) => requests.push(`${r.method()} ${r.url().replace(url, "/")}`));
page.on("dialog", (d) => void d.accept());
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const until = async (fn: () => Promise<boolean>, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await fn().catch(() => false)) return true;
  return false;
};
await page.addInitScript(() => {
  if (!localStorage.getItem("rae.scanMerge")) localStorage.setItem("rae.scanMerge", "false");
});
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__rae.getState()), read) as Promise<T>;
const api = async <T,>(path: string) => (await (await fetch(`${url}${path}`)).json()) as T;
async function settle() {
  for (let t = 0, seen = false; t < 60; t++) {
    const phase = await store<string | undefined>("s.scan?.phase");
    if (phase) seen = true;
    if ((seen && ["typed", "failed", "cancelled"].includes(phase!)) || (!seen && t >= 6)) break;
    await page.waitForTimeout(500);
  }
}
async function open() {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__rae?.getState().snapshot, null, { timeout: 20000 });
  await settle();
}
const root = () => store<string>("s.snapshot?.rootDir");

try {
  await open();
  const status = await api<{ claude: string; fake?: boolean }>("api/agent");
  check(status.fake === true, "F0 the fake agent answers");
  check((await root()) === next, `F0 next-app is open (${await root()})`);
  // ── sections are appended below as the features land ──
  // @@SECTIONS@@
} catch (e) {
  fail(`stopped: ${(e as Error).stack ?? e}`);
  await shot("failure");
}

if (errors.length) fail(`console errors:\n${errors.join("\n")}`);
await browser.close();
if (failures) {
  console.error(`✖ ${failures} failed`);
  if (process.env.SHOW_LOG) console.error(serverLog.slice(-4000));
} else console.log("✔ workspace e2e passed");
void existsSync;
process.exit(process.exitCode ?? 0);
