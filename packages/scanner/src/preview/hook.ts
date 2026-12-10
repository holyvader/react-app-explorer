/// <reference lib="dom" />
/*
 * The live preview's page script, served by the proxy as `(${raePreviewHook})()` in a <script> it puts
 * first in <head>, so it runs before React. Self-contained on purpose (it's sent as its source text):
 * no imports, no outside names, nothing a compiler would add helpers for.
 *
 * It installs React's DevTools hook (or wraps one already there), and after each commit lists the
 * component instances on screen — client components by their fibers, server components by React's
 * `_debugInfo` — each with the stack frame where its JSX was written. The frames go to the proxy
 * (`/__rae_preview/resolve`: source maps) and the list to the viewer (postMessage to the parent). The
 * viewer answers with the instances to mark; this script draws those marks over the page (a shadow
 * root, pointer-events off), and in inspect mode turns a click into a pick. `viewers`: the origins
 * allowed to talk to it (the proxy puts them in): messages from anyone else are ignored.
 *
 * Lazy components (React.lazy, next/dynamic, a route's chunks) are simply there once they've
 * rendered: each commit lists what's on screen again.
 */
export function raePreviewHook(viewers: string[]): void {
  const w = window as unknown as Record<string, any>;
  if (w.__raePreview || window.parent === window) return;
  w.__raePreview = true;

  type Inst = { id: number; name: string; server: boolean; frame: string | null; fibers: any[]; parent: number | undefined };
  const COMPONENT = new Set([0, 1, 11, 14, 15]);
  const HOST = 5;
  const TEXT = 6;
  const OFFSCREEN = 22;
  const roots = new Set<any>();
  const fiberIds = new WeakMap<object, number>();
  const infoIds = new WeakMap<object, number>();
  let nextId = 1;
  let insts = new Map<number, Inst>();
  const siteCache = new Map<string, unknown>();
  let marks = new Map<number, { label: string; change?: string }>();
  let inspect = true;
  let labels: "changed" | "all" | "none" = "changed";
  let hover: number | undefined;
  let flash: { ids: number[]; until: number; tone?: "change" } | undefined;
  /** The element shown in the viewer's details: each of its instances outlined, until another is. */
  let selected = new Set<number>();
  /** The hover last told the viewer (id and box), so it's said once per change. */
  let hoverSaid = "";
  let lastSent = "";

  // only the viewers that started the proxy hear from this page, and only they are listened to
  const post = (msg: Record<string, unknown>) => {
    for (const origin of viewers) window.parent.postMessage({ rae: "preview", ...msg }, origin);
  };

  // ── React's DevTools hook ────────────────────────────────────────────────────────────────────────
  const onCommit = (root: any) => {
    roots.add(root);
    schedule();
  };
  const existing = w.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (existing && typeof existing === "object") {
    const orig = existing.onCommitFiberRoot;
    existing.onCommitFiberRoot = function (this: unknown, id: unknown, root: any, ...rest: unknown[]) {
      onCommit(root);
      return typeof orig === "function" ? orig.call(this, id, root, ...rest) : undefined;
    };
  } else {
    const renderers = new Map();
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers,
      supportsFiber: true,
      isDisabled: false,
      inject(r: unknown) {
        const id = renderers.size + 1;
        renderers.set(id, r);
        return id;
      },
      onCommitFiberRoot: (_id: unknown, root: any) => onCommit(root),
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      checkDCE() {},
    };
  }

  /** React's build: a renderer's `bundleType` is 1 in development, 0 in production. */
  const reactBuild = (): "dev" | "prod" | "none" => {
    const list = [...(w.__REACT_DEVTOOLS_GLOBAL_HOOK__?.renderers?.values?.() ?? [])] as { bundleType?: number }[];
    return !list.length ? "none" : list.some((r) => r.bundleType === 1) ? "dev" : "prod";
  };

  // ── what's on screen ─────────────────────────────────────────────────────────────────────────────
  const nameOf = (type: any): string => {
    if (!type) return "";
    if (typeof type === "function") return type.displayName || type.name || "";
    if (typeof type === "object") return type.displayName || nameOf(type.type) || nameOf(type.render) || "";
    return "";
  };
  /** The frame that wrote the JSX: after React's own top frame and the JSX factory, before React's bottom frame. */
  const frameOf = (stack: unknown): string | null => {
    const text = typeof stack === "string" ? stack : stack && typeof (stack as any).stack === "string" ? (stack as any).stack : "";
    if (!text) return null;
    const lines = text.split("\n");
    const out: string[] = [];
    for (let i = lines[0].includes("react-stack-top-frame") ? 1 : 0; i < lines.length; i++) {
      if (lines[i].includes("react_stack_bottom_frame") || lines[i].includes("react-stack-bottom-frame")) break;
      out.push(lines[i]);
    }
    // out[0] is the JSX factory (jsx, jsxDEV, createElement, fakeJSXCallSite)
    return out[1] ?? null;
  };
  const idOfFiber = (f: any) => fiberIds.get(f) ?? (f.alternate ? fiberIds.get(f.alternate) : undefined);
  const hidden = (f: any) => f.tag === OFFSCREEN && f.memoizedState !== null;

  const collect = () => {
    const next = new Map<number, Inst>();
    const walk = (f: any, parent: number | undefined) => {
      for (; f; f = f.sibling) {
        if (hidden(f)) continue;
        let p = parent;
        // server components: entries in _debugInfo (shared by every fiber they returned)
        const info = f._debugInfo;
        if (Array.isArray(info)) {
          for (const e of info) {
            if (!e || typeof e.name !== "string" || !e.name) continue;
            let id = infoIds.get(e);
            if (id === undefined) infoIds.set(e, (id = nextId++));
            let inst = next.get(id);
            if (!inst) next.set(id, (inst = { id, name: e.name, server: true, frame: frameOf(e.debugStack ?? e.stack), fibers: [], parent: p }));
            inst.fibers.push(f);
            p = id;
          }
        }
        if (COMPONENT.has(f.tag)) {
          let id = idOfFiber(f);
          if (id === undefined) fiberIds.set(f, (id = nextId++));
          const name = nameOf(f.type);
          if (name) {
            next.set(id, { id, name, server: false, frame: frameOf(f._debugStack), fibers: [f], parent: p });
            p = id;
          }
        }
        walk(f.child, p);
      }
    };
    for (const r of roots) walk(r.current?.child, undefined);
    insts = next;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(report, 120);
  };

  const report = async () => {
    collect();
    const frames = [...new Set([...insts.values()].map((i) => i.frame).filter((f): f is string => !!f && !siteCache.has(f)))];
    if (frames.length) {
      try {
        const res = await fetch("/__rae_preview/resolve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ frames }) });
        const sites = (await res.json()) as unknown[];
        frames.forEach((f, i) => siteCache.set(f, sites[i] ?? null));
      } catch {
        for (const f of frames) siteCache.set(f, null);
      }
    }
    const items = [...insts.values()].map((i) => ({ id: i.id, name: i.name, server: i.server || undefined, at: (i.frame && siteCache.get(i.frame)) || undefined, parent: i.parent }));
    const lang = document.documentElement.lang || undefined;
    const text = JSON.stringify(items) + location.href + reactBuild() + lang;
    if (text !== lastSent) {
      lastSent = text;
      post({ type: "tree", href: location.href, items, react: reactBuild(), lang });
    }
    paint();
  };

  // ── geometry ─────────────────────────────────────────────────────────────────────────────────────
  /** The DOM an instance drew: the topmost host nodes under its fibers (portals followed, hidden Suspense skipped). */
  const hostsOf = (inst: Inst): Node[] => {
    const out: Node[] = [];
    const down = (f: any) => {
      for (; f; f = f.sibling) {
        if (hidden(f)) continue;
        if (f.tag === HOST || f.tag === TEXT) out.push(f.stateNode);
        else down(f.child);
      }
    };
    for (const f of inst.fibers) {
      if (f.tag === HOST || f.tag === TEXT) out.push(f.stateNode);
      else down(f.child);
    }
    return out;
  };
  const rectOf = (inst: Inst): DOMRect | undefined => {
    let l = Infinity;
    let t = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    for (const n of hostsOf(inst)) {
      let rect: DOMRect | undefined;
      if (n instanceof Element) rect = n.getBoundingClientRect();
      else if (n && n.nodeType === 3) {
        const range = document.createRange();
        range.selectNodeContents(n);
        rect = range.getBoundingClientRect();
      }
      if (!rect || (rect.width === 0 && rect.height === 0)) continue;
      l = Math.min(l, rect.left);
      t = Math.min(t, rect.top);
      r = Math.max(r, rect.right);
      b = Math.max(b, rect.bottom);
    }
    return l === Infinity ? undefined : new DOMRect(l, t, r - l, b - t);
  };

  // ── the overlay ──────────────────────────────────────────────────────────────────────────────────
  const host = document.createElement("rae-preview-overlay");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>
    :host { all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }
    .box { position: fixed; box-sizing: border-box; border-radius: 3px; }
    .box[data-change=added] { border: 2px solid #2f9e5b; }
    .box[data-change=changed] { border: 2px solid #e8890c; }
    .box[data-plain] { border: 1px dashed rgba(90, 110, 140, .55); }
    .box[data-hover] { border: 2px solid #3b82f6; background: rgba(59, 130, 246, .08); }
    .box[data-flash] { border: 2px solid #3b82f6; background: rgba(59, 130, 246, .16); }
    .box[data-flash=change] { border: 2px solid #e8890c; background: rgba(232, 137, 12, .16); }
    .box[data-selected] { border: 2px solid #3b82f6; box-shadow: 0 0 0 3px rgba(59, 130, 246, .18); }
    .tag { position: absolute; left: -2px; top: -2px; transform: translateY(-100%); display: inline-flex; align-items: center; gap: 4px;
      font: 500 10.5px/16px ui-sans-serif, system-ui, sans-serif; padding: 0 5px; border-radius: 3px 3px 3px 0; white-space: nowrap;
      background: #1f2937; color: #f3f4f6; }
    .box[data-inside] .tag { transform: none; border-radius: 0 0 3px 0; }
    .box[data-change=added] .tag { background: #e6f6ec; color: #1d6b3d; border: 1px solid #2f9e5b; }
    .box[data-change=changed] .tag { background: #fff2e0; color: #9a5800; border: 1px solid #e8890c; }
    .box[data-hover] .tag, .box[data-flash] .tag, .box[data-selected] .tag { background: #3b82f6; color: #fff; border: 0; }
    .letter { font-weight: 700; font-size: 9.5px; line-height: 13px; padding: 0 3px; border-radius: 2px; color: #fff; }
    .letter[data-c=added] { background: #2f9e5b; }
    .letter[data-c=changed] { background: #e8890c; }
    .box[data-plain]:not([data-hover]) .tag { background: rgba(31, 41, 55, .78); }
  </style><div id="layer"></div>`;
  const layer = shadow.getElementById("layer")!;
  const mount = () => {
    if (!host.isConnected) document.documentElement.appendChild(host);
  };

  let painting = false;
  const paint = () => {
    if (painting) return;
    painting = true;
    requestAnimationFrame(() => {
      painting = false;
      mount();
      const drawn: { id: number; mark?: { label: string; change?: string }; kind: "mark" | "hover" | "flash" | "selected" }[] = [];
      for (const [id, mark] of marks) if (insts.has(id) && !selected.has(id) && (labels === "all" || (labels === "changed" && mark.change))) drawn.push({ id, mark, kind: "mark" });
      for (const id of selected) if (insts.has(id) && id !== hover) drawn.push({ id, mark: marks.get(id), kind: "selected" });
      if (flash && flash.until > Date.now()) for (const id of flash.ids) if (insts.has(id)) drawn.push({ id, mark: marks.get(id), kind: "flash" });
      if (hover !== undefined && insts.has(hover)) drawn.push({ id: hover, mark: marks.get(hover), kind: "hover" });
      const boxes: HTMLElement[] = [];
      // tags of boxes starting at the same corner (a layout and its first child) go side by side
      const placed: { l: number; r: number; t: number }[] = [];
      for (const d of drawn) {
        const inst = insts.get(d.id)!;
        const r = rectOf(inst);
        if (!r) continue;
        const change = d.mark?.change === "added" || d.mark?.change === "changed" ? d.mark.change : undefined;
        const label = d.mark?.label ?? inst.name;
        const letter = change === "added" ? "A" : change === "changed" ? "M" : "";
        const tagW = 14 + label.length * 6.2 + (letter ? 16 : 0) + (inst.server ? 42 : 0);
        const tagT = r.top < 18 ? r.top : r.top - 16;
        let shift = 0;
        for (let moved = true; moved; ) {
          moved = false;
          for (const q of placed)
            if (Math.abs(q.t - tagT) < 16 && r.left + shift < q.r && r.left + shift + tagW > q.l) {
              shift = q.r - r.left + 3;
              moved = true;
            }
        }
        placed.push({ l: r.left + shift, r: r.left + shift + tagW, t: tagT });
        // built with the DOM (text as text): nothing from a message is ever parsed as HTML
        const box = document.createElement("div");
        box.className = "box";
        if (d.kind === "hover") box.dataset.hover = "";
        else if (d.kind === "flash") box.dataset.flash = flash?.tone ?? "";
        else if (d.kind === "selected") box.dataset.selected = "";
        else if (change) box.dataset.change = change;
        else box.dataset.plain = "";
        if (r.top < 18) box.dataset.inside = "";
        box.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.style.marginLeft = `${shift}px`;
        tag.append(label);
        if (letter && change) {
          const b = document.createElement("b");
          b.className = "letter";
          b.dataset.c = change;
          b.textContent = letter;
          tag.append(" ", b);
        }
        if (inst.server) tag.append(" · server");
        box.append(tag);
        boxes.push(box);
      }
      layer.replaceChildren(...boxes);
      // the component under the pointer while picking, and its box: the viewer's tooltip over it
      // (said again when it moves: a scroll, a resize; none when it's left)
      const hr = hover !== undefined && insts.has(hover) ? rectOf(insts.get(hover)!) : undefined;
      const said = hr && hover !== undefined ? `${hover}|${Math.round(hr.left)}|${Math.round(hr.top)}|${Math.round(hr.width)}|${Math.round(hr.height)}` : "";
      if (said !== hoverSaid) {
        hoverSaid = said;
        post(hr && hover !== undefined ? { type: "hover", id: hover, rect: { left: hr.left, top: hr.top, width: hr.width, bottom: hr.bottom } } : { type: "hover" });
      }
    });
  };
  addEventListener("scroll", paint, { capture: true, passive: true });
  addEventListener("resize", paint);
  setInterval(() => {
    if (marks.size || hover !== undefined || selected.size) paint();
  }, 400);

  // ── inspect: hover and pick ──────────────────────────────────────────────────────────────────────
  /** The innermost marked instance holding a DOM node: up its fibers to one we list. */
  const instAt = (el: Element | null): number | undefined => {
    let n: any = el;
    let fiber: any;
    while (n && !fiber) {
      const key = Object.keys(n).find((k) => k.startsWith("__reactFiber$"));
      fiber = key ? n[key] : undefined;
      n = n.parentNode;
    }
    for (let f = fiber; f; f = f.return) {
      if (Array.isArray(f._debugInfo)) {
        for (let i = f._debugInfo.length - 1; i >= 0; i--) {
          const id = infoIds.get(f._debugInfo[i]);
          if (id !== undefined && marks.has(id)) return id;
        }
      }
      const id = COMPONENT.has(f.tag) ? idOfFiber(f) : undefined;
      if (id !== undefined && marks.has(id)) return id;
    }
    return undefined;
  };
  // picking: with Inspect on, or a press with ⌥ / Alt held (any time)
  const picking = (e: Event) => inspect || !!(e as MouseEvent).altKey;
  addEventListener(
    "pointermove",
    (e) => {
      if (!picking(e)) {
        if (hover !== undefined) {
          hover = undefined;
          paint();
        }
        return;
      }
      const id = instAt(e.target as Element);
      if (id !== hover) {
        hover = id;
        paint();
      }
    },
    { capture: true, passive: true },
  );
  document.addEventListener("pointerleave", () => {
    hover = undefined;
    paint();
  });
  // only a press on a component the viewer can open is taken: anywhere else the app gets it (links too)
  const swallow = (e: Event) => {
    if (!picking(e) || instAt(e.target as Element) === undefined) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "dblclick", "auxclick"]) addEventListener(type, swallow, { capture: true });
  // a right-click on a component: the viewer's menu for it (Select in inspector…) at that point in the
  // frame; ⇧ keeps the page's own menu, and elsewhere the page has it as always
  addEventListener(
    "contextmenu",
    (ev) => {
      const e = ev as MouseEvent;
      if (e.shiftKey) return;
      const id = instAt(e.target as Element);
      if (id === undefined) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      post({ type: "menu", id, x: e.clientX, y: e.clientY });
    },
    { capture: true },
  );
  addEventListener(
    "click",
    (e) => {
      if (!picking(e)) return;
      const id = instAt(e.target as Element);
      if (id === undefined) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      post({ type: "pick", id });
    },
    { capture: true },
  );

  // ── the viewer's answers ─────────────────────────────────────────────────────────────────────────
  addEventListener("message", (e) => {
    if (e.source !== window.parent || !viewers.includes(e.origin)) return;
    const m = e.data;
    if (!m || m.rae !== "preview") return;
    if (m.type === "marks") {
      const list = Array.isArray(m.marks) ? (m.marks as { id: unknown; label: unknown; change: unknown }[]) : [];
      marks = new Map(
        list
          .filter((x) => typeof x?.id === "number")
          .map((x) => [x.id as number, { label: String(x.label ?? ""), change: x.change === "added" || x.change === "changed" ? x.change : undefined }]),
      );
      inspect = !!m.inspect;
      labels = m.labels === "all" || m.labels === "none" ? m.labels : "changed";
      if (!inspect) hover = undefined;
      paint();
    } else if (m.type === "history") {
      history.go(m.go === -1 ? -1 : 1);
    } else if (m.type === "select") {
      selected = new Set((Array.isArray(m.ids) ? m.ids : []).filter((id: unknown): id is number => typeof id === "number"));
      paint();
    } else if (m.type === "highlight") {
      const ids = (m.ids as number[]).filter((id) => insts.has(id));
      // Claude's changes flash in the diff's colour and never move the page (tone "change", scroll false)
      flash = { ids, until: Date.now() + 1600, ...(m.tone === "change" ? { tone: "change" as const } : {}) };
      const first = ids.map((id) => insts.get(id)!).map(rectOf).find(Boolean);
      if (m.scroll !== false && first && (first.top < 0 || first.bottom > innerHeight)) scrollBy({ top: first.top - innerHeight / 3, behavior: "smooth" });
      paint();
      setTimeout(paint, 1700);
    }
  });

  // a client-side navigation with nothing re-rendered still changes the address
  let href = location.href;
  setInterval(() => {
    if (location.href !== href) {
      href = location.href;
      schedule();
    }
  }, 300);
  post({ type: "ready", href: location.href });
  // a page that never commits (no React, or not yet) still says so
  setTimeout(schedule, 2500);
}
