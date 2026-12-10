import { useSyncExternalStore } from "react";
import { applyStoredAppTheme, DEFAULT_THEME, onAppThemeChange, setAppTheme, type ThemeMode } from "./appThemes.ts";

/** Light or dark: the mode of the app theme in use (appThemes.ts). */
export type ColorMode = ThemeMode;

/** The colour mode in use: the active theme's. */
export const getColorMode = (): ColorMode => (document.documentElement.classList.contains("light") ? "light" : "dark");

/** Switches to the default theme of a mode (Graphite dark, Paper light). */
export function setColorMode(mode: ColorMode) {
  setAppTheme(DEFAULT_THEME[mode]);
}

/** The colour mode, re-rendering when it changes. */
export const useColorMode = () => useSyncExternalStore(onAppThemeChange, getColorMode);

/** Applies the stored theme (call once at startup, after the stored settings are loaded). */
export const applyStoredColorMode = applyStoredAppTheme;
