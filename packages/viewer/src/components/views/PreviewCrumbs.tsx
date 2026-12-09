import { IconChevronRight, IconRoute } from "@rae/design-system/icons";
import type { Snapshot } from "@rae/schema";
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CHANGE_LETTER, changeOf } from "../../lib/diff.ts";
import { type Crumb, routeAt, routeParams } from "../../lib/preview.ts";
import { NodeIcon } from "../NodeIcon.tsx";

/*
 * The live preview's two bars under the address: the route bar (the route serving the page on screen,
 * its pattern and the parameters' values), then the breadcrumb bar, from the route's segments down
 * through the project's components on screen to the element shown in the details. Each on its own
 * line, so a long chain never squeezes the route. A crumb opens its details (as a pick in the page does).
 */

/** Element crumbs kept on each side when the middle folds into "…". */
const KEEP_START = 2;
const KEEP_END = 3;

export function PreviewCrumbs({ snapshot, pathname, crumbs, shown, onOpen }: { snapshot: Snapshot; pathname: string; crumbs: Crumb[]; shown?: string; onOpen: (id: string) => void }) {
  const route = useMemo(() => routeAt(snapshot, pathname), [snapshot, pathname]);
  const params = useMemo(() => (route?.route ? routeParams(route.route.url, pathname) : []), [route, pathname]);
  const hasRoutes = useMemo(() => Object.values(snapshot.nodes).some((n) => n.kind === "route" && n.route?.kind === "page"), [snapshot]);
  // the middle of a long component chain folds into "…" (a click unfolds it, until the chain changes)
  const chainKey = crumbs.map((c) => c.id).join(">");
  const [unfolded, setUnfolded] = useState("");
  const routes = crumbs.filter((c) => c.kind === "route");
  const elements = crumbs.filter((c) => c.kind === "element");
  const fold = unfolded !== chainKey && elements.length > KEEP_START + KEEP_END + 1;
  const shownElements: (Crumb | "fold")[] = fold ? [...elements.slice(0, KEEP_START), "fold", ...elements.slice(-KEEP_END)] : elements;
  const list = useRef<HTMLOListElement>(null);
  // the deepest crumb stays in sight
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    el.scrollLeft = el.scrollWidth;
    el.toggleAttribute("data-cut", el.scrollLeft > 0);
  }, [chainKey, unfolded]);

  const item = (c: Crumb) => {
    const node = snapshot.nodes[c.id];
    const change = changeOf(snapshot, c.id);
    const where = node?.kind === "route" ? node.route?.url : node?.filePath;
    return (
      <button
        type="button"
        className="rae-crumbs__item"
        data-kind={c.kind}
        data-change={change}
        aria-current={c.id === shown ? "true" : undefined}
        title={`${node?.name ?? c.label}${where && where !== node?.name ? ` · ${where}` : ""} — show its details`}
        onClick={() => onOpen(c.id)}
      >
        <NodeIcon node={node} size={12} />
        <span className="rae-crumbs__label">{c.label}</span>
        {change && change !== "removed" && <span className="rae-crumbs__change">{CHANGE_LETTER[change]}</span>}
      </button>
    );
  };

  const all: (Crumb | "fold")[] = [...routes, ...shownElements];
  return (
    <>
      <div className="rae-crumbs" data-bar="route" role="navigation" aria-label="Route">
        {route?.route ? (
          <button type="button" className="rae-crumbs__route" title={`Route ${route.route.url} — show its details`} onClick={() => onOpen(route.id)}>
            <IconRoute size={13} aria-hidden />
            <span className="rae-crumbs__url">{route.route.url}</span>
            {params.map(([k, v]) => (
              <span key={k} className="rae-crumbs__param">
                {k} = {v || "∅"}
              </span>
            ))}
          </button>
        ) : (
          <span className="rae-crumbs__route" data-none="" title={hasRoutes ? "No route of this project serves this path" : "This project declares no routes"}>
            <IconRoute size={13} aria-hidden />
            <span className="rae-crumbs__url">{pathname}</span>
            {hasRoutes && <span className="rae-crumbs__note">no route</span>}
          </span>
        )}
      </div>
      {all.length > 0 && (
        <div className="rae-crumbs" data-bar="crumbs" role="navigation" aria-label="Breadcrumb">
          <ol className="rae-crumbs__list" ref={list} onScroll={(e) => e.currentTarget.toggleAttribute("data-cut", e.currentTarget.scrollLeft > 0)}>
            {all.map((c, i) => (
              <Fragment key={c === "fold" ? "fold" : `${c.kind}:${c.id}:${i}`}>
                {i > 0 && (
                  <li className="rae-crumbs__chevron" aria-hidden>
                    <IconChevronRight size={12} />
                  </li>
                )}
                <li>
                  {c === "fold" ? (
                    <button type="button" className="rae-crumbs__item" title={elements.slice(KEEP_START, -KEEP_END).map((e) => e.label).join(" › ")} onClick={() => setUnfolded(chainKey)}>
                      …
                    </button>
                  ) : (
                    item(c)
                  )}
                </li>
              </Fragment>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}
