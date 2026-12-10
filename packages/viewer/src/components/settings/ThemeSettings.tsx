import {
  type AppTheme,
  Box,
  BUILT_IN_THEMES,
  Button,
  ColorField,
  deleteCustomTheme,
  duplicateTheme,
  Flex,
  Input,
  parseThemeFile,
  saveCustomTheme,
  setAppTheme,
  Text,
  Textarea,
  THEME_COLOR_FIELDS,
  themeFile,
  themeWarnings,
  textPx,
  useAppThemes,
} from "@rae/design-system";
import { IconCopy, IconEdit, IconImport, IconPlus, IconTrash } from "@rae/design-system/icons";
import { useState } from "react";
import { useExplorer } from "../../store.ts";
import "./settings.css";

/** A theme drawn small: its toolbar, a panel with text, a line of code in its colours. */
function ThemeSwatch({ theme }: { theme: AppTheme }) {
  const c = theme.colors;
  return (
    <div className="rae-theme-tile__art" aria-hidden style={{ background: c.background, borderColor: c.border }}>
      <div className="rae-theme-tile__bar" style={{ background: c.sidebar, borderColor: c.border }} />
      <div className="rae-theme-tile__body">
        <div className="rae-theme-tile__side" style={{ borderColor: c.border }}>
          <i style={{ background: c.text, opacity: 0.8 }} />
          <i style={{ background: c.text, opacity: 0.45 }} />
          <i style={{ background: c.text, opacity: 0.45 }} />
        </div>
        <div className="rae-theme-tile__code" style={{ background: c.code }}>
          <span>
            <i style={{ background: c.keyword, width: 12 }} />
            <i style={{ background: c.name, width: 16 }} />
            <i style={{ background: c.punctuation, width: 4 }} />
          </span>
          <span>
            <i style={{ background: c.type, width: 14 }} />
            <i style={{ background: c.string, width: 20 }} />
          </span>
          <span>
            <i style={{ background: c.comment, width: 26, opacity: 0.8 }} />
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * The themes as tiles, dark, light, then custom: a click applies one. A custom tile edits on its
 * pencil; "New theme" starts one from the theme in use.
 */
export function ThemePicker({ onEdit }: { onEdit: (id: string) => void }) {
  const { custom, active, sync, light, dark } = useAppThemes();
  const groups: [string, AppTheme[]][] = [
    ["Dark", BUILT_IN_THEMES.filter((t) => t.mode === "dark")],
    ["Light", BUILT_IN_THEMES.filter((t) => t.mode === "light")],
    ["Custom", custom],
  ];
  const create = () => {
    const t = duplicateTheme(active, `${active.label} (custom)`);
    saveCustomTheme(t);
    setAppTheme(t.id);
    onEdit(t.id);
  };
  return (
    <Box px="5" pb="2">
      {groups.map(([group, themes]) => (
        <Box key={group} mt="2">
          <Text fontSize={textPx(11)} color="fg.subtle" mb="1.5">
            {group}
          </Text>
          <div className="rae-theme-grid" role="radiogroup" aria-label={`${group} themes`}>
            {themes.map((t) => {
              const chosen = t.id === active.id;
              const slot = sync && (t.id === light || t.id === dark) && !chosen;
              return (
                <div key={t.id} className="rae-theme-tile" data-chosen={chosen || undefined}>
                  <button type="button" role="radio" aria-checked={chosen} className="rae-theme-tile__pick" title={t.hint ?? t.label} onClick={() => setAppTheme(t.id)}>
                    <ThemeSwatch theme={t} />
                    <span className="rae-theme-tile__name">
                      {t.label}
                      {slot && <span className="rae-theme-tile__slot"> · {t.mode === "dark" ? "dark" : "light"} pick</span>}
                    </span>
                  </button>
                  {group === "Custom" && (
                    <button type="button" className="rae-theme-tile__edit" aria-label={`Edit ${t.label}`} title="Edit" onClick={() => (setAppTheme(t.id), onEdit(t.id))}>
                      <IconEdit size={12} />
                    </button>
                  )}
                </div>
              );
            })}
            {group === "Custom" && (
              <button type="button" className="rae-theme-tile rae-theme-tile--new" onClick={create}>
                <IconPlus size={14} />
                <span>New theme</span>
                <span className="rae-theme-tile__hint">from {active.label}</span>
              </button>
            )}
          </div>
        </Box>
      ))}
    </Box>
  );
}

/** Paste a theme file to add it. */
export function ThemeImport({ onAdded }: { onAdded: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  if (!open)
    return (
      <Button size="2xs" variant="outline" rounded="l2" onClick={() => setOpen(true)}>
        <IconImport size={12} /> Import…
      </Button>
    );
  const add = () => {
    const r = parseThemeFile(text);
    if ("error" in r) return setError(r.error);
    saveCustomTheme(r.theme);
    setAppTheme(r.theme.id);
    setOpen(false);
    setText("");
    setError(undefined);
    onAdded(r.theme.id);
  };
  return (
    <Box w="full">
      <Textarea
        autoFocus
        size="xs"
        fontFamily="mono"
        rows={6}
        placeholder='{ "label": "My theme", "colors": { "background": "#…", … } }'
        aria-label="Theme file"
        value={text}
        onChange={(e) => (setText(e.currentTarget.value), setError(undefined))}
      />
      {error && (
        <Text fontSize={textPx(11)} color="red.fg" mt="1">
          {error}
        </Text>
      )}
      <Flex gap="2" mt="2" justify="flex-end">
        <Button size="2xs" variant="ghost" onClick={() => (setOpen(false), setError(undefined))}>
          Cancel
        </Button>
        <Button size="2xs" colorPalette="accent" disabled={!text.trim()} onClick={add}>
          Add theme
        </Button>
      </Flex>
    </Box>
  );
}

/**
 * A custom theme's colours, applied as they change: name, the interface's seeds, the code's.
 * Contrast problems are listed under it. Done goes back to the list.
 */
export function ThemeEditor({ id, onDone }: { id: string; onDone: () => void }) {
  const { custom } = useAppThemes();
  const theme = custom.find((t) => t.id === id);
  const [copied, setCopied] = useState(false);
  if (!theme)
    return (
      <Box px="5" py="4">
        <Text color="fg.muted">This theme was deleted.</Text>
        <Button mt="3" size="xs" variant="outline" onClick={onDone}>
          Back to themes
        </Button>
      </Box>
    );
  const warnings = themeWarnings(theme.colors);
  const update = (patch: Partial<AppTheme>) => saveCustomTheme({ ...theme, ...patch });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(themeFile(theme));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      useExplorer.getState().notify("Couldn't copy the theme");
    }
  };
  return (
    <Box px="5" pt="1" pb="3" aria-label={`Edit theme ${theme.label}`} role="group">
      <Flex align="center" gap="3" minH="48px">
        <Input size="xs" flex="1" aria-label="Theme name" value={theme.label} maxLength={40} onChange={(e) => update({ label: e.currentTarget.value })} />
        <Text fontSize={textPx(11)} color="fg.subtle" whiteSpace="nowrap">
          {theme.mode === "dark" ? "Dark" : "Light"} theme
        </Text>
      </Flex>
      {(["Interface", "Code"] as const).map((group) => (
        <Box key={group} mt="2">
          <Text fontSize={textPx(11)} color="fg.subtle" mb="1">
            {group}
          </Text>
          {THEME_COLOR_FIELDS.filter((f) => f.group === group).map((f) => (
            <Flex key={f.key} align="center" gap="4" minH="34px">
              <Text flex="1" minW="0">
                {f.label}
              </Text>
              <ColorField label={f.label} value={theme.colors[f.key]} onValueChange={(hex) => update({ colors: { ...theme.colors, [f.key]: hex } })} />
            </Flex>
          ))}
        </Box>
      ))}
      {warnings.length > 0 && (
        <Box mt="3" p="2.5" rounded="l2" bg="diff.changed.subtle" color="diff.changed.fg" fontSize={textPx(11.5)} role="status">
          <Text fontWeight="600" mb="0.5">
            Hard to read
          </Text>
          {warnings.map((w) => (
            <Text key={w}>{w}</Text>
          ))}
        </Box>
      )}
      <Flex gap="2" mt="4" align="center" wrap="wrap">
        <Button size="xs" colorPalette="accent" onClick={onDone}>
          Done
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            const t = duplicateTheme(theme);
            saveCustomTheme(t);
            setAppTheme(t.id);
          }}
        >
          <IconCopy size={12} /> Duplicate
        </Button>
        <Button size="xs" variant="outline" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy as JSON"}
        </Button>
        <Box flex="1" />
        <Button
          size="xs"
          variant="outline"
          color="red.fg"
          onClick={() => {
            deleteCustomTheme(theme.id);
            onDone();
          }}
        >
          <IconTrash size={12} /> Delete
        </Button>
      </Flex>
    </Box>
  );
}
