import { workspaceRef } from "@/workspace/ref";

let builtKeys: ReadonlySet<string> = new Set();

/** The deck publishes the workspaces it holds mounted, the open one and the kept ones. */
export function setBuiltWorkspaces(keys: ReadonlySet<string>): void {
  builtKeys = keys;
}

/** True when showing this workspace only reveals it, with nothing to build. */
export function isWorkspaceBuilt(serverId: string, workspaceId: string): boolean {
  return builtKeys.has(workspaceRef(serverId, workspaceId).key);
}
