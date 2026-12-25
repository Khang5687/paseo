import {
  array,
  assert as assertProperty,
  constantFrom,
  integer,
  oneof,
  option,
  property,
  record,
  tuple,
} from "fast-check";
import { describe, expect, test } from "vitest";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { scriptJobProgress } from "@/background-work/script-job";
import {
  listNeedsYouChats,
  questionKey,
  type AnswerFor,
  type NeedsYouChat,
  type NeedsYouSessionInput,
} from "@/needs-you/model";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { TURN_LIVENESS_IDLE } from "@/timeline/turn-liveness";
import {
  allChatsAnswered,
  buildBoardQueue,
  countReadyToSend,
  formatElapsed,
  formatElapsedMinutes,
  hideSentQuestions,
  holdSendingAnswers,
  isChatFullyAnswered,
  listBoardQuestions,
  listPicksToTake,
  listWorkingChats,
  nextChatKey,
  type SentQuestions,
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
  agents?: Record<
    string,
    { workspaceId: string; openQuestions?: AgentOpenQuestion[]; turnStartedAt?: string }
  >;
}): NeedsYouSessionInput {
  const agents = new Map<string, Agent>();
  const threadAgents = new Map<string, { agentIds: string[]; children: Agent[] }>();
  for (const [agentId, agent] of Object.entries(input.agents ?? {})) {
    agents.set(agentId, {
      id: agentId,
      openQuestions: agent.openQuestions,
      turn: agent.turnStartedAt
        ? {
            phase: "open",
            turnId: null,
            startedAt: new Date(agent.turnStartedAt),
            cancellationRequestId: null,
          }
        : TURN_LIVENESS_IDLE,
    } as Agent);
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

/** What a SEND to these questions leaves behind. */
function sentFrom(chats: readonly NeedsYouChat[], keys: readonly string[]): SentQuestions {
  return new Map(
    chats.flatMap((chat) =>
      listBoardQuestions(chat)
        .filter(({ key }) => keys.includes(key))
        .map(({ key }) => [key, { chatKey: chat.key, waitingSince: chat.waitingSince }]),
    ),
  );
}

const MINUTE = 60_000;
const START = Date.parse("2026-12-01T10:00:00Z");

/** What a timer of the board says ("<1m", "1h 04m") in minutes. */
function timerMinutes(timer: string): string {
  if (timer === "<1m") return "<1";
  const [, hours = "0", minutes = ""] = /^(?:(\d+)h )?(\d+)m$/.exec(timer) ?? [];
  return String(Number(hours) * 60 + Number(minutes));
}

test("rule: the words of a job and the timer beside it say the same minutes", () => {
  const aMinuteOrSo = integer({ min: 0, max: 5 }).chain((count) =>
    constantFrom(-1, 0, 1, 29_999, 30_000, 59_999).map((ms) => Math.max(1, count * MINUTE + ms)),
  );
  // The timer changes to days and hours after a day.
  const elapsed = oneof(aMinuteOrSo, integer({ min: 1, max: 24 * 60 * MINUTE - 1 }));
  assertProperty(
    property(elapsed, constantFrom("first run", "slow", "ok", "failed"), (ms, how) => {
      const now = START + ms;
      const job = {
        logPath: "/x.log",
        status: how === "ok" || how === "failed" ? how : "running",
        ...(how === "slow" ? { estimateMs: 1 } : {}),
        ...(how === "ok" || how === "failed" ? { endedAt: new Date(now).toISOString() } : {}),
      } as const;
      const { label } = scriptJobProgress({ startedAt: new Date(START).toISOString(), job }, now);
      const words = /(<?\d+) min$/.exec(label)?.[1];
      expect(words).toBe(timerMinutes(formatElapsedMinutes(ms)));
    }),
  );
});

const timeOf = (minute: number) => new Date(START + minute * MINUTE).toISOString();
const anyMinute = integer({ min: 0, max: 24 * 60 });
interface ChatAtWork {
  host: "omen" | "mac";
  turns: (number | undefined)[];
}
const chatAtWork = record({
  host: constantFrom("omen", "mac"),
  /** When each of its agents started its turn; an agent at rest has none. */
  turns: array(option(anyMinute, { nil: undefined }), { maxLength: 3 }),
});

/** When a chat's oldest turn started; null when no agent in it has one of its own. */
function workingSince({ turns }: ChatAtWork): number | null {
  const started = turns.filter((minute) => minute !== undefined);
  return started.length > 0 ? START + Math.min(...started) * MINUTE : null;
}

/** The working chats of a host, as it sends them on a new connection: each with a new time. */
function hostAtWork(chats: ReadonlyMap<string, ChatAtWork>, connectedAt: number) {
  const agents: Record<string, { workspaceId: string; turnStartedAt?: string }> = {};
  for (const [id, { turns }] of chats) {
    turns.forEach((minute, index) => {
      const turnStartedAt = minute === undefined ? undefined : timeOf(minute);
      agents[`${id}-${index}`] = { workspaceId: id, turnStartedAt };
    });
  }
  const workspaces = [...chats.keys()].map((id) => workspace(id, "running", timeOf(connectedAt)));
  return session({ workspaces, agents });
}

test("rule: a working chat's timer counts from the start of its turn, however often the app connects again", () => {
  assertProperty(
    property(
      array(chatAtWork, { minLength: 1, maxLength: 5 }),
      tuple(anyMinute, anyMinute),
      (chats, connections) => {
        const hosts = { omen: new Map<string, ChatAtWork>(), mac: new Map<string, ChatAtWork>() };
        chats.forEach((chat, index) => hosts[chat.host].set(`chat${index}`, chat));
        const starts = new Map(
          chats.map((chat, index) => [`${chat.host}:chat${index}`, workingSince(chat)]),
        );
        for (const connectedAt of connections) {
          const working = listWorkingChats({
            omen: hostAtWork(hosts.omen, connectedAt),
            mac: hostAtWork(hosts.mac, connectedAt),
          });
          const times = working.map(({ runningSince }) => runningSince);
          expect(new Map(working.map((chat) => [chat.key, chat.runningSince]))).toEqual(starts);
          // The longest at work first, the ones without a turn of their own last.
          const known = times.filter((since) => since !== null);
          expect(times.slice(0, known.length)).toEqual(known.toSorted((a, b) => a - b));
        }
      },
    ),
  );
});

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
    const none = answers({});
    expect(nextChatKey(chats, "omen:alpha", none)).toBe("mac:beta");
    expect(nextChatKey(chats, "omen:gamma", none)).toBe("omen:alpha");
    expect(nextChatKey(chats, null, none)).toBe("omen:alpha");
    expect(nextChatKey([], null, none)).toBeNull();
  });

  test("NEXT CHAT skips chats with every question answered, and stops when none is left", () => {
    const chats = waitingChats();
    // beta fully answered; alpha only half.
    const someDone = answers({
      "mac:b1:Q3": { pick: true, text: "" },
      "mac:b1:Q4": { pick: false, text: "grid" },
      "omen:a1:Q1": { pick: true, text: "" },
    });
    expect(nextChatKey(chats, "omen:alpha", someDone)).toBe("omen:gamma");
    expect(nextChatKey(chats, "omen:gamma", someDone)).toBe("omen:alpha");
    expect(allChatsAnswered(chats, someDone)).toBe(false);

    const allDone = answers({
      "mac:b1:Q3": { pick: true, text: "" },
      "mac:b1:Q4": { pick: true, text: "" },
      "omen:a1:Q1": { pick: true, text: "" },
      "omen:a1:Q2": { pick: true, text: "" },
      "omen:a2:Q9": { pick: false, text: "mine" },
      "omen:g1:Q5": { pick: true, text: "" },
    });
    expect(nextChatKey(chats, "omen:alpha", allDone)).toBeNull();
    expect(allChatsAnswered(chats, allDone)).toBe(true);
    expect(allChatsAnswered([], allDone)).toBe(false);
  });

  test("a chat that also waits on a permission or a command is never fully answered", () => {
    const [alpha] = waitingChats();
    if (!alpha) throw new Error("no alpha");
    const allAlpha = answers({
      "omen:a1:Q1": { pick: true, text: "" },
      "omen:a1:Q2": { pick: true, text: "" },
      "omen:a2:Q9": { pick: false, text: "mine" },
    });
    expect(isChatFullyAnswered(alpha, allAlpha)).toBe(true);
    expect(isChatFullyAnswered({ ...alpha, waitingCommands: ["C1"] }, allAlpha)).toBe(false);
    // A chat that asks only in its reply has nothing to answer on the board.
    expect(isChatFullyAnswered({ ...alpha, questionGroups: [] }, allAlpha)).toBe(false);
  });

  test("SEND counts answered cards and replies, the chats they go to and their projects", () => {
    const chats = waitingChats();
    expect(countReadyToSend(chats, answers({}))).toEqual({ answers: 0, chats: 0, projects: 0 });
    const answerFor = answers({
      "omen:a1:Q1": { pick: true, text: "" },
      "omen:a2:Q9": { pick: false, text: "my own words" },
      "mac:b1:Q4": { pick: false, text: "grid" },
      // Blank words are not an answer.
      "omen:g1:Q5": { pick: false, text: "   " },
    });
    // alpha and beta are both in the project "Repo".
    expect(countReadyToSend(chats, answerFor)).toEqual({ answers: 3, chats: 2, projects: 1 });
    const replies = [
      { serverId: "omen", workspaceId: "done", projectName: "Site" },
      { serverId: "mac", workspaceId: "loose", projectName: null },
      // Two agents of one chat, after a /clear.
      { serverId: "mac", workspaceId: "loose", projectName: null },
    ];
    expect(countReadyToSend(chats, answerFor, replies)).toEqual({
      answers: 6,
      chats: 4,
      projects: 3,
    });
  });

  test("while SEND runs, the answers it took still count and new ones win", () => {
    const chats = waitingChats();
    const taken = answers({
      "omen:a1:Q1": { pick: true, text: "" },
      "mac:b1:Q4": { pick: false, text: "grid" },
    });
    // Alpha's message went, so its answer is gone here; beta's still waits, with new words.
    const live = answers({ "mac:b1:Q4": { pick: false, text: "list" } });
    const shown = holdSendingAnswers(taken, live);
    expect(countReadyToSend(chats, live).answers).toBe(1);
    expect(countReadyToSend(chats, shown).answers).toBe(2);
    expect(shown("mac", "b1", question("Q4"))?.text).toBe("list");
    expect(shown("omen", "a1", question("Q2"))).toBeUndefined();
  });

  test("after SEND a chat with skipped cards stays, showing only those; a fully sent one leaves", () => {
    const chats = waitingChats();
    const sent = sentFrom(chats, [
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
    expect(hideSentQuestions(chats, new Map())).toEqual(chats);
  });

  test("a sent chat stays out while the host still has to end its waiting", () => {
    const chats = waitingChats();
    const [alpha] = chats;
    if (!alpha) throw new Error("no alpha");
    const sent = sentFrom(chats, [questionKey("omen", "a1", "Q1")]);
    // Its questions closed; its status says waiting until the next update.
    const closing = { ...alpha, questionGroups: [] };
    expect(hideSentQuestions([closing], sent)).toEqual([]);
    // It waits again for something else, so it is back.
    const again = { ...closing, waitingSince: (alpha.waitingSince ?? 0) + 1 };
    expect(hideSentQuestions([again], sent)).toEqual([again]);
    const command = { ...closing, waitingCommands: ["C1"] };
    expect(hideSentQuestions([command], sent)).toEqual([command]);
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

  /** Working chats on two hosts, as the hosts send them when the chats were last active then. */
  function workingSessions(activity: string) {
    return {
      omen: session({
        workspaces: [
          workspace("subagents", "running", activity),
          workspace("late", "running", activity),
          workspace("asks", "needs_input", activity),
        ],
        agents: {
          idle: { workspaceId: "subagents" },
          helper: { workspaceId: "late", turnStartedAt: "2026-01-01T08:06:00Z" },
          main: { workspaceId: "late", turnStartedAt: "2026-01-01T08:05:00Z" },
        },
      }),
      mac: session({
        workspaces: [workspace("early", "running", activity)],
        agents: { only: { workspaceId: "early", turnStartedAt: "2026-01-01T08:00:00Z" } },
      }),
    };
  }

  test("lists working chats on every host, running longest first, timed from the turn", () => {
    const chats = listWorkingChats(workingSessions("2026-01-01T09:00:00Z"));
    expect(chats.map((chat) => [chat.key, chat.runningSince])).toEqual([
      ["mac:early", Date.parse("2026-01-01T08:00:00Z")],
      ["omen:late", Date.parse("2026-01-01T08:05:00Z")],
      ["omen:subagents", null],
    ]);
  });

  test("a reconnect does not restart a working chat's time", () => {
    // The host sends every chat again, with a new activity time and the same turn.
    const before = listWorkingChats(workingSessions("2026-01-01T09:00:00Z"));
    expect(listWorkingChats(workingSessions("2026-01-01T09:30:00Z"))).toEqual(before);
  });

  test("timers read like a lit display", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(-5000)).toBe("0:00");
    expect(formatElapsed(247_000)).toBe("4:07");
    expect(formatElapsed(3_847_000)).toBe("1:04:07");
    expect(formatElapsed(2 * 86_400_000 + 3 * 3_600_000)).toBe("2d 03h");
  });

  test("speaks in minutes where the seconds do not count", () => {
    expect(formatElapsedMinutes(-5000)).toBe("<1m");
    expect(formatElapsedMinutes(59_999)).toBe("<1m");
    expect(formatElapsedMinutes(60_000)).toBe("1m");
    expect(formatElapsedMinutes(3_847_000)).toBe("1h 04m");
    expect(formatElapsedMinutes(2 * 86_400_000 + 3 * 3_600_000)).toBe("2d 03h");
  });
});
