import { useMemo, type ReactElement } from "react";
import { useArchivedAgentsMenu } from "@/archived-agents";
import type { MenuPageDefinition } from "@/components/ui/dropdown-menu";
import { useWorkspaceLabelMenuPages, type WorkspaceLabelTarget } from "@/workspace-labels/picker";

export interface ChatMenuPages {
  /** Pass to the menu surface's `pages`; extra pages (the phone's tools) go after them. */
  pages: readonly MenuPageDefinition[];
  /** The Archived agents row; null when the host cannot list them. */
  archivedAgentsTrigger: ReactElement | null;
}

/** The pages the chat menu's Labels and Archived agents rows lead to. */
export function useChatMenuPages(
  workspace: WorkspaceLabelTarget | null,
  archivedAgentsTestID?: string,
): ChatMenuPages {
  const labelPages = useWorkspaceLabelMenuPages(workspace);
  const serverId = workspace?.serverId ?? null;
  const workspaceId = workspace?.workspaceId ?? null;
  const archivedRef = useMemo(
    () => (serverId && workspaceId ? { serverId, workspaceId } : null),
    [serverId, workspaceId],
  );
  const archived = useArchivedAgentsMenu(archivedRef, archivedAgentsTestID);
  const pages = useMemo(() => [...labelPages, ...archived.pages], [archived.pages, labelPages]);
  return { pages, archivedAgentsTrigger: archived.trigger };
}
