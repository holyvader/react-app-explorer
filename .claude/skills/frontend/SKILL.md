---
name: frontend
description: General conventions for the viewer app (packages/viewer, Vite + React 19 + zustand) — file layout, state patterns, import rules, snapshot loading, running and testing it headlessly. Use for any change in packages/viewer that isn't specifically about React Flow internals or the design system.
---

# Viewer frontend (`packages/viewer`)

## Layout
```
vite.config.ts / vite-plugin-snapshots.ts   dev API (dir = RAE_SNAPSHOTS):
                        GET /api/snapshots, /api/snapshots/:file · GET /api/fs?path= (folder picker)
                        POST /api/scan {path, types} → spawns `bun packages/scanner/src/cli.ts <path> --out <dir>`
                        (the dev server runs under Node, the scanner needs Bun; RAE_BUN overrides the binary,
                        RAE_BROWSE_ROOT the initial picker folder). Dev-only: it exposes the local filesystem.
src/main.tsx            DesignSystemProvider + App
src/App.tsx             shell: Toolbar, Canvas, DetailsPanel, ScanModal, LibrariesModal, ConfirmExpansion; ⌘K opens the picker
src/components/details/ the details panel's sections: Signature (generics, props, inputs & output), Route (route, cache,
                        middleware), Relations (Uses / Used by, chips), Diff ("In this diff"), CodeRows, codeBox
src/components/canvas/  the canvas's parts (react-flow skill): node / edge pipelines, drag, tooltip, keys, marquee
src/components/agent/   the Claude panel (AgentPanel: docked right like Settings, ⌘J / the toolbar's sparkles; Markdown):
                        the conversation lives in `useAgent` (lib/agent.ts; `reduceAgent` turns AgentEvents into
                        items, tested in test/agent.test.ts). A question's card shows while it waits, then the
                        tool call's line says the answer. A new project starts a new conversation.
                        Claude's changes arrive as `snapshot.diff` with `session` (in memory, on the working tree):
                        the usual overlay / Changes / What it affects / code diffs ("Before Claude" → "Now").
                        Use `isComparison(snapshot)` (lib/diff.ts), not `!!snapshot.diff`, wherever "is this a
                        compare view" matters (Compare button, Refresh, saved diagram key, views).
                        "Ask Claude about this" (node menu, folders too; the whole selection when it's part of it)
                        attaches `AgentRef`s (lib/agentRefs.ts: kind, name, path, lines) as chips; `withRefs` puts
                        them under the message Claude gets. Keep (comparison starts over) / Discard (POST
                        /api/agent/discard: the server puts back what changed since the baseline commit, inside the
                        project, then the project is read again) show after a turn that changed files.
                        Conversations are kept with the project: `loadHistory` on each project opened, saved 0.6 s
                        after a change (flushed before another project loads); New conversation moves the current one
                        to `past` (History tab: list → read-only view, no links). EMPTY_CONVERSATION lists every field
                        (undefined too): a zustand `set` merges, so a field left out would carry over.
src/components/picker/  adding: ExplorationPicker (the tree picker: Space, ⌘K, a right-click on empty space), ElementTree
src/store.ts            zustand store (single source of UI state)
src/graph/              pure graph logic (drawn graph, relations, square layout by relations, placement engine, library filter), no React; tests in test/
src/lib/                pure helpers (api, conditions formatting, editor URLs, kind metadata)
src/lib/agent.ts        Claude Code client (/api/agent): turns as NDJSON AgentEvents, permission answers, stop;
                        `followRefresh` loads a `refresh` event's snapshot into `followSnapshot` (keeps places,
                        drops what's gone, draws what the changed files newly declare; not an undo step)
src/components/         React components
e2e/smoke.ts            headless smoke test (playwright-core)
```

## Import rules (lint-enforced)
- UI comes from `@rae/design-system`, icons from `@rae/design-system/icons`.
- **Never** import `@chakra-ui/*`, `@emotion/*`, `lucide-react` or `@ark-ui/*` in the viewer. `no-restricted-imports` in `.oxlintrc.json` fails the lint. If a component is missing, add it to the design system first (design-system skill).
- Otherwise import only from the viewer's own `src/`, `@rae/schema` (types), `@xyflow/react`, and small libs (`zustand`).
- Hot-path canvas UI (nodes, edges, labels, tooltip, tree rows) is plain HTML + CSS (`components/canvas.css`, `picker/picker.css`) using the design-system token CSS variables. That doesn't break the rule: nothing there imports Chakra.

## State
- **zustand selectors must return stable values**: `useExplorer((s) => s.index?.in.get(id)?.filter(…))`
  returns a fresh array every call and loops forever ("Maximum update depth exceeded"). Select the
  store value and derive with `useMemo`, or return a primitive (a count).
- Read with granular selectors: `useExplorer((s) => s.visible)`. Never select the whole store.
- Call actions via `useExplorer.getState().action` (stable, no re-render), or select them individually.
- Keep derived data in `useMemo` near its use (e.g. the picker tree, relations). Store only the minimal state.
- No `setState` in effects. Derive during render, or update from the event handler.

## Data
- Relation filter: `enabled` groups persist (`rae.relationGroups`, merged over the defaults so new groups start on).
- Switch rows: a label beside a switch is a `SwitchField` (design system) — the whole row is the switch's
  label, so clicking the text or hint toggles it. Never a plain `<Text>` next to a bare `Switch`.
