import { describe, expect, test } from "vitest";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import {
  listNeedsYouChats,
  questionKey,
  type AnswerFor,
  type NeedsYouSessionInput,
} from "@/needs-you/model";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import {
  buildBoardQueue,
  countReadyToSend,
  formatElapsed,
  hideSentQuestions,
  listPicksToTake,
  listWorkingChats,
  nextChatKey,
} from "./model";

function workspace(
  id: string,
  status: WorkspaceDescriptor["status"],
  enteredAt: string | null,
): WorkspaceDescriptor {
  return {
    id,
    createdAt: null,
    lastUserMessageAt: null,
    projectId: "repo",
    projectDisplayName: "Repo",
    projectRootPath: "/repo",
    workspaceDirectory: `/repo/${id}`,
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
    title: `Chat ${id}`,
    status,
    statusEnteredAt: enteredAt ? new Date(enteredAt) : null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

function question(id: string, pick: string | null = `pick ${id}`): AgentOpenQuestion {
  return { id, label: id, title: `Title ${id}`, body: "", pick, askedAt: "2026-01-01" };
}

function session(input: {
  workspaces: WorkspaceDescriptor[];
  agents?: Record<string, { workspaceId: string; openQuestions: AgentOpenQuestion[] }>;
}): NeedsYouSessionInput {
  const agents = new Map<string, Agent>();
  const threadAgents = new Map<string, { agentIds: string[]; children: Agent[] }>();
  for (const [agentId, agent] of Object.entries(input.agents ?? {})) {
    agents.set(agentId, { id: agentId, openQuestions: agent.openQuestions } as Agent);
    const thread = threadAgents.get(agent.workspaceId) ?? { agentIds: [], children: [] };
    thread.agentIds.push(agentId);
    threadAgents.set(agent.workspaceId, thread);
  }
  return {
    workspaces: new Map(input.workspaces.map((entry) => [entry.id, entry])),
    workspaceAgentActivity: new Map(),
    threadAgents,
    agents,
    pendingPermissions: new Map(),
    serverInfo: null,
  };
}

/** Three waiting chats on two hosts, plus one that runs. */
function waitingChats() {
  return listNeedsYouChats({
    omen: session({
      workspaces: [
        workspace("alpha", "needs_input", "2026-01-01T09:00:00Z"),
        workspace("busy", "running", "2026-01-01T08:00:00Z"),
        workspace("gamma", "needs_input", "2026-01-01T11:00:00Z"),
      ],
      agents: {
        a1: { workspaceId: "alpha", openQuestions: [question("Q1"), question("Q2")] },
        a2: { workspaceId: "alpha", openQuestions: [question("Q9", null)] },
        g1: { workspaceId: "gamma", openQuestions: [question("Q5")] },
      },
    }),
    mac: session({
      workspaces: [workspace("beta", "needs_input", "2026-01-01T10:00:00Z")],
      agents: { b1: { workspaceId: "beta", openQuestions: [question("Q3"), question("Q4")] } },
    }),
  });
}

function answers(entries: Record<string, Pick<AgentQuestionAnswer, "pick" | "text">>): AnswerFor {
  return (serverId, agentId, entry) => {
    const answer = entries[questionKey(serverId, agentId, entry.id)];
    return answer ? { ...answer, updatedAt: 1 } : undefined;
  };
}

describe("control board", () => {
  test("focuses the chat that waited longest; the rest wait in Next up, oldest first", () => {
    const chats = waitingChats();
    const queue = buildBoardQueue(chats, null);
    expect(queue.focus?.key).toBe("omen:alpha");
    expect(queue.nextUp.map((chat) => chat.key)).toEqual(["mac:beta", "omen:gamma"]);

    const picked = buildBoardQueue(chats, "omen:gamma");
    expect(picked.focus?.key).toBe("omen:gamma");
    expect(picked.nextUp.map((chat) => chat.key)).toEqual(["omen:alpha", "mac:beta"]);

    // A picked chat that stopped waiting falls back to the oldest.
    expect(buildBoardQueue(chats, "omen:gone").focus?.key).toBe("omen:alpha");
    expect(buildBoardQueue([], null)).toEqual({ focus: null, nextUp: [] });
  });

  test("NEXT CHAT walks the queue and wraps to the oldest", () => {
    const chats = waitingChats();
    expect(nextChatKey(chats, "omen:alpha")).toBe("mac:beta");
    expect(nextChatKey(chats, "omen:gamma")).toBe("omen:alpha");
    expect(nextChatKey(chats, null)).toBe("omen:alpha");
    expect(nextChatKey([], null)).toBeNull();
  });

  test("SEND counts answered cards across every chat, and the chats they sit in", () => {
    const chats = waitingChats();
    expect(countReadyToSend(chats, answers({}))).toEqual({ answers: 0, chats: 0 });
    const answerFor = answers({
      "omen:a1:Q1": { pick: true, text: "" },
      "omen:a2:Q9": { pick: false, text: "my own words" },
      "mac:b1:Q4": { pick: false, text: "grid" },
      // Blank words are not an answer.
      "omen:g1:Q5": { pick: false, text: "   " },
    });
    expect(countReadyToSend(chats, answerFor)).toEqual({ answers: 3, chats: 2 });
  });

  test("after SEND a chat with skipped cards stays, showing only those; a fully sent one leaves", () => {
    const chats = waitingChats();
    const sent = new Set([
      questionKey("omen", "a1", "Q1"),
      questionKey("omen", "a1", "Q2"),
      questionKey("omen", "a2", "Q9"),
      questionKey("mac", "b1", "Q3"),
    ]);
    const left = hideSentQuestions(chats, sent);
    expect(left.map((chat) => chat.key)).toEqual(["mac:beta", "omen:gamma"]);
    const beta = left[0];
    const betaQuestions = beta?.questionGroups.flatMap((group) => group.questions) ?? [];
    expect(betaQuestions.map((entry) => entry.id)).toEqual(["Q4"]);
    expect(hideSentQuestions(chats, new Set())).toEqual(chats);
  });

  test("ALL PICKS, ALL CHATS takes every unanswered pick and keeps the owner's own answers", () => {
    const chats = waitingChats();
    const answerFor = answers({ "mac:b1:Q3": { pick: false, text: "no, the other one" } });
    expect(listPicksToTake(chats, answerFor)).toEqual([
      { serverId: "omen", agentId: "a1", questionId: "Q1", files: [] },
      { serverId: "omen", agentId: "a1", questionId: "Q2", files: [] },
      { serverId: "mac", agentId: "b1", questionId: "Q4", files: [] },
      { serverId: "omen", agentId: "g1", questionId: "Q5", files: [] },
    ]);
    // ALL PICKS on one chat takes only that chat's.
    const [alpha] = chats;
    expect(listPicksToTake(alpha ? [alpha] : [], answerFor)).toHaveLength(2);
  });

  test("lists working chats on every host, running longest first", () => {
    const sessions = {
      omen: session({
        workspaces: [
          workspace("late", "running", "2026-01-01T10:00:00Z"),
          workspace("asks", "needs_input", "2026-01-01T07:00:00Z"),
        ],
      }),
      mac: session({ workspaces: [workspace("early", "running", "2026-01-01T08:00:00Z")] }),
    };
    expect(listWorkingChats(sessions).map((chat) => chat.key)).toEqual(["mac:early", "omen:late"]);
  });

  test("timers read like a lit display", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(-5000)).toBe("0:00");
    expect(formatElapsed(247_000)).toBe("4:07");
    expect(formatElapsed(3_847_000)).toBe("1:04:07");
    expect(formatElapsed(2 * 86_400_000 + 3 * 3_600_000)).toBe("2d 03h");
  });
});
