import { readSetting, usePersistentState, writeSetting } from "./settings.ts";

/**
 * Which IDE's keys the menus name. Both sets are bound at once (F12 and ⌘B both go to a declaration);
 * this only picks the one a menu shows beside an item, as VS Code and JetBrains each show one binding.
 */
export type Keymap = "vscode" | "jetbrains";
export const KEYMAP_KEY = "rae.keymap";
export const KEYMAPS: { value: Keymap; label: string }[] = [
  { value: "vscode", label: "VS Code" },
  { value: "jetbrains", label: "JetBrains" },
];

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl+";
const ALT = isMac ? "⌥" : "Alt+";
const SHIFT = isMac ? "⇧" : "Shift+";
const CTRL = isMac ? "⌃" : "Ctrl+";
const DEL = isMac ? "⌫" : "Delete";

/**
 * One action's keys per keymap; a single string when both IDEs agree (or only one is bound here).
 * Only keys the app really handles: a hint for a key that does nothing would mislead.
 */
const KEYS = {
  declaration: { vscode: "F12", jetbrains: `${MOD}B` },
  peek: `${ALT}F12`,
  implementation: { vscode: `${MOD}F12`, jetbrains: `${MOD}${ALT}B` },
  typeDefinition: `${MOD}${SHIFT}B`,
  usages: { vscode: `${SHIFT}F12`, jetbrains: `${ALT}F7` },
  callHierarchy: { vscode: `${ALT}${SHIFT}H`, jetbrains: `${CTRL}${ALT}H` },
  rename: { vscode: "F2", jetbrains: `${SHIFT}F6` },
  format: { vscode: `${SHIFT}${ALT}F`, jetbrains: `${MOD}${ALT}L` },
  findInFiles: `${MOD}${SHIFT}F`,
  symbolInFile: `${MOD}${SHIFT}O`,
  line: "⌃G",
  cut: `${MOD}X`,
  copy: `${MOD}C`,
  paste: `${MOD}V`,
  selectAll: `${MOD}A`,
  reopenTab: `${MOD}${SHIFT}T`,
  split: `${MOD}\\`,
  remove: DEL,
  undo: `${MOD}Z`,
  redo: `${MOD}${SHIFT}Z`,
  panel: `${MOD}J`,
  claude: isMac ? "⌃⌘I" : "Ctrl+Alt+I",
} as const;
export type KeyAction = keyof typeof KEYS;

let current: Keymap = readSetting<Keymap>(KEYMAP_KEY, "vscode");

/** The key a menu shows for an action, in the keymap picked in Settings. */
export function keyHint(action: KeyAction): string {
  const k = KEYS[action];
  return typeof k === "string" ? k : k[current];
}

export function useKeymap(): [Keymap, (k: Keymap) => void] {
  const [k, set] = usePersistentState<Keymap>(KEYMAP_KEY, "vscode");
  return [
    k,
    (next) => {
      current = next;
      writeSetting(KEYMAP_KEY, next);
      set(next);
    },
  ];
}
