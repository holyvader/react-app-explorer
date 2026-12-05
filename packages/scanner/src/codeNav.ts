import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { SyntaxKind } from "typescript/ast";
import { getNameOfDeclaration } from "typescript/ast/utils";
import { API, type Project, type Snapshot as TsSnapshot, SymbolFlags } from "typescript/async";
import { tsgoPath } from "./types/tsgo.ts";

/*
 * The Code view's IDE operations (go to declaration, find usages), answered by TypeScript 7 (tsgo)
 * through its API: one checker per project folder, kept while it's used, closed after IDLE_MS.
 * Positions are 1-based lines and 0-based UTF-16 columns (what an editor shows), never offsets:
 * the viewer's lines have no `\r`.
 */

const IDLE_MS = 10 * 60_000;

/** A place in the code: a file (relative to the project folder, `/`-separated; absolute when outside it). */
export interface CodeLocation {
  file: string;
  line: number;
  col: number;
  endCol: number;
  /** The line's text (for lists). */
  text: string;
  /** Outside the project folder (a library's types, node_modules). */
  outside?: boolean;
  /** For usages: how the name is used there. */
  role?: "declaration" | "import" | "usage";
}

export interface CodeNavAnswer {
  /** The name at the position asked about, when there is one. */
  name?: string;
  locations: CodeLocation[];
  error?: string;
}

interface Session {
  api: API;
  snapshot?: TsSnapshot;
  /** The viewer's snapshot this checker last saw: another one means files changed. */
  rev?: string;
  timer?: ReturnType<typeof setTimeout>;
  queue: Promise<unknown>;
}

const sessions = new Map<string, Session>();

function sessionFor(root: string): Session {
  let s = sessions.get(root);
  if (!s) {
    const exe = tsgoPath();
    s = { api: new API({ cwd: root, ...(exe ? { tsserverPath: exe } : {}) }), queue: Promise.resolve() };
    sessions.set(root, s);
  }
  clearTimeout(s.timer);
  const session = s;
  s.timer = setTimeout(() => closeSession(root, session), IDLE_MS);
  s.timer.unref?.();
  return s;
}

function closeSession(root: string, s: Session) {
  if (sessions.get(root) === s) sessions.delete(root);
  clearTimeout(s.timer);
  void s.api.close().catch(() => {});
}

/** Closes every checker (the server stopping). */
export function closeCodeNav() {
  for (const [root, s] of sessions) closeSession(root, s);
}

/** Lines' starts of a text, `\r\n` or `\n`. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

const texts = new Map<string, { text: string; starts: number[] }>();
function fileText(path: string): { text: string; starts: number[] } {
  const known = texts.get(path);
  if (known) return known;
  const text = readFileSync(path, "utf8");
  const t = { text, starts: lineStarts(text) };
  texts.set(path, t);
  return t;
}

function lineAt(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function locate(root: string, path: string, start: number, end: number): CodeLocation {
  const { text, starts } = fileText(path);
  const n = lineAt(starts, start);
  const lineStart = starts[n]!;
  const lineEnd = n + 1 < starts.length ? starts[n + 1]! - 1 : text.length;
  const lineText = text.slice(lineStart, lineEnd).replace(/\r$/, "");
  const rel = relative(root, path);
  const outside = rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("node_modules");
  return {
    file: rel.startsWith("..") || isAbsolute(rel) ? path : rel.split(sep).join("/"),
    line: n + 1,
    col: start - lineStart,
    endCol: Math.min(end, lineEnd) - lineStart,
    text: lineText,
    ...(outside ? { outside: true } : {}),
  };
}

type TsNode = {
  kind: number;
  pos: number;
  end: number;
  parent?: TsNode;
  text?: string;
  getStart(sf?: unknown): number;
  forEachChild<T>(cb: (n: TsNode) => T): T | undefined;
};

/** The innermost node at `offset` (an identifier, usually). */
function nodeAt(sf: TsNode, offset: number): TsNode {
  let found = sf;
  const visit = (n: TsNode): true | undefined => {
    if (n.getStart(sf) <= offset && offset < n.end) {
      found = n;
      n.forEachChild(visit);
      return true;
    }
    return undefined;
  };
  sf.forEachChild(visit);
  return found;
}

/** A node's own text span (no leading trivia): identifiers by their text, else its start. */
function span(n: TsNode, sf: TsNode): [number, number] {
  if (typeof n.text === "string" && (n.kind === SyntaxKind.Identifier || n.kind === SyntaxKind.PrivateIdentifier)) return [n.end - n.text.length, n.end];
  return [n.getStart(sf), n.end];
}

const IMPORT_KINDS = new Set<number>([SyntaxKind.ImportSpecifier, SyntaxKind.ImportClause, SyntaxKind.NamespaceImport, SyntaxKind.ExportSpecifier, SyntaxKind.ImportEqualsDeclaration]);

