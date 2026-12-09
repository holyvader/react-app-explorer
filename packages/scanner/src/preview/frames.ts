import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { PreviewSite } from "@rae/schema";
import { dataMap, decodeMap, lookup, mapUrlOf, type RawMap, type SourceMap } from "./sourceMap.ts";

/*
 * A stack frame from the page (React's `_debugStack` / a server component's `debugStack`: where its
 * JSX was written) → the source file and line, whatever made the page:
 * - a script the dev server serves (Vite's `/src/App.tsx`, Turbopack's chunks): fetched from it, its
 *   source map (inline or beside it) read;
 * - a file on disk (Turbopack's server chunks, `about://React/Server/file:///…/.next/…`): read there,
 *   only inside the project;
 * - webpack's `webpack-internal:///(…)/./app/page.tsx` (eval'd modules, no map to fetch): the path
 *   only, no line.
 * Maps are fetched when a frame first needs them: a chunk loaded later (lazy, dynamic import, a
 * route's client components) is resolved the first time something from it renders.
 */

interface Frame {
  owner?: string;
  url: string;
  line: number;
  col: number;
}

/** `    at Name (url:1:2)` / `    at url:1:2` (V8), `Name@url:1:2` (WebKit / Gecko). */
export function parseFrame(text: string): Frame | undefined {
  const v8 = /^\s*at (?:(.*?) \()?(.+?):(\d+):(\d+)\)?\s*$/.exec(text);
  const other = v8 ? undefined : /^(.*?)@(.+?):(\d+):(\d+)\s*$/.exec(text);
  const m = v8 ?? other;
  if (!m) return undefined;
  const owner = m[1]?.replace(/^(?:Object|Module)\./, "").replace(/^async /, "") || undefined;
  return { owner, url: m[2]!, line: Number(m[3]), col: Number(m[4]) };
}

export interface Resolver {
  resolve(frames: string[]): Promise<(PreviewSite | null)[]>;
}

/**
 * `upstream`: the dev server's origin, `self`: the proxy's (the page's URLs name it), `root`: the
 * project folder (files read from disk must be inside it).
 */
const parsed = (url: string): URL | undefined => {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
};
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Fetches a dev server URL's text (the proxy's, through the address it pinned); undefined when it fails. */
export type GetText = (url: string) => Promise<string | undefined>;

const plainGet: GetText = async (url) => {
  const res = await fetch(url, { headers: { "accept-encoding": "identity" } }).catch(() => undefined);
  return res?.ok ? res.text() : undefined;
};

export function createResolver(upstream: string, self: string, root: string, get: GetText = plainGet): Resolver {
  const maps = new Map<string, Promise<SourceMap | null>>();
  const selfOrigin = parsed(self)?.origin;
  const upstreamOrigin = parsed(upstream)?.origin;
  const realRoot = (() => {
    try {
      return realpathSync(root);
    } catch {
      return root;
    }
  })();

  const insideRoot = (file: string) => {
    try {
      const real = realpathSync(file);
      const rel = relative(realRoot, real);
      return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
    } catch {
      return false;
    }
  };

  /** A script's text: through the dev server (its URL), or from disk inside the project. */
  const readScript = async (where: string): Promise<string | undefined> => {
    if (where.startsWith("file://")) {
      const file = fileURLToPath(where);
      return /\.(m|c)?js$/.test(file) && insideRoot(file) ? readFileSync(file, "utf8") : undefined;
    }
    const url = toUpstream(where);
    return url ? get(url) : undefined;
  };

  const readMap = async (where: string): Promise<RawMap | undefined> => {
    if (where.startsWith("file://")) {
      const file = fileURLToPath(where);
      if (!file.endsWith(".map") || !existsSync(file) || !insideRoot(file)) return undefined;
      return JSON.parse(readFileSync(file, "utf8")) as RawMap;
    }
    const url = toUpstream(where);
    const text = url ? await get(url) : undefined;
    try {
      return text ? (JSON.parse(text) as RawMap) : undefined;
    } catch {
      return undefined;
    }
  };

  /** The page's URL on the dev server: the proxy's origin swapped for the dev server's; other hosts refused. */
  // origins compared parsed, never as string prefixes: `http://127.0.0.1:5123@evil.com/` or `:51234`
  // would pass for a proxy on `:5123`
  const toUpstream = (url: string): string | undefined => {
    const u = parsed(url);
    if (!u || u.username || u.password) return undefined;
    if (u.origin === selfOrigin) return upstreamOrigin + u.pathname + u.search;
    if (u.origin === upstreamOrigin) return u.href;
    return undefined;
  };

  const mapOf = (script: string): Promise<SourceMap | null> => {
    let p = maps.get(script);
    if (!p) {
      p = (async () => {
        const code = await readScript(script);
        if (code === undefined) return null;
        const ref = mapUrlOf(code);
        if (!ref) return null;
        const inline = dataMap(ref);
        if (inline) return decodeMap(inline, script);
        const at = new URL(ref, script).href;
        const raw = await readMap(at);
        return raw ? decodeMap(raw, at) : null;
      })().catch(() => null);
      maps.set(script, p);
    }
    return p;
  };

  /** A map's source (`turbopack:///[project]/app/page.tsx`, `webpack://_N_E/./x.tsx`, a URL, a path) → a project path. */
  const tidy = (source: string): string => {
    let s = source
      .replace(/^turbopack:\/\/\/\[project\]\//, "")
      .replace(/^webpack:\/\/[^/]*\//, "")
      .replace(/[?#].*$/, "");
    if (s.startsWith("file://")) s = fileURLToPath(s);
    else if (/^https?:\/\//.test(s)) {
      const u = parsed(s);
      if (u && (u.origin === selfOrigin || u.origin === upstreamOrigin)) s = safeDecode(u.pathname);
    }
    if (s.startsWith("/@fs/")) s = s.slice(4);
    if (isAbsolute(s) && (s.startsWith(realRoot + sep) || s.startsWith(root + sep))) s = relative(s.startsWith(realRoot) ? realRoot : root, s);
    return s.replace(/^\.\//, "");
  };

  const resolveOne = async (text: string): Promise<PreviewSite | null> => {
    const f = parseFrame(text);
    if (!f) return null;
    let url = f.url.replace(/^(?:about|rsc):\/\/React\/[^/]+\//, "");
    // webpack's eval'd modules: the path is in the URL; their lines are the generated code's
    const wp = /^webpack-internal:\/\/\/(?:\([^)]*\)\/)?(.+)$/.exec(url);
    if (wp) return { file: tidy(wp[1]!), owner: f.owner };
    url = url.replace(/\?\d+$/, ""); // React's `?<n>` on server frames
    if (!/^(https?|file):\/\//.test(url)) return null;
    const map = await mapOf(url);
    if (map) {
      const at = lookup(map, f.line - 1, f.col - 1);
      if (at) return { file: tidy(at.source), line: at.line + 1, col: at.column + 1, owner: f.owner };
    }
    // no map: the URL's own path (a dev server serving sources as they are)
    const path = url.startsWith("file://") ? fileURLToPath(url) : new URL(url).pathname;
    return /\.[cm]?[jt]sx?$/.test(path) && !/\/_next\/|\/chunks\//.test(path) ? { file: tidy(path), line: f.line, col: f.col, owner: f.owner } : null;
  };

  return {
    resolve: (frames) => Promise.all(frames.map((t) => resolveOne(t).catch(() => null))),
  };
}
