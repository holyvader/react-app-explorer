import type { ReactNode } from "react";
import { ViewTabs } from "../ViewTabs.tsx";
import { usePane } from "../../lib/pane.ts";
import { BesideClose, BesideTab, BesideToggle } from "./BesideTools.tsx";

/**
 * The editor tab strip a view draws on top (VS Code's): the views as its first tabs (`ViewTabs`),
 * then the view's own tabs (`children`: files, starts, or one tab naming the view), then its tools
 * on the right. Every view has one, so switching views never moves anything but the content.
 * `views={false}` leaves the views out (the Code view's second group).
 */
export function ViewStrip({ children, tools, label, views = true }: { children?: ReactNode; tools?: ReactNode; label: string; views?: boolean }) {
  // beside another view (store `beside`): its own name first, and a close at the end
  const pane = usePane();
  return (
    <div className="rae-rtree__tabs">
      {views && (pane === "beside" ? <BesideTab /> : <ViewTabs strip />)}
      <div className="rae-rtree__tablist" role="tablist" aria-label={label}>
        {children}
      </div>
      {(tools || views) && (
        <div className="rae-rtree__tools">
          {tools}
          {views && (pane === "beside" ? <BesideClose /> : <BesideToggle />)}
        </div>
      )}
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
