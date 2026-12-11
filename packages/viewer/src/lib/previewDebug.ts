import type { LiveInstance, LivePath, LiveValue } from "@rae/schema";
import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";
import type { PropShape } from "./liveValues.ts";

/*
 * Debug in the live preview (its bar's bug toggle, `rae.previewDebug`): the page counts renders and
 * sends the values of the instances shown in the details (`watched`). PreviewView keeps this store up
 * to date and puts in `bridge` the requests that need the page (expand a value, set props / state);
 * the details' Live values section (components/debug) reads it.
 */

export interface DebugBridge {
  expand(id: number, path: LivePath): Promise<LiveValue | undefined>;
  /** Resolves with an error message, or undefined once React took the new props. */
  setProps(id: number, props: Record<string, unknown>, remove: string[]): Promise<string | undefined>;
  setState(id: number, hook: number | undefined, value: unknown): Promise<string | undefined>;
}

interface PreviewDebugState {
  on: boolean;
  /** The instances of the element shown in the details that are on the page (their order on the page). */
  watched: number[];
  /** The page's last values per watched instance. */
  values: Record<number, LiveInstance>;
  /** Renders per element on the page (all its instances together), while Debug is on. */
  rendersByNode: Record<string, number>;
  bridge?: DebugBridge;
  setOn(on: boolean): void;
}

export const usePreviewDebug = create<PreviewDebugState>((set) => ({
  on: readSetting<boolean>("rae.previewDebug", false),
  watched: [],
  values: {},
  rendersByNode: {},
  setOn: (on) => {
    writeSetting("rae.previewDebug", on || undefined);
    set(on ? { on } : { on, values: {}, rendersByNode: {} });
  },
}));

/** Renders per element: each instance's count added up under the element it matched. */
export function rendersByNode(counts: Map<number, number>, matched: Map<number, string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [inst, n] of counts) {
    const node = matched.get(inst);
    if (node) out[node] = (out[node] ?? 0) + n;
  }
  return out;
}

/** Whether two render tallies are the same. */
export function sameCounts(a: Record<string, number>, b: Record<string, number>): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

/** Prop shapes per element (file + loc + snapshot), fetched once per snapshot. */
const shapes = new Map<string, Promise<PropShape[] | undefined>>();
export function fetchPropShapes(root: string, file: string, line: number, col: number, rev: string | undefined): Promise<PropShape[] | undefined> {
  const key = `${root}\u0000${file}\u0000${line}:${col}\u0000${rev ?? ""}`;
  let p = shapes.get(key);
  if (!p) {
    const q = new URLSearchParams({ path: root, file, line: String(line), col: String(col), ...(rev ? { rev } : {}) });
    p = fetch(`/api/code/propShapes?${q}`)
      .then((r) => r.json() as Promise<{ props?: PropShape[]; error?: string }>)
      .then((r) => (Array.isArray(r.props) ? r.props : undefined))
      .catch(() => undefined);
    shapes.set(key, p);
    if (shapes.size > 200) shapes.delete(shapes.keys().next().value!);
  }
  return p;
}
