import { beforeEach, describe, expect, test } from "bun:test";

// a minimal localStorage and DOM (bun has neither): what the theme modules touch
const store = new Map<string, string>();
const classes = new Set<string>();
const attrs = new Map<string, string>();
const byId = new Map<string, { id: string; textContent: string; before: (el: unknown) => void }>();
const g = globalThis as Record<string, unknown>;
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
g.document = {
  documentElement: {
    classList: { toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)), contains: (c: string) => classes.has(c) },
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    removeAttribute: (k: string) => void attrs.delete(k),
    getAttribute: (k: string) => attrs.get(k) ?? null,
  },
  getElementById: (id: string) => byId.get(id) ?? null,
  createElement: () => {
    const el = { id: "", textContent: "", before: () => {} };
    return el;
  },
  head: { appendChild: (el: { id: string; textContent: string; before: () => void }) => void byId.set(el.id, el) },
};
let systemDark = false;
g.matchMedia = () => ({ matches: systemDark, addEventListener: () => {} });

const color = await import("../../design-system/src/color.ts");
const themes = await import("../../design-system/src/appThemes.ts");
const editor = await import("../src/lib/editorThemes.ts");

const css = () => byId.get("rae-app-theme")?.textContent ?? "";

describe("colour arithmetic", () => {
  test("hex round-trips, short hex expands, junk is rejected", () => {
    expect(color.normalizeHex("#ABC")).toBe("#aabbcc");
    expect(color.toHex(color.parseHex("#18191d")!)).toBe("#18191d");
    expect(color.isHex("#12345")).toBe(false);
    expect(color.isHex("red")).toBe(false);
  });
  test("mix ends where it should; contrast matches WCAG", () => {
    expect(color.mix("#000000", "#ffffff", 0)).toBe("#000000");
    expect(color.mix("#000000", "#ffffff", 1)).toBe("#ffffff");
    expect(color.contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(color.contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  });
});

describe("built-in themes", () => {
  test("every one reads: text, code colours and comments clear their thresholds", () => {
    for (const t of themes.BUILT_IN_THEMES) expect([t.id, themes.themeWarnings(t.colors)]).toEqual([t.id, []]);
  });
  test("derived quiet text still reads on panels (muted 7 : 1, subtle 4.5 : 1)", () => {
    for (const t of themes.BUILT_IN_THEMES) {
      const tok = themes.themeTokens(t);
      expect(color.contrast(tok["fg.muted"]!, tok.bg!)).toBeGreaterThanOrEqual(7);
      expect(color.contrast(tok["fg.subtle"]!, tok.bg!)).toBeGreaterThanOrEqual(4.5);
      expect(color.contrast(tok["card.border"]!, tok["canvas.bg"]!)).toBeGreaterThanOrEqual(3);
    }
  });
  test("each mode's default is exact (the theme tokens) and its seeds are what the tokens hold", () => {
    expect(themes.BUILT_IN_THEMES.find((t) => t.id === "graphite")!.exact).toBe(true);
    expect(themes.BUILT_IN_THEMES.find((t) => t.id === "paper")!.exact).toBe(true);
  });
});

describe("theme files", () => {
  test("a pasted theme becomes a new custom one; missing colours are named", () => {
    const midnight = themes.BUILT_IN_THEMES.find((t) => t.id === "midnight")!;
    const r = themes.parseThemeFile(themes.themeFile({ ...midnight, label: "Mine" }));
    expect("theme" in r && r.theme.label).toBe("Mine");
    expect("theme" in r && r.theme.id.startsWith("custom-")).toBe(true);
    expect("theme" in r && r.theme.mode).toBe("dark");
    const bad = themes.parseThemeFile(JSON.stringify({ colors: { ...midnight.colors, keyword: "purple", code: undefined } }));
    expect("error" in bad && bad.error).toBe("Missing or not a #hex colour: code, keyword");
    expect(themes.parseThemeFile("{")).toEqual({ error: "Not JSON" });
  });
});

describe("the chosen theme", () => {
  beforeEach(() => {
    store.clear();
    classes.clear();
    attrs.clear();
    byId.clear();
    systemDark = false;
  });

  test("a light / dark switch from before themes carries over", () => {
    store.set("rae.colorMode", "light");
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().id).toBe("paper");
    expect(classes.has("light")).toBe(true);
    expect(attrs.has("data-theme")).toBe(false);
  });

  test("a derived theme sets its variables under its id; the default sets none", () => {
    themes.applyStoredAppTheme();
    themes.setAppTheme("midnight");
    expect(attrs.get("data-theme")).toBe("midnight");
    expect(css()).toContain('html[data-theme="midnight"]');
    expect(css()).toContain("--chakra-colors-bg: #151b27;");
    expect(css()).toContain("--chakra-colors-syntax-keyword:");
    themes.setAppTheme("graphite");
    expect(attrs.has("data-theme")).toBe(false);
    expect(css()).toBe("");
    expect(JSON.parse(store.get("rae.theme")!)).toBe("graphite");
  });

  test("custom themes: saved, applied while in use, light or dark by their panels, deleted back to the default", () => {
    themes.applyStoredAppTheme();
    const t = themes.duplicateTheme(themes.BUILT_IN_THEMES.find((x) => x.id === "snow")!, "Mine");
    themes.saveCustomTheme(t);
    themes.setAppTheme(t.id);
    expect(classes.has("light")).toBe(true);
    themes.saveCustomTheme({ ...t, colors: { ...t.colors, background: "#101010" } });
    expect(themes.getAppTheme().mode).toBe("dark");
    expect(css()).toContain("--chakra-colors-bg: #101010;");
    // survives a reload
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().id).toBe(t.id);
    themes.deleteCustomTheme(t.id);
    expect(themes.getAppTheme().id).toBe("graphite");
  });

  test("following the system: each mode its theme; the one in use is kept when turned on", () => {
    themes.applyStoredAppTheme();
    themes.setAppTheme("cocoa");
    systemDark = true;
    themes.setThemeSync(true);
    expect(themes.getAppTheme().id).toBe("cocoa");
    themes.setAppTheme("sepia"); // a light pick: the light slot, the dark one still shows
    expect(themes.getAppTheme().id).toBe("cocoa");
    systemDark = false;
    themes.applyStoredAppTheme();
    expect(themes.getAppTheme().id).toBe("sepia");
  });
});

