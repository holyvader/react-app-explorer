import type { MenuEntry } from "@rae/design-system";
import { IconCode, IconCodeDiff, IconCopy, IconFile, IconNewTab, IconOpen, IconSelect } from "@rae/design-system/icons";
import { changeOf, isComparison } from "../../lib/diff.ts";
import { canOpenEditor, editorUrl, openInEditor } from "../../lib/editor.ts";
import { KIND_META } from "../../lib/kinds.tsx";
import { hasCode } from "../../lib/nodeDiff.ts";
import { useExplorer } from "../../store.ts";
import { askClaude } from "../nodeMenu.tsx";
import { showDetails } from "./showDetails.ts";
import { VIEWS } from "../../lib/views.tsx";
import { openInView } from "./follow.ts";

const I = 14;
/** A pick from these menus shows the details: the panel opens if it was collapsed. */
const reveal = (id: string) => {
  useExplorer.getState().setDetailsOpen(true);
  showDetails(id);
};
/** After the menu has closed (and given focus back): a dialog opened in the same click would close at once. */
const later = (f: () => void) => () => void setTimeout(f, 0);

/**
 * An element's right-click menu in the render stack and tree: its details, its code and all of its
 * file's, the diff of both when they changed, the editor, its path, Claude. Nothing about the diagram
 * (there's none to change here). `extra`: the view's own (opening a branch…), first.
 */
export function viewMenuEntries(id: string, extra: MenuEntry[] = []): MenuEntry[] {
  const st = useExplorer.getState();
  const { snapshot: s, editor, editors } = st;
  const node = s?.nodes[id];
  if (!s || !node) return extra;
  const file = node.moduleId ? s.nodes[node.moduleId] : undefined;
  const comparing = isComparison(s);
  const entries: MenuEntry[] = [...extra];
  if (extra.length) entries.push({ type: "separator" });
  if (node.kind !== "external") entries.push({ type: "item", value: "details", label: "Show details", icon: <IconSelect size={I} />, onSelect: () => reveal(id) });
  if (hasCode(node)) entries.push({ type: "item", value: "code", label: "Show the code", icon: <IconCode size={I} />, onSelect: later(() => st.showCode(id)) });
  if (file && hasCode(file)) entries.push({ type: "item", value: "file", label: `Show all the code (${file.name})`, icon: <IconFile size={I} />, onSelect: later(() => st.showCode(file.id)) });
  if (comparing && hasCode(node) && changeOf(s, id)) entries.push({ type: "item", value: "diff", label: "Show the diff", icon: <IconCodeDiff size={I} />, onSelect: later(() => st.showCodeDiff(id)) });
  if (comparing && file && hasCode(file) && changeOf(s, file.id)) entries.push({ type: "item", value: "file-diff", label: `Show the file's diff (${file.name})`, icon: <IconCodeDiff size={I} />, onSelect: later(() => st.showCodeDiff(file.id)) });
  if (node.absPath) {
    entries.push({ type: "separator" });
    if (canOpenEditor(editors))
      entries.push({
        type: "item",
        value: "open",
        label: "Open in editor",
        icon: <IconOpen size={I} />,
        onSelect: () => void openInEditor(editorUrl(editor, node.absPath!, node.loc?.line, node.loc?.col)).catch((e: Error) => st.notify(e.message)),
      });
    entries.push({ type: "item", value: "copy", label: "Copy path", icon: <IconCopy size={I} />, onSelect: () => void navigator.clipboard.writeText(`${node.absPath}:${node.loc?.line ?? 1}`) });
  }
  if (node.kind !== "external") entries.push(askClaude(id, []));
  return entries;
}

/**
 * "Open in new tab" / "Close its tab" (the render tree's tabs) — only while the render tree is the
 * main view, for a component, route or file; from the tree's rows and the file tree alike.
 */
export function pinEntry(id: string): MenuEntry | undefined {
  const st = useExplorer.getState();
  const dir = st.snapshot?.rootDir;
  const kind = st.snapshot?.nodes[id]?.kind;
  if (st.viewMode !== "tree" || !dir || (kind !== "component" && kind !== "route" && kind !== "module")) return undefined;
  const isPinned = (st.treePins[dir] ?? []).includes(id);
  return {
    type: "item",
    value: "pin",
    label: isPinned ? "Close its tab" : "Open in new tab",
    icon: <IconNewTab size={I} />,
    onSelect: () => (isPinned ? st.unpinTreeStart(dir, id) : st.pinTreeStart(dir, id)),
  };
}

/** What a ƒ / {} / ⚓ count stands for, as a menu: a click shows one's details. */
export function usesMenuEntries(ids: string[]): MenuEntry[] {
  const s = useExplorer.getState().snapshot;
  return ids.map((id) => {
    const n = s?.nodes[id];
    const Icon = n ? KIND_META[n.kind].icon : undefined;
    return { type: "item", value: id, label: n?.name ?? id, icon: Icon ? <Icon size={I} /> : undefined, hint: n?.filePath.split("/").pop(), onSelect: () => reveal(id) };
  });
}

/**
 * "Open in": the other main views an element can be shown in (not the one on screen, nor Live
 * preview, which shows the running app, not an element); the Code view only for one with a file.
 */
export function openInViewEntries(id: string, prefix?: string): MenuEntry[] {
  const st = useExplorer.getState();
  const node = st.snapshot?.nodes[id];
  if (!node || node.kind === "external") return [];
  return VIEWS.filter((v) => v.value !== st.viewMode && v.value !== "preview" && (v.value !== "code" || !!node.filePath)).map((v) => ({
    type: "item" as const,
    value: `view:${v.value}`,
    label: prefix ? `${prefix} ${v.label}` : v.label,
    icon: v.icon,
    onSelect: later(() => openInView(id, v.value)),
  }));
}
