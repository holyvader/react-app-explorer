import { type AppTheme, allThemes, getThemeState, mix, onAppThemeChange } from "@rae/design-system";
import { useSyncExternalStore } from "react";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * The Code view's colours, per language. Each language the editor knows (scripts, JSON, CSS,
 * SCSS / Sass, Less) follows the editor default, which follows the app theme, unless one is picked:
 * any app theme, built-in or custom, lends the editor its code colours. The editor's ground
 * (`.rae-codev__code`, which holds the editor, its sticky line and peeks) carries `data-rae-lang`;
 * a stylesheet of our own sets `--rae-ed-*` there, and the editor's theme and highlighting read
 * those with the app's `syntax.*` tokens as fallback. So a change is a new stylesheet: no editor
 * is rebuilt.
 */

export type EditorLanguage = "script" | "json" | "css" | "scss" | "less";

export const EDITOR_LANGUAGES: { id: EditorLanguage; label: string; files: string }[] = [
  { id: "script", label: "TypeScript & JavaScript", files: ".ts .tsx .js .jsx .mjs .cjs" },
  { id: "json", label: "JSON", files: ".json .jsonc" },
  { id: "css", label: "CSS", files: ".css" },
  { id: "scss", label: "SCSS & Sass", files: ".scss .sass" },
  { id: "less", label: "Less", files: ".less" },
];

/** The editor language of a file, by its extension. */
export function editorLanguage(file: string): EditorLanguage | undefined {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  if (/^[mc]?[jt]sx?$/.test(ext)) return "script";
  if (ext === "json" || ext === "jsonc") return "json";
  if (ext === "css") return "css";
  if (ext === "scss" || ext === "sass") return "scss";
  if (ext === "less") return "less";
  return undefined;
}

/** "app": the app theme's code colours; any other value is an app theme's id. */
export const FOLLOW_APP = "app";
/** A language's "same as the editor default". */
export const SAME_AS_DEFAULT = "default";

export interface EditorThemeChoice {
  /** The editor default: FOLLOW_APP or a theme id. */
  default: string;
  /** Per language: SAME_AS_DEFAULT (or missing), FOLLOW_APP or a theme id. */
  languages: Partial<Record<EditorLanguage, string>>;
}

const KEY = "rae.editorThemes";
const EMPTY: EditorThemeChoice = { default: FOLLOW_APP, languages: {} };

function read(): EditorThemeChoice {
  const v = readSetting<unknown>(KEY, null);
  if (!v || typeof v !== "object") return EMPTY;
  const o = v as Record<string, unknown>;
  const languages: EditorThemeChoice["languages"] = {};
  const raw = o.languages && typeof o.languages === "object" ? (o.languages as Record<string, unknown>) : {};
  for (const l of EDITOR_LANGUAGES) if (typeof raw[l.id] === "string" && raw[l.id] !== SAME_AS_DEFAULT) languages[l.id] = raw[l.id] as string;
  return { default: typeof o.default === "string" ? o.default : FOLLOW_APP, languages };
}

let choice: EditorThemeChoice | undefined;
const listeners = new Set<() => void>();

const current = () => (choice ??= read());

/** The theme a language's code is shown in (undefined: the app theme's own code colours). */
export function editorThemeFor(lang: EditorLanguage, c: EditorThemeChoice, themes: readonly AppTheme[], app: AppTheme): AppTheme | undefined {
  const pick = c.languages[lang] ?? c.default;
  const id = pick === SAME_AS_DEFAULT ? c.default : pick;
  if (id === FOLLOW_APP) return undefined;
  const theme = themes.find((t) => t.id === id);
  // a theme since deleted, or the app theme itself: nothing to override
  return !theme || theme.id === app.id ? undefined : theme;
}

/** The `--rae-ed-*` variables of a theme's code colours. */
export function editorVariables(theme: AppTheme): Record<string, string> {
  const c = theme.colors;
  return {
    "--rae-ed-bg": c.code,
    "--rae-ed-fg": c.text,
    "--rae-ed-gutter": mix(c.text, c.code, 0.5),
    "--rae-ed-active": mix(c.code, c.text, theme.mode === "dark" ? 0.05 : 0.04),
    "--rae-ed-bracket": mix(c.code, c.text, 0.35),
    // the other occurrences of the word at the caret / the selection
    "--rae-ed-match": mix(c.code, theme.mode === "dark" ? "#6f8cff" : "#3f5fe0", theme.mode === "dark" ? 0.22 : 0.14),
    "--rae-ed-keyword": c.keyword,
    "--rae-ed-type": c.type,
    "--rae-ed-name": c.name,
    "--rae-ed-literal": c.string,
    "--rae-ed-punct": c.punctuation,
    "--rae-ed-comment": c.comment,
    "color-scheme": theme.mode,
  };
}

/** The stylesheet for a choice: one rule per language whose colours aren't the app theme's. */
export function editorThemeCss(c: EditorThemeChoice, themes: readonly AppTheme[], app: AppTheme): string {
  const rules: string[] = [];
  for (const l of EDITOR_LANGUAGES) {
    const theme = editorThemeFor(l.id, c, themes, app);
    if (!theme) continue;
    const vars = editorVariables(theme);
    rules.push(`[data-rae-lang="${l.id}"] {\n${Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`).join("\n")}\n}`);
  }
  return rules.join("\n");
}

const STYLE_ID = "rae-editor-themes";

function apply() {
  if (typeof document === "undefined") return;
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  const themes = getThemeState();
  const text = editorThemeCss(current(), allThemes(themes.custom), themes.active);
  if (style.textContent !== text) style.textContent = text;
}

let installed = false;
/** Applies the stored editor colours, and keeps them in step with the app's themes (call once at startup). */
export function applyStoredEditorThemes() {
  choice = read();
  if (!installed) {
    installed = true;
    onAppThemeChange(() => apply());
  }
  apply();
}


/** Picks the editor default (FOLLOW_APP or a theme id). */
export function setEditorDefaultTheme(id: string) {
  choice = { ...current(), default: id };
  save();
}

/** Picks a language's theme (SAME_AS_DEFAULT, FOLLOW_APP or a theme id). */
export function setEditorLanguageTheme(lang: EditorLanguage, id: string) {
  const languages = { ...current().languages };
  if (id === SAME_AS_DEFAULT) delete languages[lang];
  else languages[lang] = id;
  choice = { ...current(), languages };
  save();
}

/** Every language back to the editor default, and that to the app theme. */
export function resetEditorThemes() {
  choice = EMPTY;
  save();
}

function save() {
  writeSetting(KEY, current());
  apply();
  for (const l of listeners) l();
}

/** The editor colours chosen, re-rendering when they change. */
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useEditorThemes(): EditorThemeChoice {
  return useSyncExternalStore(subscribe, current);
}
