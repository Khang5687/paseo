import { beforeEach, describe, expect, it } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore, type Agent } from "@/stores/session-store";
import {
  archiveVoiceStartedChat,
  judgeVoiceStartedChat,
  startVoiceInNewChat,
  useVoiceStartedChats,
  type VoiceStartedChat,
} from "./voice-started-chats";

const serverId = "srv_voice_started";

function chat(overrides: Partial<VoiceStartedChat> = {}): VoiceStartedChat {
  return { serverId, agentId: "agent-1", workspaceId: "ws-1", seen: true, ...overrides };
}

const emptyAgent = { lastUserMessageAt: null, archivedAt: null, pendingPermissions: [] };

function judge(input: Partial<Parameters<typeof judgeVoiceStartedChat>[0]> = {}) {
  return judgeVoiceStartedChat({
    chat: chat(),
    agent: emptyAgent,
    hasTimelineItems: false,
    isShown: false,
    isInVoice: false,
    ...input,
  });
}

describe("judgeVoiceStartedChat", () => {
  it("archives an empty chat once it was opened and then left", () => {
    expect(judge()).toBe("archive");
  });

  it("never archives a chat with a user message", () => {
    expect(judge({ agent: { ...emptyAgent, lastUserMessageAt: new Date() } })).toBe("keep");
  });

  it("never archives a chat with agent output", () => {
    expect(judge({ hasTimelineItems: true })).toBe("keep");
  });

  it("waits while the chat is on screen or in voice", () => {
    expect(judge({ isShown: true })).toBe("wait");
    expect(judge({ isInVoice: true })).toBe("wait");
  });

  it("does not count a chat as left before it was ever shown", () => {
    expect(judge({ chat: chat({ seen: false }) })).toBe("wait");
    expect(judge({ chat: chat({ seen: false }), isShown: true })).toBe("seen");
  });

  it("waits for the agent to load", () => {
    expect(judge({ agent: null })).toBe("wait");
  });
});

function recordingClient() {
  const calls: string[] = [];
  const archived = Promise.withResolvers<void>();
  const client = {
    archiveWorkspace: async (workspaceId: string) => {
      calls.push(`workspace:${workspaceId}`);
      archived.resolve();
      return { workspaceId, archivedAt: new Date().toISOString(), error: null };
    },
    archiveAgent: async (agentId: string) => {
      calls.push(`agent:${agentId}`);
      archived.resolve();
      return { archivedAt: new Date().toISOString() };
    },
  } as unknown as DaemonClient;
  return { client, calls, archived: archived.promise };
}

function seedAgents(client: DaemonClient, agents: Array<Pick<Agent, "id" | "workspaceId">>) {
  const store = useSessionStore.getState();
  store.clearSession(serverId);
  store.initializeSession(serverId, client, 1);
  store.setAgents(
    serverId,
    new Map(
      agents.map((agent) => [
        agent.id,
        {
          ...agent,
          status: "idle",
          turn: { phase: "idle" },
          pendingPermissions: [],
          archivedAt: null,
        } as unknown as Agent,
      ]),
    ),
  );
}

describe("archiveVoiceStartedChat", () => {
  beforeEach(() => {
    useVoiceStartedChats.setState({ chats: {} });
  });

  it("archives the workspace the tap made when the chat is alone in it", async () => {
    const { client, calls } = recordingClient();
    seedAgents(client, [{ id: "agent-1", workspaceId: "ws-1" }]);
    await archiveVoiceStartedChat(chat());
    expect(calls).toEqual(["workspace:ws-1"]);
  });

  it("archives only the chat when another chat shares the workspace", async () => {
    const { client, calls } = recordingClient();
    seedAgents(client, [
      { id: "agent-1", workspaceId: "ws-1" },
      { id: "agent-2", workspaceId: "ws-1" },
    ]);
    await archiveVoiceStartedChat(chat());
    expect(calls).toEqual(["agent:agent-1"]);
  });

  it("archives only the chat when it reused a workspace", async () => {
    const { client, calls } = recordingClient();
    seedAgents(client, [{ id: "agent-1", workspaceId: "ws-1" }]);
    await archiveVoiceStartedChat(chat({ workspaceId: null }));
    expect(calls).toEqual(["agent:agent-1"]);
  });
});

describe("startVoiceInNewChat", () => {
  beforeEach(() => {
    useVoiceStartedChats.setState({ chats: {} });
  });

  it("starts voice in the new chat and remembers it until it has words", async () => {
    const started: string[] = [];
    startVoiceInNewChat({
      serverId,
      agentId: "agent-1",
      workspaceId: "ws-1",
      opened: true,
      startVoice: async (server, agent) => {
        started.push(`${server}/${agent}`);
      },
      onError: (error) => {
        throw error;
      },
    });
    expect(started).toEqual([`${serverId}/agent-1`]);
    expect(Object.values(useVoiceStartedChats.getState().chats)).toEqual([
      { serverId, agentId: "agent-1", workspaceId: "ws-1", seen: false },
    ]);
  });

  it("archives a chat made after the user already left the new-chat screen", async () => {
    const { client, calls, archived } = recordingClient();
    seedAgents(client, [{ id: "agent-1", workspaceId: "ws-1" }]);
    const started: string[] = [];
    startVoiceInNewChat({
      serverId,
      agentId: "agent-1",
      workspaceId: "ws-1",
      opened: false,
      startVoice: async (_server, agent) => {
        started.push(agent);
      },
      onError: (error) => {
        throw error;
      },
    });
    await archived;
    expect(started).toEqual([]);
    expect(calls).toEqual(["workspace:ws-1"]);
    expect(useVoiceStartedChats.getState().chats).toEqual({});
  });
});
