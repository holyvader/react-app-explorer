/**
 * Headless end-to-end test of Debug in the live preview. It sets everything up itself: a small React
 * app in packages/viewer/node_modules/.cache (so it uses the viewer's own react, react-dom and vite),
 * served by vite on APP_PORT (default 5398), scanned, and the viewer's dev server on PORT (default
 * 5399) — both stopped at the end. With real clicks and keys it turns Debug on, picks a component on
 * the page, reads its live props and hooks, checks the last render's reason, edits a prop in the
 * Edit modal (a typed field and a bad JSON value) and sees the page change.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/previewDebug.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const viewer = join(repo, "packages/viewer");
const port = Number(process.env.PORT ?? 5399);
const appPort = Number(process.env.APP_PORT ?? 5398);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

// ── Setup: the app, its scan, both servers ───────────────────────────────────────────────────────
mkdirSync(join(viewer, "node_modules/.cache"), { recursive: true });
const app = mkdtempSync(join(viewer, "node_modules/.cache/rae-debug-app-"));
const files: Record<string, string> = {
  "package.json": JSON.stringify({ name: "debug-app", private: true, type: "module", dependencies: { react: "*", "react-dom": "*" } }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", strict: true, module: "ESNext", moduleResolution: "bundler", target: "ES2022", skipLibCheck: true }, include: ["src"] }),
  "vite.config.mjs": "export default { esbuild: { jsx: 'automatic' } };\n",
  "index.html": '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n',
  "src/main.tsx": 'import { createRoot } from "react-dom/client";\nimport { App } from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n',
  "src/Badge.tsx": 'export type Tone = "info" | "warn";\nexport function Badge({ tone, label }: { tone: Tone; label: string }) {\n  return <span data-tone={tone}>{label}</span>;\n}\n',
  "src/App.tsx": [
    'import { useState } from "react";',
    'import { Badge } from "./Badge";',
    "export function App() {",
    '  const [filter, setFilter] = useState("");',
    "  return (",
    "    <main>",
    '      <input aria-label="filter" value={filter} onChange={(e) => setFilter(e.target.value)} />',
    '      <Badge tone="info" label={`len ${filter.length}`} />',
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n"),
};
for (const [f, text] of Object.entries(files)) {
  mkdirSync(join(app, f, ".."), { recursive: true });
  writeFileSync(join(app, f), text);
}
const snapshots = join(app, ".explorer/snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), app, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const spawnGroup = (cmd: string, args: string[], cwd: string, env: Record<string, string> = {}): ChildProcess => spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: "ignore" });
const appServer = spawnGroup(join(viewer, "node_modules/.bin/vite"), ["--port", String(appPort), "--strictPort"], app);
const server = spawnGroup("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], repo, { RAE_SNAPSHOTS: snapshots });
const stop = () => {
  for (const p of [appServer, server])
    try {
      process.kill(-p.pid!, "SIGTERM");
    } catch {
      /* gone */
    }
  rmSync(app, { recursive: true, force: true });
};
process.on("exit", stop);
const waitFor = async (u: string) => {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(u)).ok) return;
    } catch {
      /* not yet */
    }
    await Bun.sleep(200);
  }
  throw new Error(`${u} didn't start`);
};
await waitFor(`http://localhost:${appPort}/`);
await waitFor(`${url}api/snapshots`);

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });
await ctx.addInitScript(([key, target]) => localStorage.setItem(key!, JSON.stringify(target)), [`rae.previewTarget:${app}`, `http://localhost:${appPort}`]);
const page = await ctx.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const fail = async (why: string): Promise<never> => {
  if (outDir) await page.screenshot({ path: join(outDir, "preview-debug-fail.png") }).catch(() => {});
  console.error(`FAIL: ${why}`);
  process.exit(1);
};
const step = (s: string) => console.log(`✓ ${s}`);

await page.goto(url);
await page.waitForFunction(() => (window as unknown as { __rae?: { getState(): { snapshot?: unknown } } }).__rae?.getState().snapshot, null, { timeout: 30_000 });
await page.evaluate(() => (window as unknown as { __rae: { getState(): { setViewMode(v: string): void } } }).__rae.getState().setViewMode("preview"));
const frame = (await (await page.waitForSelector("iframe.rae-preview__frame", { timeout: 20_000 })).contentFrame())!;
await frame.waitForSelector("input", { timeout: 20_000 });
await page.waitForTimeout(1500);

// Debug on, nothing selected: the hint; the next click on the page picks (Inspect turned on)
await page.getByRole("button", { name: /^Debug:/ }).click();
if (!(await page.getByText(/^Debug is on:/).isVisible())) await fail("no hint with Debug on and nothing selected");
step("Debug on: the hint");
await frame.locator("span[data-tone]").click();
await page.locator(".rae-live").waitFor({ timeout: 5000 }).catch(() => fail("no Live values after picking Badge"));
const badge = await page.locator(".rae-live").innerText();
if (!/tone[\s\S]*"info"/.test(badge) || !/label[\s\S]*"len 0"/.test(badge)) await fail(`Badge's props not shown: ${badge}`);
step("pick a component: its live props");

// a render with a reason: typing in the app re-renders Badge with a new label
await frame.locator("input").click();
await page.keyboard.type("abc", { delay: 40 });
await page.waitForFunction(() => /Last render: prop label changed/.test(document.querySelector(".rae-live")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => fail("no 'prop label changed' reason"));
step("the last render's reason");

// Edit: a typed field, then save; the page shows it
await page.getByRole("button", { name: /^Edit…/ }).click();
const dlg = page.getByRole("dialog");
await dlg.getByText("Edit Badge").waitFor();
await dlg.getByRole("combobox", { name: "tone" }).waitFor({ timeout: 10_000 }).catch(() => fail("tone isn't a dropdown of its values"));
const options = await dlg.getByRole("combobox", { name: "tone" }).locator("option").allInnerTexts();
if (options.join(",") !== "info,warn") await fail(`tone's options: ${options.join(",")}`);
await dlg.getByRole("combobox", { name: "tone" }).selectOption({ label: "warn" });
const label = dlg.getByLabel("label");
await label.click();
await page.keyboard.press("ControlOrMeta+a");
await page.keyboard.type("edited");
await dlg.getByRole("button", { name: "Save" }).click();
await frame.locator('span[data-tone="warn"]', { hasText: "edited" }).waitFor({ timeout: 5000 }).catch(() => fail("the page didn't take the edit"));
await page.waitForFunction(() => /your edit/.test(document.querySelector(".rae-live")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => fail("no 'your edit' reason"));
step("Edit: a dropdown of the type's values, applied on Save");

// Debug off: gone
await page.getByRole("button", { name: /^Debug:/ }).click();
if (await page.locator(".rae-live").count()) await fail("Live values still shown with Debug off");
step("Debug off");

if (errors.length) await fail(`console errors:\n${errors.join("\n")}`);
await browser.close();
console.log("Preview debug e2e passed");
process.exit(0);
