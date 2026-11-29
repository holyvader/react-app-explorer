import { ActionIconButton, Box, Button, chakra, EmptyState, Flex, Panel, PanelBar, Spinner, Text, Textarea, textPx } from "@rae/design-system";
import { IconAgent, IconArrowUp, IconBack, IconCheck, IconClose, IconFile, IconHistory, IconNewChat, IconPermission, IconRescan, IconScripts, IconSearch, IconStop, IconWarning } from "@rae/design-system/icons";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type AgentRef, elementForPath, SELECTION_MAX, selectionKey, selectionRefs } from "../../lib/agentRefs.ts";
import { type AgentItem, fromRecord, useAgent } from "../../lib/agent.ts";
import { isComparison } from "../../lib/diff.ts";
import { reveal } from "../../lib/reveal.ts";
import { readSetting, writeSetting } from "../../lib/settings.ts";
import { useExplorer } from "../../store.ts";
import { type LinkOf, Markdown } from "./Markdown.tsx";
import { Mention } from "./Mention.tsx";

/** Mentions of files as links to their elements on the diagram, for the open snapshot (none without one). */
function useLinkOf(): LinkOf | undefined {
  const snapshot = useExplorer((s) => s.snapshot);
  return useMemo(() => (snapshot ? (mention: string) => elementForPath(snapshot, mention) : undefined), [snapshot]);
}

/** A path, as a link when the diagram has its element. */
function PathText({ path, linkOf }: { path: string; linkOf?: LinkOf }) {
  const id = linkOf?.(path);
  return id ? <Mention id={id}>{path}</Mention> : <>{path}</>;
}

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
  const historyOpen = useAgent((s) => s.historyOpen);
  const pastCount = useAgent((s) => s.past.length);
  const { setOpen, reset, checkStatus, showHistory } = useAgent.getState();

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
  else if (historyOpen) body = <History />;
  else
    body = (
      <>
        <Conversation />
        <Composer />
      </>
    );

  return (
    <>
      <PanelBar label={historyOpen ? "Claude · History" : "Claude"}>
        <ActionIconButton
          label={historyOpen ? "Back to the conversation" : `History${pastCount ? ` (${pastCount})` : ""}`}
          icon={historyOpen ? <IconBack /> : <IconHistory />}
          size="2xs"
          color="fg.subtle"
          aria-pressed={historyOpen}
          disabled={!snapshot}
          onClick={() => showHistory(!historyOpen)}
        />
        <ActionIconButton
          label="New conversation (this one goes to History)"
          icon={<IconNewChat />}
          size="2xs"
          color="fg.subtle"
          disabled={running || empty}
          onClick={() => {
            reset();
            showHistory(false);
          }}
        />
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

/** The conversation going on. */
function Conversation() {
  const items = useAgent((s) => s.items);
  const draft = useAgent((s) => s.draft);
  const running = useAgent((s) => s.running);
  return <ConversationView items={items} draft={draft} running={running} />;
}

/** The project's past conversations: a list, then one of them, read-only (no links, no answers). */
function History() {
  const past = useAgent((s) => s.past);
  const viewing = useAgent((s) => s.viewing);
  const { showHistory } = useAgent.getState();
  const record = viewing ? past.find((r) => r.id === viewing) : undefined;
  if (record) {
    const { items } = fromRecord(record);
    return (
      <>
        <Flex align="center" gap="2" px="3" py="2" borderBottomWidth="1px" borderColor="border.muted" flexShrink={0}>
          <ActionIconButton label="All past conversations" icon={<IconBack />} size="2xs" color="fg.subtle" onClick={() => showHistory(true)} />
          <Box minW="0" flex="1">
            <Text fontWeight="medium" truncate title={record.title}>
              {record.title}
            </Text>
            <Text fontSize={textPx(11)} color="fg.subtle">
              {when(record.startedAt)} · read-only
            </Text>
          </Box>
        </Flex>
        <ConversationView items={items} readOnly />
      </>
    );
  }
  return (
    <Box flex="1" minH="0" overflowY="auto" py="2" role="list" aria-label="Past conversations">
      {!past.length && (
        <Text px="4" py="3" color="fg.muted">
          No past conversations yet. “New conversation” puts the one going on here.
        </Text>
      )}
      {past.map((r) => (
        <chakra.button
          key={r.id}
          type="button"
          role="listitem"
          display="flex"
          flexDirection="column"
          alignItems="flex-start"
          gap="0.5"
          w="full"
          textAlign="left"
          px="4"
          py="2"
          _hover={{ bg: "bg.muted" }}
          _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "-1.5px" }}
          onClick={() => showHistory(true, r.id)}
        >
          <Text truncate maxW="full">
            {r.title}
          </Text>
          <Text fontSize={textPx(11)} color="fg.subtle">
            {when(r.startedAt)} · {r.items.filter((it) => (it as AgentItem).kind === "user").length} {r.items.filter((it) => (it as AgentItem).kind === "user").length === 1 ? "message" : "messages"}
            {r.changed?.length ? ` · ${r.changed.length} ${r.changed.length === 1 ? "file" : "files"} changed` : ""}
          </Text>
        </chakra.button>
      ))}
    </Box>
  );
}

