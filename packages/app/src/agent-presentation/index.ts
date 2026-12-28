import { useShallow } from "zustand/shallow";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { useProviderIcon } from "@/components/provider-icons";
import type { PanelDescriptor } from "@/panels/panel-registry";
import { resolveAgentLabel } from "@/panels/tab-labels";
import { useSessionStore, selectAgentTurnPresentation, type Agent } from "@/stores/session-store";
import {
  countedBackgroundWork,
  deriveAgentStateBucket,
  isAgentWaitingOnlyOnCommands,
  type AgentStateBucketInput,
} from "@getpaseo/protocol/agent-state-bucket";
import type { StatusDotBucket } from "@/utils/status-dot-color";
import { selectAgentBucketInput } from "@/workspace-status/asking-chats";

export { resolveAgentLabel };

function formatProviderLabel(provider: Agent["provider"]): string {
  if (!provider) {
    return "Agent";
  }
  return provider
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

type SessionAgents = ReturnType<typeof useSessionStore.getState>["sessions"][string];

function findAgent(session: SessionAgents | undefined, agentId: string): Agent | null {
  return session?.agents?.get(agentId) ?? session?.agentDetails?.get(agentId) ?? null;
}

export function useAgentDescriptor(
  target: { kind: "agent"; agentId: string },
  context: { serverId: string },
): PanelDescriptor {
  useTranslation();
  const descriptorState = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[context.serverId];
      const agent = findAgent(session, target.agentId);
      return {
        status: null,
        ...(session && agent ? selectAgentBucketInput(session, agent) : null),
        provider: agent?.provider ?? "codex",
        title: agent?.title ?? null,
        isTurnActive: selectAgentTurnPresentation(session, target.agentId).isActive,
      };
    }),
  );
  const icon = useProviderIcon(descriptorState.provider, context.serverId);
  return buildAgentDescriptor({ ...descriptorState, icon });
}

/** The chat's own dot, by the rule and in the colours of its workspace's row. */
function deriveDotBucket(input: AgentStateBucketInput): StatusDotBucket {
  return isAgentWaitingOnlyOnCommands(input) ? "needs_command" : deriveAgentStateBucket(input);
}

/**
 * What a waiting agent waits on. It counts its own running background work plus the agents it
 * awaits, so with none of the first running, it is waiting on agents.
 */
function describeWaiting(backgroundWork: AgentStateBucketInput["backgroundWork"]): string {
  return countedBackgroundWork(backgroundWork) > 0
    ? i18n.t("message.backgroundWork.running")
    : i18n.t("message.waitingOnAgents");
}

export function buildAgentDescriptor(
  input: Omit<AgentStateBucketInput, "status"> & {
    provider: Agent["provider"];
    title: string | null;
    /** Null while the chat is not loaded. */
    status: Agent["status"] | null;
    isTurnActive: boolean;
    icon: PanelDescriptor["icon"];
  },
): PanelDescriptor {
  const provider = input.provider;
  const label = resolveAgentLabel(input.title);
  const statusBucket = input.status
    ? deriveDotBucket({ ...input, status: input.isTurnActive ? "running" : input.status })
    : null;

  return {
    label: label ?? "",
    subtitle:
      statusBucket === "waiting"
        ? describeWaiting(input.backgroundWork)
        : `${formatProviderLabel(provider)} agent`,
    tooltip: label ?? `${formatProviderLabel(provider)} agent`,
    titleState: label ? "ready" : "loading",
    icon: input.icon,
    statusBucket,
  };
}
