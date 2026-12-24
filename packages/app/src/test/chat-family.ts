import { getOpenAgentTabLabel, PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import {
  array,
  boolean,
  constantFrom,
  nat,
  oneof,
  record as shape,
  string,
  type Arbitrary,
} from "fast-check";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { useProviderSubagentStore } from "@/subagents/provider-store";
import { TURN_LIVENESS_IDLE } from "@/timeline/turn-liveness";

/** Chat names people and agents really give, odd ones included. */
export const chatTitle = oneof(
  constantFrom(
    "",
    "  ",
    "Fix login",
    "Sửa lỗi đăng nhập 🐛",
    "line one\nline two",
    "a".repeat(400),
  ),
  string({ unit: "grapheme" }),
);

interface ChatWork {
  working: boolean;
  /** Jobs in the background, as many hosts report them: in the summary, as subagents, or both. */
  jobs: number;
  jobsReportedAs: "summary" | "subagents" | "both";
}

export const chatWork: Arbitrary<ChatWork> = shape({
  working: boolean(),
  jobs: nat(3),
  jobsReportedAs: constantFrom("summary", "subagents", "both"),
});

export function makeChat(overrides: Partial<Agent> & Pick<Agent, "id" | "serverId">): Agent {
  const parentAgentId = overrides.parentAgentId ?? null;
  const then = new Date("2026-12-01T00:00:00.000Z");
  return {
    provider: "claude",
    status: "idle",
    turn: TURN_LIVENESS_IDLE,
    createdAt: then,
    updatedAt: then,
    lastUserMessageAt: null,
    lastActivityAt: then,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: overrides.id,
    cwd: "/repo",
    workspaceId: "workspace-1",
    model: null,
    parentAgentId,
    archivedAt: null,
    ...overrides,
    labels: {
      ...(parentAgentId ? { [PARENT_AGENT_ID_LABEL]: parentAgentId } : {}),
      ...overrides.labels,
    },
  };
}

/** The part of a chat's record that says what it is doing. */
export function workFields({ working, jobs, jobsReportedAs }: ChatWork): Partial<Agent> {
  return {
    status: working ? "running" : "idle",
    turn: working
      ? { phase: "open", turnId: "turn", startedAt: null, cancellationRequestId: null }
      : TURN_LIVENESS_IDLE,
    ...(jobs > 0 && jobsReportedAs !== "subagents" ? { backgroundWork: { count: jobs } } : {}),
  };
}

export function seedProviderSubagents(serverId: string, agentId: string, work: ChatWork): void {
  const running = work.jobsReportedAs === "summary" ? 0 : work.jobs;
  useProviderSubagentStore.getState().replaceList(
    serverId,
    agentId,
    Array.from({ length: running + 1 }, (_, index) => ({
      id: `${agentId}-job-${index}`,
      parentAgentId: agentId,
      provider: "claude",
      title: null,
      description: null,
      // The extra one is done, so it is nothing an archive could stop.
      status: index < running ? ("running" as const) : ("completed" as const),
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      toolCallId: null,
    })),
  );
}

/** What the host does with a subagent when the chat above it is archived. */
type SubagentFate = "stops" | "lives-in-another-workspace" | "open-in-a-tab" | "already-archived";

export interface ChatFamily {
  rootId: string;
  chats: Agent[];
  work: Map<string, ChatWork>;
  /** What archiving the root ends. */
  stops: { agents: number; jobs: number };
}

export function chatFamily(serverId: string): Arbitrary<ChatFamily> {
  return shape({
    title: chatTitle,
    root: chatWork,
    subagents: array(
      shape({
        work: chatWork,
        parent: nat(),
        fate: oneof(
          { weight: 3, arbitrary: constantFrom<SubagentFate>("stops") },
          {
            weight: 2,
            arbitrary: constantFrom<SubagentFate>(
              "lives-in-another-workspace",
              "open-in-a-tab",
              "already-archived",
            ),
          },
        ),
      }),
      { maxLength: 6 },
    ),
  }).map(({ title, root, subagents }) => {
    const rootId = "chat-0";
    const chats = [makeChat({ serverId, id: rootId, title, ...workFields(root) })];
    const work = new Map([[rootId, root]]);
    const ends = [true];
    const stops = { agents: root.working ? 1 : 0, jobs: root.jobs };
    for (const [index, subagent] of subagents.entries()) {
      const id = `chat-${index + 1}`;
      const parentIndex = subagent.parent % chats.length;
      const parent = chats[parentIndex]!;
      chats.push(
        makeChat({
          serverId,
          id,
          title: `Subagent ${index + 1}`,
          parentAgentId: parent.id,
          workspaceId:
            subagent.fate === "lives-in-another-workspace"
              ? `${parent.workspaceId}-${id}`
              : parent.workspaceId,
          archivedAt: subagent.fate === "already-archived" ? new Date(0) : null,
          labels:
            subagent.fate === "open-in-a-tab" ? { [getOpenAgentTabLabel("mac")]: "true" } : {},
          ...workFields(subagent.work),
        }),
      );
      work.set(id, subagent.work);
      const isEnded = ends[parentIndex]! && subagent.fate === "stops";
      ends.push(isEnded);
      if (isEnded) {
        stops.agents += subagent.work.working ? 1 : 0;
        stops.jobs += subagent.work.jobs;
      }
    }
    return { rootId, chats, work, stops };
  });
}

export function seedProviderWork(serverId: string, family: ChatFamily): void {
  for (const [agentId, work] of family.work) seedProviderSubagents(serverId, agentId, work);
}

export function seedChats(serverId: string, chats: readonly Agent[]): void {
  useSessionStore
    .getState()
    .setAgents(serverId, () => new Map(chats.map((chat) => [chat.id, chat])));
}

/** The counts an English box gives for what it stops; 0 when it does not speak of them. */
export function readStops(message: string): { agents: number; jobs: number } {
  return {
    agents: Number(/(\d+) running agents? will be stopped/.exec(message)?.[1] ?? 0),
    jobs: Number(/(\d+) background jobs? may stop/.exec(message)?.[1] ?? 0),
  };
}
