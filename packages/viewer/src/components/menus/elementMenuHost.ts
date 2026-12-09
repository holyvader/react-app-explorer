import type { MouseEvent as ReactMouseEvent } from "react";
import { create } from "zustand";

/**
 * One right-click menu for an element anywhere that has no menu of its own to hold (the details'
 * links, Live preview's breadcrumb, Claude's mentions): `openElementMenu` on contextmenu, and
 * <ElementMenuHost /> (mounted once in App) shows it.
 */
export const useElementMenu = create<{ at?: { x: number; y: number }; id?: string }>(() => ({}));

export function openElementMenu(e: ReactMouseEvent | MouseEvent, id: string) {
  e.preventDefault();
  e.stopPropagation();
  useElementMenu.setState({ at: { x: e.clientX, y: e.clientY }, id });
}

export const closeElementMenu = () => useElementMenu.setState({ at: undefined, id: undefined });
