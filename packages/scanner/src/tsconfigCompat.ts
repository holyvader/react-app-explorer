import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseJsonc } from "./resolve.ts";

/**
 * TypeScript 7 (tsgo) dropped `baseUrl`: a config that still sets it gets TS5102, its `paths` no
 * longer resolve against it (TS5090 for targets like "src/*"), and bare imports under it ("models/x")
 * aren't found. Projects written for TypeScript 5 then see "Cannot find module '@/models/Money'".
 *
 * `legacyConfigLayer` rewrites such configs the way TypeScript suggests, for the checker only (a
 * file-system layer; nothing is written): `baseUrl` removed, every `paths` target made relative to
 * the config file, and a `"*"` pattern added for what `baseUrl` itself used to resolve.
 */

const CONFIG = /^(tsconfig[^/\\]*|jsconfig)\.json$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "coverage"]);
const MAX_DEPTH = 6;
const MAX_CONFIGS = 200;

interface Raw {
  extends?: string | string[];
  compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]>; [k: string]: unknown };
  [k: string]: unknown;
}

interface Effective {
  /** `baseUrl` in effect (absolute), own or inherited. */
  baseUrl?: string;
  /** `paths` in effect (own, else inherited whole), with the folder its relative targets start from. */
  paths?: { map: Record<string, string[]>; dir: string };
}

function read(path: string): Raw | undefined {
  try {
    const json = parseJsonc(readFileSync(path, "utf8"));
    return json && typeof json === "object" ? (json as Raw) : undefined;
  } catch {
    return undefined;
  }
}

/** The file a relative or absolute `extends` names (package presets are left out: they don't set project aliases). */
function extendsFile(dir: string, spec: string): string | undefined {
  if (!spec.startsWith(".") && !isAbsolute(spec)) return undefined;
  const abs = resolve(dir, spec);
  for (const f of [abs, abs + ".json", join(abs, "tsconfig.json")]) {
    try {
      if (statSync(f).isFile()) return f;
    } catch {
      // not there
    }
  }
  return undefined;
}

function effectiveOf(path: string, cache: Map<string, Effective>, seen = new Set<string>()): Effective {
  const hit = cache.get(path);
  if (hit) return hit;
  const result: Effective = {};
  if (seen.has(path)) return result;
  seen.add(path);
  const json = read(path);
  if (!json) return result;
  const dir = dirname(path);
  // later `extends` entries win, and the config's own options win over all of them
  for (const ext of [json.extends ?? []].flat()) {
    if (typeof ext !== "string") continue;
    const f = extendsFile(dir, ext);
    if (!f) continue;
    const base = effectiveOf(f, cache, seen);
    if (base.baseUrl) result.baseUrl = base.baseUrl;
    if (base.paths) result.paths = base.paths;
  }
  const co = json.compilerOptions ?? {};
  if (typeof co.baseUrl === "string") result.baseUrl = resolve(dir, co.baseUrl);
  if (co.paths && typeof co.paths === "object") result.paths = { map: co.paths, dir };
  cache.set(path, result);
  return result;
}

/** A target as TS 7 wants it: relative to the config's folder, starting with "./" or "../". */
function relativeTarget(fromDir: string, abs: string): string {
  let r = relative(fromDir, abs).split(sep).join("/");
  if (!r) r = ".";
  return r.startsWith(".") ? r : "./" + r;
}

/**
 * The config rewritten for TypeScript 7 (see the top of the file), or undefined when it doesn't
 * rely on `baseUrl` and works as it is.
 */
export function rewriteLegacyConfig(path: string, cache = new Map<string, Effective>()): string | undefined {
  const json = read(path);
  if (!json) return undefined;
  const eff = effectiveOf(path, cache);
  if (!eff.baseUrl) return undefined;
  const dir = dirname(path);
  const paths: Record<string, string[]> = {};
  // with `baseUrl` set, TypeScript 5 resolved every `paths` target against it
  for (const [pattern, targets] of Object.entries(eff.paths?.map ?? {})) {
    if (!Array.isArray(targets)) continue;
    paths[pattern] = targets.filter((t) => typeof t === "string").map((t) => relativeTarget(dir, isAbsolute(t) ? t : resolve(eff.baseUrl!, t)));
  }
  // what `baseUrl` itself resolved: "models/Money" → <baseUrl>/models/Money (packages still fall through to node_modules)
  if (!paths["*"]) paths["*"] = [relativeTarget(dir, eff.baseUrl) + "/*"];
  const co = { ...(json.compilerOptions ?? {}) };
  delete co.baseUrl;
  co.paths = paths;
  return JSON.stringify({ ...json, compilerOptions: co }, null, 2);
}

/** The project's tsconfig / jsconfig files (build output and dependencies left out). */
export function findConfigs(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (found.length >= MAX_CONFIGS) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isFile() && CONFIG.test(e.name)) found.push(join(dir, e.name));
      else if (e.isDirectory() && depth < MAX_DEPTH && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) walk(join(dir, e.name), depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

/**
 * The project's configs that rely on `baseUrl`, rewritten for TypeScript 7 (absolute path → text),
 * along with the configs outside the project they extend (a monorepo's shared base).
 */
export function legacyConfigLayer(root: string): Record<string, string> {
  if (!existsSync(root)) return {};
  const cache = new Map<string, Effective>();
  const files: Record<string, string> = {};
  const todo = findConfigs(root);
  const seen = new Set<string>();
  while (todo.length) {
    const path = todo.pop()!;
    if (seen.has(path) || path.split(sep).includes("node_modules")) continue;
    seen.add(path);
    const text = rewriteLegacyConfig(path, cache);
    if (text) files[path] = text;
    for (const ext of [read(path)?.extends ?? []].flat()) {
      const f = typeof ext === "string" ? extendsFile(dirname(path), ext) : undefined;
      if (f) todo.push(f);
    }
  }
  return files;
}
