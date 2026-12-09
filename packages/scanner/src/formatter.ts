/**
 * The project's code formatter, for the Code view's editor: which one a file falls under (the
 * nearest config: oxfmt, Biome, Prettier, dprint), the indentation it asks for (else .editorconfig's),
 * and formatting a text with it, through the project's own install (node_modules/.bin), as its CLI
 * does on stdin. Its launchers are JS (`#!/usr/bin/env node`): run with this process's runtime, so
 * neither Node nor Bun has to be on PATH (the desktop app's sidecar runs as `bun`: BUN_BE_BUN).
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export type FormatterName = "oxfmt" | "biome" | "prettier" | "dprint";

export interface FormatterInfo {
  /** The formatter the file falls under (its nearest config); none: the editor's defaults. */
  name?: FormatterName;
  /** Its config file. */
  config?: string;
  /** Configured but not installed (no node_modules/.bin/<it>): formatting can't run. */
  missing?: boolean;
  /** The launcher that would run (node_modules/.bin/<it>): the user allows this path, once. */
  bin?: string;
  /** Indentation: the formatter's, else .editorconfig's, else 2 spaces. */
  indent: { tabs: boolean; width: number };
}

const CONFIGS: [FormatterName, string[]][] = [
  ["oxfmt", [".oxfmtrc.json", ".oxfmtrc.jsonc", "oxfmt.config.ts", "oxfmt.config.js", "oxfmt.config.mjs"]],
  ["biome", ["biome.json", "biome.jsonc"]],
  ["prettier", [".prettierrc", ".prettierrc.json", ".prettierrc.json5", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.toml", ".prettierrc.js", ".prettierrc.cjs", ".prettierrc.mjs", "prettier.config.js", "prettier.config.cjs", "prettier.config.mjs", "prettier.config.ts"]],
  ["dprint", ["dprint.json", ".dprint.json", "dprint.jsonc", ".dprint.jsonc"]],
];

/** Each directory from `dir` up to `stop` (included; never above it: nothing outside the repo counts). */
function* upFrom(dir: string, stop: string): Generator<string> {
  let d = resolve(dir);
  if (d !== stop && !d.startsWith(stop + sep)) return;
  for (;;) {
    yield d;
    if (d === stop) return;
    const up = dirname(d);
    if (up === d) return;
    d = up;
  }
}

/**
 * How far up configs and formatters are looked for: the git repository the project is in (a
 * monorepo's config sits at its root, above the package opened), else the project's folder.
 */
function boundaryOf(root: string): string {
  const r = resolve(root);
  let d = r;
  for (;;) {
    if (existsSync(join(d, ".git"))) return d;
    const up = dirname(d);
    if (up === d) return r;
    d = up;
  }
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
};

/** JSON with comments and trailing commas (configs are JSONC), or undefined. */
function readJsonc(path: string): Record<string, unknown> | undefined {
  try {
    const text = readFileSync(path, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:"'\\])\/\/.*$/gm, "$1")
      .replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** The nearest formatter config above a file (a package.json's "prettier" key counts). */
function findConfig(file: string, stop: string): { name: FormatterName; config: string } | undefined {
  for (const d of upFrom(dirname(file), stop)) {
    for (const [name, files] of CONFIGS) for (const f of files) if (existsSync(join(d, f))) return { name, config: join(d, f) };
    const pkg = join(d, "package.json");
    if (existsSync(pkg) && readJsonc(pkg)?.prettier !== undefined) return { name: "prettier", config: pkg };
  }
  return undefined;
}

/** The formatter's launcher in the nearest node_modules/.bin above the file; one leading out of the repo (a link elsewhere) doesn't count. */
function findBin(file: string, name: FormatterName, stop: string): string | undefined {
  const top = real(stop) ?? stop;
  for (const d of upFrom(dirname(file), stop)) {
    const bin = join(d, "node_modules", ".bin", name);
    if (!existsSync(bin)) continue;
    const to = real(bin);
    return to && to.startsWith(top + sep) ? bin : undefined;
  }
  return undefined;
}

/** Indentation a config asks for (only JSON configs are read; a JS one: unknown). */
function indentOf(name: FormatterName, config: string): { tabs?: boolean; width?: number } {
  const c = config.endsWith("package.json") ? (readJsonc(config)?.prettier as Record<string, unknown> | undefined) : /\.(json5?|jsonc)$|rc$/.test(config) ? readJsonc(config) : undefined;
  if (!c || typeof c !== "object") return name === "biome" ? { tabs: true, width: 2 } : {};
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  if (name === "biome") {
    const f = (c.formatter ?? {}) as Record<string, unknown>;
    const js = ((c.javascript as Record<string, unknown> | undefined)?.formatter ?? {}) as Record<string, unknown>;
    const style = (js.indentStyle ?? f.indentStyle ?? "tab") as string;
    return { tabs: style === "tab", width: num(js.indentWidth) ?? num(f.indentWidth) ?? 2 };
  }
  if (name === "dprint") return { tabs: c.useTabs === true ? true : undefined, width: num(c.indentWidth) };
  // Prettier and oxfmt (Prettier's options)
  return { tabs: c.useTabs === true ? true : c.useTabs === false ? false : undefined, width: num(c.tabWidth) };
}

/** .editorconfig's indentation for a TS/JS file: its `[*]` section, then any naming ts / js. */
function editorconfigIndent(file: string, stop: string): { tabs?: boolean; width?: number } {
  for (const d of upFrom(dirname(file), stop)) {
    const p = join(d, ".editorconfig");
    if (!existsSync(p)) continue;
    const out: { tabs?: boolean; width?: number } = {};
    let applies = false;
    for (const raw of readFileSync(p, "utf8").split("\n")) {
      const line = raw.trim();
      const section = /^\[(.+)\]$/.exec(line);
      if (section) {
        applies = section[1] === "*" || /\b(ts|tsx|js|jsx)\b/.test(section[1]!);
        continue;
      }
      const kv = /^(indent_style|indent_size|tab_width)\s*=\s*(\S+)/i.exec(line);
      if (!applies || !kv) continue;
      if (kv[1] === "indent_style") out.tabs = kv[2] === "tab";
      else if (Number(kv[2])) out.width = Number(kv[2]);
    }
    return out;
  }
  return {};
}

const infos = new Map<string, FormatterInfo>();

/** The formatter a file of the project at `root` falls under, and its indentation (cached per directory). */
export function formatterFor(root: string, file: string): FormatterInfo {
  const key = `${resolve(root)}\u0000${dirname(resolve(file))}`;
  const known = infos.get(key);
  if (known) return known;
  const stop = boundaryOf(root);
  const found = findConfig(file, stop);
  const fmt = found ? indentOf(found.name, found.config) : {};
  const ec = editorconfigIndent(file, stop);
  const bin = found && findBin(file, found.name, stop);
  const info: FormatterInfo = {
    ...(found ? { name: found.name, config: found.config, ...(bin ? { bin } : { missing: true }) } : {}),
    indent: { tabs: fmt.tabs ?? ec.tabs ?? false, width: fmt.width ?? ec.width ?? 2 },
  };
  infos.set(key, info);
  return info;
}

/** Forgets what's known (a config written, a formatter installed). */
export const forgetFormatters = () => infos.clear();

/** How each formatter reads a file from stdin and writes it formatted. */
function argsFor(name: FormatterName, file: string): string[] {
  if (name === "oxfmt") return [`--stdin-filepath=${file}`];
  if (name === "biome") return ["format", `--stdin-file-path=${file}`];
  if (name === "prettier") return ["--stdin-filepath", file];
  return ["fmt", "--stdin", file];
}

const FORMAT_TIMEOUT_MS = 15_000;

/**
 * A text formatted as the project's formatter writes it; `text` undefined when it couldn't. It runs
 * the project's own code, so only the launcher the user allowed: `allow` must be its path (another
 * one there since, e.g. a pull, is asked about again).
 */
export function formatText(root: string, file: string, text: string, allow?: string): Promise<{ text?: string; formatter?: FormatterName; error?: string; notAllowed?: boolean }> {
  const info = formatterFor(root, file);
  if (!info.name) return Promise.resolve({ error: "No formatter is configured for this file (oxfmt, Biome, Prettier or dprint)." });
  const bin = info.bin;
  if (!bin) return Promise.resolve({ formatter: info.name, error: `${info.name} is configured (${info.config}) but not installed in this repository: node_modules/.bin/${info.name} is missing.` });
  if (allow !== bin) return Promise.resolve({ formatter: info.name, notAllowed: true, error: `Running ${bin} wasn't allowed.` });
  const name = info.name;
  // dprint is a native binary; the others' launchers are JS, run with this runtime
  const native = name === "dprint" && !readFileSync(bin, "utf8").startsWith("#!");
  const [cmd, args] = native ? [bin, argsFor(name, file)] : [process.execPath, [bin, ...argsFor(name, file)]];
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: dirname(info.config!), env: { ...process.env, BUN_BE_BUN: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), FORMAT_TIMEOUT_MS);
    child.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ formatter: name, error: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      // nothing written for a text that isn't empty: an ignored file (left as it is) or a failure
      if (code === 0 && (out || !text)) done({ text: out, formatter: name });
      else done({ formatter: name, error: (err.trim() || `${name} exited with ${code}`).split("\n").slice(0, 6).join("\n") });
    });
    child.stdin.end(text);
  });
}