/** A date and time as people read it: today's as a time, older ones with their day. */
const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? `Today ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : d.toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

/** A conversation's entries, following its end unless scrolled up. `readOnly`: from the History (no links, nothing to answer). */
function ConversationView({ items, draft = "", running = false, readOnly = false }: { items: AgentItem[]; draft?: string; running?: boolean; readOnly?: boolean }) {
  const project = useExplorer((s) => s.snapshot?.rootDir.split(/[\\/]/).filter(Boolean).at(-1));
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const live = useLinkOf();
  const linkOf = readOnly ? undefined : live;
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
      {!items.length && !readOnly && (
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
        return <Item key={i} item={it} answer={it.kind === "tool" ? asked.get(it.id) : undefined} linkOf={linkOf} readOnly={readOnly} />;
      })}
      {draft && <Markdown text={draft} linkOf={linkOf} />}
      {running && !draft && !waiting && (
        <Flex align="center" gap="2" color="fg.subtle" role="status">
          {/* after Claude's last word, the diagram's final (typed) refresh still runs */}
          <Spinner size="xs" /> {items.at(-1)?.kind === "end" ? "Updating the diagram…" : "Working…"}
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

function Item({ item, answer, linkOf, readOnly }: { item: AgentItem; answer?: "waiting" | "allowed" | "denied"; linkOf?: LinkOf; readOnly?: boolean }) {
  switch (item.kind) {
    case "user":
      return (
        <Box alignSelf="flex-end" maxW="88%" bg="bg.muted" rounded="l3" px="3" py="2" whiteSpace="pre-wrap" css={{ overflowWrap: "anywhere" }}>
          {item.text}
          {item.refs && (
            <Flex gap="1" wrap="wrap" mt="1.5">
              {item.refs.map((r) => (
                <RefChip key={r.id} r={r} linkable={!readOnly} />
              ))}
            </Flex>
          )}
        </Box>
      );
    case "note":
      return (
        <Text fontSize={textPx(11.5)} color="fg.subtle" borderTopWidth="1px" borderColor="border.muted" pt="2">
          {item.text}
        </Text>
      );
    case "text":
      return <Markdown text={item.text} linkOf={linkOf} />;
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
            {item.name === "Bash" ? item.summary : <PathText path={item.summary} linkOf={linkOf} />}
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
            <PathText path={item.path} linkOf={linkOf} />
          </Text>
        </Flex>
      );
    case "permission":
      return <PermissionCard item={item} readOnly={readOnly} />;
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
function PermissionCard({ item, readOnly }: { item: Extract<AgentItem, { kind: "permission" }>; readOnly?: boolean }) {
  const { answer } = useAgent.getState();
  const waiting = item.state === "waiting" && !readOnly;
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

/** An element of the diagram attached to a message: its name, and where (hover: file and lines). */
function RefChip({ r, onRemove, linkable, dashed, strike }: { r: AgentRef; onRemove?: () => void; linkable?: boolean; dashed?: boolean; strike?: boolean }) {
  const where = r.lines ? `${r.path}:${r.lines[0]}${r.lines[1] !== r.lines[0] ? `-${r.lines[1]}` : ""}` : r.path;
  // still on the diagram's snapshot (not deleted since): a click shows it
  const live = useExplorer((s) => !!s.snapshot && (r.id.startsWith("dir:") || !!s.snapshot.nodes[r.id]) && s.snapshot.diff?.nodes[r.id] !== "removed");
  return (
    <Flex
      as="span"
      align="center"
      gap="1"
      maxW="100%"
      h="22px"
      pl="2"
      pr={onRemove ? "0.5" : "2"}
      rounded="l1"
      bg="bg.subtle"
      borderWidth="1px"
      borderStyle={dashed ? "dashed" : "solid"}
      borderColor={dashed ? "border.emphasized" : "border.muted"}
      fontSize={textPx(11.5)}
      title={`${r.kind}: ${where}`}
    >
      <Text as="span" fontFamily="mono" truncate minW="0" textDecoration={strike ? "line-through" : undefined}>
        {linkable && live ? <Mention id={r.id}>{r.label}</Mention> : r.label}
      </Text>
      {onRemove && <ActionIconButton label={`Don't attach ${r.label}`} icon={<IconClose />} size="2xs" minW="18px" h="18px" color="fg.subtle" onClick={onRemove} />}
    </Flex>
  );
}

/**
 * What's selected on the diagram, shown as the next message's context (dashed: it follows the
 * selection, unlike what was attached). × leaves this selection out; selecting something else brings
 * the new one in.
 */
