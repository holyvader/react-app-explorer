import { ActionIconButton, Box, Button, EmptyState, Flex, Panel, PanelBar, Spinner, Text, Textarea, textPx } from "@rae/design-system";
import { IconAgent, IconArrowUp, IconCheck, IconClose, IconFile, IconNewChat, IconPermission, IconRescan, IconScripts, IconSearch, IconStop, IconWarning } from "@rae/design-system/icons";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { type AgentItem, useAgent } from "../../lib/agent.ts";
import { isComparison } from "../../lib/diff.ts";
import { reveal } from "../../lib/reveal.ts";
import { readSetting, writeSetting } from "../../lib/settings.ts";
import { useExplorer } from "../../store.ts";
import { Markdown } from "./Markdown.tsx";

/*
 * The Claude panel: Claude Code working on the open project (lib/agent.ts, the servers' /api/agent).
 * Docked on the right like Settings, so the diagram stays in view and follows the edits as they land.
 * A conversation: your messages, Claude's replies (streamed), its tool calls, the questions it asks
 * before running anything but an edit in the project, and how each turn ended.
 */

export const AGENT_WIDTH = 400;
const WIDTH_KEY = "rae.agentWidth";

export function AgentPanel() {
  const open = useAgent((s) => s.open);
  const [width, setWidth] = useState(() => readSetting(WIDTH_KEY, AGENT_WIDTH));
  const resize = (w: number) => {
    setWidth(w);
    writeSetting(WIDTH_KEY, w);
  };
  return (
    <Panel
      resize={{ width, onWidthChange: resize, defaultWidth: AGENT_WIDTH, min: 320, max: 720 }}
      collapse={{ collapsed: !open, strip: null, width: 0 }}
      as="aside"
      aria-label="Claude"
      fontSize={textPx(12.5)}
      display="flex"
      flexDirection="column"
      overflowY="hidden"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          useAgent.getState().setOpen(false);
        }
      }}
    >
      {open && <AgentBody />}
    </Panel>
  );
}

function AgentBody() {
  const status = useAgent((s) => s.status);
  const statusError = useAgent((s) => s.statusError);
  const running = useAgent((s) => s.running);
  const empty = useAgent((s) => !s.items.length);
  const snapshot = useExplorer((s) => s.snapshot);
  const { setOpen, reset, checkStatus } = useAgent.getState();

  let body: ReactNode;
  if (statusError) body = <Unavailable title="Couldn't reach Claude Code" text={statusError} onRetry={() => void checkStatus(true)} />;
  else if (!status)
    body = (
      <Flex flex="1" align="center" justify="center">
        <Spinner size="sm" />
      </Flex>
    );
  else if (!status.claude) body = <Unavailable title="Claude Code isn't installed" text={status.error} onRetry={() => void checkStatus(true)} />;
  else if (!snapshot)
    body = (
      <Flex flex="1" align="center" justify="center" px="6">
        <EmptyState icon={<IconAgent />} title="Open a project first" description="Claude works on the open project, and the diagram follows its edits." />
      </Flex>
    );
  else
    body = (
      <>
        <Conversation />
        <Composer />
      </>
    );

  return (
    <>
      <PanelBar label="Claude">
        <ActionIconButton label="New conversation" icon={<IconNewChat />} size="2xs" color="fg.subtle" disabled={running || empty} onClick={reset} />
        <ActionIconButton label="Close (Esc)" icon={<IconClose />} size="2xs" color="fg.subtle" onClick={() => setOpen(false)} />
      </PanelBar>
      {body}
    </>
  );
}

function Unavailable({ title, text, onRetry }: { title: string; text?: string; onRetry: () => void }) {
  return (
    <Flex flex="1" align="center" justify="center" px="6">
      <EmptyState icon={<IconWarning />} title={title} description={text}>
        <Button size="xs" variant="outline" onClick={onRetry}>
          <IconRescan size={13} /> Look again
        </Button>
      </EmptyState>
    </Flex>
  );
}

/** The conversation, following its end unless scrolled up. */
function Conversation() {
  const items = useAgent((s) => s.items);
  const draft = useAgent((s) => s.draft);
  const running = useAgent((s) => s.running);
  const project = useExplorer((s) => s.snapshot?.rootDir.split(/[\\/]/).filter(Boolean).at(-1));
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [items, draft]);

  const waiting = items.some((it) => it.kind === "permission" && it.state === "waiting");
  // a question is about a tool call (same id): its card shows while it waits, then the call's line says the answer
  const asked = new Map<string, "waiting" | "allowed" | "denied">();
  for (const it of items) if (it.kind === "permission") asked.set(it.id, it.state);
  const toolIds = new Set(items.flatMap((it) => (it.kind === "tool" ? [it.id] : [])));
  return (
    <Box
      ref={box}
      flex="1"
      minH="0"
      overflowY="auto"
      px="4"
      py="3"
      display="flex"
      flexDirection="column"
      gap="3"
      role="log"
      aria-label="Conversation with Claude"
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
      }}
    >
      {!items.length && (
        <Flex direction="column" gap="2" color="fg.muted" pt="2">
          <Text color="fg" fontWeight="medium">
            Ask Claude to change {project ?? "this project"}.
          </Text>
          <Text>It edits the files in the project folder, and the diagram follows each edit as it lands. Anything else, like running a command, asks you first.</Text>
        </Flex>
      )}
      {items.map((it, i) => {
        if (it.kind === "tool" && asked.get(it.id) === "waiting") return null;
        if (it.kind === "permission" && it.state !== "waiting" && toolIds.has(it.id)) return null;
        return <Item key={i} item={it} answer={it.kind === "tool" ? asked.get(it.id) : undefined} />;
      })}
      {draft && <Markdown text={draft} />}
      {running && !draft && !waiting && (
        <Flex align="center" gap="2" color="fg.subtle" role="status">
          <Spinner size="xs" /> Working…
        </Flex>
      )}
    </Box>
  );
}

