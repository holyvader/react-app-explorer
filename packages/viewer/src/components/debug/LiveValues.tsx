import type { GraphNode, LiveInstance } from "@rae/schema";
import { ActionIconButton, Button, HStack, Text } from "@rae/design-system";
import { IconBack, IconEdit, IconForward } from "@rae/design-system/icons";
import { useEffect, useState } from "react";
import { labelHooks, type PropShape } from "../../lib/liveValues.ts";
import { fetchPropShapes, usePreviewDebug } from "../../lib/previewDebug.ts";
import { checkerAnswers } from "../../lib/codeEditor.ts";
import { useExplorer } from "../../store.ts";
import { Section } from "../Section.tsx";
import { EditPropsModal } from "./EditPropsModal.tsx";
import { ValueRow } from "./ValueTree.tsx";
import "./debug.css";

/*
 * The details' Live values (Debug on in the live preview, the element shown on the page): one of its
 * instances (‹ 1 of 3 ›), how often it rendered and which props changed last time, its props, then its
 * hooks (named from the scanner's list) or a class's state. Edit props opens the form.
 */

export function LiveValuesSection({ node }: { node: GraphNode }) {
  const on = usePreviewDebug((s) => s.on);
  const watched = usePreviewDebug((s) => s.watched);
  const values = usePreviewDebug((s) => s.values);
  const [pick, setPick] = useState(0);
  const [editing, setEditing] = useState(false);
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
  if (!on || inst === undefined) return null;

  const changed = new Set(live?.changed ?? []);
  const overridden = new Set(live?.overridden ?? []);
  const hooks = live?.hooks ? labelHooks(live.hooks, node.hooksUsed) : [];
  const step = (d: number) => setPick((at + d + watched.length) % watched.length);
  const aside = (
    <HStack gap="0.5" onClick={(e) => e.stopPropagation()}>
      {watched.length > 1 && (
        <>
          <ActionIconButton label="Previous instance on the page" icon={<IconBack />} size="2xs" onClick={() => step(-1)} />
          <Text fontSize="2xs" color="fg.muted" minW="9" textAlign="center">
            {at + 1} of {watched.length}
          </Text>
          <ActionIconButton label="Next instance on the page" icon={<IconForward />} size="2xs" onClick={() => step(1)} />
        </>
      )}
    </HStack>
  );
  return (
    <Section id="LiveValues" title="Live values" aside={aside}>
      {!live ? (
        <Text fontSize="xs" color="fg.muted">
          Reading the page…
        </Text>
      ) : (
        <div className="rae-live" role="tree" aria-label="Live values">
          <div className="rae-live__meta">
            <span title="Renders since it appeared on the page (counted while Debug is on)">
              Rendered <b>{live.renders}</b> time{live.renders === 1 ? "" : "s"}
            </span>
            {changed.size > 0 && <span className="rae-live__meta-changed">· last render: {[...changed].join(", ")} changed</span>}
          </div>
          <div className="rae-live__head">
            Props
            {!live.readOnly && (
              <Button size="2xs" variant="ghost" ml="auto" onClick={() => setEditing(true)}>
                <IconEdit size={12} /> Edit props…
              </Button>
            )}
          </div>
          {live.props?.t === "object" && live.props.entries.length ? (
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
                    {changed.has(k) && <span className="rae-live__badge rae-live__badge--changed" title="Changed in the last render">changed</span>}
                    {overridden.has(k) && <span className="rae-live__badge rae-live__badge--edited" title="Set with Edit props: stays until the parent renders it again">edited</span>}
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
                  badges={<span className="rae-live__badge" title={call ? `${call} (hook ${hook.index + 1})` : `Hook ${hook.index + 1}, by its shape: React keeps no names`}>{call ?? hook.kind}</span>}
                />
              ))}
            </>
          )}
          {live.state && (
            <>
              <div className="rae-live__head">State</div>
              <ValueRow inst={inst} path={{ section: "state", keys: [] }} label="state" value={live.state} depth={0} defaultOpen />
            </>
          )}
        </div>
      )}
      {editing && live && <EditPropsModal open inst={inst} name={node.name} props={live.props} shapes={canType ? (shapes?.id === node.id ? shapes.list : undefined) : []} onClose={() => setEditing(false)} />}
    </Section>
  );
}
