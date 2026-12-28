import { useMemo } from "react";
import { type WaitingWorkspace, resolveWaitingWorkspaces } from "@/components/sidebar/jump-targets";
import { useSidebarAllWorkspaceEntries } from "@/components/sidebar/workspaces/model";

/** Workspaces waiting on you in every project, filters aside, the one that waited longest first. */
export function useWaitingWorkspaces(): WaitingWorkspace[] {
  const allWorkspaceEntriesByKey = useSidebarAllWorkspaceEntries();
  return useMemo(
    () => resolveWaitingWorkspaces(allWorkspaceEntriesByKey.values()),
    [allWorkspaceEntriesByKey],
  );
}
