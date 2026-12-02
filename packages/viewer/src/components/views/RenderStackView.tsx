import { ActionIconButton, ContextMenu, type MenuEntry } from "@rae/design-system";
import { IconBack, IconFit, IconForward, IconMinus, IconPlus, IconSelect } from "@rae/design-system/icons";
import type { GraphNode } from "@rae/schema";
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { badgesOf, biggestRoot, renderStack, STACK_LIMIT, type StackBadge, type StackNode, stackRoots } from "../../graph/renderStack.ts";
import { boundaryOf } from "../../lib/boundary.ts";
import { formatCondition, summarize } from "../../lib/conditions.ts";
import { CHANGE_LETTER, CHANGE_WORD, changeOf } from "../../lib/diff.ts";
import { displayName } from "../../lib/displayName.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { goBack, goForward } from "../../lib/selectionHistory.ts";
import { useExplorer, useRelationFilter } from "../../store.ts";
import { showDetails } from "./showDetails.ts";
import { setStackTransitionRunner, stackTransition } from "./stackTransition.ts";
import { CodeActions } from "./ViewParts.tsx";
import { viewMenuEntries } from "./viewMenu.tsx";
import "./views.css";

/**
 * A block, laid out once per stack: its place as a FRACTION of the stack's width (`fx`, `fw`), so a
 * zoom only changes the plot's width (the browser lays the blocks out again, React doesn't render).
 */
interface Block {
  node: StackNode;
  /** Where it sits in the whole stack: child indexes from its top (its key; its view-transition name). */
  path: number[];
  key: string;
  el?: GraphNode;
  fx: number;
  fw: number;
  y: number;
  /** Client code starting here: a client element under a server one. */
  crosses: boolean;
  name: string;
  role?: string;
  side?: string;
  tip: string;
  /** On the link from its parent: a render condition, `{children}` or `calls`. */
  chip?: { text: string; plain: boolean; title: string };
  badges: StackBadge[];
  /** Handed to its parent as this prop: `{switcher}` before its name (and not on the link). */
  prop?: string;
  /** A library's element written as a tag: `<Link />`, the package as its role. */
  tag?: string;
}

/** A level: the condition's slot (on the link from the parent), then the block. */
const SLOT = 24;
const BLOCK = 54;
const ROW = SLOT + BLOCK;
/** Narrower than this, a block shows no text; a condition chip shows only on a link this wide. */
const TEXT_MIN = 60;
const CHIP_MIN = 64;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 16;
const ZOOM_STEP = 1.25;
/** After the last zoom / scroll step, how long before the blocks' contents and the drawn range catch up. */
const SETTLE_MS = 120;
/** Blocks drawn past the visible part, each side (in view widths): scrolling and zooming out show them at once. */
const OVERSCAN = 0.75;
/** The most blocks named for a view transition (each is a captured layer, moved on every frame): the widest visible ones, at least `MORPH_MIN` wide. */
const MORPH_MAX = 48;
const MORPH_MIN = 40;

const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
/** A badge's width, roughly: icon, name, padding (to know how many fit). */
const badgeWidth = (name: string) => 30 + name.length * 6.6;
const pct = (f: number) => `${(f * 100).toFixed(4)}%`;

/**
 * The toolbar's View → Render stack: one entry point (a route, or a component nothing renders) as an
 * icicle — its layouts, page and everything under them, a row per level, width by how much sits
 * under a block. Blocks are plain boxes in the diagram's card colours (palette, hover, selection,
 * diff); a condition sits on the link between a parent and its child; badges are the functions,
 * types and hooks an element uses (a click shows that one's details). A click on a block shows its
 * details and zooms the stack into it (a breadcrumb, its top block or Esc go back up), through a
 * view transition. Back / Forward (the bottom bar's ← →, ⌘[ / ⌘], the mouse's and the browser's
 * buttons) step through the stack's places, not the selection. The bottom bar scales the stack
 * (or ⌘ scroll): blocks are placed in percentages, so a zoom step re-renders nothing; their contents
 * and the drawn range (only what's near the view) follow once the zoom settles.
 */
