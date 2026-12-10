import type { ReactNode } from "react";
import { ViewTabs } from "../ViewTabs.tsx";

/**
 * The editor tab strip a view draws on top (VS Code's): the views as its first tabs (`ViewTabs`),
 * then the view's own tabs (`children`: files, starts, or one tab naming the view), then its tools
 * on the right. Every view has one, so switching views never moves anything but the content.
 * `views={false}` leaves the views out (the Code view's second group).
 */
export function ViewStrip({ children, tools, label, views = true }: { children?: ReactNode; tools?: ReactNode; label: string; views?: boolean }) {
  return (
    <div className="rae-rtree__tabs">
      {views && <ViewTabs strip />}
      <div className="rae-rtree__tablist" role="tablist" aria-label={label}>
        {children}
      </div>
      {tools && <div className="rae-rtree__tools">{tools}</div>}
    </div>
  );
}

/** A view's single tab (the live preview's route). */
export function ViewTab({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <span role="tab" aria-selected="true" className="rae-rtree__tab">
      {icon}
      {children}
    </span>
  );
}
