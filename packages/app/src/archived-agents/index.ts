/**
 * Archived agents: the agents a workspace closed, listed from its host so they can be opened
 * again. Integration points: the workspace header menu (`useArchivedAgentsMenu`), the Command
 * Center Archived tab (`useArchivedAgentsCommandCenterList`), and the New tab screen of a
 * workspace whose agents are all archived (`useEmptyWorkspaceArchivedAgents`).
 */
export type { ArchivedAgent } from "./internal/fetch";
export { openArchivedAgent } from "./internal/open";
export {
  useEmptyWorkspaceArchivedAgents,
  type EmptyWorkspaceArchivedAgents,
} from "./internal/empty-workspace";
export { archivedAgentsQueryKey } from "./internal/archive-changes";
export { useCanListArchivedAgents, type WorkspaceRef } from "./internal/use-archived-agents";
export {
  ARCHIVED_AGENTS_MENU_LIMIT,
  showAllArchivedAgents,
  useArchivedAgentsMenu,
  type ArchivedAgentsMenu,
} from "./internal/menu";
export {
  useArchivedAgentsCommandCenterList,
  type ArchivedAgentsCommandCenterList,
} from "./internal/command-center";
