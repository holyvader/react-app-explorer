/**
 * Headless smoke test of the viewer.
 * Prereq: `bun run scan packages/fixtures/next-app --no-merge` (it checks files holding declarations) and a running dev server:
 *   RAE_SNAPSHOTS=packages/fixtures/next-app/.explorer/snapshots bun run dev -- --port 5199
 * Run: bun packages/viewer/e2e/smoke.ts [outDir]
 * Browser: PW_CHROMIUM_PATH=<chromium binary>, otherwise Playwright's default lookup.
 */
import { chromium } from "playwright-core";

const url = process.env.VIEWER_URL ?? "http://localhost:5199/";
const outDir = process.argv[2];
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

const fail = (msg: string) => {
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};

// A server without snapshots shows the welcome screen, never the diagram: say why up front.
const list = (await (await fetch(new URL("api/snapshots", url))).json()) as { dir: string; snapshots: unknown[] };
if (!list.snapshots.length)
  throw new Error(`the server has no snapshots in ${list.dir}: RAE_SNAPSHOTS is relative to the repo root (packages/fixtures/next-app/.explorer/snapshots), and run \`bun run scan packages/fixtures/next-app --no-merge\` first`);

// The app reads the open project again on start (a quiet refresh that replaces the snapshot and
// deletes older ones): keep it unmerged, as the test needs files holding declarations.
// Earlier runs open react-app from the UI into the same folder: start from next-app's newest snapshot.
const nextApp = (list.snapshots as { file: string; rootDir?: string; createdAt: string }[])
  .filter((x) => x.rootDir?.endsWith("next-app"))
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
if (!nextApp) throw new Error("no next-app snapshot: run `bun run scan packages/fixtures/next-app --no-merge` first");
// (only before the app has stored its own: a reload later must keep what it shows)
await page.addInitScript((file) => {
  localStorage.setItem("rae.scanMerge", "false");
  if (!localStorage.getItem("rae.lastSnapshot")) localStorage.setItem("rae.lastSnapshot", JSON.stringify(file));
}, nextApp.file);
await page.goto(url);
// It opens the last snapshot shown (set above).
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__rae.getState()), read) as Promise<T>;
await page.waitForFunction(() => (window as any).__rae?.getState().snapshot, null, { timeout: 15000 });
if (!(await store<string>("s.snapshot.rootDir")).endsWith("next-app")) throw new Error("next-app's snapshot didn't open");
// …and lets that refresh finish (it starts within a moment of the page), so the snapshot isn't swapped mid-test
for (let t = 0, seen = false; t < 120; t++) {
  const phase = await store<string | undefined>("s.scan?.phase");
  if (phase) seen = true;
  if ((seen && ["typed", "failed", "cancelled"].includes(phase!)) || (!seen && t >= 10)) break;
  await page.waitForTimeout(500);
}
await page
  .waitForFunction(() => !!(window as any).__rae.getState().snapshot?.nodes["components/TodoItem.tsx#TodoItem"], null, { timeout: 15000 })
  .catch(() => {
    throw new Error("the snapshot merged single-declaration files: scan with `--no-merge`");
  });
await page.getByText("Empty diagram").waitFor();
// Adding goes through the Project tree (the canvas's own picker is off: CANVAS_ADD in lib/features.ts).
// The left activity bar: Project and Diff.
await page.getByRole("tab", { name: "Project" }).waitFor();
await page.getByRole("tab", { name: /^Diff/ }).waitFor();
// Rows are dragged onto the canvas (no + on them).
const addFromTree = async (filter: string, id: string) => {
  if (!(await page.locator('input[aria-label="Filter files"]').isVisible())) await page.getByRole("button", { name: "Filter files" }).click();
  await page.locator('input[aria-label="Filter files"]').fill(filter);
  await page.locator(`[role=treeitem][data-id="${id}"]`).dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: 300, y: 200 } });
};
if ((await page.locator(".rae-tree__add").count()) !== 0) fail("tree rows must have no +");
if ((await page.getByLabel("Filter elements").count()) !== 0) fail("the canvas picker must be off");
await page.keyboard.press(" ");
await page.waitForTimeout(200);
if ((await page.getByLabel("Filter elements").count()) !== 0) fail("Space must not open the picker");
await addFromTree("HomePage", "app/page.tsx#HomePage");
// One element dropped is selected: the details panel opens.
await page.locator('.react-flow__node[data-id="app/page.tsx#HomePage"]').waitFor();
await page.getByText("Render tree").first().waitFor({ timeout: 5000 }).catch(() => {});
if ((await page.getByText("Render tree").count()) === 0) fail("details panel did not open");
// A declaration comes with its file (Settings → "Add with their file"): drawn as the file's row.
if ((await page.locator('.react-flow__node-frame[data-id="app/page.tsx"]').count()) !== 1) fail("adding a component must draw it in its file");
if ((await store<string[]>("s.visible")).length !== 2) fail("adding a component must draw it and its file only");

