/**
 * App themes: the interface's colours (panels, sidebars, text, borders, the diagram's ground, code).
 *
 * A theme is a dozen seed colours (`ThemeColors`); everything else (quieter text, raised rows,
 * hairlines, the canvas's dots, card fills, code colours) is derived from them in OKLab, so a custom
 * theme needs only those. Graphite (dark) and Paper (light) are the theme's own token values
 * (theme.ts): picking them adds no overrides. Any other theme writes its variables under
 * `html[data-theme="…"]` in a plain unlayered <style> (as diagram palettes do: Chakra's layers lose
 * to it), placed before the palettes' so a chosen diagram palette still wins on the canvas.
 *
 * The choice is stored as `rae.theme` (an id); `rae.themeSync` follows the system's light / dark
 * with `rae.themeLight` / `rae.themeDark`; custom themes live in `rae.customThemes`.
 */
import { useSyncExternalStore } from "react";
import { contrast, isDark, isHex, mix, normalizeHex, oklch } from "./color.ts";

export type ThemeMode = "light" | "dark";

/** The seeds a theme is made of (all hex). */
export interface ThemeColors {
  /** Panels, dialogs, menus. */
  background: string;
  /** Toolbar, activity bar, tab strips, status bar. */
  sidebar: string;
  text: string;
  border: string;
  /** The diagram's ground (a diagram palette other than Paper sets its own). */
  canvas: string;
  /** The code's ground: editor, peeks, tooltips' code. */
  code: string;
  keyword: string;
  type: string;
  /** Names: variables, properties, attributes. */
  name: string;
  /** Strings and numbers. */
  string: string;
  punctuation: string;
  comment: string;
}

export const THEME_COLOR_KEYS = ["background", "sidebar", "text", "border", "canvas", "code", "keyword", "type", "name", "string", "punctuation", "comment"] as const satisfies readonly (keyof ThemeColors)[];

/** What each seed is called in the theme editor, in two groups. */
export const THEME_COLOR_FIELDS: { key: keyof ThemeColors; label: string; group: "Interface" | "Code" }[] = [
  { key: "background", label: "Panels", group: "Interface" },
  { key: "sidebar", label: "Toolbar & tab strips", group: "Interface" },
  { key: "text", label: "Text", group: "Interface" },
  { key: "border", label: "Borders", group: "Interface" },
  { key: "canvas", label: "Diagram background", group: "Interface" },
  { key: "code", label: "Code background", group: "Code" },
  { key: "keyword", label: "Keywords", group: "Code" },
  { key: "type", label: "Types & tags", group: "Code" },
  { key: "name", label: "Names", group: "Code" },
  { key: "string", label: "Strings & numbers", group: "Code" },
  { key: "punctuation", label: "Punctuation", group: "Code" },
  { key: "comment", label: "Comments", group: "Code" },
];

export interface AppTheme {
  id: string;
  label: string;
  mode: ThemeMode;
  colors: ThemeColors;
  hint?: string;
  /** A built-in theme (not editable; duplicate it to change it). */
  builtIn?: boolean;
  /** The theme tokens themselves: nothing is overridden. */
  exact?: boolean;
}

const DARK_SYNTAX = { keyword: oklch(0.8, 0.1, 300), type: oklch(0.8, 0.1, 175), string: oklch(0.82, 0.11, 55) };
const LIGHT_SYNTAX = { keyword: oklch(0.5, 0.13, 300), type: oklch(0.48, 0.1, 175), string: oklch(0.52, 0.12, 55) };

