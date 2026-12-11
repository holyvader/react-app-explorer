/*
 * Source maps, read just enough to answer "which source line made this generated line:col": plain
 * maps (v3 `mappings`) and index maps (`sections`, Turbopack's chunks). No dependency: the live
 * preview resolves a few frames per page, each map decoded once and kept.
 */

/** A decoded map: per generated line (0-based), its segments sorted by column. */
export interface DecodedMap {
  sources: string[];
  lines: Segment[][];
}
/** [generated column, source index, source line, source column], all 0-based. */
type Segment = [number, number, number, number];

export interface IndexMap {
  sections: { offset: { line: number; column: number }; map: SourceMap }[];
}
export type SourceMap = DecodedMap | IndexMap;

export interface RawMap {
  version?: number;
  sources?: (string | null)[];
  sourceRoot?: string;
  mappings?: string;
  sections?: { offset: { line: number; column: number }; map?: RawMap }[];
}

const B64 = new Int8Array(128).fill(-1);
"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".split("").forEach((c, i) => (B64[c.charCodeAt(0)] = i));

/** Decodes a raw map; `base` resolves relative sources (the map's own URL or path). */
export function decodeMap(raw: RawMap, base: string): SourceMap {
  if (raw.sections) return { sections: raw.sections.filter((s) => s.map).map((s) => ({ offset: s.offset, map: decodeMap(s.map!, base) })) };
  const root = raw.sourceRoot ?? "";
  const sources = (raw.sources ?? []).map((s) => joinSource(base, root, s ?? ""));
  const lines: Segment[][] = [];
  const m = raw.mappings ?? "";
  let line: Segment[] = [];
  let col = 0;
  let src = 0;
  let sLine = 0;
  let sCol = 0;
  let i = 0;
  const vlq = () => {
    let value = 0;
    let shift = 0;
    for (;;) {
      const d = B64[m.charCodeAt(i++)]!;
      value += (d & 31) << shift;
      if (!(d & 32)) break;
      shift += 5;
    }
    return value & 1 ? -(value >>> 1) : value >>> 1;
  };
  while (i <= m.length) {
    const c = m[i];
    if (c === undefined || c === ";") {
      line.sort((a, b) => a[0] - b[0]);
      lines.push(line);
      line = [];
      col = 0;
      i++;
      if (c === undefined) break;
      continue;
    }
    if (c === ",") {
      i++;
      continue;
    }
    col += vlq();
    const next = m[i];
    if (next !== undefined && next !== "," && next !== ";") {
      src += vlq();
      sLine += vlq();
      sCol += vlq();
      if (m[i] !== undefined && m[i] !== "," && m[i] !== ";") vlq(); // a name index
      line.push([col, src, sLine, sCol]);
    } else line.push([col, -1, 0, 0]); // a segment mapped to no source (a bundler's own code)
  }
  return { sources, lines };
}

/**
 * Where the generated code switches between the project's own code and the rest (unmapped glue, a
 * package's code), as CDP's `Debugger.setBlackboxedRanges` takes it: positions where the state
 * flips, the first interval being the project's. `isOwn` tells a source of the project's.
 */
export function ignoreRanges(map: SourceMap, isOwn: (source: string) => boolean): { lineNumber: number; columnNumber: number }[] {
  const events: [number, number, boolean][] = [];
  const walk = (m: SourceMap, dl: number, dc: number) => {
    if ("sections" in m) {
      for (const sec of m.sections) walk(sec.map, dl + sec.offset.line, sec.offset.line === 0 ? dc + sec.offset.column : sec.offset.column);
      return;
    }
    const own = (seg: Segment) => seg[1] >= 0 && isOwn(m.sources[seg[1]]!);
    m.lines.forEach((segs, gl) => {
      const col0 = gl === 0 ? dc : 0;
      if (!segs.length) {
        events.push([dl + gl, col0, false]);
        return;
      }
      events.push([dl + gl, col0, own(segs[0]!)]);
      for (const seg of segs) events.push([dl + gl, seg[0] + col0, own(seg)]);
    });
    // after the map's last line: not its code
    events.push([dl + m.lines.length, 0, false]);
  };
  walk(map, 0, 0);
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: { lineNumber: number; columnNumber: number }[] = [];
  let state = true;
  for (const [line, col, own] of events) {
    if (own === state) continue;
    const last = out.at(-1);
    // two flips at one place cancel out
    if (last && last.lineNumber === line && last.columnNumber === col) out.pop();
    else out.push({ lineNumber: line, columnNumber: col });
    state = own;
  }
  return out;
}

