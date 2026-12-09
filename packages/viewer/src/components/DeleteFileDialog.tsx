import { Box, Button, HStack, Modal, Text, VStack } from "@rae/design-system";
import { useMemo } from "react";
import { cancelDelete, confirmDelete, useDeleteAsk } from "../lib/deleteFile.ts";
import { usersOfFile } from "../lib/fileUsers.ts";
import { useExplorer } from "../store.ts";

/** How many users are listed before "and N more". */
const LISTED = 12;

/** "Delete repo.ts?": what uses the file (their imports break), and where it goes (the Trash). */
export function DeleteFileDialog() {
  const id = useDeleteAsk((s) => s.id);
  const busy = useDeleteAsk((s) => s.busy);
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const node = id ? snapshot?.nodes[id] : undefined;
  const users = useMemo(() => (snapshot && index && id ? usersOfFile(snapshot, index, id) : []), [snapshot, index, id]);
  const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
  return (
    <Modal
      open={!!node}
      onOpenChange={(o) => !o && cancelDelete()}
      title={`Delete ${node?.name ?? "the file"}?`}
      size="md"
      footer={
        <HStack>
          <Button variant="outline" onClick={cancelDelete}>
            Cancel
          </Button>
          <Button colorPalette="red" loading={busy} onClick={() => void confirmDelete()}>
            {mac ? "Move to Trash" : "Delete"}
          </Button>
        </HStack>
      }
    >
      {node && (
        <VStack align="stretch" gap="3">
          <Text fontFamily="mono" fontSize="sm" color="fg.muted" wordBreak="break-all">
            {node.filePath}
          </Text>
          {users.length ? (
            <>
              <Text>
                <b>
                  {users.length} file{users.length === 1 ? "" : "s"}
                </b>{" "}
                use{users.length === 1 ? "s" : ""} it; {users.length === 1 ? "its imports" : "their imports"} of it will break:
              </Text>
              <Box borderWidth="1px" borderColor="border.muted" rounded="l2" bg="bg.subtle" maxH="240px" overflow="auto" py="1">
                {users.slice(0, LISTED).map((u) => (
                  <Box key={u.file} px="3" py="1">
                    <Text fontFamily="mono" fontSize="sm" wordBreak="break-all">
                      {u.file}
                    </Text>
                    {u.names.length > 0 && (
                      <Text fontSize="xs" color="fg.muted" truncate>
                        uses {u.names.join(", ")}
                      </Text>
                    )}
                  </Box>
                ))}
                {users.length > LISTED && (
                  <Text px="3" py="1" fontSize="sm" color="fg.muted">
                    and {users.length - LISTED} more
                  </Text>
                )}
              </Box>
            </>
          ) : (
            <Text>No other file in the project uses it.</Text>
          )}
          <Text fontSize="sm" color="fg.muted">
            {mac ? "It goes to the Trash: Finder's Put Back restores it." : "It's deleted from disk."}
          </Text>
        </VStack>
      )}
    </Modal>
  );
}
