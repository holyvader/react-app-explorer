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

  // ── Area 1: several projects ───────────────────────────────────────────────────────────────────
  const tablist = () => page.getByRole("tablist", { name: "Open projects" });
  const projTab = (name: string) => tablist().getByRole("tab", { name: new RegExp(`^${name}`) });
  check((await tablist().count()) === 0 && (await page.getByRole("button", { name: /^Folder: .*next-app/ }).count()) === 1, "F1.2.d one project: no tablist, one button named after it");
  // the diagram: two elements added, one undone; Code: a file with unsaved text
  await page.evaluate(() => {
    const s = (window as any).__rae.getState();
    s.addNodes(["components/TodoItem.tsx#TodoItem"]);
    s.addNodes(["components/Header.tsx#Header"], { select: "components/Header.tsx#Header" });
    s.undo();
  });
  await page.evaluate(() => (window as any).__rae.getState().setViewMode("code"));
  await page.evaluate(() => (window as any).__raeCode.openCode({ file: "components/TodoItem.tsx", line: 1, col: 1 }));
  await page.locator(".cm-content").first().waitFor({ timeout: 10000 });
  await page.locator(".cm-content").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// x\n");
  await page.waitForTimeout(400);
  const snapA = await store<{ visible: string[]; past: number; sel?: string }>("({ visible: s.visible, past: s.past.length, sel: s.selectedId })");
  const codeA = await page.evaluate(() => { const c = (window as any).__raeCodeStore.getState(); return { tabs: c.tabs, active: c.active, dirty: c.dirty }; });
  check(!!codeA.dirty["components/TodoItem.tsx"], "F1.1.a the edited file is unsaved before the switch");
  // open react-app through ⌘O → pick
  await page.keyboard.press("Control+o");
  const sw = page.getByRole("dialog", { name: "Switch folder" });
  await sw.waitFor();
  await sw.getByText("react-app", { exact: true }).first().click();
  await until(async () => (await root()) === react, 15000);
  await settle();
  check((await root()) === react, "F1.1 react-app opened from the folder switcher");
  check((await tablist().getByRole("tab").count()) === 2, "F1.2.a two project tabs");
  check((await projTab("react-app").getAttribute("aria-selected")) === "true", "F1.2.a the active tab is aria-selected");
  check((await projTab("next-app").getAttribute("data-unsaved")) === "true", "F1.2.b next-app's tab says unsaved");
  await shot("project-tabs");
  // back to next-app: nothing fetched, nothing lost
  let mark = requests.length;
  let loadingSeen = false;
  const watchLoading = setInterval(() => void page.locator("[data-loading-screen]").count().then((n) => n && (loadingSeen = true)).catch(() => {}), 30);
  await projTab("next-app").click();
  await until(async () => (await root()) === next, 5000);
  await page.waitForTimeout(300);
  clearInterval(watchLoading);
  const after = requests.slice(mark);
  check(!after.some((r) => /\/api\/snapshots\/[^?]+\.json/.test(r) || r.includes("/api/agent/history")), `F1.1.b the switch back fetched no snapshot and no history (${after.filter((r) => r.includes("/api/snapshots/") || r.includes("history")).join(", ")})`);
  check(!loadingSeen, "F1.1.b no loading screen");
  const snapB = await store<{ visible: string[]; past: number; sel?: string }>("({ visible: s.visible, past: s.past.length, sel: s.selectedId })");
  const codeB = await page.evaluate(() => { const c = (window as any).__raeCodeStore.getState(); return { tabs: c.tabs, active: c.active, dirty: c.dirty }; });
  check(JSON.stringify(snapA) === JSON.stringify(snapB), `F1.1.a diagram, undo and selection kept (${JSON.stringify(snapA)} vs ${JSON.stringify(snapB)})`);
  check(JSON.stringify(codeA) === JSON.stringify(codeB), `F1.1.a Code tabs, active tab and dirty kept (${JSON.stringify(codeB)})`);
  await page.waitForTimeout(500);
  check((await page.locator(".cm-content").first().innerText()).includes("// x"), "F1.1.a the editor's text still has // x");
  // ⌃Tab with the editor focused: switches, no tab character typed
  await page.locator(".cm-content").first().click();
  const textBefore = await page.locator(".cm-content").first().innerText();
  await page.keyboard.press("Control+Tab");
  await until(async () => (await root()) === react, 3000);
  check((await root()) === react, "F1.3.c ⌃Tab switches the project");
  await page.keyboard.press("Control+Tab");
  await until(async () => (await root()) === next, 3000);
  await page.waitForTimeout(300);
  check((await page.locator(".cm-content").first().innerText()) === textBefore, "F1.3.c …and inserts no tab in the file");
  // ⌘2 is still a view
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+2");
  await page.waitForTimeout(200);
  check((await root()) === next && (await store<string>("s.viewMode")) !== "code", `F1.3.d Ctrl+2 switches the view, not the project (${await store<string>("s.viewMode")})`);
  // the palette: Switch Project
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("Switch Project", { delay: 5 });
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await until(async () => (await root()) === react, 3000);
  check((await root()) === react, "F1.3.b ⌘⇧P → Switch Project: react-app");
  await projTab("next-app").click();
  await until(async () => (await root()) === next, 3000);
  // close with unsaved files: a confirm names the file; Cancel keeps everything
  await projTab("next-app").hover();
  await tablist().getByRole("button", { name: "Close next-app" }).click({ force: true });
  const confirm = page.getByRole("dialog", { name: "Close next-app?" });
  await confirm.waitFor({ timeout: 3000 }).catch(() => {});
  check((await confirm.innerText().catch(() => "")).includes("components/TodoItem.tsx"), "F1.2.b closing asks, naming the unsaved file");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(200);
  check((await tablist().getByRole("tab").count()) === 2 && (await root()) === next, "F1.2.b Cancel leaves everything as it was");
  // F1.1.d a comparison kept for ⌃⇧G survives a round trip to another project
  {
    await page.evaluate((dir) => (window as any).__raeProjects.read(dir, { diff: { base: "main~1", head: "main" } }), next);
    await until(async () => !!(await store<boolean>("!!s.snapshot?.diff")), 30000);
    await settle();
    check(await store<boolean>("!!s.snapshot?.diff"), "F1.1.d a comparison is open in next-app");
    await page.keyboard.press("Control+Shift+G");
    await until(async () => !(await store<boolean>("!!s.snapshot?.diff")), 5000);
    mark = requests.length;
    await projTab("react-app").click();
    await page.waitForTimeout(2600);
    await projTab("next-app").click();
    await page.waitForTimeout(300);
    const parked = await page.evaluate(() => !!(window as any).__raeWorkspace.getState().parked);
    check(parked, "F1.1.d parked is set after the round trip");
    check(!requests.slice(mark).some((r) => r.includes("/api/git/trees/remove")), "F1.1.d no trees/remove during the round trip");
    await page.keyboard.press("Control+Shift+G");
    await until(async () => !!(await store<boolean>("!!s.snapshot?.diff")), 5000);
    check(await store<boolean>("!!s.snapshot?.diff && Object.keys(s.snapshot.nodes).length > 0"), "F1.1.d ⌃⇧G shows the comparison again with its nodes");
    await page.keyboard.press("Control+Shift+G");
    await until(async () => !(await store<boolean>("!!s.snapshot?.diff")), 5000);
  }
  // F1.4.a a script keeps running in the background; the console is as it was
  {
    await page.evaluate(() => (window as any).__raeScripts.getState().run("rae-sleep"));
    await until(async () => (await page.evaluate(() => (window as any).__raeScripts.getState().runs["rae-sleep"]?.summary.status)) === "running", 5000);
    const id = await page.evaluate(() => (window as any).__raeScripts.getState().runs["rae-sleep"]?.summary.id);
    await projTab("react-app").click();
    await page.waitForTimeout(500);
    await projTab("next-app").click();
    await page.waitForTimeout(800);
    const back = await page.evaluate(() => (window as any).__raeScripts.getState().runs["rae-sleep"]?.summary);
    check(back?.id === id && back?.status === "running", `F1.4.a the console lists the same run, still running (${back?.id} ${back?.status})`);
  }
  // F1.4.b a change on disk while away is read on return, quietly
  {
    await projTab("react-app").click();
    await page.waitForTimeout(300);
    writeFileSync(join(next, "components/LateAdded.tsx"), "export function LateAdded() { return <div />; }\n");
    await page.waitForTimeout(2100);
    await projTab("next-app").click();
    let quietSeen = false;
    const got = await until(async () => {
      if (await store<boolean>("!!s.scan?.quiet")) quietSeen = true;
      return await store<boolean>("!!s.snapshot.nodes['components/LateAdded.tsx']");
    }, 8000);
    check(got, "F1.4.b the new component is in the snapshot after the switch back");
    check(quietSeen && (await page.locator("[data-loading-screen]").count()) === 0, "F1.4.b read quietly, no loading screen");
  }
  // F1.1.f a reload keeps both tabs and the active one
  await open();
  check((await tablist().getByRole("tab").count()) === 2 && (await root()) === next, `F1.1.f after a reload both tabs are back and next-app is active (${await root()})`);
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
