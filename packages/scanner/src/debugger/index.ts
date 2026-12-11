import type { DebugBinding, DebugBreakpoint, DebugConsoleEntry, DebugEvent, DebugFrame, DebugPaused, DebugStatus, LiveValue } from "@rae/schema";
import { previews } from "../preview/proxy.ts";
import { browserSocketUrl, Cdp, type CdpEvent, socketTransport, type Transport } from "./cdp.ts";

/*
 * The live preview's debugger (option B): the page in the preview's frame, through the Chrome
 * DevTools Protocol. Breakpoints are kept on source lines (project paths, from the Code view's
 * gutter) and bound in each script the page loads, through its source map (the preview proxy's
 * resolver); a script loaded again (HMR, a reload) is bound again. A pause sends its call stack
 * mapped back to the sources, with scopes fetched as they're opened. Console output (the page's own
 * and logpoints', told apart) is relayed too. One debugger per host process; the viewer drives it
 * with `debugRequest` (POST /api/debug) and hears it through `followDebug` (GET /api/debug/events).
 *
 * Where the browser is: the desktop app hands its own window's debugger in (`setTransport`, a pipe
 * from Electron's main process); otherwise `RAE_CDP` names a browser's debugging port (a Chrome
 * started with --remote-debugging-port, the headless tests). The preview runs on another site than
 * the viewer (proxy.ts), so it's a frame target of its own: pausing it leaves the viewer running.
 */

/** A logpoint's mark, first in its console.log: the console entry is the logpoint's, not the page's. */
const LOGPOINT = "⁣rae-lp:";
const CONSOLE_MAX = 1000;
/** Scripts stepping never stops in (regexes on their URLs). */
export const BLACKBOX = ["/node_modules/", "/\\.vite/deps/", "/@vite/", "/@react-refresh", "/_next/static/chunks/(webpack|framework|main)", "__rae_preview"];
/** What a pause hands out (scope objects, evaluated values): let go on resume, so the page can free them. */
const PAUSE_GROUP = "rae-pause";

type Listener = (e: DebugEvent) => void;

let transportFactory: (() => Promise<Transport>) | undefined;
const fromEnv = process.env.RAE_CDP;
if (fromEnv) transportFactory = async () => socketTransport(await browserSocketUrl(fromEnv));

/** The desktop app's window debugger (main process ↔ sidecar pipe). */
export function setTransport(make: () => Promise<Transport>) {
  transportFactory = make;
  // a connection through the last one is let go
  (globalThis as { __raeDebugger?: { reset?: () => void } }).__raeDebugger?.reset?.();
}

interface Script {
  url: string;
  /** CDP breakpoint ids per breakpoint id bound in it. */
  bound: Map<string, string>;
}

class Debugger {
  private cdp: Cdp | undefined;
  private connecting: Promise<Cdp> | undefined;
  private session: string | undefined;
  private target: string | undefined;
  private preview: string | undefined;
  private scripts = new Map<string, Script>();
  /** Every script's URL by id (the page's own and its libraries'). */
  private urls = new Map<string, string>();
  private breakpoints: DebugBreakpoint[] = [];
  private bindings = new Map<string, DebugBinding>();
  /** CDP breakpoint id → ours. */
  private byCdp = new Map<string, string>();
  private paused: DebugPaused | undefined;
  private pauseOnExceptions: DebugStatus["pauseOnExceptions"] = "none";
  private listeners = new Set<Listener>();
  private console: DebugConsoleEntry[] = [];
  private seq = 0;
  /** The last entry before the current page loaded. */
  private pageStart = 0;
  private lastError: string | undefined;
  /** The connection can only auto-attach (the desktop app's window debugger). */
  private autoAttach = false;
  /** The app's window debugger was let go (DevTools took it, the window reloaded): set up again on next use. */
  private reinit = false;
  /** Auto-attached targets by session id (their url as of the last change). */
  private attached = new Map<string, { sessionId: string; targetId: string; type: string; url: string }>();

  /** Forgets the connection (another transport): the next use connects again. */
  reset() {
    this.cdp?.close();
    this.cdp = undefined;
    this.attached.clear();
    this.dropSession();
    this.preview = undefined;
    this.lastError = undefined;
  }