const TOOL_ICONS: Record<string, ReactNode> = {
  Bash: <IconScripts size={13} />,
  Read: <IconFile size={13} />,
  Write: <IconFile size={13} />,
  Edit: <IconFile size={13} />,
  MultiEdit: <IconFile size={13} />,
  NotebookEdit: <IconFile size={13} />,
  Grep: <IconSearch size={13} />,
  Glob: <IconSearch size={13} />,
};

/** What a tool call does, in words: Edit → "Edited", while it runs "Editing". */
const TOOL_WORDS: Record<string, [string, string]> = {
  Read: ["Reading", "Read"],
  Write: ["Writing", "Wrote"],
  Edit: ["Editing", "Edited"],
  MultiEdit: ["Editing", "Edited"],
  NotebookEdit: ["Editing", "Edited"],
  Bash: ["Running", "Ran"],
  Grep: ["Searching for", "Searched for"],
  Glob: ["Looking for", "Looked for"],
  WebFetch: ["Fetching", "Fetched"],
  WebSearch: ["Searching the web for", "Searched the web for"],
};

function Item({ item, answer }: { item: AgentItem; answer?: "waiting" | "allowed" | "denied" }) {
  switch (item.kind) {
    case "user":
      return (
        <Box alignSelf="flex-end" maxW="88%" bg="bg.muted" rounded="l3" px="3" py="2" whiteSpace="pre-wrap" css={{ overflowWrap: "anywhere" }}>
          {item.text}
        </Box>
      );
    case "text":
      return <Markdown text={item.text} />;
    case "tool": {
      const words = TOOL_WORDS[item.name];
      const verb = answer === "denied" ? "Skipped" : words ? words[item.status === "running" ? 0 : 1] : item.name;
      return (
        <Flex align="center" gap="2" color={item.status === "failed" ? "diff.removed.fg" : "fg.muted"} fontSize={textPx(12)} minW="0" title={`${item.name}: ${item.summary}`}>
          <Box flexShrink={0} display="inline-flex" color="fg.subtle">
            {item.status === "running" ? <Spinner size="xs" /> : (TOOL_ICONS[item.name] ?? <IconAgent size={13} />)}
          </Box>
          <Text as="span" flexShrink={0}>
            {verb}
          </Text>
          <Text as="span" fontFamily="mono" fontSize={textPx(11.5)} truncate minW="0">
            {item.summary}
          </Text>
          {(answer === "allowed" || answer === "denied" || item.status === "failed") && (
            <Text as="span" flexShrink={0} color={answer === "denied" ? "diff.removed.fg" : undefined}>
              {answer === "denied" ? "· denied by you" : answer === "allowed" ? `· allowed by you${item.status === "failed" ? ", failed" : ""}` : "· failed"}
            </Text>
          )}
        </Flex>
      );
    }
    case "file":
      return (
        <Flex align="center" gap="2" color="fg.muted" fontSize={textPx(12)} minW="0">
          <IconFile size={13} />
          <Text as="span" flexShrink={0}>
            Changed
          </Text>
          <Text as="span" fontFamily="mono" fontSize={textPx(11.5)} truncate minW="0">
            {item.path}
          </Text>
        </Flex>
      );
    case "permission":
      return <PermissionCard item={item} />;
    case "end":
      return (
        <Flex align="center" gap="2" color={item.ok || item.stopped ? "fg.subtle" : "diff.removed.fg"} fontSize={textPx(11.5)} borderTopWidth="1px" borderColor="border.muted" pt="2">
          {item.ok && <IconCheck size={12} />}
          <Text as="span" whiteSpace="pre-wrap">
            {item.stopped ? "Stopped" : item.ok ? "Done" : `Didn't finish: ${item.text ?? "unknown error"}`}
            {item.ms !== undefined && ` · ${formatMs(item.ms)}`}
            {!!item.costUsd && ` · $${item.costUsd.toFixed(item.costUsd < 0.1 ? 3 : 2)}`}
          </Text>
        </Flex>
      );
    case "error":
      return (
        <Flex align="flex-start" gap="2" color="diff.removed.fg" fontSize={textPx(12)}>
          <Box pt="0.5" flexShrink={0}>
            <IconWarning size={13} />
          </Box>
          <Text whiteSpace="pre-wrap">{item.text}</Text>
        </Flex>
      );
  }
}