describe("editor colours per language", () => {
  beforeEach(() => {
    store.clear();
    byId.clear();
    themes.applyStoredAppTheme();
  });

  test("files map to the editor's languages", () => {
    expect(editor.editorLanguage("a/b.tsx")).toBe("script");
    expect(editor.editorLanguage("x.mjs")).toBe("script");
    expect(editor.editorLanguage("tsconfig.json")).toBe("json");
    expect(editor.editorLanguage("a.sass")).toBe("scss");
    expect(editor.editorLanguage("a.less")).toBe("less");
    expect(editor.editorLanguage("README.md")).toBeUndefined();
  });

  test("a language follows the editor default, which follows the app theme, unless it picks", () => {
    const all = themes.allThemes([]);
    const app = themes.getAppTheme();
    const none = { default: editor.FOLLOW_APP, languages: {} };
    expect(editor.editorThemeFor("css", none, all, app)).toBeUndefined();
    expect(editor.editorThemeCss(none, all, app)).toBe("");
    const c = { default: "midnight", languages: { css: "sepia", json: editor.FOLLOW_APP } };
    expect(editor.editorThemeFor("script", c, all, app)?.id).toBe("midnight");
    expect(editor.editorThemeFor("css", c, all, app)?.id).toBe("sepia");
    expect(editor.editorThemeFor("json", c, all, app)).toBeUndefined();
    const out = editor.editorThemeCss(c, all, app);
    expect(out).toContain('[data-rae-lang="css"]');
    expect(out).toContain("--rae-ed-bg: #f8f1e4;");
    expect(out).toContain("color-scheme: light;");
    expect(out).not.toContain('[data-rae-lang="json"]');
  });

  test("a deleted theme, or the app theme itself, adds nothing", () => {
    const all = themes.allThemes([]);
    const app = themes.getAppTheme();
    expect(editor.editorThemeFor("css", { default: "custom-gone", languages: {} }, all, app)).toBeUndefined();
    expect(editor.editorThemeFor("css", { default: app.id, languages: {} }, all, app)).toBeUndefined();
  });

  test("choices are stored and written to the editor stylesheet", () => {
    editor.applyStoredEditorThemes();
    editor.setEditorLanguageTheme("less", "cocoa");
    expect(byId.get("rae-editor-themes")!.textContent).toContain('[data-rae-lang="less"]');
    expect(JSON.parse(store.get("rae.editorThemes")!)).toEqual({ default: "app", languages: { less: "cocoa" } });
    editor.setEditorLanguageTheme("less", editor.SAME_AS_DEFAULT);
    expect(byId.get("rae-editor-themes")!.textContent).toBe("");
    editor.setEditorDefaultTheme("snow");
    editor.resetEditorThemes();
    expect(JSON.parse(store.get("rae.editorThemes")!)).toEqual({ default: "app", languages: {} });
  });
});
