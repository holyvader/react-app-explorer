import { createContext, useContext } from "react";
import { readSetting, writeSetting } from "./settings.ts";

/**
 * Which pane a view is drawn in: the main one, or beside it (VS Code's editor groups across views,
 * store `beside`). A view's tab strip reads it: beside, it names its view and offers to close.
 */
export type Pane = "main" | "beside";
export const PaneContext = createContext<Pane>("main");
export const usePane = () => useContext(PaneContext);

const RATIO_KEY = "rae.besideRatio";
/** The main pane's share of the width while a view sits beside it (kept). */
export const readBesideRatio = () => Math.min(0.8, Math.max(0.2, readSetting<number>(RATIO_KEY, 0.5)));
export const writeBesideRatio = (r: number) => writeSetting(RATIO_KEY, r);