/** Opens (or refreshes) the checker on the file, and finds the node at the position. */
async function prepare(root: string, file: string, line: number, col: number, rev: string | undefined) {
  const s = sessionFor(root);
  const path = isAbsolute(file) ? file : join(root, file);
  if (!s.snapshot || s.rev !== rev) {
    // files changed (another snapshot): read them again
    texts.clear();
    s.snapshot = s.snapshot ? await s.snapshot.update({ openFiles: [path], fileNotifications: { invalidateAll: true } }) : await s.api.createSnapshot({ openFiles: [path] });
    s.rev = rev;
  } else if (!(await s.snapshot.getDefaultProjectForFile(path))) {
    s.snapshot = await s.snapshot.update({ openFiles: [path] });
  }
  const project = await s.snapshot.getDefaultProjectForFile(path);
  if (!project) throw new Error(`No TypeScript project holds ${file}`);
  const sf = (await project.program.getSourceFile(path)) as unknown as TsNode | undefined;
  if (!sf) throw new Error(`TypeScript doesn't know ${file}`);
  const { starts, text } = fileText(path);
  const offset = Math.min((starts[line - 1] ?? text.length) + col, text.length);
  const node = nodeAt(sf, offset);
  return { s, project, sf, node, offset, path };
}

/** One request at a time per project: the checker's snapshot is shared. */
function serial<T>(root: string, run: () => Promise<T>): Promise<T> {
  const s = sessionFor(root);
  const next = s.queue.then(run, run);
  s.queue = next.catch(() => {});
  return next;
}

function nameOf(node: TsNode): string | undefined {
  return node.kind === SyntaxKind.Identifier || node.kind === SyntaxKind.PrivateIdentifier ? node.text : undefined;
}

/** Where the name at a position is declared (through imports: the declaration itself, not the import). */
export function findDefinition(root: string, file: string, line: number, col: number, rev?: string): Promise<CodeNavAnswer> {
  return serial(root, async () => {
    try {
      const { project, node } = await prepare(root, file, line, col, rev);
      const name = nameOf(node);
      if (!name) return { locations: [] };
      let sym = await project.checker.getSymbolAtLocation(node as never);
      if (sym && sym.flags & SymbolFlags.Alias) sym = (await project.checker.getAliasedSymbol(sym)) ?? sym;
      // a shorthand property (`{ value }`): the value it stands for
      if (node.parent?.kind === SyntaxKind.ShorthandPropertyAssignment) sym = (await project.checker.getShorthandAssignmentValueSymbol(node.parent as never)) ?? sym;
      if (!sym) return { name, locations: [] };
      const locations: CodeLocation[] = [];
      for (const d of sym.declarations) {
        const decl = (await d.resolve(project)) as unknown as TsNode | undefined;
        if (!decl) continue;
        const declSf = await sourceFileOf(project, d.path);
        if (!declSf) continue;
        const target = (getNameOfDeclaration(decl as never) as unknown as TsNode | undefined) ?? decl;
        const [start, end] = span(target, declSf);
        locations.push(locate(root, d.path, start, end));
      }
      return { name, locations };
    } catch (e) {
      return { locations: [], error: (e as Error).message };
    }
  });
}

async function sourceFileOf(project: Project, path: string): Promise<TsNode | undefined> {
  return (await project.program.getSourceFile(path)) as unknown as TsNode | undefined;
}

/** Every place the name at a position is used, its declaration and imports marked as such. */
export function findUsages(root: string, file: string, line: number, col: number, rev?: string): Promise<CodeNavAnswer> {
  return serial(root, async () => {
    try {
      const { project, node, offset } = await prepare(root, file, line, col, rev);
      const name = nameOf(node);
      if (!name) return { locations: [] };
      const entries = await project.languageService.getReferencedSymbolsForNode(node as never, offset);
      const seen = new Set<string>();
      const locations: CodeLocation[] = [];
      const defs = new Set<string>();
      for (const entry of entries) {
        const def = (await entry.definition.resolve(project)) as unknown as TsNode | undefined;
        const defSf = def && (await sourceFileOf(project, entry.definition.path));
        if (def && defSf) {
          const target = (getNameOfDeclaration(def as never) as unknown as TsNode | undefined) ?? def;
          defs.add(`${entry.definition.path}:${span(target, defSf)[0]}`);
        }
      }
      for (const entry of entries) {
        for (const h of entry.references) {
          const ref = (await h.resolve(project)) as unknown as TsNode | undefined;
          const refSf = ref && (await sourceFileOf(project, h.path));
          if (!ref || !refSf) continue;
          const [start, end] = span(ref, refSf);
          const key = `${h.path}:${start}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const loc = locate(root, h.path, start, end);
          let p = ref.parent;
          // `import { a as b }`: the name sits in the specifier
          while (p && p.kind === SyntaxKind.Identifier) p = p.parent;
          loc.role = p && IMPORT_KINDS.has(p.kind) ? "import" : defs.has(key) ? "declaration" : "usage";
          locations.push(loc);
        }
      }
      locations.sort((a, b) => (a.outside === b.outside ? 0 : a.outside ? 1 : -1) || a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
      return { name, locations };
    } catch (e) {
      return { locations: [], error: (e as Error).message };
    }
  });
}

/** Parses `/api/code/definition|usages` query parameters. */
export function parseCodeNavQuery(q: URLSearchParams): { root: string; file: string; line: number; col: number; rev?: string } | { error: string } {
  const root = q.get("path");
  const file = q.get("file");
  const line = Number(q.get("line"));
  const col = Number(q.get("col"));
  if (!root || !file) return { error: "path and file are required" };
  if (!Number.isInteger(line) || line < 1 || !Number.isInteger(col) || col < 0) return { error: "line (from 1) and col (from 0) are required" };
  if (file.split(/[\\/]/).includes("..")) return { error: "file must be inside the project" };
  return { root, file, line, col, rev: q.get("rev") ?? undefined };
}
