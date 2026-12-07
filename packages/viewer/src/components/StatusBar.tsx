import { Box, Flex } from "@rae/design-system";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { ScriptsChips } from "./scripts/ScriptsChips.tsx";
import "./statusBar.css";

/*
 * The status bar: always at the window's foot, whatever the view. On the left what's always there
 * (the package.json scripts), then the view's own information; on the right the view's tools (the
 * diagram's zoom… and its relation filters, last). A view fills its part with `<StatusSlot>`
 * (a portal into the bar), so its state stays where it lives; a view not on screen renders none.
 */

const useSlots = create<{ left: HTMLElement | null; right: HTMLElement | null }>(() => ({ left: null, right: null }));

export function StatusBar() {
  return (
    <Flex role="toolbar" aria-label="Status bar" className="rae-status" align="center" gap="1" h="32px" px="2" flexShrink={0} bg="panel.bg" borderTopWidth="1px" borderColor="border">
      <ScriptsChips />
      <Box className="rae-status__divider" />
      <div className="rae-status__left" ref={(el) => void useSlots.setState({ left: el })} />
      <div className="rae-status__right" ref={(el) => void useSlots.setState({ right: el })} />
    </Flex>
  );
}

/** The view's part of the status bar: information on the left, tools on the right. */
export function StatusSlot({ side, children }: { side: "left" | "right"; children: ReactNode }) {
  const el = useSlots((s) => s[side]);
  return el ? createPortal(children, el) : null;
}

/** A line of help or information in the bar (an icon, then text that's cut short when it must). */
export function StatusText({ icon, children, title }: { icon?: ReactNode; children: ReactNode; title?: string }) {
  return (
    <span className="rae-status__text" title={title}>
      {icon}
      <span className="rae-status__clip">{children}</span>
    </span>
  );
}

export function StatusDivider() {
  return <span className="rae-status__divider" />;
}