/** The built-in themes, dark first, in the order the picker shows them. */
export const BUILT_IN_THEMES: readonly AppTheme[] = [
  {
    id: "graphite",
    label: "Graphite",
    mode: "dark",
    hint: "The default dark",
    exact: true,
    colors: { background: "#18191d", sidebar: "#141518", text: "#e6e7ea", border: "#26282d", canvas: "#121316", code: "#121316", ...DARK_SYNTAX, name: "#e6e7ea", punctuation: "#6e727a", comment: "#9a9da4" },
  },
  {
    id: "midnight",
    label: "Midnight",
    mode: "dark",
    hint: "Deep blue-black",
    colors: { background: "#151b27", sidebar: "#10151f", text: "#dde4ef", border: "#243043", canvas: "#0f141d", code: "#0f141d", keyword: oklch(0.8, 0.11, 320), type: oklch(0.82, 0.1, 195), name: "#dde4ef", string: oklch(0.84, 0.11, 75), punctuation: "#6b7891", comment: "#8591a7" },
  },
  {
    id: "cocoa",
    label: "Cocoa",
    mode: "dark",
    hint: "Warm brown dark",
    colors: { background: "#1f1a17", sidebar: "#1a1512", text: "#ece3d9", border: "#352d27", canvas: "#181310", code: "#181310", keyword: oklch(0.78, 0.11, 350), type: oklch(0.8, 0.09, 150), name: "#ece3d9", string: oklch(0.84, 0.11, 85), punctuation: "#85776a", comment: "#a39383" },
  },
  {
    id: "black",
    label: "High contrast dark",
    mode: "dark",
    hint: "White on black",
    colors: { background: "#000000", sidebar: "#000000", text: "#ffffff", border: "#5a5a5a", canvas: "#000000", code: "#000000", keyword: oklch(0.85, 0.13, 300), type: oklch(0.87, 0.12, 175), name: "#ffffff", string: oklch(0.88, 0.12, 70), punctuation: "#b0b0b0", comment: "#bdbdbd" },
  },
  {
    id: "paper",
    label: "Paper",
    mode: "light",
    hint: "The default light",
    exact: true,
    colors: { background: "#ffffff", sidebar: "#efeeea", text: "#1f1e1c", border: "#e2e0da", canvas: "#f3f2ee", code: "#f7f6f3", ...LIGHT_SYNTAX, name: "#1f1e1c", punctuation: "#a3a097", comment: "#6b6964" },
  },
  {
    id: "snow",
    label: "Snow",
    mode: "light",
    hint: "Cool white",
    colors: { background: "#ffffff", sidebar: "#f2f5f9", text: "#18202c", border: "#dce2ea", canvas: "#f4f6f9", code: "#fbfcfd", keyword: oklch(0.5, 0.15, 310), type: oklch(0.5, 0.11, 190), name: "#18202c", string: oklch(0.52, 0.13, 50), punctuation: "#8a94a3", comment: "#677181" },
  },
  {
    id: "sepia",
    label: "Sepia",
    mode: "light",
    hint: "Warm cream",
    colors: { background: "#fbf5ea", sidebar: "#f1e8d7", text: "#3a2f23", border: "#e3d5be", canvas: "#f4ecdd", code: "#f8f1e4", keyword: oklch(0.5, 0.13, 340), type: oklch(0.48, 0.1, 160), name: "#3a2f23", string: oklch(0.52, 0.12, 60), punctuation: "#9c8b74", comment: "#76664f" },
  },
  {
    id: "ink",
    label: "High contrast light",
    mode: "light",
    hint: "Black on white",
    colors: { background: "#ffffff", sidebar: "#ffffff", text: "#000000", border: "#5e5e5e", canvas: "#ffffff", code: "#ffffff", keyword: oklch(0.42, 0.18, 300), type: oklch(0.4, 0.12, 190), name: "#000000", string: oklch(0.42, 0.14, 45), punctuation: "#4a4a4a", comment: "#555555" },
  },
];

export const DEFAULT_THEME: Record<ThemeMode, string> = { dark: "graphite", light: "paper" };

const SELECTION_BLUE: Record<ThemeMode, string> = { dark: oklch(0.72, 0.16, 262), light: oklch(0.52, 0.21, 262) };

