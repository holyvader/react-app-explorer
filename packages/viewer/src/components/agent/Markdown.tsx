import { Box, chakra, Text, textPx } from "@rae/design-system";
import { Fragment, type ReactNode } from "react";
import { parseBlocks } from "../../lib/markdown.ts";

/*
 * Claude's replies as React elements (never HTML), so a reply can't inject anything: the blocks from
 * lib/markdown.ts, then `code`, **bold** and *italic* inside them.
 */

// bold first (it may hold `code`), then code, then italic
const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\s][^*\n]*\*)/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2)
      return (
        <chakra.code key={i} fontFamily="mono" fontSize="0.92em" bg="bg.muted" px="1" py="0.5" rounded="l1">
          {part.slice(1, -1)}
        </chakra.code>
      );
    // emphasis can hold code (`**Created `a.tsx`**`): its inside is read the same way
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{inline(part.slice(2, -2))}</strong>;
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={i}>{inline(part.slice(1, -1))}</em>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

export function Markdown({ text }: { text: string }) {
  return (
    <Box display="flex" flexDirection="column" gap="2" css={{ overflowWrap: "anywhere" }}>
      {parseBlocks(text).map((b, i) => {
        if (b.kind === "code")
          return (
            <chakra.pre key={i} fontFamily="mono" fontSize={textPx(11.5)} lineHeight="1.5" bg="bg.subtle" borderWidth="1px" borderColor="border.muted" rounded="l2" px="2.5" py="2" overflowX="auto" whiteSpace="pre">
              {b.text}
            </chakra.pre>
          );
        if (b.kind === "list") {
          const List = b.ordered ? chakra.ol : chakra.ul;
          return (
            <List key={i} ps="4.5" display="flex" flexDirection="column" gap="1" listStyleType={b.ordered ? "decimal" : "disc"}>
              {b.items.map((it, j) => (
                <li key={j}>{inline(it)}</li>
              ))}
            </List>
          );
        }
        if (b.kind === "h")
          return (
            <Text key={i} fontWeight="semibold">
              {inline(b.text)}
            </Text>
          );
        return (
          <Text key={i} whiteSpace="pre-wrap">
            {inline(b.text)}
          </Text>
        );
      })}
    </Box>
  );
}