  status(): DebugStatus {
    return {
      available: !!transportFactory,
      ...(transportFactory ? (this.lastError ? { why: this.lastError } : {}) : { why: "Breakpoints need the desktop app (or a browser started with --remote-debugging-port and RAE_CDP)" }),
      attached: !!this.session,
      ...(this.paused ? { paused: this.paused } : {}),
      bindings: [...this.bindings.values()],
      pauseOnExceptions: this.pauseOnExceptions,
    };
  }

  follow(fn: Listener): () => void {
    this.listeners.add(fn);
    fn({ type: "status", status: this.status() });
    // the current page's entries (a viewer opened later doesn't get earlier pages' logs again)
    for (const entry of this.console.filter((e) => e.seq > this.pageStart).slice(-200)) fn({ type: "console", entry });
    return () => this.listeners.delete(fn);
  }

  private emit(e: DebugEvent) {
    for (const l of this.listeners) l(e);
  }
  private emitStatus() {
    this.emit({ type: "status", status: this.status() });
  }

  private async connect(): Promise<Cdp> {
    if (this.cdp && !this.cdp.closed) {
      if (this.reinit) await this.init(this.cdp);
      return this.cdp;
    }
    if (!transportFactory) throw new Error(this.status().why);
    this.connecting ??= (async () => {
      const cdp = new Cdp(await transportFactory!());
      cdp.on((e) => void this.onEvent(e).catch(() => {}));
      await this.init(cdp);
      this.cdp = cdp;
      return cdp;
    })().finally(() => (this.connecting = undefined));
    return this.connecting;
  }

  /** New frames of the preview (it's reloaded, recreated) are attached as they appear. */
  private async init(cdp: Cdp) {
    this.reinit = false;
    // A browser's own socket can list and discover targets. The desktop app's window debugger
    // can't (page level: auto-attach only), so its preview frame comes in by auto-attach.
    this.autoAttach = await cdp.send("Target.setDiscoverTargets", { discover: true }).then(
      () => false,
      () => true,
    );
    if (this.autoAttach) await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  }

  /** Attaches to the preview's page (`preview`: the proxy's origin). */
  async attach(preview: string): Promise<DebugStatus> {
    if (!previews.has(preview)) throw new Error("No live preview at that address");
    this.preview = preview;
    try {
      const cdp = await this.connect();
      if (!this.session) {
        if (this.autoAttach) await this.adoptAttached(cdp);
        else await this.attachTo(cdp, await this.findTarget(cdp));
      }
      this.lastError = undefined;
    } catch (e) {
      this.lastError = (e as Error).message;
      throw e;
    } finally {
      this.emitStatus();
    }
    return this.status();
  }

  private async findTarget(cdp: Cdp): Promise<string> {
    const { targetInfos } = await cdp.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets");
    const mine = (t: { url: string }) => this.isPreviewUrl(t.url);
    const frame = targetInfos.find((t) => t.type === "iframe" && mine(t)) ?? targetInfos.find((t) => t.type === "page" && mine(t));
    if (!frame) throw new Error("The preview's page isn't a frame of its own (it would pause the whole app): reload the preview and try again");
    return frame.targetId;
  }

