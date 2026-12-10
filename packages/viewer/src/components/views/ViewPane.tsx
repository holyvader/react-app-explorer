import { useRef, type CSSProperties, type ReactNode } from "react";
import { PaneContext, writeBesideRatio, type Pane } from "../../lib/pane.ts";

/**
 * A view's place in the editor area: the whole of it, or one side while another view sits beside
 * the main one (`ratio` = the main pane's share). Views draw themselves `position: absolute; inset: 0`,
 * so the pane is their positioned box. `passive`: an overlay (a watermark) the pointer goes through.
 */
export function ViewPane({ pane, split, ratio, children, inert, hidden, passive }: { pane: Pane; split: boolean; ratio: number; children: ReactNode; inert?: boolean; hidden?: boolean; passive?: boolean }) {
  const style: CSSProperties = !split
    ? { position: "absolute", inset: 0 }
    : pane === "main"
      ? { position: "absolute", top: 0, bottom: 0, left: 0, width: `calc(${ratio * 100}% - 1px)` }
      : { position: "absolute", top: 0, bottom: 0, right: 0, width: `calc(${(1 - ratio) * 100}% - 1px)`, zIndex: 6 };
  return (
    <div className="rae-pane" data-pane={split ? pane : undefined} style={{ ...style, ...(hidden && { display: "none" }), ...(passive && { pointerEvents: "none" }) }} inert={inert || hidden}>
      <PaneContext.Provider value={pane}>{children}</PaneContext.Provider>
    </div>
  );
}

/** The sash between the two panes: drag to share the width (20 – 80%), double-click for halves. */
export function PaneSash({ ratio, onRatio }: { ratio: number; onRatio: (r: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const set = (r: number) => {
    const v = Math.min(0.8, Math.max(0.2, r));
    onRatio(v);
    writeBesideRatio(v);
  };
  return (
    <div
      ref={ref}
      className="rae-pane-sash"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the views side by side"
      aria-valuenow={Math.round(ratio * 100)}
      tabIndex={0}
      style={{ left: `calc(${ratio * 100}% - 3px)` }}
      onDoubleClick={() => set(0.5)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") set(ratio - 0.05);
        else if (e.key === "ArrowRight") set(ratio + 0.05);
        else return;
        e.preventDefault();
      }}
      onPointerDown={(e) => {
        const box = ref.current?.parentElement?.getBoundingClientRect();
        if (!box || e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        el.dataset.dragging = "";
        // the preview's frame would swallow the pointer while dragging over it
        document.body.classList.add("rae-sashing");
        const move = (m: PointerEvent) => set((m.clientX - box.left) / box.width);
        const up = () => {
          delete el.dataset.dragging;
          document.body.classList.remove("rae-sashing");
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      }}
    />
  );
}
