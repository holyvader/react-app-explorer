import { Box, chakra, Text, textPx } from "@rae/design-system";
import { Fragment, type ReactNode } from "react";
import { parseBlocks } from "../../lib/markdown.ts";
import { Mention } from "./Mention.tsx";

/** Which diagram element a file mention stands for (undefined: not a link). */
export type LinkOf = (mention: string) => string | undefined;

/** A file path written in prose: `src/App.tsx`, `app/(shop)/page.tsx:12`. */
const PATH = /((?:\.{0,2}\/)?(?:[\w@()[\].-]+\/)+[\w@()[\].-]+\.[a-z]{1,5}(?::\d+(?:-\d+)?)?)/g;

/** Plain text with the file paths it names as links. */
function prose(text: string, linkOf?: LinkOf): ReactNode[] {
  if (!linkOf) return [text];
  return text.split(PATH).map((part, i) => {
    const id = i % 2 ? linkOf(part) : undefined;
    return id ? (
      <Mention key={i} id={id}>
        {part}
      </Mention>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    );
  });
}

/*
 * Claude's replies as React elements (never HTML), so a reply can't inject anything: the blocks from
 * lib/markdown.ts, then `code`, **bold** and *italic* inside them.
 */

// bold first (it may hold `code`), then code, then italic
const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\s][^*\n]*\*)/g;

function inline(text: string, linkOf?: LinkOf): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      const code = (
        <chakra.code key={i} fontFamily="mono" fontSize="0.92em" bg="bg.muted" px="1" py="0.5" rounded="l1">
          {part.slice(1, -1)}
        </chakra.code>
      );
      const id = linkOf?.(part.slice(1, -1));
      return id ? (
        <Mention key={i} id={id}>
          {code}
        </Mention>
      ) : (
        code
      );
    }
    // emphasis can hold code (`**Created `a.tsx`**`): its inside is read the same way
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{inline(part.slice(2, -2), linkOf)}</strong>;
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={i}>{inline(part.slice(1, -1), linkOf)}</em>;
    return <Fragment key={i}>{prose(part, linkOf)}</Fragment>;
  });
}

export function Markdown({ text, linkOf }: { text: string; linkOf?: LinkOf }) {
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
                <li key={j}>{inline(it, linkOf)}</li>
              ))}
            </List>
          );
        }
        if (b.kind === "h")
          return (
            <Text key={i} fontWeight="semibold">
              {inline(b.text, linkOf)}
            </Text>
          );
        return (
          <Text key={i} whiteSpace="pre-wrap">
            {inline(b.text, linkOf)}
          </Text>
        );
      })}
    </Box>
  );
}
