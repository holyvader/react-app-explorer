import { Box, Flex, Input } from "@chakra-ui/react";
import { useState } from "react";
import { isHex, normalizeHex } from "../color.ts";

export interface ColorFieldProps {
  /** A hex colour (`#rrggbb`). */
  value: string;
  onValueChange: (hex: string) => void;
  /** Accessible name of both the swatch and the text. */
  label: string;
}

/**
 * A colour: a swatch that opens the system's colour picker, and its hex, typed: a full `#rrggbb` is
 * taken as it's typed, a short `#rgb` on Enter or blur; anything else goes back on blur.
 */
export function ColorField({ value, onValueChange, label }: ColorFieldProps) {
  const [draft, setDraft] = useState(value);
  const [last, setLast] = useState(value);
  if (value !== last) {
    setLast(value);
    setDraft(value);
  }
  /** Takes what's typed if it's a colour (short ones too), else shows the value again. */
  const commit = () => {
    if (isHex(draft) && normalizeHex(draft) !== value) onValueChange(normalizeHex(draft));
    else setDraft(value);
  };
  return (
    <Flex align="center" gap="1.5">
      <Box
        as="label"
        position="relative"
        w="22px"
        h="22px"
        flexShrink={0}
        rounded="l1"
        borderWidth="1px"
        borderColor="border.emphasized"
        cursor="pointer"
        overflow="hidden"
        style={{ background: value }}
        _focusWithin={{ outline: "2px solid", outlineColor: "selection.solid", outlineOffset: "1px" }}
      >
        <input
          type="color"
          aria-label={`${label}: pick`}
          value={normalizeHex(value)}
          onChange={(e) => onValueChange(e.currentTarget.value)}
          style={{ position: "absolute", inset: 0, opacity: 0, width: "100%", height: "100%", cursor: "pointer", border: 0, padding: 0 }}
        />
      </Box>
      <Input
        size="xs"
        width="84px"
        fontFamily="mono"
        aria-label={label}
        value={draft}
        spellCheck={false}
        onChange={(e) => {
          const next = e.currentTarget.value.trim();
          setDraft(next);
          // only a full #rrggbb while typing: a short one would be taken (and rewritten) mid-word
          if (/^#?[0-9a-f]{6}$/i.test(next)) {
            const hex = normalizeHex(next);
            setLast(hex);
            if (hex !== value) onValueChange(hex);
          }
        }}
        onBlur={() => commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
    </Flex>
  );
}