/** `kind.serverAction.solid` → `--chakra-colors-kind-server-action-solid`. */
const cssVar = (path: string) => `--chakra-colors-${path.replace(/\./g, "-").replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;

/** `color` moved toward `toward` until it reads at `ratio` against `on` (or as far as it goes). */
export function ensureContrast(color: string, on: string, ratio: number, toward: string): string {
  if (contrast(color, on) >= ratio) return color;
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const c = mix(color, toward, t);
    if (contrast(c, on) >= ratio) return c;
  }
  return toward;
}

/** Every token a theme sets, by token path (`fg.muted`), derived from its seeds. */
export function themeTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const bg = c.background;
  const fg = c.text;
  const raised = (t: number) => mix(bg, fg, t);
  const cardBg = dark ? raised(0.045) : mix(bg, "#ffffff", 0.6);
  const blue = SELECTION_BLUE[theme.mode];
  return {
    bg: bg,
    "bg.panel": bg,
    "bg.subtle": raised(0.025),
    "bg.muted": raised(0.06),
    "bg.emphasized": raised(0.1),
    fg: fg,
    "fg.muted": ensureContrast(mix(fg, bg, 0.22), bg, 7, fg),
    "fg.subtle": ensureContrast(mix(fg, bg, 0.36), bg, 4.5, fg),
    "fg.disabled": mix(fg, bg, 0.62),
    border: c.border,
    "border.muted": mix(c.border, bg, 0.3),
    "border.subtle": mix(c.border, bg, 0.3),
    "border.emphasized": mix(c.border, fg, 0.1),
    "gray.subtle": raised(0.06),
    "gray.muted": raised(0.1),
    "gray.emphasized": mix(c.border, fg, 0.15),
    "shell.bg": c.sidebar,
    "shell.border": c.border,
    "panel.bg": bg,
    "canvas.bg": c.canvas,
    "canvas.grid": mix(c.canvas, fg, 0.03),
    "canvas.dot": mix(c.canvas, fg, dark ? 0.12 : 0.2),
    "card.bg": cardBg,
    "card.bgSelected": mix(cardBg, fg, 0.05),
    "card.frame": mix(c.canvas, bg, 0.6),
    "card.border": ensureContrast(mix(c.border, fg, 0.3), c.canvas, 3, fg),
    "selection.rowBg": mix(bg, blue, dark ? 0.16 : 0.1),
    "selection.treeRow": mix(bg, blue, dark ? 0.3 : 0.2),
    "syntax.name": c.name,
    "syntax.type": c.type,
    "syntax.literal": c.string,
    "syntax.keyword": c.keyword,
    "syntax.punct": c.punctuation,
    "syntax.comment": c.comment,
    "syntax.bg": c.code,
  };
}

/** A theme's CSS variables (none for an exact one). */
export function themeVariables(theme: AppTheme): Record<string, string> {
  if (theme.exact) return {};
  return Object.fromEntries(Object.entries(themeTokens(theme)).map(([k, v]) => [cssVar(k), v]));
}

/** What a theme does badly, worst first: text that doesn't read on its ground. */
export function themeWarnings(colors: ThemeColors): string[] {
  const out: string[] = [];
  const check = (fgKey: keyof ThemeColors, bgKey: keyof ThemeColors, min: number, what: string) => {
    const r = contrast(colors[fgKey], colors[bgKey]);
    if (r < min) out.push(`${what}: ${r.toFixed(1)} : 1 (needs ${min})`);
  };
  check("text", "background", 4.5, "Text on panels");
  check("text", "sidebar", 4.5, "Text on the toolbar");
  for (const k of ["keyword", "type", "name", "string"] as const) check(k, "code", 4.5, `${THEME_COLOR_FIELDS.find((f) => f.key === k)!.label} on code`);
  check("comment", "code", 3, "Comments on code");
  return out;
}

// ---- custom themes ---------------------------------------------------------------------------

const K = { theme: "rae.theme", sync: "rae.themeSync", light: "rae.themeLight", dark: "rae.themeDark", custom: "rae.customThemes", legacyMode: "rae.colorMode" } as const;

function readJson<T>(key: string, fallback: T, valid: (v: unknown) => v is T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    let v: unknown = raw;
    try {
      v = JSON.parse(raw);
    } catch {
      // a raw string (written before JSON)
    }
    return valid(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or unavailable: applied for this session only
  }
}

const isString = (v: unknown): v is string => typeof v === "string";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

/** A theme read from storage or a pasted file, checked and normalised; undefined when it isn't one. */
export function toAppTheme(v: unknown, id?: string): AppTheme | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const colors = o.colors as Record<string, unknown> | undefined;
  if (!colors || typeof colors !== "object") return undefined;
  const out = {} as ThemeColors;
  for (const k of THEME_COLOR_KEYS) {
    const value = colors[k];
    if (!isString(value) || !isHex(value)) return undefined;
    out[k] = normalizeHex(value);
  }
  const label = isString(o.label) && o.label.trim() ? o.label.trim().slice(0, 40) : "Custom theme";
  const mode: ThemeMode = o.mode === "light" || o.mode === "dark" ? o.mode : isDark(out.background) ? "dark" : "light";
  return { id: id ?? (isString(o.id) && o.id.startsWith("custom-") ? o.id : newThemeId()), label, mode, colors: out };
}

export const newThemeId = () => `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A theme as a file to share: `{ "name", "mode", "colors" }`, the format `parseThemeFile` reads. */
export function themeFile(theme: AppTheme): string {
  return JSON.stringify({ $schema: "rae-theme/1", label: theme.label, mode: theme.mode, colors: theme.colors }, null, 2);
}

