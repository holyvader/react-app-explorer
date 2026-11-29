/*
 * The little Markdown Claude's replies use, as blocks: paragraphs, `-` / `1.` lists, ``` code
 * blocks, # headings. What isn't understood stays as written (components/agent/Markdown.tsx draws it).
 */

export type Block = { kind: "p" | "h"; text: string } | { kind: "code"; text: string; lang: string } | { kind: "list"; ordered: boolean; items: string[] };

const LIST_ITEM = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/;

export function parseBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: para.join("\n") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = line.match(/^\s*```(\S*)/);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) code.push(lines[i]!);
      blocks.push({ kind: "code", text: code.join("\n"), lang: fence[1] ?? "" });
      continue;
    }
    const item = line.match(LIST_ITEM);
    if (item) {
      flush();
      const ordered = !!item[1];
      const last = blocks.at(-1);
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[2]!);
      else blocks.push({ kind: "list", ordered, items: [item[2]!] });
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      flush();
      blocks.push({ kind: "h", text: heading[1]! });
      continue;
    }
    if (!line.trim()) flush();
    else if (blocks.at(-1)?.kind === "list" && /^\s{2,}\S/.test(line) && !para.length) {
      const list = blocks.at(-1) as Extract<Block, { kind: "list" }>;
      list.items[list.items.length - 1] += ` ${line.trim()}`;
    } else para.push(line);
  }
  flush();
  return blocks;
}

