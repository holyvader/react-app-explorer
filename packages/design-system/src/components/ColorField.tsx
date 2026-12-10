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
 * A colour: a swatch that opens the system's colour picker, and its hex, typed (taken once it's a
 * valid `#rgb` / `#rrggbb`; anything else goes back on blur).
 */
export function ColorField({ value, onValueChange, label }: ColorFieldProps) {
  const [draft, setDraft] = useState(value);
  const [last, setLast] = useState(value);
  if (value !== last) {
    setLast(value);
    setDraft(value);
  }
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
          if (isHex(next) && /^#/.test(next)) onValueChange(normalizeHex(next));
        }}
        onBlur={() => setDraft(value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") setDraft(value);
        }}
      />
    </Flex>
  );
}
