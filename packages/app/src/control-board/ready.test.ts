import { array, assert as assertProperty, constantFrom, property } from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { NeedsYouSessionInput } from "@/needs-you/model";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import {
  createReadyActions,
  lastReplyText,
  listReadyChats,
  plainReplyText,
  replyHasPicture,
  type ReadyChat,
} from "./ready";

function workspace(
  id: string,
  status: WorkspaceDescriptor["status"],
  enteredAt: string,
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
    statusEnteredAt: new Date(enteredAt),
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

interface AgentInput {
  workspaceId: string;
  parentAgentId?: string;
  requiresAttention?: boolean;
  attentionReason?: Agent["attentionReason"];
  lastError?: string;
}

function session(workspaces: WorkspaceDescriptor[], agents: Record<string, AgentInput>) {
  const agentMap = new Map<string, Agent>();
  const threadAgents = new Map<string, { agentIds: string[]; children: Agent[] }>();
  for (const [id, input] of Object.entries(agents)) {
    agentMap.set(id, {
      id,
      serverId: "omen",
      workspaceId: input.workspaceId,
      parentAgentId: input.parentAgentId ?? null,
      labels: {},
      requiresAttention: input.requiresAttention,
      attentionReason: input.attentionReason ?? null,
      lastError: input.lastError,
    } as Agent);
    const thread = threadAgents.get(input.workspaceId) ?? { agentIds: [], children: [] };
    thread.agentIds.push(id);
    threadAgents.set(input.workspaceId, thread);
  }
  const result: NeedsYouSessionInput = {
    workspaces: new Map(workspaces.map((entry) => [entry.id, entry])),
    workspaceAgentActivity: new Map(),
    threadAgents,
    agents: agentMap,
    pendingPermissions: new Map(),
    serverInfo: null,
  };
  return result;
}

function sessions() {
  return {
    omen: session(
      [
        workspace("late", "attention", "2026-01-01T12:00:00Z"),
        workspace("early", "attention", "2026-01-01T09:00:00Z"),
        workspace("broke", "failed", "2026-01-01T11:00:00Z"),
        workspace("read", "done", "2026-01-01T08:00:00Z"),
        workspace("asks", "needs_input", "2026-01-01T07:00:00Z"),
        workspace("busy", "running", "2026-01-01T07:00:00Z"),
      ],
      {
        l1: { workspaceId: "late", requiresAttention: true, attentionReason: "finished" },
        e1: { workspaceId: "early", requiresAttention: true, attentionReason: "finished" },
        // A subagent inside the chat, also unread: Mark read clears it too.
        e2: {
          workspaceId: "early",
          parentAgentId: "e1",
          requiresAttention: true,
          attentionReason: "finished",
        },
        b1: {
          workspaceId: "broke",
          requiresAttention: true,
          attentionReason: "error",
          lastError: "Provider quit: out of credits",
        },
        r1: { workspaceId: "read", requiresAttention: false },
      },
    ),
  };
}

/** Lines of a reply as agents write them, and the words he should read. */
const REPLY_LINES = constantFrom(
  ["## Part 1", "Part 1"],
  ["- **A. Straight to the last chat.**", "A. Straight to the last chat."],
  ["1. Run `npm test`, *then* push", "Run npm test, then push"],
  ["See [the page](https://example.com/a)", "See the page"],
  ["| way | taps |\n| --- | :-: |\n| A | 2 |", "way · taps\nA · 2"],
  ["![Login page](/tmp/shots/login.png)", "Login page"],
  ["> Đổi màu nhé 🎹?", "Đổi màu nhé 🎹?"],
  ["Plain words, 3 * 4 and a_b_c", "Plain words, 3 * 4 and a_b_c"],
  ["", ""],
);

it("rule: a finished chat's reply reads as plain words, whatever Markdown it was written in", () => {
  assertProperty(
    property(array(REPLY_LINES, { minLength: 1, maxLength: 8 }), (lines) => {
      const reply = lines.map(([written]) => written).join("\n\n");
      // An empty line between two of them may go.
      const readLines = (text: string) => text.split("\n").filter(Boolean);
      expect(readLines(plainReplyText(reply))).toEqual(
        lines.flatMap(([, read]) => readLines(read)),
      );
    }),
  );
});

describe("READY", () => {
  it("holds the finished-unread and failed chats only, failed first, then the oldest", () => {
    const chats = listReadyChats(sessions());
    expect(chats.map((chat) => [chat.workspaceId, chat.kind])).toEqual([
      ["broke", "failed"],
      ["early", "finished"],
      ["late", "finished"],
    ]);
    expect(chats[0]?.error).toBe("Provider quit: out of credits");
    expect(chats[1]?.error).toBeNull();
    expect(chats[1]?.unreadAgentIds).toEqual(["e1", "e2"]);
    // A reply goes to the chat's own agent, never the subagent.
    expect(chats[1]?.replyAgentId).toBe("e1");
  });

  it("drops a chat once it is read on any device: the host marks it done", () => {
    const all = sessions();
    const early = all.omen.workspaces.get("early");
    if (!early) throw new Error("no early");
    all.omen.workspaces.set("early", { ...early, status: "done" });
    expect(listReadyChats(all).map((chat) => chat.workspaceId)).toEqual(["broke", "late"]);
  });

  it("looking or expanding never clears; Mark read clears every unread agent in the chat", () => {
    const clearAttention = vi.fn();
    const setExpanded = vi.fn();
    const actions = createReadyActions({ clearAttention, setExpanded });
    const [, early] = listReadyChats(sessions());
    if (!early) throw new Error("no early");

    actions.expand(early, true);
    actions.expand(early, false);
    expect(setExpanded.mock.calls).toEqual([
      [early.key, true],
      [early.key, false],
    ]);
    expect(clearAttention).not.toHaveBeenCalled();

    actions.markRead(early);
    expect(clearAttention).toHaveBeenCalledWith("omen", ["e1", "e2"]);
  });

  it("Mark read on a chat whose unread agent is not loaded clears the chat's own agent", () => {
    const clearAttention = vi.fn();
    const actions = createReadyActions({ clearAttention, setExpanded: vi.fn() });
    const chat: ReadyChat = {
      key: "omen:x",
      serverId: "omen",
      workspaceId: "x",
      projectId: "repo",
      projectName: "Repo",
      title: "X",
      kind: "finished",
      since: 0,
      unreadAgentIds: [],
      replyAgentId: "root",
      error: null,
    };
    actions.markRead(chat);
    expect(clearAttention).toHaveBeenCalledWith("omen", ["root"]);
  });

  it("reads the last reply from the newest assistant message", () => {
    expect(
      lastReplyText([
        { item: { type: "assistant_message", text: "first" } },
        { item: { type: "user_message", text: "thanks" } },
        { item: { type: "assistant_message", text: "  Done: yes\nAll green.  " } },
        { item: { type: "tool_call" } },
      ]),
    ).toBe("Done: yes\nAll green.");
    expect(lastReplyText([{ item: { type: "tool_call" } }])).toBeNull();
  });

  it("names a reply's pictures instead of showing their Markdown", () => {
    expect(plainReplyText("Done.\n\n![Login page](/tmp/shots/login.png)\n\nNext?")).toBe(
      "Done.\n\nLogin page\n\nNext?",
    );
    expect(plainReplyText("![](/tmp/shots/login.png) and ![a](</tmp/my shot.png>)")).toBe(
      "login.png and a",
    );
    expect(plainReplyText('![Login (new)](/tmp/a(1).png "After"), ok')).toBe("Login (new), ok");
    expect(plainReplyText("See [the shot](/tmp/shot.png)!")).toBe("See the shot!");
  });

  it("shows a reply with a heading, bold words and a table in plain words", () => {
    expect(
      plainReplyText(
        "## Part 1\n\n- **A. Straight to the last chat.**\n\n| way | taps |\n| --- | --- |\n| A | 2 |\n\nDone",
      ),
    ).toBe("Part 1\nA. Straight to the last chat.\n\nway · taps\nA · 2\n\nDone");
  });

  it("lights Mark up only for a reply that shows a picture", () => {
    expect(replyHasPicture("Done.\n\n![login page](/tmp/shot.png)")).toBe(true);
    expect(replyHasPicture("Here: ![shot](https://example.com/a.png)")).toBe(true);
    // A link to a picture and a picture in code are not shown, so there is nothing to mark.
    expect(replyHasPicture("See [the shot](/tmp/shot.png).")).toBe(false);
    expect(replyHasPicture("```md\n![shot](/tmp/shot.png)\n```")).toBe(false);
  });
});
