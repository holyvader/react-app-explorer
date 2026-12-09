/**
 * The project's formatter in the Code view: the indentation the editor uses (the formatter's
 * config, else .editorconfig's), ⌥⌘L / ⇧⌥F to reformat the file, and formatting on save
 * (Settings → Editor). Known per folder (a monorepo's packages may differ), asked once.
 *
 * Formatting runs the project's own code (its node_modules/.bin/<formatter>), so it runs only once
 * the user has allowed that launcher for the project (`rae.formatterAllowed`: project → its path;
 * another path there since is asked about again). Until then saving doesn't format, and ⌥⌘L asks.
 */
import { create } from "zustand";
import { type FormatterInfo, fetchFormatter, formatCode } from "./api.ts";
import { readSetting, writeSetting } from "./settings.ts";

export const FORMAT_ON_SAVE_KEY = "rae.formatOnSave";
export const formatOnSave = () => readSetting(FORMAT_ON_SAVE_KEY, true);

export const DEFAULT_FORMATTER: FormatterInfo = { indent: { tabs: false, width: 2 } };

const known = new Map<string, FormatterInfo>();
const asked = new Map<string, Promise<FormatterInfo>>();
const folderOf = (root: string, file: string) => `${root}\u0000${file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ""}`;

/** What's known already (instant), or undefined: `loadFormatter` asks. */
export const formatterKnown = (root: string, file: string) => known.get(folderOf(root, file));

export function loadFormatter(root: string, file: string): Promise<FormatterInfo> {
  const key = folderOf(root, file);
  let p = asked.get(key);
  if (!p) {
    p = fetchFormatter(root, file)
      .catch(() => DEFAULT_FORMATTER)
      .then((info) => {
        known.set(key, info);
        return info;
      });
    asked.set(key, p);
  }
  return p;
}

const ALLOWED_KEY = "rae.formatterAllowed";
const allowedFor = (root: string) => readSetting<Record<string, string[]>>(ALLOWED_KEY, {})[root] ?? [];
export const isAllowed = (root: string, info: FormatterInfo | undefined) => !!info?.bin && allowedFor(root).includes(info.bin);
function allow(root: string, bin: string) {
  const all = readSetting<Record<string, string[]>>(ALLOWED_KEY, {});
  all[root] = [...new Set([...(all[root] ?? []), bin])];
  writeSetting(ALLOWED_KEY, all);
  useFormatterAsk.setState((s) => ({ allowed: s.allowed + 1 }));
}
/** Forgets every formatter allowed (Settings → Editor). */
export function forgetAllowedFormatters() {
  writeSetting(ALLOWED_KEY, {});
  useFormatterAsk.setState((s) => ({ allowed: s.allowed + 1 }));
}

/** The question on screen (FormatterTrust.tsx answers it); `allowed` bumps when an answer is kept. */
export const useFormatterAsk = create<{ ask?: { root: string; info: FormatterInfo; answer: (yes: boolean) => void }; allowed: number }>(() => ({ allowed: 0 }));

function askToRun(root: string, info: FormatterInfo): Promise<boolean> {
  useFormatterAsk.getState().ask?.answer(false);
  return new Promise((resolve) => {
    useFormatterAsk.setState({
      ask: {
        root,
        info,
        answer: (yes) => {
          useFormatterAsk.setState({ ask: undefined });
          if (yes && info.bin) allow(root, info.bin);
          resolve(yes);
        },
      },
    });
  });
}

/**
 * The text formatted, or why not (no formatter, not installed, a syntax error…). Not allowed yet:
 * asked (`ask`, ⌥⌘L), else skipped (`skipped`: on save).
 */
export async function formatWithProject(root: string, file: string, text: string, ask: boolean): Promise<{ text?: string; error?: string; name?: string; skipped?: boolean }> {
  const info = await loadFormatter(root, file);
  if (!info.name) return { error: "No formatter is configured for this file (oxfmt, Biome, Prettier or dprint)" };
  if (!info.bin) return { error: `${formatterLabel(info)} is configured (${info.config}) but not installed in this repository`, name: formatterLabel(info) };
  if (!isAllowed(root, info) && !(ask && (await askToRun(root, info)))) return { skipped: true, name: formatterLabel(info) };
  const r = await formatCode(root, file, text, info.bin).catch((e: Error) => ({ error: e.message, text: undefined, notAllowed: false }));
  return { text: r.text, error: r.error, name: formatterLabel(info) };
}

const NAMES: Record<string, string> = { oxfmt: "oxfmt", biome: "Biome", prettier: "Prettier", dprint: "dprint" };
export const formatterLabel = (info: FormatterInfo | undefined) => (info?.name ? NAMES[info.name] : undefined);
