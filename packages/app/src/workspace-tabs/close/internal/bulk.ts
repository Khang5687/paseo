import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { i18n } from "@/i18n/i18next";

export interface BulkClosableTabGroups {
  archiveAgentTabs: Array<{ tabId: string; agentId: string }>;
  layoutOnlyAgentTabs: Array<{ tabId: string; agentId: string }>;
  terminalTabs: Array<{ tabId: string; terminalId: string }>;
  otherTabs: Array<{ tabId: string; target: WorkspaceTabDescriptor["target"] }>;
}

const BULK_COPY = "workspace.tabs.confirmations.bulk";

/** "1 agent", "2 agents". */
function counted(noun: "agent" | "terminal" | "tab", count: number): string {
  return i18n.t(`${BULK_COPY}.${noun}${count === 1 ? "One" : "Many"}`, { count });
}

interface CloseBulkWorkspaceTabsInput {
  client: Pick<DaemonClient, "closeItems"> | null;
  groups: BulkClosableTabGroups;
  closeLayoutTabs: (
    targets: ReadonlyArray<{ tabId: string; target: WorkspaceTabDescriptor["target"] }>,
  ) => void;
  archiveAgentBatch: (agentIds: readonly string[]) => void;
  logLabel: string;
  warn?: (message: string, payload: object) => void;
}

export function classifyBulkClosableTabs(
  tabs: WorkspaceTabDescriptor[],
  resolveAgentCloseKind: (agentId: string) => "archive" | "layout-only" = () => "archive",
): BulkClosableTabGroups {
  const groups: BulkClosableTabGroups = {
    archiveAgentTabs: [],
    layoutOnlyAgentTabs: [],
    terminalTabs: [],
    otherTabs: [],
  };

  for (const tab of tabs) {
    if (tab.target.kind === "agent") {
      const agentTab = { tabId: tab.tabId, agentId: tab.target.agentId };
      if (resolveAgentCloseKind(tab.target.agentId) === "layout-only") {
        groups.layoutOnlyAgentTabs.push(agentTab);
      } else {
        groups.archiveAgentTabs.push(agentTab);
      }
      continue;
    }
    if (tab.target.kind === "terminal") {
      groups.terminalTabs.push({ tabId: tab.tabId, terminalId: tab.target.terminalId });
      continue;
    }
    groups.otherTabs.push({ tabId: tab.tabId, target: tab.target });
  }

  return groups;
}

export function buildBulkCloseConfirmationMessage(input: BulkClosableTabGroups): string {
  const { archiveAgentTabs, layoutOnlyAgentTabs, terminalTabs, otherTabs } = input;
  const agentCount = archiveAgentTabs.length;
  const terminalCount = terminalTabs.length;
  const tabCount = layoutOnlyAgentTabs.length + otherTabs.length;
  const agents = counted("agent", agentCount);
  const terminals = counted("terminal", terminalCount);
  const tabs = counted("tab", tabCount);
  if (agentCount > 0 && terminalCount > 0 && tabCount > 0) {
    return i18n.t(`${BULK_COPY}.all`, { agents, terminals, tabs });
  }
  if (agentCount > 0 && terminalCount > 0) {
    return i18n.t(`${BULK_COPY}.agentsAndTerminals`, { agents, terminals });
  }
  if (terminalCount > 0 && tabCount > 0) {
    return i18n.t(`${BULK_COPY}.terminalsAndTabs`, { terminals, tabs });
  }
  if (agentCount > 0 && tabCount > 0) {
    return i18n.t(`${BULK_COPY}.agentsAndTabs`, { agents, tabs });
  }
  if (terminalCount > 0) return i18n.t(`${BULK_COPY}.terminals`, { terminals });
  if (tabCount > 0) return i18n.t(`${BULK_COPY}.tabs`, { tabs });
  return i18n.t(`${BULK_COPY}.agents`, { agents });
}

/** Said when tabs in the batch hold drafts that closing throws away. */
export function describeUnsavedTabs(count: number): string {
  return i18n.t(`workspace.tabs.confirmations.bulkUnsaved${count === 1 ? "One" : "Many"}`, {
    count,
  });
}

export function closeBulkWorkspaceTabs(input: CloseBulkWorkspaceTabsInput): void {
  const { client, groups, closeLayoutTabs, archiveAgentBatch, logLabel, warn } = input;
  const agentIds = groups.archiveAgentTabs.map((tab) => tab.agentId);
  const terminalIds = groups.terminalTabs.map((tab) => tab.terminalId);

  const targetsToClose: Array<{ tabId: string; target: WorkspaceTabDescriptor["target"] }> = [
    ...groups.layoutOnlyAgentTabs.map(({ tabId, agentId }) => ({
      tabId,
      target: { kind: "agent", agentId } as const,
    })),
    ...groups.archiveAgentTabs.map(({ tabId, agentId }) => ({
      tabId,
      target: { kind: "agent", agentId } as const,
    })),
    ...groups.terminalTabs.map(({ tabId, terminalId }) => ({
      tabId,
      target: { kind: "terminal", terminalId } as const,
    })),
    ...groups.otherTabs,
  ];

  // Remove all tabs in one atomic layout commit before dispatching background lifecycle RPCs.
  closeLayoutTabs(targetsToClose);

  if (agentIds.length > 0) {
    archiveAgentBatch(agentIds);
  }

  if (terminalIds.length > 0 && client) {
    void client.closeItems({ agentIds: [], terminalIds }).catch((error) => {
      warn?.(`[workspaceTabClose] Failed to bulk close tabs ${logLabel}`, { error });
    });
  } else if (terminalIds.length > 0) {
    warn?.(`[workspaceTabClose] Failed to bulk close tabs ${logLabel}`, {
      error: new Error(i18n.t("common.errors.daemonClientUnavailable")),
    });
  }
}
