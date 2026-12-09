import type { GraphNode } from "@rae/schema";
import { hasCode } from "./nodeDiff.ts";

/**
 * Which files the Code view opens, and how: scripts with everything the checker gives (hover,
 * completion, problems, rename); JSON and stylesheets (CSS, SCSS, Sass, LESS) read and edited, in
 * their own language, formatted with the project's formatter (JSON's syntax checked as you type).
 */
export const isScriptFile = (file: string) => /\.(?:[mc]?[jt]sx?)$/i.test(file);
export const isJsonFile = (file: string) => /\.jsonc?$/i.test(file);
export const isStyleFile = (file: string) => /\.(?:css|scss|sass|less)$/i.test(file);

/** A tree row that opens in the Code view: code, or a JSON / stylesheet file the project uses. */
export const opensInCode = (n: GraphNode) => hasCode(n) || (!!n.asset && !n.missing && n.kind === "module" && (isJsonFile(n.filePath) || isStyleFile(n.filePath)));
