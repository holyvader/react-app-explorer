import type { LiveValue } from "@rae/schema";
import { Alert, Button, FormField, HStack, Input, Modal, Select, Stack, Switch, Text, Textarea } from "@rae/design-system";
import { useMemo, useState } from "react";
import { fieldFor, initialText, parseField, type PropField, type PropShape } from "../../lib/liveValues.ts";
import { usePreviewDebug } from "../../lib/previewDebug.ts";
import { useExplorer } from "../../store.ts";
import { ValueText } from "./ValueTree.tsx";

/*
 * Edit props (Debug in the live preview): a form of the instance's props, each edited by its type (a
 * union of literals is a list of its values, a boolean a switch, a number a number field, anything
 * else JSON), checked as typed. Nothing reaches the page until Save, which sets the props that changed
 * through React's DevTools overrides; the parent's next render puts its own values back.
 */

/** A value as the enum list shows it: strings bare, the rest as JSON. */
const enumLabel = (v: string | number | boolean | null) => (typeof v === "string" ? v : JSON.stringify(v));

export function EditPropsModal({ inst, name, props, shapes, open, onClose }: { inst: number; name: string; props: LiveValue | undefined; shapes: PropShape[] | undefined; open: boolean; onClose: () => void }) {
  const live = useMemo(() => new Map(props?.t === "object" ? props.entries : []), [props]);
  const [showLib, setShowLib] = useState(false);
  const fields = useMemo(() => {
    const byName = new Map((shapes ?? []).map((s) => [s.name, s]));
    const own = (shapes ?? []).filter((s) => !s.from).map((s) => s.name);
    // set on the page but unknown to the checker (a spread, an untyped component), then a package's that are set
    const extra = [...live.keys()].filter((k) => !own.includes(k) && k !== "key");
    const lib = (shapes ?? []).filter((s) => s.from && !live.has(s.name)).map((s) => s.name);
    const make = (k: string) => fieldFor(k, byName.get(k), live.get(k));
    return { main: [...own, ...extra].map(make), lib: lib.map(make) };
  }, [shapes, live]);
  const all = useMemo(() => [...fields.main, ...fields.lib], [fields]);
  const initial = useMemo(() => Object.fromEntries(all.map((f) => [f.name, initialText(f, live.get(f.name))])), [all, live]);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const textOf = (f: PropField) => texts[f.name] ?? initial[f.name] ?? "";
  const dirty = all.filter((f) => f.edit !== "readOnly" && texts[f.name] !== undefined && texts[f.name] !== initial[f.name]);
  const results = new Map(dirty.map((f) => [f.name, parseField(f, textOf(f))]));
  const invalid = [...results.values()].some((r) => "error" in r);

  const save = async () => {
    const bridge = usePreviewDebug.getState().bridge;
    if (!bridge) return setError("The live preview isn't connected");
    const set: Record<string, unknown> = {};
    const remove: string[] = [];
    for (const [k, r] of results) {
      if ("value" in r) set[k] = r.value;
      else if ("unset" in r) remove.push(k);
    }
    setSaving(true);
    setError(undefined);
    const err = await bridge.setProps(inst, set, remove).catch((e: Error) => e.message);
    setSaving(false);
    if (err) return setError(err);
    useExplorer.getState().notify(`${name}: ${dirty.length} prop${dirty.length === 1 ? "" : "s"} applied. They stay until its parent renders it again.`);
    setTexts({});
    onClose();
  };

  const row = (f: PropField) => {
    const r = results.get(f.name);
    const err = r && "error" in r ? r.error : undefined;
    const edited = texts[f.name] !== undefined && texts[f.name] !== initial[f.name];
    const setText = (v: string) => setTexts((t) => ({ ...t, [f.name]: v }));
    const label = (
      <span className="rae-live__flabel">
        <span className="rae-live__fname">{f.name}</span>
        {f.optional && <span className="rae-live__fopt">?</span>}
        <span className="rae-live__ftype">{f.type}</span>
        {edited && <span className="rae-live__badge rae-live__badge--edited">edited</span>}
      </span>
    );
    const hint = f.edit === "readOnly" ? f.why : f.docs;
    let control;
    if (f.edit === "readOnly") {
      const v = live.get(f.name);
      control = <div className="rae-live__fro">{v ? <ValueText value={v} /> : <span className="rae-live__v rae-live__v--kw">undefined</span>}</div>;
    } else if (f.edit === "boolean") {
      control = (
        <HStack gap="2">
          <Switch label={f.name} checked={textOf(f) === "true"} onCheckedChange={(c) => setText(String(c))} />
          <Text fontSize="xs" color="fg.muted">
            {textOf(f) || "not set"}
          </Text>
        </HStack>
      );
    } else if (f.edit === "enum") {
      control = (
        <Select
          label={f.name}
          size="sm"
          value={textOf(f)}
          onValueChange={setText}
          options={[...(f.optional || !textOf(f) ? [{ value: "", label: "(not set)" }] : []), ...f.values.map((v) => ({ value: JSON.stringify(v), label: enumLabel(v) }))]}
        />
      );
    } else if (f.edit === "json") {
      control = <Textarea size="sm" fontFamily="mono" fontSize="xs" rows={Math.min(8, Math.max(2, textOf(f).split("\n").length))} value={textOf(f)} onChange={(e) => setText(e.currentTarget.value)} spellCheck={false} placeholder={f.optional ? "not set" : "JSON"} />;
    } else {
      control = <Input size="sm" type={f.edit === "number" ? "number" : "text"} value={textOf(f)} onChange={(e) => setText(e.currentTarget.value)} placeholder={f.optional ? "not set" : undefined} fontFamily={f.edit === "number" ? "mono" : undefined} />;
    }
    return (
      <FormField key={f.name} label={label} hint={hint} error={err} readOnly={f.edit === "readOnly"}>
        {control}
      </FormField>
    );
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      size="md"
      title={`Edit props: ${name}`}
      description="Applied on Save, until its parent renders it again."
      footer={
        <HStack w="full" gap="2">
          <Text fontSize="xs" color="fg.muted" flex="1">
            {dirty.length ? `${dirty.length} changed` : "Nothing changed yet"}
          </Text>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={!dirty.length || invalid || saving} loading={saving}>
            Save
          </Button>
        </HStack>
      }
    >
      <Stack gap="3">
        {error && <Alert status="error" title="Couldn't apply the props">{error}</Alert>}
        {!fields.main.length && <Text fontSize="sm" color="fg.muted">This component takes no props of its own.</Text>}
        {fields.main.map(row)}
        {fields.lib.length > 0 &&
          (showLib ? (
            fields.lib.map(row)
          ) : (
            <Button size="xs" variant="ghost" alignSelf="start" onClick={() => setShowLib(true)}>
              Show {fields.lib.length} more from {[...new Set(fields.lib.map((f) => f.from))].join(", ")}
            </Button>
          ))}
      </Stack>
    </Modal>
  );
}