export function RenderStackView() {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  // where the stack is (an entry point, the block zoomed into): Back / Forward step through these
  const place = useExplorer((s) => s.stackPlace);
  const canBack = useExplorer((s) => s.stackPast.length > 0);
  const canForward = useExplorer((s) => s.stackFuture.length > 0);
  const selectedId = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const diffOverlay = useExplorer((s) => s.diffOverlay);
  const focus = useExplorer((s) => s.viewFocus);
  const filter = useRelationFilter({ allGroups: true }).libraries;
  const roots = useMemo(() => (snapshot && index ? stackRoots(snapshot, index, filter) : []), [snapshot, index, filter]);
  // until one is picked: the entry point with the most under it
  const first = useMemo(() => (snapshot && index ? biggestRoot(snapshot, index, roots, filter) : undefined), [snapshot, index, roots, filter]);
  const current = roots.find((r) => r.id === place.root) ?? first;
  const stack = useMemo(() => (snapshot && index && current ? renderStack(snapshot, index, current.id, filter) : undefined), [snapshot, index, current, filter]);

  // zoomed into a block: its path from the top of this entry point's stack
  const { top, trail } = useMemo(() => {
    const trail: { node: StackNode; path: number[] }[] = [];
    let node = stack?.tree;
    const path = place.root === current?.id ? place.path : [];
    for (let i = 0; node && i < path.length; i++) {
      const next: StackNode | undefined = node.kids[path[i]!];
      if (!next) break;
      trail.push({ node, path: path.slice(0, i) });
      node = next;
    }
    return { top: node && { node, path: path.slice(0, trail.length) }, trail };
  }, [stack, place, current]);

  // ---- the box, the zoom, the scroll -----------------------------------------------------------
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  // the same box, for writing its scroll position (state is only read)
  const scrollBox = useRef<HTMLDivElement | null>(null);
  const plot = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState(0);
  const [boxHeight, setBoxHeight] = useState(0);
  const [zoom, setZoom] = useState(1);
  // a block's right-click menu (its code, diff, editor…)
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; entries: MenuEntry[] }>();
  // what the blocks' contents and the drawn range follow: the zoom and scroll once they've settled
  const [settled, setSettled] = useState({ zoom: 1, left: 0, top: 0 });
  const settledRef = useRef(settled);
  settledRef.current = settled;
  // the zoom as last asked (state lags a render behind: wheel steps and the settle read this)
  const zoomRef = useRef(1);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settle = useCallback(() => {
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      const box = scrollBox.current;
      setSettled((s) => {
        const next = { zoom: zoomRef.current, left: box?.scrollLeft ?? 0, top: box?.scrollTop ?? 0 };
        return s.zoom === next.zoom && Math.abs(s.left - next.left) < 1 && Math.abs(s.top - next.top) < 1 ? s : next;
      });
    }, SETTLE_MS);
  }, []);
  const anchor = useRef<{ at: number; from: number; to: number } | null>(null);
  useEffect(() => {
    if (!scroller) return;
    const ro = new ResizeObserver(() => {
      setFit(scroller.clientWidth - 32);
      setBoxHeight(scroller.clientHeight);
    });
    ro.observe(scroller);
    const onScroll = () => settle();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      ro.disconnect();
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [scroller, settle]);
  useEffect(() => () => clearTimeout(settleTimer.current), []);
  const zoomBy = useCallback(
    (factor: number, at?: number) => {
      const box = scrollBox.current;
      const from = zoomRef.current;
      const to = clampZoom(from * factor);
      if (to === from) return;
      zoomRef.current = to;
      if (box) anchor.current = { at: at ?? box.clientWidth / 2, from: anchor.current?.from ?? from, to };
      setZoom(to);
      settle();
    },
    [settle],
  );
  const zoomTo = (z: number) => zoomBy(z / zoomRef.current);
  useLayoutEffect(() => {
    const a = anchor.current;
    const box = scrollBox.current;
    if (!a || !box) return;
    anchor.current = null;
    // the content under the pointer stays under it
    const content = box.scrollLeft + a.at - 16;
    box.scrollLeft = (content * a.to) / a.from - a.at + 16;
  }, [zoom]);
  // ⌘ / Ctrl + wheel: one zoom step per frame, however many wheel events came in it
  useEffect(() => {
    if (!scroller) return;
    let factor = 1;
    let at = 0;
    let frame = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      factor *= Math.exp(-e.deltaY * 0.0025);
      at = e.clientX - scroller.getBoundingClientRect().left;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        zoomBy(factor, at);
        factor = 1;
      });
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      scroller.removeEventListener("wheel", onWheel);
      cancelAnimationFrame(frame);
    };
  }, [scroller, zoomBy]);

  // ---- the layout: once per stack (fractions of its width) --------------------------------------
  const { blocks, depth } = useMemo(() => {
    const out: Block[] = [];
    let deepest = 0;
    if (!top || !snapshot || !index) return { blocks: out, depth: 0 };
    const total = top.node.leaves;
    const nameOf = (el: GraphNode | undefined, id: string) => (el ? (el.kind === "external" ? el.name.replace(/^next\//, "") : displayName(el)) : id);
    const lay = (n: StackNode, path: number[], left: number, d: number, parent?: GraphNode) => {
      const el = snapshot.nodes[n.id];
      deepest = Math.max(deepest, d + 1);
      const tag = el?.kind === "external" || el?.kind === "module" ? n.tag : undefined;
      const name = tag ?? (el?.kind === "component" ? n.tag : undefined) ?? nameOf(el, n.id);
      const role = tag ? nameOf(el, n.id) : (el?.nextRole ?? (el?.kind === "serverAction" ? "server action" : undefined));
      const side = el && el.kind !== "external" ? boundaryOf(el) : undefined;
      const prop = n.via === "renders" ? n.conditions?.find((c) => c.kind === "prop")?.expr : undefined;
      const conds = n.via === "renders" ? n.conditions?.filter((c) => c.kind !== "prop") : undefined;
      const cond = summarize(conds, 200);
      const chipText = cond ?? (n.via === "children" ? "{children}" : n.via === "calls" ? "calls" : undefined);
      out.push({
        node: n,
        path,
        key: path.join("."),
        el,
        fx: left / total,
        fw: n.leaves / total,
        y: d,
        crosses: !!el && boundaryOf(el) === "client" && (!parent || boundaryOf(parent) !== "client") && el.kind !== "external",
        name,
        role,
        side,
        tip: [name, el ? KIND_META[el.kind].label.toLowerCase() : "", side, role !== "server action" ? role : undefined, d === 0 ? (path.length ? "click: a level up" : undefined) : n.kids.length ? "click: open it" : undefined].filter(Boolean).join(" · "),
        chip:
          chipText && d > 0
            ? { text: chipText, plain: !cond, title: conds?.length ? `rendered ${conds.map(formatCondition).join(" ∧ ")}` : chipText === "calls" ? "calls this server action" : "rendered as the layout's children" }
            : undefined,
        badges: badgesOf(snapshot, index, n.id, filter),
        prop,
        tag,
      });
      let at = left;
      n.kids.forEach((k, i) => {
        lay(k, [...path, i], at, d + 1, el);
        at += k.leaves;
      });
    };
    const above = trail.at(-1)?.node;
    lay(top.node, top.path, 0, 0, above ? snapshot.nodes[above.id] : undefined);
    return { blocks: out, depth: deepest };
  }, [top, trail, snapshot, index, filter]);

  // another place (an entry point, a block zoomed into, Back): from the start — left and top (a tree
  // click's block is scrolled to after this); the details changing alone don't move it
  const placeKey = `${current?.id}|${top?.path.join(".")}`;
  useLayoutEffect(() => {
    // the whole of it in view: the zoom back to fit (it's part of the place's transition: no glide)
    zoomRef.current = 1;
    anchor.current = null;
    setZoom(1);
    // (scrollTo forces a layout: only when it's away from the start — the settled scroll knows)
    if (settledRef.current.left !== 0 || settledRef.current.top !== 0) scrollBox.current?.scrollTo({ left: 0, top: 0 });
    setSettled((s) => (s.left === 0 && s.top === 0 && s.zoom === 1 ? s : { zoom: 1, left: 0, top: 0 }));
  }, [placeKey]);

  // the shown element (from the tree, or picked here): its blocks marked — a file's are its declarations'
  const marks = useCallback((b: Block) => !!selectedId && (b.node.id === selectedId || b.el?.moduleId === selectedId), [selectedId]);
  // a tree click lands here: its block scrolled into sight (it may lie outside the drawn range: to its place)
  const scrolled = useRef(focus?.n);
  useEffect(() => {
    if (!focus || focus.n === scrolled.current) return;
    const target = blocks.find(marks);
    const box = scrollBox.current;
    if (!target || !box) return;
    scrolled.current = focus.n;
    const W = fit * zoomRef.current;
    box.scrollTo({ left: Math.max(0, (target.fx + target.fw / 2) * W + 16 - box.clientWidth / 2), top: Math.max(0, target.y * ROW - 40) });
  }, [focus, blocks, marks, fit]);

  // a place change: a view transition (registered for Back / Forward too)
  useEffect(() => {
    // transitions under way (a new one can start before the last has finished)
    let running = 0;
    setStackTransitionRunner((update, morph, after) => {
      const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void>; updateCallbackDone: Promise<void> } };
      if (!doc.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        update();
        after?.();
        return;
      }
      // the same entry point: its visible blocks named by their path glide to where they go
      const named: HTMLElement[] = [];
      const box = scrollBox.current?.getBoundingClientRect();
      if (morph && box && plot.current) {
        const seen = [...plot.current.querySelectorAll<HTMLElement>(".rae-stack__block[data-path]")]
          .map((el) => ({ el, r: el.getBoundingClientRect() }))
          .filter(({ r }) => r.width >= MORPH_MIN && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom)
          .sort((a, b) => b.r.width - a.r.width)
          .slice(0, MORPH_MAX);
        for (const { el } of seen) {
          el.style.viewTransitionName = `rae-sb-${el.dataset.path || "top"}`;
          named.push(el);
        }
      }
      // only the stack's box takes part (the page isn't captured), and the whole transition is clipped to
      // it: blocks gliding in or out never pass over the details, the tree or the bars
      const html = document.documentElement;
      if (box) html.style.setProperty("--rae-vt-clip", `inset(${box.top}px ${window.innerWidth - box.right}px ${window.innerHeight - box.bottom}px ${box.left}px)`);
      running += 1;
      html.classList.add("rae-stack-vt");
      const t = doc.startViewTransition(() => flushSync(update));
      // what follows (the details) once it has played: rendering the panel meanwhile would stall it
      if (after) void t.finished.then(after, after);
      void t.finished.finally(() => {
        running -= 1;
        if (!running) html.classList.remove("rae-stack-vt");
        for (const el of named) el.style.viewTransitionName = "";
      });
    });
    return () => setStackTransitionRunner(undefined);
  }, []);
  // the details (`then`) change after the stack's update, not inside the transition: the panel's render
  // would hold its first frame back (the place is moved first either way: it keeps its own details)
  const go = (root: string, path: number[], then?: () => void) =>
    stackTransition(
      () => useExplorer.getState().stackGo({ root, path }),
      root === current?.id,
      // still there (no other click came meanwhile): its details
      then &&
        (() => {
          const at = useExplorer.getState().stackPlace;
          if (at.root === root && at.path.join(".") === path.join(".")) then();
        }),
    );
  const drillTo = (path: number[], then?: () => void) => current && go(current.id, path, then);

  // ---- what's drawn: near the view, at the settled width ----------------------------------------
  const W = fit * settled.zoom;
  const drawn = useMemo(() => {
    if (W <= 0) return [];
    const view = fit + 32;
    const from = settled.left - OVERSCAN * view;
    const to = settled.left + view * (1 + OVERSCAN);
    // rows: the visible ones and as many again below (and above), never fewer than 12
    const rows = Math.max(12, Math.ceil(boxHeight / ROW) * 2);
    const firstRow = Math.max(0, Math.floor(settled.top / ROW) - Math.ceil(rows / 4));
    return blocks.filter((b) => (b.fx + b.fw) * W >= from && b.fx * W <= to && b.y >= firstRow && b.y < firstRow + rows);
  }, [blocks, W, fit, boxHeight, settled.left, settled.top]);

  // the blocks' elements: only when what's drawn, the width they're drawn at or a mark changes (a zoom
  // step changes only the plot's width: these stay the same objects, React skips them)
  const items = useMemo(() => {
    if (!snapshot) return [];
    const blockMenu = (e: MouseEvent, b: Block) => {
      e.preventDefault();
      setMenu({ at: { x: e.clientX, y: e.clientY }, entries: viewMenuEntries(b.node.id) });
    };
    const pick = (b: Block) => {
      const open = b.el && b.el.kind !== "external" ? () => showDetails(b.el!.id) : undefined;
      // the stack from it (its top block: a level up), then its details — in that order, so the place
      // left keeps the details it had (Back brings them back)
      if (b.y === 0) {
        if (b.path.length) return drillTo(b.path.slice(0, -1), open);
      } else if (b.node.kids.length) return drillTo(b.path, open);
      open?.();
    };
    const onKey = (e: KeyboardEvent, b: Block) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        pick(b);
      }
    };
    const openBadge = (e: MouseEvent, id: string) => {
      e.stopPropagation();
      showDetails(id);
    };
    return drawn.flatMap((b) => {
      const el = b.el;
      const w = Math.max(1, b.fw * W - 2);
      // as many badges as fit, then "+N" — the first one always (it shrinks, its name cut short)
      let room = w - 24;
      let fits = 0;
      for (const x of b.badges) {
        room -= badgeWidth(snapshot.nodes[x.id]?.name ?? "") + 4;
        if (room < (fits + 1 < b.badges.length ? 30 : 0)) break;
        fits++;
      }
      if (b.badges.length) fits = Math.max(1, fits);
      const Icon = el ? KIND_META[el.kind].icon : undefined;
      // comparing, the diff view on: added / changed / removed — the border's colour and a letter
      const change = diffOverlay ? changeOf(snapshot, b.node.id) : undefined;
      // too narrow for text: one element, just its shape (as a library's), no chip — big stacks are mostly these
      if (w < TEXT_MIN)
        return [
          <div
            key={b.key}
            role="button"
            tabIndex={-1}
            className="rae-stack__block rae-stack__sliver"
            data-kind={el?.kind}
            data-change={change}
            data-path={b.key.replaceAll(".", "-")}
            data-crosses={b.crosses ? "" : undefined}
            aria-current={marks(b) || undefined}
            aria-label={b.name}
            title={b.tip}
            style={{ left: pct(b.fx), width: `calc(${pct(b.fw)} - 2px)`, top: b.y * ROW + SLOT, height: BLOCK }}
            onClick={() => pick(b)}
            onContextMenu={(e) => blockMenu(e, b)}
          />,
        ];
      return [
        b.chip && w >= CHIP_MIN && (
          <span
            key={`c${b.key}`}
            className="rae-stack__cond"
            data-plain={b.chip.plain ? "" : undefined}
            title={b.chip.title}
            style={{ left: `calc(${pct(b.fx)} + 2px)`, top: b.y * ROW + 3, maxWidth: Math.max(0, w - 4) }}
          >
            {b.chip.text}
          </span>
        ),
        <div
          key={b.key}
          role="button"
          tabIndex={0}
          className="rae-stack__block"
          data-kind={el?.kind}
          data-path={b.key.replaceAll(".", "-")}
          data-crosses={b.crosses ? "" : undefined}
          aria-current={marks(b) || undefined}
          title={b.tip}
          style={{ left: pct(b.fx), width: `calc(${pct(b.fw)} - 2px)`, top: b.y * ROW + SLOT, height: BLOCK }}
          onClick={() => pick(b)}
          onContextMenu={(e) => blockMenu(e, b)}
          onKeyDown={(e) => onKey(e, b)}
        >
          <div className="rae-card" data-change={change}>
            {w >= TEXT_MIN && (
              <div className="rae-stack__body">
                <div className="rae-stack__row">
                  {change && (
                    <span className="rae-stack__change" data-change={change} title={`${CHANGE_WORD[change]} in this diff`}>
                      {CHANGE_LETTER[change]}
                    </span>
                  )}
                  {Icon && el?.kind !== "component" && !b.tag && <Icon size={13} aria-hidden />}
                  {b.prop && (
                    <span className="rae-rtree__prop" title={`passed to its parent as the prop "${b.prop}"`}>
                      {`{${b.prop}}`}
                    </span>
                  )}
                  <span className="rae-stack__name">
                    {el?.kind === "component" || b.tag ? (
                      <>
                        <span className="rae-jsx">&lt;</span>
                        {b.name}
                        <span className="rae-jsx"> /&gt;</span>
                      </>
                    ) : (
                      b.name
                    )}
                  </span>
                  {w > 140 && b.role && <span className="rae-stack__role">{b.role}</span>}
                  {w > 170 && b.side && b.side !== "server" && (
                    <span className="rae-chip" data-boundary={b.side}>
                      {b.side}
                    </span>
                  )}
                  {w > 190 && el && <CodeActions id={el.id} />}
                </div>
                {b.badges.length > 0 && (
                  <div className="rae-stack__badges">
                    {b.badges.slice(0, fits).map((x) => {
                      const n = snapshot.nodes[x.id];
                      const BadgeIcon = KIND_META[x.kind].icon;
                      return (
                        <button key={x.id} type="button" className="rae-stack__badge" data-kind={x.kind} title={`${n?.name} · ${KIND_META[x.kind].label.toLowerCase()} · ${n?.filePath}`} onClick={(e) => openBadge(e, x.id)}>
                          <BadgeIcon size={11} aria-hidden />
                          <span className="rae-stack__badge-name">{n?.name}</span>
                        </button>
                      );
                    })}
                    {fits < b.badges.length && (
                      <span className="rae-stack__badge" data-more="" title={b.badges.slice(fits).map((x) => snapshot.nodes[x.id]?.name).join(", ")}>
                        +{b.badges.length - fits}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>,
      ];
    });
    // drillTo / go read `current`, which `drawn` (via `blocks`) already follows
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn, W, marks, diffOverlay, snapshot]);

  if (!snapshot) return null;
  if (!current)
    return (
      <div className="rae-view rae-view--empty">
        <p>Nothing renders anything here: no routes with a page, and no component renders another.</p>
      </div>
    );

  // asked for from the tree, but no route renders it
  const missing = focus && focus.id === selectedId && !focus.id.startsWith("dir:") && !blocks.some(marks) ? snapshot.nodes[focus.id] : undefined;
  const nameOf = (n: StackNode) => {
    const el = snapshot.nodes[n.id];
    return el ? (el.kind === "external" ? el.name.replace(/^next\//, "") : displayName(el)) : n.id;
  };
  const isRoutes = roots.some((r) => snapshot.nodes[r.id]?.kind === "route");

  return (
    <div
      className="rae-view rae-stack"
      aria-label="Render stack"
      onKeyDown={(e) => {
        // Esc: a level up when zoomed into a block
        if (e.key === "Escape" && top?.path.length) {
          e.stopPropagation();
          drillTo(top.path.slice(0, -1));
        }
      }}
    >
      <div className="rae-view__bar">
        <div className="rae-stack__roots" role="radiogroup" aria-label={isRoutes ? "Route" : "Component"}>
          {roots.map((r) => (
            <button key={r.id} type="button" role="radio" aria-checked={r.id === current.id} className="rae-view__chip" onClick={() => go(r.id, [])}>
              {r.label}
            </button>
          ))}
        </div>
        {trail.length > 0 && top && (
          <nav className="rae-stack__crumbs" aria-label="Zoomed into">
            {trail.map((t, i) => (
              <span key={i}>
                <button type="button" className="rae-stack__crumb" onClick={() => drillTo(t.path)}>
                  {i === 0 ? current.label : nameOf(t.node)}
                </button>
                <span aria-hidden> › </span>
              </span>
            ))}
            <b aria-current="location">{nameOf(top.node)}</b>
          </nav>
        )}
        {missing && (
          <p className="rae-view__note" role="status">
            <b>{displayName(missing)}</b> isn't in any {isRoutes ? "route's" : "entry point's"} render tree: its details are on the right.
          </p>
        )}
        {stack?.truncated && (
          <p className="rae-view__note" role="status">
            Only the first {STACK_LIMIT} blocks are drawn.
          </p>
        )}
      </div>

      <div
        className="rae-view__scroll"
        ref={(el) => {
          scrollBox.current = el;
          setScroller(el);
        }}
      >
        <div className="rae-stack__plot" ref={plot} style={{ width: fit * zoom, height: depth * ROW }}>
          {items}
        </div>
      </div>

      <div className="rae-stack__foot" role="toolbar" aria-label="Render stack">
        <span className="rae-stack__hint">
          <IconSelect size={13} aria-hidden />
          Click a block to open it · a badge shows its details · ⌘ scroll to zoom
        </span>
        {/* Back / Forward here walk the stack's places (entry points, blocks zoomed into), not the selection */}
        <ActionIconButton label="Back: the previous place in the stack (⌘ [)" icon={<IconBack />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" disabled={!canBack} onClick={goBack} />
        <ActionIconButton label="Forward: the next place in the stack (⌘ ])" icon={<IconForward />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" disabled={!canForward} onClick={goForward} />
        <span className="rae-stack__divider" aria-hidden />
        <ActionIconButton label="Zoom out" icon={<IconMinus />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" disabled={zoom <= ZOOM_MIN} onClick={() => zoomBy(1 / ZOOM_STEP)} />
        <span className="rae-stack__zoom" aria-label="Zoom">
          {Math.round(zoom * 100)}%
        </span>
        <ActionIconButton label="Zoom in" icon={<IconPlus />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" disabled={zoom >= ZOOM_MAX} onClick={() => zoomBy(ZOOM_STEP)} />
        <ActionIconButton label="Fit the width" icon={<IconFit />} size="xs" w="28px" h="28px" minW="28px" color="kind.module.fg" onClick={() => zoomTo(1)} />
      </div>
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu?.entries ?? []} />
    </div>
  );
}