/** The source position of a generated one (0-based line and column), or undefined. */
export function lookup(map: SourceMap, line: number, column: number): { source: string; line: number; column: number } | undefined {
  if ("sections" in map) {
    let found: IndexMap["sections"][number] | undefined;
    for (const s of map.sections) {
      if (s.offset.line < line || (s.offset.line === line && s.offset.column <= column)) found = s;
      else break;
    }
    if (!found) return undefined;
    return lookup(found.map, line - found.offset.line, line === found.offset.line ? column - found.offset.column : column);
  }
  const segs = map.lines[line];
  if (!segs?.length) return undefined;
  let best: Segment | undefined;
  // (a segment of no source is skipped here: a position in it reads as the code around it, as before)
  for (const s of segs) {
    if (s[0] > column) break;
    if (s[1] >= 0) best = s;
  }
  best ??= segs.find((s) => s[1] >= 0);
  if (!best) return undefined;
  const source = map.sources[best[1]];
  return source === undefined ? undefined : { source, line: best[2], column: best[3] };
}

/** Every source a map names (an index map's sections' too). */
export function sourcesIn(map: SourceMap): string[] {
  return "sections" in map ? [...new Set(map.sections.flatMap((s) => sourcesIn(s.map)))] : map.sources;
}

/**
 * Where a source line (0-based) runs in the generated code: for each generated line holding a segment
 * of it, the first such segment's column; the generated lines in order. `isFile` picks the source.
 * A line with no segment of its own (blank, a comment) takes the next line that has one (as DevTools
 * moves a breakpoint down), up to 20 lines on.
 */
export function generatedFor(map: SourceMap, isFile: (source: string) => boolean, line: number): { line: number; col: number }[] {
  for (let want = line; want < line + 20; want++) {
    const out = generatedExact(map, isFile, want);
    if (out.length) return out;
  }
  return [];
}

function generatedExact(map: SourceMap, isFile: (source: string) => boolean, line: number): { line: number; col: number }[] {
  if ("sections" in map)
    return map.sections.flatMap((s) => generatedExact(s.map, isFile, line).map((p) => ({ line: p.line + s.offset.line, col: p.line === 0 ? p.col + s.offset.column : p.col })));
  const wanted = new Set<number>();
  map.sources.forEach((src, i) => isFile(src) && wanted.add(i));
  if (!wanted.size) return [];
  const out: { line: number; col: number }[] = [];
  map.lines.forEach((segs, gl) => {
    const hit = segs.find((s) => wanted.has(s[1]) && s[2] === line);
    if (hit) out.push({ line: gl, col: hit[0] });
  });
  return out;
}

/** A map's source, made absolute against the map's location when it's relative (no scheme, no leading `/`). */
function joinSource(base: string, root: string, source: string): string {
  const s = root && !/^[a-z][\w+.-]*:/i.test(source) && !source.startsWith("/") ? `${root.replace(/\/$/, "")}/${source}` : source;
  if (/^[a-z][\w+.-]*:/i.test(s) || s.startsWith("/")) return s;
  try {
    return new URL(s, base.includes("://") ? base : `file://${base}`).href;
  } catch {
    return s;
  }
}

/** The `sourceMappingURL` comment of a script (the last one), or undefined. */
export function mapUrlOf(code: string): string | undefined {
  const re = /\/\/[#@] sourceMappingURL=([^\s'"]+)\s*$/gm;
  let last: string | undefined;
  for (let m = re.exec(code); m; m = re.exec(code)) last = m[1];
  return last;
}

/** A `data:` map's JSON, or undefined. */
export function dataMap(url: string): RawMap | undefined {
  const m = /^data:application\/json[^,]*?(;base64)?,(.*)$/s.exec(url);
  if (!m) return undefined;
  try {
    const text = m[1] ? Buffer.from(m[2]!, "base64").toString("utf8") : decodeURIComponent(m[2]!);
    return JSON.parse(text) as RawMap;
  } catch {
    return undefined;
  }
}
