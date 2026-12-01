import { ActionIconButton, Box, Flex, textPx } from "@rae/design-system";
import { IconDiff, IconFolderTree } from "@rae/design-system/icons";
import type { ReactNode } from "react";
import { isComparison } from "../lib/diff.ts";
import { type TreeView, useExplorer } from "../store.ts";

/**
 * The left edge, as in VS Code: an icon per view of the panel beside it — Project (the files) and
 * Diff (the comparison's changes; picking it turns the diagram's diff overlay on). The active one's
 * icon again folds the panel away, and back.
 */
export function ActivityBar() {
  const snapshot = useExplorer((s) => s.snapshot);
  const view = useExplorer((s) => s.treeView);
  const open = useExplorer((s) => s.treeOpen);
  if (!snapshot) return null;
  const comparing = isComparison(snapshot);
  const changes = comparing && snapshot.diff ? Object.keys(snapshot.diff.nodes).length + Object.keys(snapshot.diff.removed).length : 0;
  const pick = (v: TreeView) => {
    const s = useExplorer.getState();
    if (v === view && open) s.setTreeOpen(false);
    else s.setTreeView(v);
  };
  return (
    <Flex role="tablist" aria-label="Side views" aria-orientation="vertical" direction="column" align="center" gap="1" py="1.5" w="40px" flexShrink={0} bg="panel.bg" borderRightWidth="1px" borderColor="border">
      <Item label="Project" active={open && view === "project"} icon={<IconFolderTree />} onClick={() => pick("project")} />
      <Item
        label={comparing ? "Diff: the changes" : "Diff: compare with a branch (Compare in the toolbar) to see changes"}
        active={open && view === "diff"}
        icon={<IconDiff />}
        badge={changes || undefined}
        onClick={() => pick("diff")}
      />
    </Flex>
  );
}

function Item({ label, active, icon, badge, onClick }: { label: string; active: boolean; icon: ReactNode; badge?: number; onClick: () => void }) {
  return (
    <Box position="relative" w="full" display="flex" justifyContent="center">
      {/* the active view's marker on the edge */}
      <Box position="absolute" left="0" top="1" bottom="1" w="2px" borderRadius="full" bg={active ? "fg" : "transparent"} />
      <ActionIconButton role="tab" aria-selected={active} label={label} icon={icon} size="sm" color={active ? "fg" : "fg.subtle"} onClick={onClick} />
      {badge !== undefined && (
        <Box
          position="absolute"
          right="3px"
          bottom="2px"
          minW="14px"
          h="14px"
          px="1"
          borderRadius="full"
          bg="diff.changed.solid"
          color="white"
          fontSize={textPx(9)}
          fontWeight="bold"
          lineHeight="14px"
          textAlign="center"
          pointerEvents="none"
        >
          {badge > 99 ? "99+" : badge}
        </Box>
      )}
    </Box>
  );
}