const formatMs = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);

/** A question Claude asks before running a tool: Allow / Deny while it waits, then what was answered. */
function PermissionCard({ item }: { item: Extract<AgentItem, { kind: "permission" }> }) {
  const { answer } = useAgent.getState();
  const waiting = item.state === "waiting";
  // as it will run: invisible and reordering characters shown as markers
  const shown = reveal(item.input);
  return (
    <Box borderWidth="1px" borderColor={waiting ? "border.emphasized" : "border.muted"} rounded="l3" px="3" py="2.5" bg={waiting ? "bg.subtle" : undefined}>
      <Flex align="center" gap="2" mb="1.5" color={waiting ? "fg" : "fg.muted"}>
        <IconPermission size={14} />
        <Text fontWeight="medium">{waiting ? `Claude wants to use ${item.tool}` : `${item.tool}: ${item.state === "allowed" ? "allowed" : "denied"}`}</Text>
      </Flex>
      {/* everything that would run, never clipped: scrolls when long */}
      {waiting && item.summary !== item.input && (
        <Text color="fg.muted" mb="1.5" css={{ overflowWrap: "anywhere" }}>
          {item.summary}
        </Text>
      )}
      <Box
        as="pre"
        fontFamily="mono"
        fontSize={textPx(11.5)}
        color={waiting ? "fg" : "fg.muted"}
        whiteSpace="pre-wrap"
        css={{ overflowWrap: "anywhere" }}
        maxH={waiting ? "240px" : "3lh"}
        overflowY={waiting ? "auto" : "hidden"}
        bg={waiting ? "bg" : undefined}
        borderWidth={waiting ? "1px" : undefined}
        borderColor="border.muted"
        rounded="l2"
        px={waiting ? "2" : undefined}
        py={waiting ? "1.5" : undefined}
        aria-label={`What ${item.tool} would run`}
      >
        {shown.parts.map((p, i) =>
          "text" in p ? (
            p.text
          ) : (
            <Box as="mark" key={i} title={p.title} bg="diff.removed.subtle" color="diff.removed.fg" rounded="2px" px="0.5">
              {p.hidden}
            </Box>
          ),
        )}
      </Box>
      {waiting && shown.lines > 1 && (
        <Text fontSize={textPx(11)} color="fg.subtle" mt="1">
          {shown.lines} lines
        </Text>
      )}
      {waiting && shown.hidden > 0 && (
        <Text fontSize={textPx(11)} color="diff.removed.fg" mt="1.5">
          This contains {shown.hidden} hidden {shown.hidden === 1 ? "character" : "characters"} (marked) that can change how it looks from what it does. Deny unless you expected them.
        </Text>
      )}
      {item.blockedPath && waiting && (
        <Text fontSize={textPx(11)} color="fg.subtle" mt="1.5">
          Outside the project: {item.blockedPath}
        </Text>
      )}
      {!!item.truncated && waiting && (
        <Text fontSize={textPx(11)} color="diff.removed.fg" mt="1.5">
          {item.truncated.toLocaleString()} more characters aren't shown. Deny unless you know what this is.
        </Text>
      )}
      {waiting && (
        <Flex gap="2" mt="2.5" justify="flex-end">
          <Button size="xs" variant="outline" onClick={() => void answer(item.id, false)}>
            Deny
          </Button>
          <Button size="xs" colorPalette="accent" onClick={() => void answer(item.id, true)}>
            Allow
          </Button>
        </Flex>
      )}
    </Box>
  );
}

/** The message box: Enter sends, Shift+Enter a new line; Stop while Claude works. */
function Composer() {
  const running = useAgent((s) => s.running);
  const followError = useAgent((s) => s.followError);
  const follows = useExplorer((s) => !!s.snapshot && !isComparison(s.snapshot) && !s.snapshot.commit);
  const { send, stop } = useAgent.getState();
  const [text, setText] = useState("");
  const submit = () => {
    if (!text.trim() || running) return;
    void send(text);
    setText("");
  };
  return (
    <Box flexShrink={0} borderTopWidth="1px" borderColor="border.muted" px="3" pt="2.5" pb="3">
      {(followError || !follows) && (
        <Text fontSize={textPx(11)} color="fg.subtle" mb="2">
          {followError ? `The diagram couldn't follow the last edits: ${followError}` : "The diagram follows Claude's edits in the working tree; open it to watch them land."}
        </Text>
      )}
      <Box position="relative">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={running ? "Claude is working…" : "Ask Claude to change the project"}
          aria-label="Message to Claude"
          rows={3}
          resize="none"
          size="sm"
          fontSize={textPx(12.5)}
          pr="10"
          rounded="l3"
        />
        <Box position="absolute" right="2" bottom="2">
          {running ? (
            <ActionIconButton label="Stop" icon={<IconStop />} size="xs" variant="outline" onClick={() => void stop()} />
          ) : (
            <ActionIconButton label="Send (Enter)" icon={<IconArrowUp />} size="xs" variant="solid" colorPalette="accent" disabled={!text.trim()} onClick={submit} />
          )}
        </Box>
      </Box>
    </Box>
  );
}