/** A pasted theme file → a new custom theme, or why not. */
export function parseThemeFile(text: string): { theme: AppTheme } | { error: string } {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { error: "Not JSON" };
  }
  const missing = THEME_COLOR_KEYS.filter((k) => !isString((v as { colors?: Record<string, unknown> })?.colors?.[k]) || !isHex((v as { colors: Record<string, string> }).colors[k]!));
  if (missing.length) return { error: `Missing or not a #hex colour: ${missing.join(", ")}` };
  return { theme: toAppTheme(v, newThemeId())! };
}

// ---- the chosen theme -------------------------------------------------------------------------

export interface ThemeState {
  /** The theme picked (used unless following the system). */
  id: string;
  sync: boolean;
  light: string;
  dark: string;
  custom: AppTheme[];
  /** The theme in use. */
  active: AppTheme;
}

const listeners = new Set<() => void>();
let state: ThemeState | undefined;

const systemDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

function readState(): Omit<ThemeState, "active"> {
  const custom = readJson<unknown[]>(K.custom, [], Array.isArray)
    .map((t) => toAppTheme(t))
    .filter((t): t is AppTheme => !!t);
  // before themes: a light / dark switch
  const legacy = readJson<string>(K.legacyMode, "dark", isString) === "light" ? "paper" : "graphite";
  return {
    id: readJson(K.theme, legacy, isString),
    sync: readJson(K.sync, false, isBool),
    light: readJson(K.light, DEFAULT_THEME.light, isString),
    dark: readJson(K.dark, DEFAULT_THEME.dark, isString),
    custom,
  };
}

/** Every theme: built-ins, then custom ones. */
export const allThemes = (custom: readonly AppTheme[]): AppTheme[] => [...BUILT_IN_THEMES, ...custom];

function resolve(s: Omit<ThemeState, "active">): AppTheme {
  const all = allThemes(s.custom);
  const find = (id: string) => all.find((t) => t.id === id);
  if (s.sync) {
    const mode: ThemeMode = systemDark() ? "dark" : "light";
    const t = find(mode === "dark" ? s.dark : s.light);
    return t && t.mode === mode ? t : find(DEFAULT_THEME[mode])!;
  }
  return find(s.id) ?? find(DEFAULT_THEME.dark)!;
}

const STYLE_ID = "rae-app-theme";

