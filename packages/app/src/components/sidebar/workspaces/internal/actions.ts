import { saveWorkspaceReorder } from "@/components/sidebar/workspace-reorder";
import type { SidebarProjectEntry } from "@/hooks/use-sidebar-workspaces-list";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { hasVisibleOrderChanged, mergeWithRemainder } from "@/utils/sidebar-reorder";
import type { Fold, RowOrder, SectionOrder } from "./types";

export function toggleSidebarFold(fold: Fold): void {
  const collapsed = useSidebarCollapsedSectionsStore.getState();
  switch (fold.kind) {
    case "pinned":
      collapsed.togglePinnedCollapsed();
      break;
    case "workspaces":
      collapsed.toggleWorkspacesCollapsed();
      break;
    case "project":
      collapsed.toggleProjectCollapsed(fold.viewKey);
      break;
    case "group":
      collapsed.toggleWorkspaceGroupCollapsed(fold.key);
      break;
  }
}

/**
 * Fork: a workspace drag works under every sort. Under another sort it switches the sort to Manual
 * and keeps the order `shownProjects` show now, so only the dragged row moves.
 */
export function persistRowReorder(
  order: RowOrder,
  reorderedVisibleKeys: string[],
  options?: {
    shownProjects?: readonly SidebarProjectEntry[];
    onSwitchedToManual?: () => void;
  },
): boolean {
  if (order.kind === "pins") {
    const orderStore = useSidebarOrderStore.getState();
    const currentOrder = orderStore.getPinnedWorkspaceOrder();
    if (!hasVisibleOrderChanged({ currentOrder, reorderedVisibleKeys })) return false;
    orderStore.setPinnedWorkspaceOrder(mergeWithRemainder({ currentOrder, reorderedVisibleKeys }));
    return true;
  }
  const { saved, switchedToManual } = saveWorkspaceReorder({
    projectViewKey: order.viewKey,
    reorderedKeys: reorderedVisibleKeys,
    shownOrders: (options?.shownProjects ?? []).map((project) => ({
      projectViewKey: project.viewKey,
      workspaceKeys: project.workspaces.map((workspace) => workspace.workspaceKey),
    })),
  });
  if (switchedToManual) options?.onSwitchedToManual?.();
  return saved;
}

export function persistSectionReorder(
  order: SectionOrder,
  reorderedVisibleKeys: string[],
): boolean {
  if (order.kind !== "projects") return false;
  const orderStore = useSidebarOrderStore.getState();
  const currentOrder = orderStore.getProjectOrder();
  if (!hasVisibleOrderChanged({ currentOrder, reorderedVisibleKeys })) return false;
  orderStore.setProjectOrder(mergeWithRemainder({ currentOrder, reorderedVisibleKeys }));
  return true;
}
