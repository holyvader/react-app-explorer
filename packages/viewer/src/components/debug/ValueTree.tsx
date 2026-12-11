import type { LivePath, LiveValue } from "@rae/schema";
import { IconChevronDown, IconChevronRight } from "@rae/design-system/icons";
import { type ReactNode, useState } from "react";
import { childrenOf, hiddenCount, preview } from "../../lib/liveValues.ts";
import { usePreviewDebug } from "../../lib/previewDebug.ts";

/*
 * A value from the page as DevTools' Scope pane shows one: `key: preview`, a caret on what opens. A
 * branch the page cut short (`more`) is fetched when opened (`expand` by its path), then kept here.
 */

const KIND_CLASS: Partial<Record<LiveValue["t"], string>> = {
  string: "str",
  number: "num",
  bigint: "num",
  boolean: "kw",
  null: "kw",
  undefined: "kw",
  function: "fn",
  element: "el",
  dom: "el",
};

export function ValueText({ value }: { value: LiveValue }) {
  return <span className={`rae-live__v rae-live__v--${KIND_CLASS[value.t] ?? "obj"}`}>{preview(value)}</span>;
}

interface RowProps {
  inst: number;
  path: LivePath;
  label: ReactNode;
  value: LiveValue;
  depth: number;
  /** Marks beside the key (changed in the last render, edited). */
  badges?: ReactNode;
  defaultOpen?: boolean;
}

export function ValueRow({ inst, path, label, value: given, depth, badges, defaultOpen = false }: RowProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [loaded, setLoaded] = useState<{ from: LiveValue; value: LiveValue | null }>();
  const [loading, setLoading] = useState(false);
  // a value fetched for a `more` stands until the page sends another for this place
  const value = loaded && loaded.from === given && loaded.value ? loaded.value : given;
  const kids = childrenOf(value);
  const opens = value.t === "more" || (kids !== undefined && (kids.length > 0 || hiddenCount(value) > 0));
  const toggle = () => {
    if (!opens) return;
    const next = !open;
    setOpen(next);
    if (next && value.t === "more" && !loading) {
      const bridge = usePreviewDebug.getState().bridge;
      if (!bridge) return;
      setLoading(true);
      void bridge
        .expand(inst, path)
        .then((v) => setLoaded({ from: given, value: v ?? null }))
        .finally(() => setLoading(false));
    }
  };
  const hidden = hiddenCount(value);
  return (
    <>
      <div
        className="rae-live__row"
        role="treeitem"
        aria-expanded={opens ? open : undefined}
        aria-level={depth + 1}
        tabIndex={-1}
        style={{ paddingLeft: 4 + depth * 12 }}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " " || (e.key === "ArrowRight" && !open) || (e.key === "ArrowLeft" && open)) {
            e.preventDefault();
            toggle();
          }
        }}
      >
        <span className="rae-live__caret" aria-hidden>
          {opens ? open ? <IconChevronDown size={11} /> : <IconChevronRight size={11} /> : null}
        </span>
        <span className="rae-live__k">{label}</span>
        <span className="rae-live__colon">:</span>
        {/* opened: the children say it, as DevTools keeps only the kind (`Array(3)`) */}
        {open && kids ? <span className="rae-live__v rae-live__v--obj">{preview(value, 0)}</span> : <ValueText value={value} />}
        {badges}
      </div>
      {open && loading && (
        <div className="rae-live__row rae-live__row--note" style={{ paddingLeft: 20 + depth * 12 }}>
          Loading…
        </div>
      )}
      {open && loaded?.from === given && loaded.value === null && (
        <div className="rae-live__row rae-live__row--note" style={{ paddingLeft: 20 + depth * 12 }}>
          Gone from the page
        </div>
      )}
      {open &&
        kids?.map((k) => (
          <ValueRow key={String(k.key)} inst={inst} path={{ section: path.section, keys: [...path.keys, k.key] }} label={k.label} value={k.value} depth={depth + 1} />
        ))}
      {open && hidden > 0 && (
        <div className="rae-live__row rae-live__row--note" style={{ paddingLeft: 20 + depth * 12 }}>
          … {hidden} more not shown
        </div>
      )}
    </>
  );
}