- 3rd-party filter: `excluded` packages (default `react`, `react-dom`) and `hideAllLibraries` live in the store and persist in localStorage. Anything listing nodes or relations must respect it: use `relationFilterOf(state)` or `isFiltered(node, …)`.
- Types come from `@rae/schema`. The snapshot is read-only in the UI.
- Conditions are displayed through `formatCondition`/`summarize` (`src/lib/conditions.ts`). Early-return and ternary-false conditions are negated for display ("rendered when …").
- Persistence: through `lib/settings.ts` only (`readSetting` / `writeSetting`, JSON; `usePersistentState` for a component's own setting; `legacy` maps values stored in older formats), never `localStorage` directly. Everything goes under `rae.*` keys (settings, `rae.lastSnapshot`, each project's diagram `rae.diagram:<rootDir>`, saved 300ms after a change and on `pagehide`). In the desktop app, `syncStorage()` (`src/lib/storage.ts`, awaited in main.tsx **before App, the store and selectionHistory are imported**: main.tsx loads them with dynamic `import()`, because the store reads its settings from localStorage as it loads) restores them from the server's `/api/storage` and mirrors every `rae.*` write back. The app's server gets a new port each launch, so the web view's own localStorage starts empty. Always use `rae.*` keys, or it won't survive a restart.
- Selection history (`src/lib/selectionHistory.ts`, imported in main.tsx): each newly selected node is a `history` entry `{rae: id, i}` (`i` = step index; the first selection replaces the page's entry; a snapshot switch resets to 0). Back/Forward select it again with `addNodes([id], {select, focus})`, so removed nodes come back. Ways in, the same in both apps: the ← → `ControlButton`s in the canvas `Controls` (`useSelectionHistory()` for their disabled state), ⌘[ / ⌘] (handled by the viewer itself, never left to the browser), and the browser's own Back/Forward. The mouse's back/forward buttons are handled only in the desktop app (`serverIsDesktop`): a browser already does it, so handling it there too would step twice.
- Details panel relations: "Uses" comes before "Used by"; "Used by" shows the first `USED_BY_LIMIT` (5) entries in group order, then "Show N more". Each row shows the other end's file path, dimmed and smaller (`2xs`). In "Used by", imported names equal to the viewed node's own name are dropped (a hook's users import the hook).
- "Open in editor" goes through `editorUrl` (`src/lib/editor.ts`): IntelliJ/WebStorm `idea://`/`webstorm://`, VS Code/Cursor/Zed `vscode://file` / `cursor://file` / `zed://file`. The choice persists in localStorage. Only **installed** editors are offered: `GET /api/editors` (both servers, `@rae/scanner/editors`: the OS is asked which app handles each scheme — macOS LaunchServices via JXA, Linux `xdg-mime`, Windows `HKCR\<scheme>`; cached per server run) → store `editors` (`undefined` not asked, `null` unknown = all offered). A stored choice that isn't installed falls back to the first found (not stored). None found: Settings shows a disabled "No editor found" select with an install hint, and the details button and the menu's "Open in editor" are hidden (`canOpenEditor`). A new editor: add its scheme to `EDITOR_SCHEMES` in scanner/src/editors.ts and server.ts, and to `EDITORS` / `editorUrl`.

## Toolbar
- Left, after the mark: the **folder switcher** (`components/FolderSwitcher.tsx`, ⌘O / Ctrl+O anywhere), a button with the open folder's name only (paths are in its popover). Its popover: a search over recently scanned folders (`scannedFolders` in `lib/folders.ts`: the snapshot list grouped by `rootDir`, newest first), the current folder with Rescan, Recent (picking one opens its newest snapshot), Browse for a folder… (the open dialog) and Manage projects…. A pasted path (`looksLikePath`, `~` expanded from known homes by `expandHome`) becomes a "Scan <name>" row: Enter scans it right away with the remembered settings (`scanFolder` in lib/scanJob.ts). ↑↓ Enter move through the rows. Beside it, the open snapshot's date opens a menu of that folder's snapshots + Manage all snapshots…. The Snapshots modal groups by folder (a header per folder with select-all).
- No search box and no Add button in the bar, and no "+" over the canvas: adding goes through ⌘K / Space (the picker opens above the canvas's bottom centre, `.rae-add-anchor`) and a right-click on empty space (quick add). The status bar says so in its middle ("Right-click empty space to add · Space to search"), the empty diagram too.
  **All of that is off behind `CANVAS_ADD` (lib/features.ts, false)**: the picker isn't mounted, Space / ⌘K / a right-click on empty space do nothing, the empty diagram has no "Start exploration"; adding is from the tree only (drag, the picked-rows bar, "Add to diagram"). The status bar and the empty diagram say so. The bar ends with **Open** (the open-project dialog).
- **Wording: the scanner is internal.** Nothing the user reads says scan / scanned / scanner: a project is *opened* ("Open project", "Open frontend", "Opening frontend", "Couldn't open …"), its files are *read* ("12 / 40 read"), the folder switcher *refreshes* it (Refresh, not Rescan), a diff *compares* two commits, a folder holds *elements*. Code names (ScanModal, scanFolder, /api/scan) stay as they are.
- **Projects, the IDE way** (`lib/projects.ts`): opening a project or a branch shows its cached snapshot at once (the newest of that *view*: `viewKey` = working tree / `branch:<name>` / `diff:<base>..<head>`), then reads it again **quietly** (`startScan(…, { quiet })`: no progress card, a small "Updating…" in the bar, the fresh snapshot swapped in only once typed; `load(file, quiet)` shows no loading screen; the diagram is kept per project). After every read the older snapshots of that view are deleted (`pruneOlder`): one per view. On start, the last project is shown and refreshed once (`startupRefreshDone`: effects run twice in dev and a second read would cancel the first). No dates anywhere; **Manage projects…** (folder switcher → `ProjectsModal`) removes projects (all their snapshots).
- **Outdated snapshots** (`isOutdated` in lib/api.ts): a snapshot whose `scanVersion` differs from the server's (`/api/snapshots` → `scanVersion`; none recorded counts as different) was built by an older version of the app. `read(…, quiet)` then runs visibly instead (`ScanState.reason: "outdated"`: "Updating <name>" with a note, the result swapped in at the structure step), and `lib/outdated.ts` (started in App.tsx) catches every other way one lands on screen (a branch, a comparison, a snapshot picked from a menu) once no read is running. Once per project and server version (`wasUpdated`), so a failed or cancelled update, or a dev server whose version is older than the scanner it spawns, never loops.
- **Git** (`components/git/GitControls.tsx`), after the project name, only when the open project is in a repo (`/api/git` on `snapshot.rootDir`, asked again per snapshot): the **branch chip** (checked-out branch, ● uncommitted, or the branch shown with a "latest" tag; its panel: **Fetch** (`POST /api/git/fetch`: fetch --prune), **Update project** (`POST /api/git/pull`: pull --ff-only, refused with uncommitted changes / detached / diverged), Working tree, and every branch under a search — picking one opens its newest commit via `openView` (`latest: <branch>`, read from a temporary copy)) and **Compare** (amber while comparing) — a 780px panel: base branch + "from the merge-base" on top, a search, open pull / merge requests as cards (listed when the panel opens, source remembered per repo: Auto / gh / glab / git) and your checkout + branches; picking one opens the comparison (`startScan` with `diff`), "Stop comparing" re-opens the working tree. The Open project dialog has no git at all.
- The bar is the same with or without a diff. A diff adds the **Git bar** under it (`components/DiffBar.tsx`, amber `diff.changed.subtle`): base ← head (PR / MR link), +added ~changed −removed node counts, the diff view (Off / Overlay / Overlay + code as a `SegmentedControl`) and What it affects.
- **Scripts** (package.json, `lib/scripts.ts` store; components/scripts/): the status bar's "Scripts" button and a chip per running / failed script open the **console** (`ScriptsConsole`, a sheet over the canvas above the status bar: scripts on the left with state and ▶ / ■, the chosen run's output on the right with its local URL, Restart, Stop; Esc closes). ⌘K with `>` lists the scripts (`ScriptCommands`, through `ElementTree`'s `commands` prop); Enter runs one and opens the console on it. Loaded for the open snapshot's `rootDir`. Stop's answer is ignored (the run's end comes on its output stream, often first).
- Under the canvas, a 36px status bar (`CanvasStatusBar` in canvas/CanvasChrome.tsx): the relation filters as one dropdown ("Relations", swatches of the shown ones, "5 of 8", opening upward), then Back / Forward, zoom, Fit, **Re-layout everything** (the diagram's own: not in the toolbar), the minimap switch and the keyboard shortcuts. Back to the diagram from the render stack, it fits the whole diagram (Canvas: `viewMode` → `fitView`).
- It must fit from 1280px up. The view buttons (Folders, Routes, Assets, Libraries) show text only
  from 2080px (`Label`; `aria-label` keeps their names). The brand text shows from 2240px and the
  stats from 2400px. The relation toggles may shrink and scroll sideways. Re-measure after adding
  anything (scrollWidth vs clientWidth at 1280 / 1600 / 1920).

- **Settings** (`components/settings/SettingsModal.tsx`): a dialog (`Modal` with `flush`, a fixed height) opened by the toolbar's settings button or ⌘, (App.tsx), closed by ⌘, again or Esc; `settingsOpen` in the store. On the left a search and the sections as a menu list; on the right the chosen section's settings. Searching lists the matches from every section (each under its name, a count beside each section in the menu). Every option is one entry in its `settings` list (section, label, hint, search keywords, and a switch or a control): a new option is one more entry, grouped and searchable with no other change. Search matches label, hint, keywords and section, and marks the match.
- Text size: Settings → "Text size" scales the toolbar, file tree, details panel and dialogs (not the diagram). New chrome: font sizes from tokens / text styles, or `textPx(n)` for a px size, never a bare `"12px"`; row heights that hold text scale with `--rae-text-scale` too (tree rows). Code laid out to the room it has (`useColumns`) re-measures when it changes.

## Details sidebar & filters
- The details panel minimizes (header button "Minimize the details") to a strip (`DetailsStrip`: open button, the element's tile, its name written down the strip; a click anywhere opens it). `detailsOpen` in the store, kept as `rae.detailsOpen`. The file tree folds the same way (`Panel` collapse).
- Components: one "Props" section (`ComponentProps`): each prop when known one by one, else the parameter's type (`props: ButtonProps`, linked), generics first. No "Output": a component returns an element. Other functions keep "Inputs & output".

## Main views (the toolbar's View menu)
- `viewMode` (store, kept in localStorage `rae.viewMode`): `diagram` (the canvas), `stack` or `tree`, picked from the toolbar's View button beside Settings (`ViewButton` in Toolbar.tsx: the current view's icon, `IconViewDiagram` / `IconViewStack` / `IconRenderTree`, opening a `ContextMenu` with ✓ on the current one). Not in Settings. (A Ledger view existed in 0.1.38; an old stored `"ledger"` reads as the diagram.)
- The render stack is drawn over the canvas (`components/views/`, `.rae-view` absolute over the canvas box); the diagram stays mounted under it, `inert` meanwhile (App.tsx), so nothing of it is lost and nothing of it is reachable.
- **Render stack** (`RenderStackView`, logic in `graph/renderStack.ts`): entry points are the routes with a page (`stackRoots`; a URL served twice gets its `@slot`), else the components no *component* renders (an entry file's `render()` doesn't count). `renderStack` wraps the page in its routes' layouts / templates (root first) and follows `renders` + `invokesAction` (server actions as leaves), library filter applied, capped at `STACK_LIMIT`. First shown: the biggest stack (`biggestRoot`); the pick is `stackRoot` (session).
  - An icicle: a row per level (`ROW` = `SLOT` for the condition + `BLOCK`), width by leaves under a block. **Blocks are plain boxes in the diagram's card colours**: the block carries `data-kind` (the kind's `--k` variables, the palette's tint), a `.rae-card` inside it `data-change` (diff colours from canvas.css), radius 4, no kind shapes (tags, pills, blueprints take room and don't read in an icicle); the states canvas.css scopes to React Flow nodes (hover, selected, diff borders) and its variables (`--line`, `--sel`…) are repeated in views.css. Narrower than `TEXT_MIN` a block has no text. A bar on top where client code starts; a `client` / `shared` chip on wide blocks.
  - **A render condition sits on the link** between parent and child (`.rae-stack__cond` in the slot above the child: `summarize` of the edge's conditions; `{children}` for a layout's page, `calls` for a server action, muted), only where the link is `CHIP_MIN` wide.
  - **Badges**: the project's functions, types and hooks an element uses (`badgesOf`: `invokes` / `usesType` / `usesHook`, in that order), as many as fit, the first shrinking, then "+N"; a click shows that element's details (no zoom). Code / code diff (`CodeActions`, ViewParts.tsx) on blocks wide enough.
  - **Back / Forward walk the stack's places** while it's shown (store `stackPlace` {root, path, shown}, `stackPast` / `stackFuture`, `stackGo` / `stackStep`; chips, drills, the breadcrumb, Esc and tree clicks that move the stack are steps; reset for another project). **The details come back with a place**: `shown` is the element whose details were open there — a store subscription keeps the current place's `shown` up to date while the stack is shown (block, badge, a link in the details…), so a step must move the place *before* changing the selection (a block click: `stackGo` then `showDetails`; the tree: `followInView` before select / inspect); `stackStep` shows that element again (selected if drawn, else inspected) or closes the details. A tree click on something in the part shown (`placeHolds`) or on a folder doesn't move the stack. the bottom bar's ← →, ⌘[ / ⌘], the mouse's buttons **and the browser's own Back / Forward**: each `stackGo` pushes a history entry `{stack: <places behind it>}` (lib/selectionHistory.ts), the selection makes no entries while the stack is shown, and every control goes through `history.back()` / `forward()`; popstate steps `stackStep` to the entry's place (an entry from before the stack's first step = its starting place; further back, the diagram's selections again). On the diagram, Back / Forward pass over stack entries, and the browser's buttons give the same steps as the canvas arrows (a selection after a stack entry pushes an entry of its own, never replaces it). Another place scrolls the stack back to its left / top (a tree click's block is scrolled to after that); the details changing alone don't. Entering the stack records the open details as its starting place's. The selection isn't touched; on the diagram Back / Forward stay the selection's.
  - A click on a block shows its details and zooms into it (the stack from it down; blocks keyed by their path in the whole stack, so they slide into place); a breadcrumb (`Zoomed into`) leads back; the top block or Esc goes up a level. No summary bar: only the entry points (and the breadcrumb / notes) on top.
  - **The bottom bar** (as the diagram's status bar): the hint "Click a block to open it · a badge shows its details · ⌘ scroll to zoom", ← →, then − / % / + / Fit: scales the stack's width (0.5–16×, ⌘ / Ctrl + wheel around the pointer, one step per frame), the box scrolls sideways. **Zoom performance**: the layout is computed once per stack as fractions (`fx`, `fw`) with everything a block shows precomputed (names, chips, badges); blocks are placed in percentages, so a zoom step only changes the plot's width — React renders nothing (the block elements are memoized on the *settled* zoom). The contents (what fits at that width) and the drawn range (blocks within `OVERSCAN` view widths of the view) follow `SETTLE_MS` after the last zoom / scroll.
  - **Place changes are view transitions** (`components/views/stackTransition.ts`: the view registers a runner; `stackTransition(update, morph)` → `document.startViewTransition(() => flushSync(update))`): a drill, the breadcrumb, Esc, the top block, Back / Forward (popstate in lib/selectionHistory.ts). With `morph` (the same entry point) the widest visible blocks (≤ `MORPH_MAX` 48, ≥ `MORPH_MIN` px: each named block is a layer moved every frame) get `view-transition-name: rae-sb-<path>` first and glide; another entry point just crossfades. Off under reduced motion or without the API. **The details change after it has played** (`after` → `t.finished`; Back / Forward: `stackStep(by, false)` then `showPlaceDetails()`), only if the place is still the same: the details panel's render inside the transition stalled its first frame.
  - **Colours**: blocks are neutral like folder nodes whatever the palette (views.css overrides `--k-soft` / `--k-mid` and Tinted's card colours); the kind colours icons and badges. Slivers are not `.rae-card` (canvas.css strips component cards' border and background for their tag): they draw their own box. **A new place resets the zoom to fit** (part of its transition). **The transition is clipped to the stack's box**: while it runs `html.rae-stack-vt` (counted: one can start before the last ends) takes the page out of it (`view-transition-name: none` on the root, the box named `rae-stack-box`) and clips `::view-transition` to the box (`--rae-vt-clip`), so gliding blocks never pass over the details or the bars.
  - **Keeping it fast** (2,200 elements, 700 blocks): `stackRoots` / `renderStack` / `biggestRoot` / `badgesOf` are cached per snapshot and library filter (graph/renderStack.ts `cached`; trees are shared: never mutate them); blocks too narrow for text are one element (`.rae-stack__sliver`, the card's colours on itself); only blocks near the view are drawn (`OVERSCAN` view widths each side, and rows: the visible ones and as many again); the scroll reset on a place change skips `scrollTo` (a forced layout) when it's at the start. Measure with the production build (dev React is ~2× slower).
- A click shows the element's details (`showDetails`: selected when drawn, else inspected), as the file tree does. Tests: `test/views.test.ts`; the smoke test switches views through the View menu, zooms, and follows a tree click.
- **Call tree** (`CallTreeView`, View menu, `viewMode` `calls`; replaced the Render stack in 0.1.42 — a stored `stack` reads as `calls`): what the selected component / hook / function calls (`graph/callTree.ts`: `usesHook` / `invokes` / `invokesAction`), down to its API calls, which end the tree (the API may be another repo or language). "Boundaries only" (default, `rae.callMode`): hooks, server actions and what touches data (API calls, queries, mutations, invalidations) — pure helpers between them fold into one "+N helpers" row, boundaries beneath them lifted; "All calls": every call. An invalidation lists the queries its key prefixes and their readers (the definer's callers). Libraries' hooks and functions it calls are LIB rows (leaves: name, package, line; `hooksUsed` with an external target, `libraryCalls`), React's own left out (`COMMON_LIBS` react / react-dom, `COMMON_HOOKS` useState…). Each element's React context reads (`useContext(X)` / `use(XContext)`, via `contextOfCall`) are CONTEXT rows with their providers (a read through a hook shows under that hook). In this view the left file tree greys out (name only, the why in the tooltip; a changed one keeps its diff colour) what has no call tree — types, declarations calling nothing, files / folders with none (`hasCallTree`, `inactive` on ElementTree). A **file** selected shows each of its declarations that calls something as a group under its name, closed at first (source order; its module-level calls first; the title counts them; no callers section); a **type** (a library, a route… anything that can't call) says there's nothing to show. Selecting something outside the tree re-roots it (file tree, Find, another view); inside, it's only marked; a double-click or a "Called by" row re-roots; a component shows "Rendered by" instead. Find in this view searches every component / hook / function. Each row ends with its call site, `:111` (scanner: `Edge.line` on invokes / usesHook — the first call; a boundary lifted through a helper points into that helper; API calls, context reads, queries their own lines; callers / renderers too): a click opens the caller's code with that line marked and scrolled to (`showCode(id, line)`, `.rae-code-view__line[data-at]`).
- **Render tree** (`RenderTreeView`, View menu, `viewMode` `tree`): **every entry point side by side, no chips** (`renderForest` in graph/renderStack.ts: a Next app's routes, each a route row over its stack; else the files that render the project's components and declare none — `main.tsx`, a router's route files, the unimported first, shown by path; the components no entry reaches, e.g. a React Flow `nodeTypes` map's, in a closed "Not reached from an entry point" branch). Back / Forward, tree-following, badges and diff marks as the stack (`isStackView(mode)` in store.ts is what they share), drawn as an indented tree like the details' "Render tree": a row per element (role, code / diff). **Kept quiet on purpose** (the user chose "only what's new"): **every condition is an amber `when …` pill** (`WhenRow`, the user's pick over plain lines and chips), a branch over what renders when it holds — even a single element (all its conditions on one pill) — folded like any branch; consecutive siblings whose next condition is the same share one pill, the rest of theirs under it (clipped at `COND_MAX`, the whole in the tooltip). Pills start open, and so does any that appears later: the tab keeps the *folded* ones (`foldedByTab`, keys with `~w`); what it uses is counts (ƒN {}N ⚓N, names in the tooltip, all in the details), not badges; the boundary chip only where it differs from the parent's (`ElRow.side`); **a component rendering only libraries' elements is a branch like any other** (the user wants the tree consistent), closed at first (`ElRow.libOnly`), its `<Link />` rows inside), branches open to `OPEN_DEPTH` (a tree of ≤ `OPEN_ALL` elements opens whole), per place. A click shows the details; a double-click, the chevron or → ← open and close; ↑ ↓ move; while comparing a "Changed only" switch (store `treeChangedOnly`, remembered, on by default: only the entry points whose tree holds a changed file — rows, picker, cut badge and Find alike; `treeFileChanges` in renderStack.ts), Expand all (`IconExpandAll`, off on the All tab: every entry point open is thousands of rows) / Collapse all (`IconCollapseAll`) on the right of the always-shown tab bar (no entry-point bar). Where a tree stopped at `STACK_LIMIT`, a "More not listed" line at that deepest point only (`StackNode.cut`), seen only by who opens that far. A pick from the row / ƒ {} ⚓ menus opens a collapsed details panel. A tree click opens the branches down to the element and scrolls to it.
- **The tree follows into the stack**: a tree row click first calls `followInView` (components/views/follow.ts) → store `focusInView(id, stackRoot?, move?)` (`viewFocus {id, n}`): in the part shown already (`placeHolds`) it's only marked; else an entry point holding it (`rootHolding`: the route itself, the one shown if it holds it, else the first; a file = its declarations, `targetsOf`), its blocks marked and scrolled to, or a note that no route renders it.
- **Render tree top-level rows** (entry points, "not reached" roots) carry one pill per change kind while comparing: the changed *files* their tree draws on (`A 8`, `M 2`, files in the tooltip). A changed row's diff bar has a straight left edge.
- **Every view marks a changed element by its name in the diff colour and its A / M / D letter** (render tree rows, stack blocks, cards) — from the first version of any new view.
- **Stack and tree place JSX where React renders it** (`computeStack` in graph/renderStack.ts): JSX written inside another of the project's components (`children`, or a prop: `<Surface switcher={<ViewSwitch />}>`) sits under that component, not under the one that wrote it — **at the receiver's `{switcher}` slot** (`JsxNode.slot`, scanned), among its own render, maybe inside another element it renders (`<TopBar>{header}</TopBar>`: the slot handed on, followed through any number of components via `Fills` / `Given`). Such a node carries `handedAs` (`[{ uid, prop }]`, from where it was written inward; the receiver has `uid`); what the receiver never renders visibly that the scan can follow comes after its own elements. Library wrappers don't take it.
- **Render helpers count as rendering**: a component calling a function that returns JSX (`sections()`, and the functions it calls) gets that JSX as its own children in the stack and tree (`helperRenders`), and such JSX doesn't make a stack root.
- **JSX resolved only to a file** (a context's `<X.Provider>`, a constant: no component node) is split by tag like a library: `<ChangeMarksContext.Provider />` with a file chip, never a bare `x.ts`; Find matches tags too.
- **Library elements by their tag**: a library is one graph node per package, so `computeStack` makes one child per JSX tag the parent writes from it (`StackNode.tag`, from its `renderTree`; conditions per tag). The tree and stack show `<Link />` with the package as a chip / role. No JSX (e.g. `wrapComponent(Provider)`): the package alone, as before.
- **Tabs** (the user chose tabs over re-rooting): right-click → "Open in new tab" / "Close its tab" (`pinTreeStart` / `unpinTreeStart`; store `treePins`, per project `rootDir`, remembered; `treeTab` the tab shown). The tab bar is always shown (All + each tab: its name, the diff letter when it changed, ✕ or a middle click closes it; no pin icons); a tab is `pinnedTree` (renderStack.ts: its first place in the forest, so its call's handed JSX is there; else its own render). Each tab keeps its own open rows, folded pills and "renders itself" toggles; Find, Expand all and Collapse all stay inside it; a tree click on something outside it goes back to All.
- **A component handed JSX** (`StackNode.uid`) shows what it was handed — always, never folded as props — **in the order it renders it** (lifted out of its own render: `handedTo`), open by default at any depth. **"renders itself"** (a button by its name, only when it renders something of its own besides; per tab `ownShown`): on, its own render is drawn around what it was handed — each piece where it renders it — own rows tinted and marked `own` (`ElRow.own`, a pill too); off again hides them. Routes are never split. (Replaces the old "As written" switch and its popup.)
- **A prop-passed element** shows the prop's name as a badge before its name (`header <Header />`, code colours; `children` too; the first of `handedAs`: where it was written; a layout's page `via: children`; TanStack's route wrapper / pending components by their prop condition) — so the parent's content never reads as the component's own implementation; the prop never appears in condition text (the views filter `prop` conditions out).
- **Stack and tree menus** (`views/viewMenu.tsx`): right-click an element for its details, its code, all of its file's code, both diffs when changed, the editor, its path, Claude. The tree's ƒ / {} / ⚓ counts are buttons: a menu of what they stand for, a pick shows its details. Menu actions opening a dialog run a tick later (`later`): opened in the menu's click, the dialog closes at once.
- **Find (⌘F / Ctrl+F)**: `views/ViewFind.tsx` in the main area searches the view shown (the diagram's drawn elements; the stack's entry point; every tree entry, folded rows too) and goes to a match (diagram: select + center; stack / tree: details + `followInView`); `CodeFind.tsx` in the code dialog searches its code lines (both tabs), a match may span token spans. Marks use the CSS Custom Highlight API (`lib/findText.ts`, `::highlight(rae-find)` / `rae-find-current` in `findBar.css`): no DOM changes, repainted on mutations.
- **Every action is view-aware** (the user's standing rule): the left file tree's right-click menu is the diagram's (add, expand, routes) only on the diagram, else the view's own (`treeMenuEntries` → `viewMenuEntries`, with `pinEntry` "Pin as a start" in the render tree); rows drag / ⌘-pick onto the canvas and "Show on canvas" only on the diagram (`canAdd`); a row click selects on the canvas only on the diagram. New actions get the same gate from the start.
- **The details are view-aware.** The diagram's actions (Add to diagram, Center on canvas, the route chain, the expand buttons / `NodeActionBar`, a folder's parent-folder button) show only while `viewMode` is `diagram`. Links in the details (chips, relation rows, render-tree tags, a folder's files) go through `openLinked` (views/follow.ts): on the diagram it adds and selects; in the stack or tree it opens the details and takes the view there. The code dialog's button becomes "Show in the view". A new detail action that adds to or moves the canvas gets the same gate.
- **Following file changes** (`lib/watch.ts`, started once in App.tsx; Settings → Project → "Follow file changes", store `watchFiles`, on by default): while the working tree, or a comparison with uncommitted changes, is on screen, a `/api/watch` stream (both servers) reports batches of changed files and the project is re-read with `read(dir, settings, quiet)` — the extract cache re-parses only those files. It never cancels a read already running (it waits, then reads once for everything changed meanwhile); a branch or commit comparison isn't watched. Reconnects after the stream ends.
- **TanStack Router apps** (`tanstackForest` in renderStack.ts): the render tree is one tree — entry files (not route files; any render counts) with the root route under their `<RouterProvider />`, each route row (its id, URL beside) over its component (an HOC `wrapper` around it, the page as `{component}`), its child routes inside that component's `<Outlet />` (`StackOptions.slots`), pending / error / not-found components badged by role; no RouterProvider → root routes on top. The stack's routes are the TanStack pages with their layout chain. A component reached again with handed JSX (a compound's part, `<AppShell.Main>`) shows only that content, by its tag (`StackNode.tag`).
- **Comparing** (with the diff view on): blocks take the cards' diff colours with a **2px** border (1.5px rounds to 1 on a 1× screen) and an A / M / D letter by the name (`.rae-stack__change`; removed: name struck through); the Git bar above says what's compared. Condition chips are in the renders relation's colour, never amber / green / red (those mean a diff's changes).

## File tree (left)
- **Activity bar** (`components/ActivityBar.tsx`, 40px, left of the tree, VS Code style; `role=tab`s "Project" and "Diff…"): store `treeView` (`project` | `diff`, `setTreeView` opens the panel). Diff shows the Changes tree (a badge with the changed-element count) and turns the diff overlay on; without a comparison it says "Not comparing". The active icon again folds the panel (`collapse.width: 0`, no strip). Opening a comparison switches to Diff, leaving one to Project.
- `components/FileTree.tsx`: the scanned model (`buildTree`) in `ElementTree` mode "browse", in a `Panel` with `resize.side = "left"`. Collapsible to a thin strip; open state and width in the store (`treeOpen` / `treeWidth`, `rae.treeOpen` / `rae.treeWidth`).
- A row click shows its details. A file row it opens and never closes (only the chevron or ← does); a folder it opens / closes. The rule for every `ElementTree` in browse mode: the Project and Diff panels, the code dialog's tree. On the diagram: selected and centred there. Not on it: `select(undefined)` then `inspect(id)` (store `inspectedId`): the diagram selection is cleared and the details panel shows it, with an **"Add to diagram"** button first (elements and folders). Any selection change clears `inspectedId`; closing the details of an inspected element goes back to the selection. Rows have no + : adding is by dragging rows onto the canvas, the picked-rows bar, or the details' "Add to diagram". Rows on the diagram are bold; the shown one is tinted and revealed (its folders opened, scrolled into view). Locate rows in tests by `[data-id="<node id>"]` (folders `dir:<path>`).
- Its filter box is "Filter files" and the tree "Files", so they don't clash with the picker's "Filter elements". Under every `ElementTree` filter box, kind chips ("Filter by kind": a click shows only that kind, again all, ⇧-click combines; `visibleRows(…, accept)`).
- Adding a declaration adds its file too (`addNodes` → `withFiles`, lib/diff.ts), so it's drawn as that file's row; Settings → "Add with their file" (`addWithFile`, `rae.addWithFile`, on by default) turns it off, and a declaration whose file isn't drawn then gets a "Show its file" button and menu entry (`can.file`, `fileOf`).
- Adding many: ⌘-click picks a row, ⇧-click the run from the last one picked (`picked` / `onPick` on ElementTree, held by FileTree; tinted `data-picked`); a bar at the panel's foot reads "N selected · Clear · Add to canvas ⏎" (⏎ adds, Esc lets go; through `requestAdd`). Rows drag onto the canvas (`TREE_DRAG_TYPE` in lib/treeDrag.ts, a "+N" ghost; picked ones together), dropped where they land. A dropped (or picked-and-added) folder or file comes with everything inside it (`withContents` in graph/folder.ts: a folder's files and declarations all the way down, a file's declarations; filtered libraries left out), through `requestAdd`. Tree rows are `all: unset`, so draggable ones put `-webkit-user-drag: element` back.
- Right-click on a row: `treeMenuEntries` (components/treeMenu.tsx): Add to the diagram / Add with its file, or Show on the diagram, then the canvas node menu's actions, then the routes (all, or the ones the diff affects in the Changes view).
- Big files (Settings → Code health: lines > 300 or components + hooks + functions > 15; `bigFile` in the store, `lib/bigFile.ts`): a red "big" chip on file frames, file cards and tree rows, the numbers in its tooltip. Line counts come from the scanner (`GraphNode.lines`, files only).
- The sidebar is resizable (`Panel resize`, a drag handle on its left edge; double-click resets).
  Its width is `sidebarWidth` in the store, kept in localStorage `rae.sidebarWidth`.
- Hooks in details and tooltips: only **custom hooks** (`hooksUsed` resolving to a project `hook` node)
  by name, as chips that open the hook (×N when called more than once). React's and libraries' hooks
  and their argument and return types are left out; a hook's own details lead with its Inputs & output.
- Generics: a `Generics` block (type parameters `T extends X = D`, and interface `Extends`) is its own
  section for types and sits at the top of Inputs & output for functions; the canvas tooltip shows it too.
- Inputs & output (`Signature`): Inputs (one parameter per row) and Output, without the element's
  name. Object types are laid out over lines by `formatType` (lib/typeText.ts; `TypeText pretty`),
  and tooltips always show that layout. The scanner keeps type text up to 1000 chars (`MAX_TYPE`).
- Uses / Used by are grouped by the other end's kind, most important first (`GROUP_ORDER`:
  components, server actions, hooks, functions, types, files, libraries).
- Types render through `TypeText`. Hovering shows a tooltip with the whole type plus the definitions
  of the project types it names (primitive-only types — `string`, `number | undefined`, literals: `isPrimitiveType` in lib/typeText.ts — get no tooltip); the names are links that add the type (`node.typeRefs`, falling
  back to a unique type node of that name). A type node's details show its definition.
- Assets (`asset` modules, old `asset:` externals) are hidden unless the toolbar's Assets toggle is
  on (`showAssets`, localStorage `rae.showAssets`): `isFiltered` applies everywhere the library
  filter does.
- Open in editor: `openInEditor(url)`. In a browser it follows the editor's URL scheme; in the
  desktop app (`serverIsDesktop`, from the snapshot list's `desktop: true`) it POSTs `/api/open`,
  and the server opens only editor schemes with the OS. Errors go to `notify()` (a notice over the
  canvas): `alert()` doesn't work in the app's web view.

## Scanning from the UI
- `lib/scanJob.ts` `startScan` reads the NDJSON stream into the store's `scan` state, so it outlives
  the dialog. `cancelScan` aborts the request, and the server then stops parsing or kills the type
  checker. `ScanModal` only starts the scan and closes at once: nothing blocks while it runs.
- `ScanProgress` (a panel over the canvas) covers the whole scan with real counts. Files: scanned /
  found and left; the total grows while imports are followed. Types: a timer while TypeScript loads
  the project (`loading`, no per-file count), then typed / total and left. It has a Cancel button.
- When the structure snapshot is written it loads; when the typed snapshot lands, `updateSnapshot`
  swaps it in place and keeps the diagram. It's applied even if it arrives before the structure
  snapshot finished loading. A cancelled scan keeps its structure snapshot (untyped).
- `SnapshotsModal` (toolbar ⟲ "Manage snapshots…") deletes snapshots via `DELETE /api/snapshots/`
  `{files}` (both servers; the running scan's file is refused with 409). Deleting the loaded one loads
  the newest left, or `unloadSnapshot()`.
- Scanner side: `scanStructure` + `addTypes` (scan.ts); `scan()` still does both for the CLI/tests.
  `signal` cancels; `onCount(stage, done, total, loading?)` feeds the progress.

## Same behaviour in the web app and the desktop app
The viewer runs in two hosts: Chrome/any browser on the Vite dev server (`bun run dev`, 5173) and the desktop app, an **Electron** window (bundled Chromium) on the Bun sidecar (production build). Every feature must behave the same in both, and in Safari (WebKit) too. Design for the desktop app's limits:
- **No browser UI** in the app: no Back/Forward buttons, address bar, browser shortcuts or dev tools. Anything users would do with the browser needs an in-app control (e.g. the ← → history buttons; ⌘[ / ⌘] handled in JS for both apps).
- **New origin every launch** (the sidecar uses `--port 0`): localStorage, sessionStorage, IndexedDB and cookies start empty. Keep state in `rae.*` localStorage keys only: `syncStorage()` mirrors exactly those to the server (`/api/storage`).
- **A sandboxed page**: no `alert`/`confirm`/`prompt` (use `Notice`/modals); other apps' URL schemes go through the server (`openInEditor` → `/api/open`; the window itself stays on the sidecar and only opens http(s) links in the browser); mouse back/forward buttons don't navigate (the viewer handles them in the desktop app). No dev tools in release builds; from source (`bun run desktop:dev`) Develop → Web Inspector (⌥⌘I).
- **WebKit (Safari) still matters**: an opacity/transform *transition* on canvas nodes rasterises them blurry under the zoom there (`:root[data-webkit]` turns those transitions off). The app was a WebKit web view (Tauri) until 0.1.33.
- **The production build has no `window.__rae`**: desktop-only paths (`serverIsDesktop`) can only be tested through the UI.

**Verify in both** before calling a UI change done:
1. Chromium against the Vite test server on 5199 (see "Test headlessly").
2. The real sidecar and the production build, the closest thing to the app that can be scripted (macOS Accessibility is off, so the real app's window can't be driven) — Chromium for the app, WebKit for Safari:
```bash
S=<scratch dir>; (cd packages/viewer && node_modules/.bin/vite build --outDir $S/vdist --emptyOutDir)
mkdir -p $S/store/snapshots && cp <snapshots>/* $S/store/snapshots/
bun packages/server/src/server.ts --port 0 --snapshots $S/store/snapshots --static $S/vdist   # prints RAE_SERVER_URL
# Playwright: chromium.launch() (or webkit) → goto that URL
# (once: `playwright-core install webkit`). Add nodes through the UI: Add → click the item → Done.
```
Restart the server (a new port) with a fresh browser context to check that state survives a relaunch. Then, after `bun run desktop:build`, open the real app (`open -n …/React App Explorer.app`) and probe its sidecar with curl for anything server-side.

## Run
- The packaged desktop app serves this viewer from a Bun sidecar with the same `/api/*` endpoints as the Vite plugin; keep both in sync (see the `desktop` skill).
```bash
bun run scan <path-to-app>                                 # writes <app>/.explorer/snapshots
RAE_SNAPSHOTS=<app>/.explorer/snapshots bun run dev        # http://localhost:5173
bun run build && tsc -p packages/viewer --noEmit && bun run lint
```

## Test headlessly
```bash
bun run scan packages/fixtures/next-app
# Dedicated port + PID: the user may have their own `bun run dev` running.
# RAE_SNAPSHOTS is relative to the repo root (vite-plugin-snapshots.ts), not to where vite runs
(cd packages/viewer && RAE_SNAPSHOTS=packages/fixtures/next-app/.explorer/snapshots node_modules/.bin/vite --port 5199 --strictPort > /tmp/rae-test.log 2>&1 & echo $! > /tmp/rae-test.pid)
PW_CHROMIUM_PATH=~/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-arm64/chrome-headless-shell \
  bun --cwd packages/viewer e2e [screenshotDir]
```
Canvas performance with thousands of nodes: `bun packages/viewer/e2e/benchSnapshot.ts <scan dir> <out dir> <copies>` (a scan copied N times; 4 copies of `packages/viewer` ≈ 2,800 nodes), a test server on `<out dir>`, then `bun --cwd packages/viewer bench [chromium|webkit] [snapshot file] [screenshot dir]` (see the react-flow skill, "Level of detail"). Dev-mode React: compare runs with each other, not with the packaged app.
Afterwards stop **only that server**: `kill "$(cat /tmp/rae-test.pid)"`. Never `pkill -f "bun --filter @rae/viewer dev"` or `pkill -f vite`: that pattern matches the user's own `bun run dev` and kills their server.
Pass a screenshot dir and look at the PNG to check layout visually. In dev, `window.__rae` is the zustand store: tests can call `__rae.getState().addNodes([...])` to build big canvases, and you can profile with CDP `Profiler.*` through `page.context().newCDPSession(page)`. Extend `e2e/smoke.ts` when adding user flows. Use accessible names (`getByRole(..., { name })`); every icon button has a label through `ActionIconButton`.

## Diff snapshots (`snapshot.diff`, lib/diff.ts)
- `normalizeSnapshot` → `applyDiff`: the diff's removed nodes and edges go into the graph as **ghosts**
  (`isGhost`, `edgeChange` via WeakSets/WeakMaps — no extra fields on schema objects); added edges are marked.
- The toolbar's **Diff** select, beside the diff chip (`DiffMode` off / overlay / code = `diffOverlay` + `diffCode`; `setDiffMode`, `rae.diffCode`). "Overlay + code": the node tooltip of a changed element is one 520px column (`TipDiff`, components/TipDiff.tsx; `showsTipDiff` in lib/nodeDiff.ts): its name / caption / path with the change, −/+ and the dialog button, then its signature as one line of code (`SignatureLine`, a parameter per line past 58 characters), then its changed lines only (runs apart, no unchanged context) from `useNodeDiff`, a footer toggling all lines, and a button opening `NodeCodeDialog` on its Diff tab (held by Canvas via the store's `codeView` / `showCodeDiff`, so it outlives the tooltip; cards have the same action). The code dialog shows a declaration's own lines and a file all of it (`isWholeFile`), on both tabs, with no switch: the file is one click away (the dialog's tree, the "in" chip).
- Scan dialog (`ScanModal.tsx`): the folder you're in is the target (no "use this folder" step); a breadcrumb (click a part, or "Edit path" to type / paste one), a line saying whether it's a project (`markers`), folder rows marked Next.js / Project (`entries[].project` from the fs listing), a file row picked as the entry file. The footer says "Will scan <path>" and the button "Scan <name>". In a git repo with origin: "Latest from origin/<default>" (remembered per repo, `rae.scanLatest:<root>`; not with Compare).
- In this diff: a component whose props come from a named type on both sides (`propsTypeName` in lib/diff.ts) lists "props type changed · N properties" as the type's name (`interface ButtonProps`, hover = its declaration) with the property changes on demand.
- Node tooltip: white (`bg.panel`) in light mode. Type names in it (inputs, output, props, the signature) are links (`TipType`, resolved by `targetOf` in lib/typeTargets.ts): hovered, a card shows the declaration (portalled: the tooltip is transformed); clicked, `addNodes` draws it if needed, selects and centres it.
- Types show no server / client boundary (`boundaryOf` in lib/boundary.ts: cards, tooltip, details); they're erased at build time.
- The **diff overlay** (`diffOverlay` in the store) shows changes; off, `LibraryFilter.hideRemoved`
  hides ghosts everywhere (canvas, tree, relations) through `isFiltered` / `drawnGraph` / `isChildEdge`.
  Components get the filter from `useRelationFilter()` (store.ts; `{ allGroups: true }` for whole-model lists), which includes `diffOverlay`; outside React, `relationFilterOf(state)`. Assets the diff touched (`isChangedAsset`) show with
  the overlay on even while the Assets toggle is off, and `changesToShow` includes them.
- Canvas: node data `change` → `data-change` on `.rae-card` / `.rae-frame` + the A/M/D `.rae-change` corner
  badge; edges get `rae-edge--added|removed`. Colours: `diff.{added,changed,removed}.{solid,subtle,fg}` tokens
  (green / amber / red; blue stays selection's).
- A diff opens with `changesToShow` (declarations first, each with its file and — for a route's file — its route, so it's drawn in the route's frame; then changed files, then changed routes) unless its diagram was saved, up to `confirmAbove` (Settings; a notice says how many are left out). "Show on canvas" (Changes panel) and the impact summary add all of them (`showChanges(true)`, through `requestAdd`, asking first);
  diagrams are stored per diff (`rae.diagram:<root>@<base>..<head>`).
- Files panel: the Changes view (`ChangesList`: counts + "Show on canvas" over `ElementTree changesOnly` — the
  tree pruned by `changesTree` to changed elements and files git lists, with their folders, all opened at
  first; files show git's `+a −d`, unchanged files holding changes a dot; `+` adds a row not on the diagram).
  The full tree marks rows A/M/D and folders holding changes. Details: "In this diff" (`describeChange`
  over `diff.before`; the first 5 changes, then "Show more"; type changes only when both sides have a
  type — the base is compared untyped). Its code-diff button opens `NodeCodeDialog` on its Diff tab (`NodeDiffView`): both versions from
  `GET /api/git/source?path&sha&file` (`git show`, or the working tree; paths must stay in the repo),
  a declaration's lines (loc → endLine) or the whole file (modules, merged files), `lib/lineDiff.ts`
  (prefix/suffix + capped LCS; lines compared without whitespace, same lines shown as the head has them,
  the base's text in `was`), split or inline (remembered: `rae.codeDiffMode`), unchanged runs folded.
  Toolbar: the `base ← head` chip.
- Scan dialog: `CompareOptions` (shown when the folder is in a git repo): base branch, what to compare — both
  `SearchSelect`s (design system: a filterable, grouped Combobox), branches grouped by prefix (`lib/branches.ts`:
  plain names, then `feat/`, `fix/`…, then remotes), listed requests by their branch's prefix
  (the checkout, a branch, or a PR / MR listed on demand by "PRs / MRs"), from the merge-base or the
  base's tip; warns when the checkout is dirty. It sends `diff` with the scan (`ScanSettings.diff`).
  "PRs / MRs" picks the source (Auto — default —, git, GitHub CLI, GitLab CLI; remembered per repo in
  `rae.requestSource:<root>`); listed requests pre-select the newest and set Base to its target branch.
  The toolbar's `DiffChip` shows `#12 title` and an open-on-GitHub/GitLab button (`openRequestPage`).
- Try it: `bun run scan packages/viewer --base <ref> --head <ref> --out <dir>` and a dev server with
  `RAE_SNAPSHOTS=<dir>`; swap base and head (`--against-tip`) for removals to look at.

## Review comments (lib/review.ts, components/review/)
- A diff opened from a pull / merge request (`diff.head.request`) reads its line threads once: `GET /api/git/review?path&provider&number&url` (both servers; `gitReviewThreads` in scanner/src/gitApi.ts through `gh api graphql` / `glab api …/discussions`, logged in; paths made relative to the opened folder). Read-only: no replying or resolving.
- `placeThreads` puts each on the innermost declaration whose lines hold it (head side, not outdated), else its file; `useReview` (its own zustand store) keeps `threads` and `byNode`, reloaded when the snapshot changes.
- Canvas: `ReviewBadge` on rows, cards and file headers (node data `review`: a file counts its undrawn declarations' too), amber while any is unresolved, green outline once all are; a click opens `ReviewPopover`. The Git bar shows the count, or why they couldn't be read.
- Code diff (`NodeDiffView`, the code dialog's Diff tab): each thread under its line (`new:<line>` / `old:<line>`; in split view under its side), lines with threads never folded; this element's others (outdated, base side, outside the lines shown) above the code.

## Code and type text (lib/syntax.ts, components/Code.tsx, TypeText.tsx)
- `layoutType(text, { width, start, flat })`: a checker-printed type laid out like an editor — one line
  when it fits, else objects / parameter lists broken one entry per line, a lone object hugging its
  brackets (`Promise<{`…`}>`), unions of 3+ simple members one `| member` per line; a member's value
  is laid out after its `name:`. `x?: T | undefined` → `x?: T` (optional members and parameters only).
  `optional: true` does the same for an optional prop / parameter's type shown on its own row.
  `layoutDefinition(text, width)`: a definition as written, each too-long member / one-line alias laid
  out like a type under its member (comments, lines that fit and written `| undefined` kept).
  `lexSource(text)`: TS / TSX as written (comments, strings and template literals across lines, JSX
  tags / attributes, calls, keywords) — definitions, default values, render-tree props, the code diff.
- Details sections are `Section`s: their open / closed state is remembered per title, for every element.
  "In this diff" starts collapsed; its header shows the lines removed / added in the element's code
  (`−0/+2`), from `lib/nodeDiff.ts` — the same diff (and fetch, cached per snapshot) as the code diff
  dialog (`useNodeDiff`, `sidesOf`, `linesOf`).
- Uses / Used by leave out what other sections list: `declares` (Declares; the "in <file>" chip),
  `renders` (Renders), `usesHook` to the project's hooks (Custom hooks), `routeFile` and the route's
  middleware (Route).
  Type changes are compared as displayed (flat layout, optional `| undefined` dropped), so the
  `| undefined` TypeScript adds on one side only isn't a change.
- "In this diff" lists only the signature: props / parameters added, removed or changed (type or
  optionality; `name?: type` past / current) and the return type (`signatureChanges` in lib/diff.ts),
  as `−` / `+` rows (`ChangeRow`). Everything else (body, boundary, role, definition text) is the
  code diff dialog's. No signature change: "Same signature: the code diff shows what changed."
  With `diff.annotations`, types are compared (and shown) as written: same annotation = no change, even
  when the checker prints it differently; annotated on one side only = a change; inferred on both = left
  to the code diff. Older diffs fall back to the checker's types. Same return type but other returned
  code (`signature.returnHash`, from the scanner) → "return value changed": one `~` row on amber.
- Token kinds → `.rae-tok--*` classes in `syntax.css` (syntax.* colours). `CodeLines`, `TypeCode`
  (laid out, no links), `SourceCode`.
- `TypeText` lays itself out to the room it has: `useCodeColumns` (lib/useColumns.ts) measures from its
  left edge to its row's right edge and re-measures on resize and when web fonts load. The character
  width comes from the font's parts — Chrome leaves the `font` shorthand empty here.
- Types come untruncated from the scanner (`TypeFormatFlags.NoTruncation`, capped at 2000 characters).
- Types shown: the annotation as written when the code has one (`shownType` / `shownReturn` in
  lib/typeText.ts: `written ?? type`, `returnWritten ?? returnType`) — `rule: DesignedRuleInput`,
  `ReactElement[]` — else what the checker inferred.
- Folding (`FoldRule` in lib/syntax.ts): object groups get stable ids (`numberGroups`); folded ones
  print `{…N}` (`fold` token), open ones' `{` carries `unfold`. TypeText: nested objects that'd take
  several lines fold by default (definitions: a member's object that doesn't fit); clicks toggle per
  object. Tooltips (`TypeCode`, `DefinitionCode`): `FIRST_LEVEL`, no toggles.
- **Opening a project, safely:** `startScan` owns the progress state only while it is the newest read (`mine()`); a superseded read changes nothing and loads nothing. It returns `{ file, ok }` (`ok`: complete, typed when asked, type pass not failed): only then are older snapshots pruned. A server still winding down a cancelled read answers 409: `runScan` asks again for ~6 s. A quiet refresh loads its result only while the same project and view are on screen (`stillShowing`), and only if typed. App's `load` drops a fetch overtaken by a newer one. Refresh while comparing re-runs that comparison (`diffRequestOf`). Index entries record their view (`kind`, a comparison's `worktree` / `against`); old ones are upgraded from their snapshot when listed (`upgradeIndex`); one that can't be placed is a view of its own (`unknown:<file>`), never pruned as the working tree.
- **Progress:** one bar (`ScanProgress`): files fill the first half, types the second; the text names the step. Type info is always read (no option in the Open dialog).
- **Layout:** the canvas's full layouts go through the worker's `"canvas"` channel: a newer one restarts the worker (the old search can't be stopped midway), the old one is rejected (`Superseded`); a result for a graph no longer current is neither placed nor fitted. A drag starting mid-glide sends the gliding nodes straight to their targets.