  /** Auto-attach mode: the preview frame's session is one already attached (or about to be). */
  private async adoptAttached(cdp: Cdp) {
    const found = [...this.attached.values()].find((t) => this.isPreviewUrl(t.url) && t.type === "iframe");
    if (found) return this.setup(cdp, found.sessionId, found.targetId);
    // the frame may not be loaded yet: wait a little for it
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      if (this.session) return;
      const t = [...this.attached.values()].find((t) => this.isPreviewUrl(t.url) && t.type === "iframe");
      if (t) return this.setup(cdp, t.sessionId, t.targetId);
    }
    throw new Error("The preview's page isn't a frame of its own (it would pause the whole app): reload the preview and try again");
  }

  private isPreviewUrl(url: string): boolean {
    if (!this.preview) return false;
    try {
      return new URL(url).origin === this.preview;
    } catch {
      return false;
    }
  }

  private async attachTo(cdp: Cdp, targetId: string) {
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    await this.setup(cdp, sessionId, targetId);
  }

  private async setup(cdp: Cdp, sessionId: string, targetId: string) {
    // the console says where a new page starts (a reload, the preview opened again)
    if (this.console.length) this.pushConsole({ level: "info", args: [{ t: "string", v: "─── page loaded ───" }] });
    this.pageStart = this.seq;
    this.session = sessionId;
    this.target = targetId;
    this.scripts.clear();
    this.urls.clear();
    this.byCdp.clear();
    for (const b of this.bindings.values()) b.bound = false;
    await Promise.all([
      cdp.send("Runtime.enable", {}, sessionId),
      cdp.send("Debugger.enable", {}, sessionId),
      cdp.send("Debugger.setAsyncCallStackDepth", { maxDepth: 16 }, sessionId),
      // stepping skips libraries and the bundler's code (DevTools' ignore list, VS Code's skipFiles)
      cdp.send("Debugger.setBlackboxPatterns", { patterns: BLACKBOX }, sessionId).catch(() => {}),
      cdp.send("Debugger.setPauseOnExceptions", { state: this.pauseOnExceptions }, sessionId),
    ]);
    // a target that waited for us (the preview opened while attached) goes on
    await cdp.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
  }

  async detach(): Promise<DebugStatus> {
    const cdp = this.cdp;
    if (cdp && this.session) {
      await cdp.send("Debugger.disable", {}, this.session).catch(() => {});
      // an auto-attached frame stays attached (it couldn't be attached again); disabling dropped its breakpoints
      if (!this.autoAttach) await cdp.send("Target.detachFromTarget", { sessionId: this.session }).catch(() => {});
    }
    this.dropSession();
    this.preview = undefined;
    this.emitStatus();
    return this.status();
  }

  private dropSession() {
    this.session = undefined;
    this.urls.clear();
    this.target = undefined;
    this.scripts.clear();
    this.byCdp.clear();
    for (const b of this.bindings.values()) b.bound = false;
    if (this.paused) {
      this.paused = undefined;
      this.emit({ type: "resumed" });
    }
  }

  private async onEvent(e: CdpEvent) {
    const cdp = this.cdp!;
    if (e.method === "rae.detached") {
      this.attached.clear();
      this.reinit = true;
      this.dropSession();
      this.lastError = `The debugger was let go (${String(e.params.why)})`;
      return this.emitStatus();
    }
    if (e.method === "rae.closed") {
      this.cdp = undefined;
      this.attached.clear();
      this.dropSession();
      this.lastError = `The browser connection closed (${String(e.params.why)})`;
      return this.emitStatus();
    }
    if (e.method === "Target.targetCreated" || e.method === "Target.targetInfoChanged") {
      // the preview's frame made again (a reload, the view remounted): attach to the new one
      const info = e.params.targetInfo as { targetId: string; type: string; url: string; attached?: boolean };
      for (const t of this.attached.values()) if (t.targetId === info.targetId) t.url = info.url;
      if (this.autoAttach) {
        const t = [...this.attached.values()].find((t) => t.targetId === info.targetId);
        if (t && this.preview && !this.session && info.type === "iframe" && this.isPreviewUrl(info.url)) {
          await this.setup(cdp, t.sessionId, t.targetId).catch(() => {});
          this.emitStatus();
        }
        return;
      }
      if (this.preview && !this.session && info.type === "iframe" && this.isPreviewUrl(info.url)) {
        await this.attachTo(cdp, info.targetId).catch(() => {});
        this.emitStatus();
      }
      return;
    }
    if (e.method === "Target.attachedToTarget") {
      const sessionId = e.params.sessionId as string;
      const info = e.params.targetInfo as { targetId: string; type: string; url: string };
      this.attached.set(sessionId, { sessionId, targetId: info.targetId, type: info.type, url: info.url });
      // frames of frames get the same treatment; a reloaded preview frame is adopted again
      await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
      if (this.preview && !this.session && info.type === "iframe" && this.isPreviewUrl(info.url)) {
        await this.setup(cdp, sessionId, info.targetId).catch(() => {});
        this.emitStatus();
      }
      return;
    }
    if (e.method === "Target.detachedFromTarget" || e.method === "Target.targetDestroyed") {
      if (e.params.sessionId) this.attached.delete(e.params.sessionId as string);
      const gone = (e.params.sessionId as string | undefined) === this.session || (e.params.targetId as string | undefined) === this.target;
      if (gone) {
        this.dropSession();
        this.emitStatus();
      }
      return;
    }
    if (e.sessionId !== this.session) return;
    switch (e.method) {
      case "Debugger.scriptParsed": {
        const url = e.params.url as string;
        const id = e.params.scriptId as string;
        // every script's URL (a frame names its script only by id): libraries are told apart by it
        if (this.urls.size > 5000) this.urls.clear();
        this.urls.set(id, url);
        if (!this.isPreviewUrl(url) || /\/node_modules\/|\/@vite\/|\/@react-refresh|__rae_preview/.test(url)) return;
        // a module saved again (HMR's `?t=`): the old version's entry goes (it no longer runs)
        const path = url.replace(/[?#].*$/, "");
        for (const [oldId, sc] of this.scripts) if (oldId !== id && sc.url !== url && sc.url.replace(/[?#].*$/, "") === path) this.forgetScript(oldId);
        this.scripts.set(id, { url, bound: new Map() });
        await this.bindScript(id);
        return;
      }
      case "Debugger.breakpointResolved":
        return;
      case "Debugger.paused":
        return this.onPaused(e.params);
      case "Debugger.resumed":
        void this.cdp?.send("Runtime.releaseObjectGroup", { objectGroup: PAUSE_GROUP }, this.session).catch(() => {});
        if (this.paused) {
          this.paused = undefined;
          this.emit({ type: "resumed" });
        }
        return;
      case "Runtime.consoleAPICalled":
        return this.onConsole(e.params);
      case "Runtime.exceptionThrown": {
        const d = e.params.exceptionDetails as { text?: string; exception?: RemoteObject; stackTrace?: { callFrames: CallSite[] } };
        const args = d.exception ? [toValue(d.exception)] : [{ t: "string" as const, v: d.text ?? "Uncaught" }];
        return this.pushConsole({ level: "error", args, at: await this.siteOf(d.stackTrace?.callFrames?.[0]) });
      }
    }
  }

  // ── breakpoints ───────────────────────────────────────────────────────────────────────────────
  async setBreakpoints(list: DebugBreakpoint[]): Promise<DebugStatus> {
    const before = new Map(this.breakpoints.map((b) => [b.id, b]));
    this.breakpoints = list.filter((b) => typeof b.id === "string" && typeof b.file === "string" && Number.isInteger(b.line) && b.line > 0).slice(0, 500);
    const now = new Map(this.breakpoints.map((b) => [b.id, b]));
    // the ones gone or changed are taken out of every script, then the changed and new ones set again
    const changed = (a: DebugBreakpoint, b: DebugBreakpoint) => a.file !== b.file || a.line !== b.line || a.enabled !== b.enabled || a.condition !== b.condition || a.log !== b.log;
    for (const [id, b] of before) {
      const n = now.get(id);
      if (!n || changed(b, n)) await this.unbind(id);
      if (!n) this.bindings.delete(id);
    }
    for (const b of this.breakpoints) if (!this.bindings.has(b.id)) this.bindings.set(b.id, { id: b.id, bound: false, hits: 0 });
    for (const id of this.scripts.keys()) await this.bindScript(id);
    this.emit({ type: "bindings", bindings: [...this.bindings.values()] });
    return this.status();
  }

  private forgetScript(id: string) {
    const sc = this.scripts.get(id);
    if (!sc) return;
    for (const cdpId of sc.bound.values()) this.byCdp.delete(cdpId);
    this.scripts.delete(id);
  }

  private async unbind(bpId: string) {
    const cdp = this.cdp;
    for (const s of this.scripts.values()) {
      const cdpId = s.bound.get(bpId);
      if (!cdpId) continue;
      s.bound.delete(bpId);
      this.byCdp.delete(cdpId);
      if (cdp && this.session) await cdp.send("Debugger.removeBreakpoint", { breakpointId: cdpId }, this.session).catch(() => {});
    }
    const b = this.bindings.get(bpId);
    if (b) {
      b.bound = false;
      delete b.line;
    }
  }

  private async bindScript(scriptId: string) {
    const cdp = this.cdp;
    const script = this.scripts.get(scriptId);
    const resolver = this.preview ? previews.get(this.preview)?.resolver : undefined;
    if (!cdp || !this.session || !script || !resolver) return;
    const want = this.breakpoints.filter((b) => b.enabled && !script.bound.has(b.id));
    if (!want.length) return;
    const files = new Set(await resolver.sourcesOf(script.url).catch(() => [] as string[]));
    let changed = false;
    for (const b of want) {
      if (files.size && !files.has(b.file)) continue;
      const at = (await resolver.generated(script.url, b.file, b.line).catch(() => []))[0];
      if (!at) continue;
      try {
        const r = await cdp.send<{ breakpointId: string; actualLocation: { lineNumber: number; columnNumber?: number } }>(
          "Debugger.setBreakpoint",
          { location: { scriptId, lineNumber: at.line, columnNumber: at.col }, ...(conditionOf(b) ? { condition: conditionOf(b) } : {}) },
          this.session,
        );
        script.bound.set(b.id, r.breakpointId);
        this.byCdp.set(r.breakpointId, b.id);
        const binding = this.bindings.get(b.id) ?? { id: b.id, bound: false, hits: 0 };
        binding.bound = true;
        // where it really is: a line with no code of its own moves to the next that has
        const real = await resolver.site(script.url, r.actualLocation.lineNumber + 1, (r.actualLocation.columnNumber ?? 0) + 1).catch(() => null);
        if (real?.file === b.file && real.line && real.line !== b.line) binding.line = real.line;
        else delete binding.line;
        this.bindings.set(b.id, binding);
        changed = true;
      } catch {
        /* that location takes no breakpoint */
      }
    }
    if (changed) this.emit({ type: "bindings", bindings: [...this.bindings.values()] });
  }

  async setPauseOnExceptions(state: DebugStatus["pauseOnExceptions"]): Promise<DebugStatus> {
    this.pauseOnExceptions = state;
    if (this.cdp && this.session) await this.cdp.send("Debugger.setPauseOnExceptions", { state }, this.session);
    this.emitStatus();
    return this.status();
  }

  // ── pausing ───────────────────────────────────────────────────────────────────────────────────
  private async onPaused(p: Record<string, unknown>) {
    const callFrames = (p.callFrames ?? []) as CdpCallFrame[];
    const hit = ((p.hitBreakpoints ?? []) as string[]).map((id) => this.byCdp.get(id)).find(Boolean);
    if (hit) {
      const b = this.bindings.get(hit);
      if (b) b.hits++;
    }
    const frames = await Promise.all(callFrames.slice(0, 60).map((f) => this.frameOf(f)));
    const reason = String(p.reason ?? "other");
    const paused: DebugPaused = {
      reason: hit ? "breakpoint" : reason === "exception" || reason === "promiseRejection" ? "exception" : reason === "other" && !hit ? "step" : reason,
      frames,
      ...(hit ? { breakpoint: hit } : {}),
      ...(reason === "exception" || reason === "promiseRejection" ? { exception: toValue(p.data as RemoteObject) } : {}),
    };
    // async parents (await, timers): their frames after a separator, no scopes
    let parent = p.asyncStackTrace as { callFrames: CallSite[]; parent?: unknown } | undefined;
    const asyncFrames: DebugFrame[] = [];
    for (let depth = 0; parent && depth < 4 && frames.length + asyncFrames.length < 80; depth++) {
      for (const c of parent.callFrames) {
        const site = await this.siteOf(c);
        asyncFrames.push({ id: "", name: c.functionName || "(anonymous)", url: c.url, scopes: [], ...(site ?? {}), ...(isLibrary(c.url, site?.file) ? { library: true } : {}) });
      }
      parent = parent.parent as typeof parent;
    }
    if (asyncFrames.length) {
      paused.asyncFrom = frames.length;
      paused.frames = [...frames, ...asyncFrames];
    }
    this.paused = paused;
    this.emit({ type: "paused", paused });
    if (hit) this.emit({ type: "bindings", bindings: [...this.bindings.values()] });
  }

  private async frameOf(f: CdpCallFrame): Promise<DebugFrame> {
    const url = this.scripts.get(f.location.scriptId)?.url || this.urls.get(f.location.scriptId) || f.url || "";
    const site = await this.siteOf({ url, lineNumber: f.location.lineNumber, columnNumber: f.location.columnNumber ?? 0, functionName: f.functionName, scriptId: f.location.scriptId });
    return {
      id: f.callFrameId,
      name: f.functionName || "(anonymous)",
      url,
      ...(site ?? {}),
      scopes: f.scopeChain.map((s) => ({ type: s.type, ...(s.name ? { name: s.name } : {}), value: toValue(s.object) })),
      ...(f.this && f.this.type !== "undefined" ? { self: toValue(f.this) } : {}),
      ...(isLibrary(url, site?.file) ? { library: true } : {}),
    };
  }

  private async siteOf(c: CallSite | undefined): Promise<{ file: string; line: number; col: number } | undefined> {
    if (!c) return undefined;
    const url = c.url || this.scripts.get(c.scriptId ?? "")?.url || this.urls.get(c.scriptId ?? "") || "";
    const resolver = this.preview ? previews.get(this.preview)?.resolver : undefined;
    const site = resolver && url ? await resolver.site(url, c.lineNumber + 1, c.columnNumber + 1).catch(() => null) : null;
    return site?.file && site.line ? { file: site.file, line: site.line, col: site.col ?? 1 } : undefined;
  }

  async command(op: "resume" | "pause" | "stepOver" | "stepInto" | "stepOut"): Promise<DebugStatus> {
    const cdp = this.cdp;
    if (!cdp || !this.session) throw new Error("Not attached to the preview");
    await cdp.send(`Debugger.${op}`, {}, this.session);
    return this.status();
  }

  /** The properties of an object (its `ref`): own first, then the prototype as `[[Prototype]]`. */
  async properties(ref: string): Promise<[string, LiveValue][]> {
    const cdp = this.cdp;
    if (!cdp || !this.session) throw new Error("Not attached to the preview");
    const r = await cdp.send<{ result: { name: string; value?: RemoteObject; get?: RemoteObject; enumerable?: boolean; isOwn?: boolean }[]; internalProperties?: { name: string; value?: RemoteObject }[] }>(
      "Runtime.getProperties",
      { objectId: ref, ownProperties: true, accessorPropertiesOnly: false, generatePreview: false, objectGroup: PAUSE_GROUP },
      this.session,
    );
    const out: [string, LiveValue][] = [];
    for (const p of r.result.slice(0, 500)) {
      if (p.value) out.push([p.name, toValue(p.value)]);
      else if (p.get) out.push([p.name, { t: "more", hint: "(getter)" }]);
    }
    for (const p of r.internalProperties ?? []) if (p.value && p.name !== "[[Prototype]]") out.push([p.name, toValue(p.value)]);
    return out;
  }

  /** An expression in the paused frame (`frame`: its id), else in the page. */
  async evaluate(expression: string, frame?: string, silent = false): Promise<LiveValue> {
    const cdp = this.cdp;
    if (!cdp || !this.session) throw new Error("Not attached to the preview");
    const r = frame
      ? await cdp.send<{ result: RemoteObject; exceptionDetails?: { exception?: RemoteObject; text: string } }>("Debugger.evaluateOnCallFrame", { callFrameId: frame, expression, silent, throwOnSideEffect: false, objectGroup: PAUSE_GROUP }, this.session)
      : await cdp.send<{ result: RemoteObject; exceptionDetails?: { exception?: RemoteObject; text: string } }>("Runtime.evaluate", { expression, silent, replMode: true, userGesture: true, objectGroup: this.paused ? PAUSE_GROUP : "rae-console" }, this.session);
    if (r.exceptionDetails) {
      const ex = r.exceptionDetails.exception;
      throw new Error(ex?.description?.split("\n")[0] ?? r.exceptionDetails.text);
    }
    return toValue(r.result);
  }

  // ── console ───────────────────────────────────────────────────────────────────────────────────
  private async onConsole(p: Record<string, unknown>) {
    const args = (p.args ?? []) as RemoteObject[];
    const type = String(p.type ?? "log");
    const level: DebugConsoleEntry["level"] = type === "error" || type === "assert" ? "error" : type === "warning" ? "warn" : type === "info" ? "info" : type === "debug" ? "debug" : "log";
    const first = args[0];
    const marked = first?.type === "string" && typeof first.value === "string" && first.value.startsWith(LOGPOINT) ? first.value.slice(LOGPOINT.length) : undefined;
    const failed = !!marked?.endsWith("!");
    const lp = failed ? marked!.slice(0, -1) : marked;
    const top = ((p.stackTrace as { callFrames?: CallSite[] } | undefined)?.callFrames ?? [])[0];
    const at = await this.siteOf(top);
    const bp = lp ? this.breakpoints.find((b) => b.id === lp) : undefined;
    this.pushConsole({ level: failed ? "error" : level, args: (lp ? args.slice(1) : args).slice(0, 50).map(toValue), ...(lp ? { logpoint: lp } : {}), ...(bp ? { at: { file: bp.file, line: bp.line } } : at ? { at: { file: at.file, line: at.line } } : {}) });
    if (lp) {
      const b = this.bindings.get(lp);
      if (b) b.hits++;
    }
  }

  pushConsole(e: Omit<DebugConsoleEntry, "seq" | "time">) {
    const entry: DebugConsoleEntry = { ...e, seq: ++this.seq, time: Date.now() };
    this.console.push(entry);
    if (this.console.length > CONSOLE_MAX) this.console.splice(0, this.console.length - CONSOLE_MAX);
    this.emit({ type: "console", entry });
  }

  clearConsole() {
    this.console = [];
    // the page lets go of what it logged and what the console evaluated
    if (this.cdp && this.session) {
      void this.cdp.send("Runtime.discardConsoleEntries", {}, this.session).catch(() => {});
      void this.cdp.send("Runtime.releaseObjectGroup", { objectGroup: "rae-console" }, this.session).catch(() => {});
    }
  }
}

/** A breakpoint's CDP condition: a logpoint logs (with its mark) and never pauses. */
export function conditionOf(b: DebugBreakpoint): string | undefined {
  const cond = b.condition?.trim();
  const log = b.log?.trim();
  if (log) {
    // an expression that throws logs its error as the logpoint's (marked `!`), never as the page's
    const mark = JSON.stringify(LOGPOINT + b.id);
    const errMark = JSON.stringify(LOGPOINT + b.id + "!");
    const call = `((() => { try { console.log(${mark}, ${log}); } catch (e) { console.log(${errMark}, String(e)); } })(), false)`;
    return cond ? `(${cond}) && ${call}` : call;
  }
  return cond || undefined;
}

/** A script that isn't the project's: a package, the bundler's runtime. */
function isLibrary(url: string, file?: string): boolean {
  const lib = /\/node_modules\/|\/\.vite\/deps\/|\/@vite\/|\/_next\/static\/chunks\/(?:webpack|framework|main)|react-dom/;
  return lib.test(url) || (!!file && (lib.test(file) || file.startsWith("../")));
}

interface RemoteObject {
  type: string;
  subtype?: string;
  className?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
}
interface CallSite {
  url: string;
  lineNumber: number;
  columnNumber: number;
  functionName?: string;
  scriptId?: string;
}
interface CdpCallFrame {
  callFrameId: string;
  functionName: string;
  url?: string;
  location: { scriptId: string; lineNumber: number; columnNumber?: number };
  scopeChain: { type: string; name?: string; object: RemoteObject }[];
  this?: RemoteObject;
}

/** A CDP remote object as the viewer shows values: primitives as they are, the rest by name with a ref to open. */
export function toValue(o: RemoteObject | undefined): LiveValue {
  if (!o) return { t: "undefined" };
  switch (o.type) {
    case "string":
      return typeof o.value === "string" && o.value.length > 10_000 ? { t: "string", v: o.value.slice(0, 10_000), cut: o.value.length } : { t: "string", v: String(o.value ?? "") };
    case "number":
      return { t: "number", v: o.unserializableValue === "NaN" || o.unserializableValue === "Infinity" || o.unserializableValue === "-Infinity" ? o.unserializableValue : Number(o.value ?? o.unserializableValue ?? 0) };
    case "bigint":
      return { t: "bigint", v: (o.unserializableValue ?? "0").replace(/n$/, "") };
    case "boolean":
      return { t: "boolean", v: !!o.value };
    case "undefined":
      return { t: "undefined" };
    case "symbol":
      return { t: "symbol", v: (o.description ?? "").replace(/^Symbol\(|\)$/g, "") };
    case "function":
      return { t: "function", name: (o.description ?? "").match(/^(?:async\s+)?(?:function\s*\*?\s*)?([\w$]+)/)?.[1] ?? "" };
  }
  if (o.subtype === "null") return { t: "null" };
  if (o.subtype === "node") return { t: "dom", name: (o.description ?? "node").split(/[#.]/)[0]!.toLowerCase() };
  if (o.subtype === "date") return { t: "date", v: o.description ?? "" };
  const hint = o.description ?? o.className ?? "Object";
  return o.objectId ? { t: "more", hint, ref: o.objectId } : { t: "string", v: hint };
}

const g = globalThis as { __raeDebugger?: Debugger };
/** One per process (Vite reloading this module keeps it). */
const dbg = (g.__raeDebugger ??= new Debugger());

/** POST /api/debug {op, …}: the viewer's requests. */
export async function debugRequest(body: unknown): Promise<{ status: number; body: unknown }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const ok = (v: unknown) => ({ status: 200, body: v });
  try {
    switch (b.op) {
      case "status":
        return ok(dbg.status());
      case "attach":
        if (typeof b.preview !== "string") return { status: 400, body: { error: "preview (the proxy's origin) is required" } };
        return ok(await dbg.attach(b.preview));
      case "detach":
        return ok(await dbg.detach());
      case "breakpoints":
        if (!Array.isArray(b.list)) return { status: 400, body: { error: "list is required" } };
        return ok(await dbg.setBreakpoints(b.list as DebugBreakpoint[]));
      case "exceptions":
        if (b.state !== "none" && b.state !== "uncaught" && b.state !== "all") return { status: 400, body: { error: "state: none, uncaught or all" } };
        return ok(await dbg.setPauseOnExceptions(b.state));
      case "resume":
      case "pause":
      case "stepOver":
      case "stepInto":
      case "stepOut":
        return ok(await dbg.command(b.op));
      case "properties":
        if (typeof b.ref !== "string") return { status: 400, body: { error: "ref is required" } };
        return ok({ entries: await dbg.properties(b.ref) });
      case "evaluate": {
        if (typeof b.expression !== "string" || !b.expression.trim()) return { status: 400, body: { error: "expression is required" } };
        const frame = typeof b.frame === "string" && b.frame ? b.frame : undefined;
        try {
          const value = await dbg.evaluate(b.expression.slice(0, 20_000), frame, b.silent === true);
          if (b.echo === true) dbg.pushConsole({ level: "result", args: [{ t: "string", v: `› ${b.expression}` }, value] });
          return ok({ value });
        } catch (e) {
          if (b.echo === true) dbg.pushConsole({ level: "error", args: [{ t: "string", v: `› ${b.expression}` }, { t: "string", v: (e as Error).message }] });
          return ok({ error: (e as Error).message });
        }
      }
      case "clearConsole":
        dbg.clearConsole();
        return ok({});
      default:
        return { status: 404, body: { error: "Unknown op" } };
    }
  } catch (e) {
    return { status: 409, body: { error: (e as Error).message } };
  }
}

/** GET /api/debug/events: the status now, the recent console, then every event. */
export function followDebug(send: Listener): () => void {
  return dbg.follow(send);
}
