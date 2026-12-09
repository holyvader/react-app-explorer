import { CloseButton, Dialog, Portal } from "@chakra-ui/react";
import type { ReactNode, RefObject } from "react";

export interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  /** A line under the title (a path, what it's about). */
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** `cover`: nearly the whole window (code, diffs). */
  size?: "sm" | "md" | "lg" | "xl" | "cover";
  initialFocusEl?: RefObject<HTMLElement | null>;
  /** The body without padding or scrolling of its own: the content lays itself out (a side menu and a pane). */
  flush?: boolean;
  /** The dialog's height (`flush` content fills it), e.g. `min(600px, 80vh)`. */
  height?: string;
}

export function Modal({ open, onOpenChange, title, description, children, footer, size = "lg", initialFocusEl, flush, height }: ModalProps) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(e) => onOpenChange(e.open)}
      size={size}
      placement="top"
      initialFocusEl={initialFocusEl ? () => initialFocusEl.current : undefined}
      // Closed dialogs leave nothing mounted (no stray focused inputs swallowing shortcuts).
      lazyMount
      unmountOnExit
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content rounded="panel" shadow="popover" h={height} overflow={flush ? "hidden" : undefined}>
            {title && (
              <Dialog.Header flexDirection="column" alignItems="stretch" gap="1">
                <Dialog.Title>{title}</Dialog.Title>
                {description && (
                  <Dialog.Description color="fg.muted" fontSize="sm" truncate>
                    {description}
                  </Dialog.Description>
                )}
              </Dialog.Header>
            )}
            <Dialog.Body {...(flush ? { p: 0, display: "flex", minH: 0, overflow: "hidden" } : {})}>{children}</Dialog.Body>
            {footer && <Dialog.Footer>{footer}</Dialog.Footer>}
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