function apply(theme: AppTheme) {
  const root = document.documentElement;
  root.classList.toggle("dark", theme.mode === "dark");
  root.classList.toggle("light", theme.mode === "light");
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    // before the diagram palettes' (same specificity: theirs win on the canvas)
    const palettes = document.getElementById("rae-diagram-palettes");
    if (palettes) palettes.before(style);
    else document.head.appendChild(style);
  }
  const vars = themeVariables(theme);
  if (theme.exact) {
    root.removeAttribute("data-theme");
    style.textContent = "";
  } else {
    root.setAttribute("data-theme", theme.id);
    const sel = `html[data-theme="${theme.id.replace(/"/g, "")}"]`;
    style.textContent = `${sel} {\n${Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`).join("\n")}\n}`;
  }
}

function commit(next: Omit<ThemeState, "active">) {
  const prev = state;
  state = { ...next, active: resolve(next) };
  apply(state.active);
  if (prev) for (const l of listeners) l();
}

let watching = false;
function watchSystem() {
  if (watching || typeof matchMedia !== "function") return;
  watching = true;
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (state?.sync) commit(state);
  });
}

/** Applies the stored theme (call once at startup, after the stored settings are loaded). */
export function applyStoredAppTheme() {
  state = undefined;
  commit(readState());
  watchSystem();
}

const current = (): ThemeState => {
  if (!state) applyStoredAppTheme();
  return state!;
};

/** Picks a theme. Following the system, it becomes that mode's theme (and shows if the mode is on). */
export function setAppTheme(id: string) {
  const s = current();
  const theme = allThemes(s.custom).find((t) => t.id === id);
  if (!theme) return;
  writeJson(K.theme, id);
  const next = { ...s, id };
  if (s.sync) {
    next[theme.mode] = id;
    writeJson(theme.mode === "dark" ? K.dark : K.light, id);
  }
  commit(next);
}

/** Follows the system's light / dark (with the chosen theme for each), or not. */
export function setThemeSync(on: boolean) {
  const s = current();
  writeJson(K.sync, on);
  // the theme in use becomes its mode's choice, so turning it on changes nothing until the system does
  const next = { ...s, sync: on };
  if (on) {
    next[s.active.mode] = s.active.id;
    writeJson(s.active.mode === "dark" ? K.dark : K.light, s.active.id);
  } else {
    next.id = s.active.id;
    writeJson(K.theme, s.active.id);
  }
  commit(next);
}

/** Adds or updates a custom theme (applied at once when it's the one in use). */
export function saveCustomTheme(theme: AppTheme) {
  const s = current();
  const t: AppTheme = { ...theme, builtIn: false, exact: false, mode: isDark(theme.colors.background) ? "dark" : "light" };
  const custom = s.custom.some((c) => c.id === t.id) ? s.custom.map((c) => (c.id === t.id ? t : c)) : [...s.custom, t];
  writeJson(K.custom, custom.map(({ id, label, mode, colors }) => ({ id, label, mode, colors })));
  commit({ ...s, custom });
}

/** Removes a custom theme; if it was in use, its mode's default takes over. */
export function deleteCustomTheme(id: string) {
  const s = current();
  const gone = s.custom.find((c) => c.id === id);
  if (!gone) return;
  const custom = s.custom.filter((c) => c.id !== id);
  writeJson(K.custom, custom.map(({ id, label, mode, colors }) => ({ id, label, mode, colors })));
  const next = { ...s, custom };
  const fallback = DEFAULT_THEME[gone.mode];
  if (next.id === id) {
    next.id = fallback;
    writeJson(K.theme, fallback);
  }
  if (next.light === id) {
    next.light = DEFAULT_THEME.light;
    writeJson(K.light, DEFAULT_THEME.light);
  }
  if (next.dark === id) {
    next.dark = DEFAULT_THEME.dark;
    writeJson(K.dark, DEFAULT_THEME.dark);
  }
  commit(next);
}

/** A copy of any theme as a new custom one (not saved). */
export function duplicateTheme(theme: AppTheme, label = `${theme.label} copy`): AppTheme {
  return { id: newThemeId(), label, mode: theme.mode, colors: { ...theme.colors } };
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** The themes and the choice, re-rendering when either changes. */
export const useAppThemes = (): ThemeState => useSyncExternalStore(subscribe, current);

/** The themes and the choice (outside React). */
export const getThemeState = (): ThemeState => current();

/** The theme in use (outside React). */
export const getAppTheme = (): AppTheme => current().active;

/** Subscribes to theme changes (outside React); returns the unsubscribe. */
export const onAppThemeChange = subscribe;