function SelectionChips() {
  const snapshot = useExplorer((s) => s.snapshot);
  const selection = useExplorer((s) => s.selection);
  const attached = useAgent((s) => s.refs);
  const off = useAgent((s) => s.selectionOff);
  const refs = useMemo(() => (snapshot ? selectionRefs(snapshot, selection, attached) : []), [snapshot, selection, attached]);
  if (!refs.length) return null;
  const left = off === selectionKey(selection);
  const shown = refs.slice(0, 4);
  const more = Math.min(refs.length, SELECTION_MAX) - shown.length;
  return (
    <Flex align="center" gap="1" wrap="wrap" mb="2" aria-label="Selected on the diagram" opacity={left ? 0.55 : 1}>
      <Text as="span" fontSize={textPx(11)} color="fg.subtle" mr="0.5">
        {left ? "Not sending the selection:" : "With the selection:"}
      </Text>
      {shown.map((r) => (
        <RefChip key={r.id} r={r} linkable dashed strike={left} />
      ))}
      {more > 0 && (
        <Text as="span" fontSize={textPx(11)} color="fg.subtle" title={refs.length > SELECTION_MAX ? `The first ${SELECTION_MAX} selected go with the message` : undefined}>
          +{more} more
        </Text>
      )}
      <ActionIconButton
        label={left ? "Send the selection with the message" : "Don't send the selection with the message"}
        icon={left ? <IconCheck /> : <IconClose />}
        size="2xs"
        minW="18px"
        h="18px"
        color="fg.subtle"
        onClick={() => useAgent.getState().toggleSelection()}
      />
    </Flex>
  );
}

/** After a turn that changed files: keep them (the comparison starts over), or put them back as they were. */
function ChangesBar() {
  const changed = useAgent((s) => s.changed.length);
  const running = useAgent((s) => s.running);
  const baseline = useAgent((s) => s.baseline);
  const discarding = useAgent((s) => s.discarding);
  const { keep, discard } = useAgent.getState();
  const [confirming, setConfirming] = useState(false);
  if (!changed || running) return null;
  const time = baseline ? new Date(baseline.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  const canDiscard = !!baseline?.sha;
  if (confirming)
    return (
      <Box mb="2.5" px="3" py="2.5" rounded="l3" borderWidth="1px" borderColor="diff.removed.solid" bg="diff.removed.subtle">
        <Text mb="2">
          Put every file Claude changed back as it was at {time}? Edits you made to those files since then are lost too.
        </Text>
        <Flex gap="2" justify="flex-end">
          <Button size="xs" variant="outline" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button
            size="xs"
            colorPalette="red"
            loading={discarding}
            onClick={() => {
              void discard().finally(() => setConfirming(false));
            }}
          >
            Discard changes
          </Button>
        </Flex>
      </Box>
    );
  return (
    <Flex align="center" gap="2" mb="2.5" fontSize={textPx(12)} color="fg.muted">
      <Text flex="1" minW="0" truncate>
        Claude changed {changed} {changed === 1 ? "file" : "files"}
      </Text>
      <Button size="2xs" variant="outline" onClick={keep} title="The changes stay; from the next message on, the diagram compares with the project as it is then">
        Keep
      </Button>
      <Button size="2xs" variant="outline" color="diff.removed.fg" disabled={!canDiscard} title={canDiscard ? `Put the files back as they were at ${time}` : "Discarding needs a git repository (or the app restarted since this conversation started)"} onClick={() => setConfirming(true)}>
        Discard…
      </Button>
    </Flex>
  );
}

/** The message box: Enter sends, Shift+Enter a new line; Stop while Claude works. */
function Composer() {
  const running = useAgent((s) => s.running);
  const followError = useAgent((s) => s.followError);
  const follows = useExplorer((s) => !!s.snapshot && !isComparison(s.snapshot) && !s.snapshot.commit);
  const refs = useAgent((s) => s.refs);
  const selected = useExplorer((s) => s.selection.length);
  const selectionOff = useAgent((s) => !!s.selectionOff);
  const focusToken = useAgent((s) => s.focusToken);
  const { send, stop, detach } = useAgent.getState();
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  // something was attached from the diagram: the box takes the focus, ready for the question
  useEffect(() => {
    if (focusToken) box.current?.focus();
  }, [focusToken]);
  const submit = () => {
    if (!text.trim() || running) return;
    void send(text);
    setText("");
  };
  return (
    <Box flexShrink={0} borderTopWidth="1px" borderColor="border.muted" px="3" pt="2.5" pb="3">
      <ChangesBar />
      <SelectionChips />
      {(followError || !follows) && (
        <Text fontSize={textPx(11)} color="fg.subtle" mb="2">
          {followError ? `The diagram couldn't follow the last edits: ${followError}` : "The diagram follows Claude's edits in the working tree; open it to watch them land."}
        </Text>
      )}
      {refs.length > 0 && (
        <Flex gap="1" wrap="wrap" mb="2" aria-label="Attached from the diagram">
          {refs.map((r) => (
            <RefChip key={r.id} r={r} linkable onRemove={() => detach(r.id)} />
          ))}
        </Flex>
      )}
      <Box position="relative">
        <Textarea
          ref={box}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={running ? "Claude is working…" : refs.length || (selected && !selectionOff) ? "What should Claude do with these?" : "Ask Claude to change the project"}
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
