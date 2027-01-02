import type { SidebarWorkspacePlacement } from "@/hooks/use-sidebar-workspaces-list";
import { useLeadingPresentation } from "@/shell-layout";
import { useSidebarLastChatStore } from "@/stores/sidebar-last-chat-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";

/**
 * Whether the row gets the "last open" tag: where the list lies over the chat (a phone, an upright
 * tablet), picking a project only changes the list, so the chat you last had open there is marked
 * one tap away. The tag shows only while the strip shows that one project, and not on the row that
 * is already open.
 */
export function useIsProjectLastOpenRow(
  workspace: Pick<SidebarWorkspacePlacement, "serverId" | "workspaceId" | "projectViewKey">,
  selected: boolean,
): boolean {
  const listOverlays = useLeadingPresentation() === "overlay";
  const showsOnlyThisProject = useSidebarViewStore(
    (state) =>
      state.projectFilters.length === 1 && state.projectFilters[0] === workspace.projectViewKey,
  );
  const isRemembered = useSidebarLastChatStore((state) => {
    // A chat in no project has no project chip to remember it under.
    if (workspace.projectViewKey === null) return false;
    const remembered = state.byProject[workspace.projectViewKey];
    return (
      remembered?.serverId === workspace.serverId &&
      remembered.workspaceId === workspace.workspaceId
    );
  });
  return listOverlays && showsOnlyThisProject && isRemembered && !selected;
}