// One level at a time from the node's actions — in the details panel now, none on the node's hover.
const nodeActions = page.getByRole("toolbar", { name: "Node actions" });
await page.locator('.react-flow__node[data-id="app/page.tsx#HomePage"]').hover();
if ((await page.locator('.react-flow__node[data-id="app/page.tsx#HomePage"]').getByRole("button", { name: /^Renders \(/ }).count()) !== 0) fail("the node shows no expand actions on hover");
if ((await page.locator('.react-flow__node[data-id="app/page.tsx#HomePage"]').getByRole("button", { name: "Show the code" }).count()) !== 1) fail("the node's tab shows its code button");
await nodeActions.getByRole("button", { name: /^Renders \(/ }).click();
await page.waitForTimeout(600);
const onCanvas = await store<number>("s.visible.length");
if (!(onCanvas > 2)) fail(`expected expansion to add nodes, got ${onCanvas}`);
if ((await nodeActions.getByRole("button", { name: "Show the render tree" }).count()) + (await store<number>("s.visible.length")) === 0) fail("the render tree should be offered");
if (outDir) await page.screenshot({ path: `${outDir}/smoke.png` });

if ((await page.locator('.react-flow__node[data-id="ext:react"]').count()) !== 0) fail("react should be hidden by default");
// Read-only diagram: no handle can start a connection.
if ((await page.locator(".react-flow__handle.connectable").count()) !== 0) fail("handles must not be connectable");

// A file dropped comes with everything it declares: TodoItem in a frame of its file.
// Folders are nodes of their own: never drawn automatically around files.
await addFromTree("TodoItem", "components/TodoItem.tsx");
await page.locator('.react-flow__node[data-id="components/TodoItem.tsx#TodoItem"]').waitFor({ state: "attached" });
await page.locator('.react-flow__node-frame[data-id="components/TodoItem.tsx"]').waitFor({ state: "attached" });
if ((await page.locator('.react-flow__node[data-id^="dir:"]').count()) !== 0) fail("no folder should be drawn around the file");

const frame = page.locator('.react-flow__node[data-id="components/TodoItem.tsx"]');
const card = page.locator('.react-flow__node[data-id="components/TodoItem.tsx#TodoItem"]');
await page.getByRole("button", { name: "Fit everything" }).click();
await page.waitForTimeout(500);

// A file's only element is placed automatically and can't be dragged: dragging it pans instead.
{
  const f0 = (await frame.boundingBox())!;
  const c0 = (await card.boundingBox())!;
  await page.mouse.move(c0.x + 40, c0.y + 12);
  await page.mouse.down();
  await page.mouse.move(c0.x + 140, c0.y + 80, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const f1 = (await frame.boundingBox())!;
  const c1 = (await card.boundingBox())!;
  if (Math.abs(c1.x - f1.x - (c0.x - f0.x)) > 1 || Math.abs(c1.y - f1.y - (c0.y - f0.y)) > 1) fail("the only element in a file should not move inside it");
  await page.getByRole("button", { name: "Fit everything" }).click();
  await page.waitForTimeout(500);
}

// …and a frame's content area acts as empty canvas: a click there clears the selection.
{
  // (select something first, so there's a selection to clear)
  await card.click();
  await page.getByRole("button", { name: "Fit everything" }).click();
  await page.waitForTimeout(400);
  const room = (await page.locator('.react-flow__node[data-id="components/TodoItem.tsx"] .rae-frame__room').boundingBox())!;
  await page.mouse.click(room.x + 6, room.y + room.height - 5);
  await page.waitForTimeout(200);
  const sel = await page.evaluate(() => (window as unknown as { __rae: { getState: () => { selection: string[] } } }).__rae.getState().selection);
  if (sel.length) fail(`clicking a frame's content should clear the selection, got ${JSON.stringify(sel)}`);
}

// Selecting highlights related nodes and edges; the rest fades.
await card.click();
await page.waitForTimeout(200);
if ((await page.locator(".rae-canvas[data-selection]").count()) !== 1) fail("selection should mark the canvas");
if ((await page.locator(".react-flow__node.rae-related").count()) === 0) fail("selecting should highlight related nodes");

// Right-click: actions and relations (e.g. "Components rendering it"), each listing related
// elements, with "Show all" first (it asks before adding many).
await card.click({ button: "right" });
await page.getByRole("menuitem", { name: /^Components rendering it/ }).hover();
await page.waitForTimeout(300);
if ((await page.getByRole("menuitem", { name: /^Show all|^All shown/ }).count()) === 0) fail("relation menus should offer Show all");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");

// Dragging inside a frame's empty room pans the diagram.
const room = page.locator('.react-flow__node-frame[data-id="components/TodoItem.tsx"] .rae-frame__room').first();
const rb = await room.boundingBox();
const viewport = () => page.evaluate(() => document.querySelector(".react-flow__viewport")!.getAttribute("style"));
if (rb) {
  const v0 = await viewport();
  await page.mouse.move(rb.x + 6, rb.y + 6);
  await page.mouse.down();
  await page.mouse.move(rb.x + 106, rb.y + 56, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  if ((await viewport()) === v0) fail("dragging inside a frame should pan the diagram");
}

// Right-click on the empty canvas opens nothing (quick add is off).
await page.locator(".react-flow__pane").click({ button: "right", position: { x: 30, y: 120 } });
await page.waitForTimeout(200);
if ((await page.getByLabel("Filter elements").count()) !== 0) fail("a right-click on empty space must not open the picker");

// The activity bar: Diff without a comparison says so; the active icon again folds the panel.
await page.getByRole("tab", { name: /^Diff/ }).click();
await page.getByText("Not comparing").waitFor();
await page.getByRole("tab", { name: /^Diff/ }).click();
if (await store<boolean>("s.treeOpen")) fail("the active view's icon should fold the panel");
await page.getByRole("tab", { name: "Project" }).click();
if (!(await store<boolean>("s.treeOpen")) || (await store<string>("s.treeView")) !== "project") fail("Project should open the file tree");

// Delete removes the selection; undo brings it back, redo removes it again.
const count = () => page.locator(".react-flow__node").count();
// Esc clears the selection (clicking a selected node again would let go of it).
await page.keyboard.press("Escape");
await page.waitForTimeout(350); // let any glide settle before clicking
await card.click();
const selected = await page.evaluate(() => (window as unknown as { __rae: { getState: () => { selection: string[] } } }).__rae.getState().selection);
if (!selected.includes("components/TodoItem.tsx#TodoItem")) fail(`clicking the card should select it, got ${JSON.stringify(selected)}`);
const withCard = await count();
await page.keyboard.press("Delete");
await page.waitForTimeout(300);
if ((await count()) >= withCard) fail("Delete should remove the selected node");
await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
await page.waitForTimeout(300);
if ((await count()) !== withCard) fail("undo should restore the removed node");
await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+y");
await page.waitForTimeout(300);
if ((await count()) >= withCard) fail("redo should remove it again");
await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
await page.waitForTimeout(400);

// The diagram is stored: a reload brings back the same elements (compared in the store, since
// only elements in the viewport are rendered).
const drawnIds = () => page.evaluate(() => (window as unknown as { __rae: { getState: () => { visible: string[] } } }).__rae.getState().visible.slice().sort().join(","));
const stored = await drawnIds();
await page.reload();
await page.locator(".react-flow__node").first().waitFor();
await page.waitForTimeout(500);
if ((await drawnIds()) !== stored) fail("diagram not restored after reload");

// Libraries filter: showing react brings it back into relation lists.
await page.getByRole("button", { name: "Settings (⌘,)" }).click();
await page.getByRole("button", { name: "Choose…" }).click();
const dialog = page.getByRole("dialog");
await dialog.getByText("react", { exact: true }).click();
if (!(await dialog.getByRole("checkbox", { name: "react", exact: true }).isChecked())) fail("react checkbox did not toggle on");
await page.keyboard.press("Escape");
// the settings sheet stays docked: it shows the new count
if ((await page.getByText("1 hidden", { exact: true }).count()) !== 1) fail("settings should report 1 hidden library");
// ⌘, closes it
await page.keyboard.press("Meta+Comma");
if ((await page.getByRole("complementary", { name: "Settings" }).count()) !== 0) fail("⌘, should close the settings");

// Opening a project from the UI: the react-app fixture, its path typed in the Open dialog.
const reactApp = new URL("../../fixtures/react-app", import.meta.url).pathname;
await page.getByRole("button", { name: "Open project…" }).click();
await page.getByRole("dialog").getByRole("button", { name: "Edit path" }).click();
await page.getByPlaceholder(/path\/to\/app/).fill(reactApp);
await page.getByRole("dialog").getByRole("button", { name: "Go", exact: true }).click();
if (outDir) await page.screenshot({ path: `${outDir}/scan-modal.png` });
await page.getByRole("dialog").getByRole("button", { name: "Open react-app", exact: true }).click();
// The dialog closes right away; a progress panel over the canvas follows files, then types.
await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 30000 });
await page.getByText("Opened react-app").waitFor({ timeout: 60000 });
if (outDir) await page.screenshot({ path: `${outDir}/scan-done.png` });
const typed = await page.evaluate(() => (window as any).__rae.getState().snapshot.stats.types);
if (!typed) fail("the typed snapshot should replace the structure-only one after the type pass");
const root = await store<string>("s.snapshot.rootDir");
if (!root.endsWith("react-app")) fail(`expected scanned react-app snapshot to be loaded, got "${root}"`);
// The toolbar's View menu: the render stack (no routes here: root components), then back; kept.
const pickView = async (name: string) => {
  await page.getByRole("button", { name: /^View: / }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).click();
};
await pickView("Render stack");
if ((await page.evaluate(() => localStorage.getItem("rae.viewMode"))) !== '"stack"') fail("the view should be kept in localStorage");
await page.locator(".rae-stack__block").first().waitFor();
if ((await page.getByRole("radiogroup", { name: "Component" }).getByRole("radio").count()) === 0) fail("the render stack should offer root components without routes");
// blocks are plain boxes in the diagram's card colours (the kind on the block)
if ((await page.locator(".rae-stack__block[data-kind] > .rae-card").count()) === 0) fail("stack blocks should be drawn in the diagram's card colours");
// a click on a block with something under it zooms into it; the breadcrumb goes back up
const blocksAtTop = await page.locator(".rae-stack__block").count();
const inner = page.locator(".rae-stack__block[title*='click: open it']").first();
if ((await inner.count()) > 0) {
  await inner.click();
  await page.getByRole("navigation", { name: "Zoomed into" }).waitFor();
  if (!(await store<string | undefined>("s.inspectedId ?? s.selectedId"))) fail("a block should show its element's details");
  await page.locator(".rae-stack__crumb").first().click();
  if ((await page.locator(".rae-stack__block").count()) !== blocksAtTop) fail("the breadcrumb should lead back to the whole stack");  // Back steps through the stack's places, not the selection: into the block again, then Back
  await inner.click();
  await page.getByRole("navigation", { name: "Zoomed into" }).waitFor();
  const picked = await store<string | undefined>("s.inspectedId ?? s.selectedId");
  await page.getByRole("toolbar", { name: "Render stack" }).getByRole("button", { name: /^Back/ }).click();
  if ((await page.locator(".rae-stack__block").count()) !== blocksAtTop) fail("Back should return to the whole stack");
  if ((await store<string | undefined>("s.inspectedId ?? s.selectedId")) !== picked) fail("Back in the stack shouldn't change the selection");
  // the browser's own Forward / Back step the stack too (its places are history entries)
  await page.evaluate(() => history.forward());
  await page.getByRole("navigation", { name: "Zoomed into" }).waitFor();
  await page.evaluate(() => history.back());
  await page.getByRole("navigation", { name: "Zoomed into" }).waitFor({ state: "detached" });
}
// the bottom bar scales the stack
const plotWidth = () => page.locator(".rae-stack__plot").evaluate((el) => (el as HTMLElement).offsetWidth);
const before = await plotWidth();
await page.getByRole("toolbar", { name: "Render stack" }).getByRole("button", { name: "Zoom in" }).click();
if (!((await plotWidth()) > before * 1.2)) fail("Zoom in should widen the stack");
if ((await page.getByLabel("Zoom", { exact: true }).textContent()) !== "125%") fail("the zoom should read 125%");
await page.getByRole("toolbar", { name: "Render stack" }).getByRole("button", { name: "Fit the width" }).click();
// a tree click marks its block
const files = page.getByRole("tree", { name: "Files" });
const srcDir = files.locator('[role=treeitem][data-id="dir:src"]');
if ((await srcDir.getAttribute("aria-expanded")) !== "true") await srcDir.click();
await files.locator('[role=treeitem][data-id^="src/App.tsx"]').first().click();
await page.locator('.rae-stack__block[aria-current="true"]').first().waitFor();
// the render tree: the same entry points, as a tree; a row shows its details
await pickView("Render tree");
const rtree = page.getByRole("tree", { name: /^Render tree of/ });
await rtree.getByRole("treeitem").first().waitFor();
await rtree.getByRole("treeitem").nth(1).click();
if (!(await store<string | undefined>("s.inspectedId ?? s.selectedId"))) fail("a render tree row should show its element's details");
await pickView("Diagram");
if ((await page.locator(".rae-view").count()) !== 0) fail("the diagram view should hide the other views");
if (errors.length) fail(`console errors:\n${errors.join("\n")}`);
if (!process.exitCode) console.log(`✔ viewer smoke test passed (${onCanvas} nodes on canvas)`);
await browser.close();
