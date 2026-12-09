import { Box, Button, HStack, Modal, Text, VStack } from "@rae/design-system";
import { formatterLabel, useFormatterAsk } from "../../lib/formatter.ts";

/** Paths shown from the project (shorter); one outside it in full. */
const fromRoot = (root: string, path: string | undefined) => (path?.startsWith(`${root.replace(/\/$/, "")}/`) ? path.slice(root.replace(/\/$/, "").length + 1) : (path ?? ""));

/**
 * "Allow oxfmt?": formatting runs the project's own code (its node_modules/.bin/<formatter>), so
 * the first time for a project the user is asked, shown exactly what would run. Kept per project.
 */
export function FormatterTrust() {
  const ask = useFormatterAsk((s) => s.ask);
  const name = formatterLabel(ask?.info);
  return (
    <Modal
      open={!!ask}
      onOpenChange={(o) => !o && ask?.answer(false)}
      title={`Run ${name ?? "the formatter"} from this project?`}
      size="md"
      footer={
        <HStack>
          <Button variant="outline" onClick={() => ask?.answer(false)}>
            Don't run
          </Button>
          <Button colorPalette="accent" onClick={() => ask?.answer(true)}>
            Allow {name} for this project
          </Button>
        </HStack>
      }
    >
      {ask && (
        <VStack align="stretch" gap="3">
          <Text>
            Formatting runs the project's own copy of {name}: code from the project's folder, with your permissions. Allow it only for projects you trust.
          </Text>
          <Box borderWidth="1px" borderColor="border.muted" rounded="l2" px="3" py="2" bg="bg.subtle">
            <Text textStyle="panelLabel" color="fg.subtle">
              Runs
            </Text>
            <Text fontFamily="mono" fontSize="sm" wordBreak="break-all">
              {fromRoot(ask.root, ask.info.bin)}
            </Text>
            <Text textStyle="panelLabel" color="fg.subtle" mt="2">
              Chosen by
            </Text>
            <Text fontFamily="mono" fontSize="sm" wordBreak="break-all">
              {fromRoot(ask.root, ask.info.config)}
            </Text>
          </Box>
          <Text color="fg.muted" fontSize="sm">
            Once allowed, ⌥⌘L and saving format with it. A different file there later is asked about again. Settings → Editor forgets what you allowed.
          </Text>
        </VStack>
      )}
    </Modal>
  );
}
