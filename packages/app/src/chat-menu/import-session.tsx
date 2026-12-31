import { useCallback, useState, type ReactElement, type ReactNode } from "react";
import { ImportSessionSheet } from "@/components/import-session-sheet";
import { useNavigateToImportedAgent } from "@/hooks/use-import-session";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

interface ImportTarget {
  serverId: string;
  cwd: string;
  workspaceId: string;
}

/**
 * Import session for a sidebar row's workspace. The sheet mounts only while open: the sidebar has
 * one of these per row, and `useImportSession` keeps a host client per mount.
 */
export function useChatMenuImportSession(target: ImportTarget): {
  open: () => void;
  sheet: ReactNode;
} {
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);
  return {
    open,
    sheet: isOpen ? <ChatMenuImportSheet target={target} onClose={close} /> : null,
  };
}

function ChatMenuImportSheet({
  target,
  onClose,
}: {
  target: ImportTarget;
  onClose: () => void;
}): ReactElement {
  const client = useHostRuntimeClient(target.serverId);
  const navigateToImportedAgent = useNavigateToImportedAgent(target.serverId);
  return (
    <ImportSessionSheet
      visible
      client={client}
      serverId={target.serverId}
      cwd={target.cwd}
      workspaceId={target.workspaceId}
      onClose={onClose}
      onImported={navigateToImportedAgent}
    />
  );
}
