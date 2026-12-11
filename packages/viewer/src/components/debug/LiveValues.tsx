import type { GraphNode, LiveInstance } from "@rae/schema";
import { ActionIconButton, Button, HStack, Text } from "@rae/design-system";
import { IconBack, IconEdit, IconForward } from "@rae/design-system/icons";
import { useEffect, useRef, useState } from "react";
import { labelHooks, renderReasons, type PropShape } from "../../lib/liveValues.ts";
import { fetchPropShapes, usePreviewDebug } from "../../lib/previewDebug.ts";
import { checkerAnswers } from "../../lib/codeEditor.ts";
import { useExplorer } from "../../store.ts";
import { Section } from "../Section.tsx";
import { EditPropsModal } from "./EditPropsModal.tsx";
import { ValueRow } from "./ValueTree.tsx";
import "./debug.css";

/*
 * The details' Live values (Debug on in the live preview, the element shown on the page): one of its
 * instances (‹ 1 of 3 ›), how often it rendered and why it did last time (props, state, a context, its
 * parent), its props, its hooks (named from the scanner's list), the contexts it reads, or a class's
 * state. Edit opens the form (props and state, applied on Save).
 */

export function LiveValuesSection({ node }: { node: GraphNode }) {
  const on = usePreviewDebug((s) => s.on);
  const watched = usePreviewDebug((s) => s.watched);
  const values = usePreviewDebug((s) => s.values);
  const [pick, setPick] = useState(0);
  const [editing, setEditing] = useState(false);
  const [applied, setApplied] = useState<string>();
  const appliedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [shapes, setShapes] = useState<{ id: string; list: PropShape[] | undefined }>();
  const snapshot = useExplorer((s) => s.snapshot);
  const rev = useExplorer((s) => s.snapshotName);
  const at = Math.min(pick, Math.max(watched.length - 1, 0));
  const inst = watched[at];
  const live: LiveInstance | undefined = inst === undefined ? undefined : values[inst];
  const canType = !!snapshot && checkerAnswers(snapshot) && !!node.loc && !!node.moduleId;
  useEffect(() => {
    if (!editing || !canType || !snapshot || !node.loc || shapes?.id === node.id) return;
    let alive = true;
    void fetchPropShapes(snapshot.rootDir, node.moduleId!, node.loc.line, node.loc.col, rev).then((list) => alive && setShapes({ id: node.id, list }));
    return () => {
      alive = false;
    };
  }, [editing, canType, snapshot, node, rev, shapes]);
  useEffect(() => () => clearTimeout(appliedTimer.current), []);
  if (!on || inst === undefined) return null;

  const changed = new Set(live?.changed ?? []);
  const changedHooks = new Set(live?.changedHooks ?? []);
  const overridden = new Set(live?.overridden ?? []);
  const hooks = live?.hooks ? labelHooks(live.hooks, node.hooksUsed) : [];
  const reasons = live ? renderReasons(live, hooks) : undefined;
  const hasProps = live?.props?.t === "object" && live.props.entries.length > 0;
  const editable = !!live && !live.readOnly && (hasProps || hooks.some((h) => h.hook.kind === "state") || !!live.state);
  const step = (d: number) => setPick((at + d + watched.length) % watched.length);
  const onApplied = (text: string) => {
    setApplied(text);
    clearTimeout(appliedTimer.current);
    appliedTimer.current = setTimeout(() => setApplied(undefined), 5000);
  };
  // in the body, not the section's header (that's a button: no buttons inside it)
  const switcher =
    watched.length > 1 ? (
      <HStack gap="0.5" className="rae-live__switch">
        <Text fontSize="2xs" color="fg.muted" mr="auto">
          Instance on the page
        </Text>
        <ActionIconButton label="Previous instance on the page" icon={<IconBack />} size="2xs" onClick={() => step(-1)} />
        <Text fontSize="2xs" color="fg.muted" minW="9" textAlign="center">
          {at + 1} of {watched.length}
        </Text>
        <ActionIconButton label="Next instance on the page" icon={<IconForward />} size="2xs" onClick={() => step(1)} />
      </HStack>
    ) : null;
  return (
    <Section id="LiveValues" title="Live values" count={watched.length > 1 ? watched.length : undefined}>
      {switcher}
      {!live ? (
        <Text fontSize="xs" color="fg.muted">
          Reading the page…
        </Text>
      ) : (
        <div className="rae-live" role="tree" aria-label="Live values">
          <div className="rae-live__meta">
            <div>
              Rendered <b>{live.renders}</b> time{live.renders === 1 ? "" : "s"} <span className="rae-live__since">since Debug was turned on</span>
              {editable && (
                <Button size="2xs" variant="ghost" float="right" mt="-1" onClick={() => setEditing(true)}>
                  <IconEdit size={12} /> Edit…
                </Button>
              )}
            </div>
            {reasons && <div className="rae-live__why">Last render: {reasons}</div>}
            {applied && (
              <div className="rae-live__applied" role="status">
                {applied}
              </div>
            )}
          </div>
          <div className="rae-live__head">Props</div>
          {hasProps && live.props?.t === "object" ? (
            live.props.entries.map(([k, v]) => (
              <ValueRow
                key={k}
                inst={inst}
                path={{ section: "props", keys: [k] }}
                label={k}
                value={v}
                depth={0}
                badges={
                  <>
                    {changed.has(k) && (
                      <span className="rae-live__badge rae-live__badge--changed" title={v.t === "function" ? "A new function in the last render (written inline in the parent?): it makes this render even when nothing else changed" : "Changed in the last render"}>
                        {v.t === "function" ? "new function" : "changed"}
                      </span>
                    )}
                    {overridden.has(k) && <span className="rae-live__badge rae-live__badge--edited" title="Set with Edit: stays until the parent renders it again">edited</span>}
                  </>
                }
              />
            ))
          ) : (
            <div className="rae-live__row rae-live__row--note">{live.props ? "No props" : "Not sent by the page"}</div>
          )}
          {live.readOnly && <div className="rae-live__row rae-live__row--note">{live.readOnly}</div>}
          {hooks.length > 0 && (
            <>
              <div className="rae-live__head">Hooks</div>
              {hooks.map(({ hook, label, call }, i) => (
                <ValueRow
                  key={hook.index}
                  inst={inst}
                  path={{ section: "hooks", keys: [i] }}
                  label={label}
                  value={hook.value}
                  depth={0}
                  badges={
                    <>
                      <span className="rae-live__badge" title={call ? `${call} (hook ${hook.index + 1})` : `Hook ${hook.index + 1}, by its shape: React keeps no names`}>
                        {call ?? hook.kind}
                      </span>
                      {changedHooks.has(hook.index) && <span className="rae-live__badge rae-live__badge--changed" title="Its state changed in the last render">changed</span>}
                    </>
                  }
                />
              ))}
            </>
          )}
          {live.contexts && live.contexts.length > 0 && (
            <>
              <div className="rae-live__head">Context</div>
              {live.contexts.map((c, i) => (
                <ValueRow
                  key={i}
                  inst={inst}
                  path={{ section: "contexts", keys: [i] }}
                  label={c.name}
                  value={c.value}
                  depth={0}
                  badges={live.contextChanged ? <span className="rae-live__badge" title="A context it reads changed in the last render">read</span> : undefined}
                />
              ))}
            </>
          )}
          {live.state && (
            <>
              <div className="rae-live__head">State</div>
              <ValueRow inst={inst} path={{ section: "state", keys: [] }} label="state" value={live.state} depth={0} defaultOpen badges={changedHooks.has(-1) ? <span className="rae-live__badge rae-live__badge--changed">changed</span> : undefined} />
            </>
          )}
        </div>
      )}
      {editing && live && (
        <EditPropsModal
          open
          inst={inst}
          node={node}
          live={live}
          hooks={hooks}
          shapes={canType ? (shapes?.id === node.id ? shapes.list : undefined) : []}
          onClose={() => setEditing(false)}
          onApplied={onApplied}
        />
      )}
    </Section>
  );
}
