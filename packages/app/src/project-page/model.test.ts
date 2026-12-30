import {
  array,
  assert as assertProperty,
  boolean,
  constant,
  constantFrom,
  integer,
  oneof,
  property,
  record,
  type Arbitrary,
} from "fast-check";
import { describe, expect, it } from "vitest";
import { parentAddressLabels } from "@getpaseo/protocol/agent-labels";
import { i18n } from "@/i18n/i18next";
import type { NeedsYouChat, OwnerTodoRow } from "@/needs-you/model";
import {
  buildProjectFiles,
  chatState,
  describeChatState,
  filterRowsToProject,
  findNewestProjectChat,
  listManagerSubagents,
  listProjectManagers,
  projectDecisionsPrefixes,
  projectWaiting,
  resolveBriefLabel,
  selectEarlierManagers,
  type ProjectPageAgentInput,
  type ProjectPageHost,
  type ProjectPageSessionInput,
} from "./model";

const HOST: ProjectPageHost = {
  serverId: "omen",
  projectId: "p1",
  iconWorkingDir: "/home/k/git/paseo",
};

const IDLE_TURN = { phase: "idle", cancellationRequestId: null } as const;
const OPEN_TURN = {
  phase: "open",
  turnId: "turn-1",
  cancellationRequestId: null,
} as unknown as ProjectPageAgentInput["turn"];

function agent(
  id: string,
  overrides: Partial<{
    serverId: string;
    status: "idle" | "running" | "closed";
    cwd: string;
    workspaceId: string;
    labels: Record<string, string>;
    archivedAt: Date | null;
    background: boolean;
    lastActivityAt: Date;
  }> = {},
): ProjectPageAgentInput {
  return {
    id,
    serverId: overrides.serverId ?? "omen",
    status: overrides.status ?? "idle",
    title: id,
    cwd: overrides.cwd ?? "/home/k/git/paseo",
    workspaceId: overrides.workspaceId,
    labels: overrides.labels ?? {},
    archivedAt: overrides.archivedAt ?? null,
    background: overrides.background,
    lastActivityAt: overrides.lastActivityAt ?? new Date("2026-12-20T10:00:00Z"),
    createdAt: new Date("2026-12-01T00:00:00Z"),
    turn: overrides.status === "running" ? OPEN_TURN : IDLE_TURN,
    pendingPermissions: [],
  };
}

function session(
  agents: ProjectPageAgentInput[],
  workspaces: Record<string, string> = {},
): ProjectPageSessionInput {
  return {
    agents: new Map(agents.map((entry) => [entry.id, entry])),
    workspaces: new Map(Object.entries(workspaces).map(([id, projectId]) => [id, { projectId }])),
  };
}

const MAIN = { role: "main" };

const SERVER_INFO = {
  serverId: "omen",
  hostname: "omen",
  version: "0.22.4",
  features: { ownerTodoCommands: true },
} as ProjectPageSessionInput["serverInfo"];

const QUESTION = {
  id: "q1",
  label: "Q1",
  title: "Ship it?",
  groupId: "g1",
} as unknown as NonNullable<ProjectPageAgentInput["openQuestions"]>[number];
const COMMAND_TODO = {
  id: "t1",
  text: "C35: install the Mac app",
  commands: [{ label: "C35", code: "make install", info: "bash" }],
} as unknown as NonNullable<ProjectPageAgentInput["ownerTodos"]>[number];

/** One thing a chat can be doing, and the word he must read for it. */
interface Situation {
  says: string;
  fields: Partial<ProjectPageAgentInput>;
}
const HELD_QUESTION = {
  ...QUESTION,
  hold: { reason: "the drawing", heldAt: "2026-12-24T09:00:00.000Z" },
} as typeof QUESTION;
const PERMISSION = { id: "p1" } as ProjectPageAgentInput["pendingPermissions"][number];

const SITUATIONS: Situation[] = [
  { says: "Needs you", fields: { openQuestions: [QUESTION] } },
  { says: "Needs you", fields: { pendingPermissions: [PERMISSION] } },
  { says: "idle 4m", fields: { openQuestions: [HELD_QUESTION] } },
  { says: "On hold", fields: { pausedBy: "manager", openQuestions: [QUESTION] } },
  { says: "Needs you", fields: { ownerTodos: [COMMAND_TODO] } },
  {
    says: "Needs you",
    fields: { requiresAttention: true, attentionReason: "permission" },
  },
  { says: "Failed", fields: { requiresAttention: true, attentionReason: "error" } },
  {
    says: "Done, not opened",
    fields: { requiresAttention: true, attentionReason: "finished" },
  },
  { says: "Working", fields: { status: "running", turn: OPEN_TURN } },
  { says: "Paused", fields: { pausedAt: "2026-12-24T09:00:00.000Z" } },
  { says: "idle 4m", fields: {} },
];
const situations: Arbitrary<Situation> = oneof(
  { arbitrary: constantFrom(...SITUATIONS), weight: 5 },
  {
    arbitrary: integer({ min: 1, max: 9 }).map((waitingOn) => ({
      says: `Waiting on ${waitingOn}`,
      fields: { waitingOn },
    })),
    weight: 1,
  },
);

it("rule: the project page says what each chat is really doing, as its sidebar row does", () => {
  assertProperty(
    property(situations, boolean(), ({ says, fields }, isSubagent) => {
      const labels = isSubagent ? { role: "helper" } : MAIN;
      const state = chatState({ ...agent("a", { labels }), ...fields }, SERVER_INFO);
      expect(describeChatState(state, "4m", i18n.t)).toBe(says);
      expect(state.kind === null).toBe(["Paused", "On hold", "idle 4m"].includes(says));
    }),
  );
});

const permission = {} as NeedsYouChat["permissions"][number];
const questionGroup = {} as NeedsYouChat["questionGroups"][number];
/** A chat of the project that waits on him, and the commands it lists among his to-dos. */
const waitingChat = record({
  asks: constantFrom("question", "permission", "nothing"),
  commands: array(integer({ min: 1, max: 99 }), { maxLength: 3 }),
}).filter(({ asks, commands }) => asks !== "nothing" || commands.length > 0);

function toNeedsYouChat({ asks, commands }: { asks: string; commands: number[] }, index: number) {
  return {
    key: `chat-${index}`,
    questionGroups: asks === "question" ? [questionGroup] : [],
    permissions: asks === "permission" ? [permission] : [],
    waitingCommands: commands.map((number) => `C${number}`),
  } as unknown as NeedsYouChat;
}

const toTodoRow = (todo: { text: string; old?: true }) => ({ todo }) as unknown as OwnerTodoRow;

it("rule: the Needs you card shows and counts each thing once", () => {
  assertProperty(
    property(
      array(waitingChat, { maxLength: 6 }),
      array(constant("Buy a drive"), { maxLength: 3 }),
      integer({ min: 0, max: 3 }),
      (waiting, plainTodos, oldTodos) => {
        const commands = waiting.flatMap((chat) => chat.commands);
        const todos = [
          ...commands.map((number) => toTodoRow({ text: `C${number}` })),
          ...plainTodos.map((text) => toTodoRow({ text })),
          ...Array.from({ length: oldTodos }, () => toTodoRow({ text: "Old one", old: true })),
        ];
        const shown = projectWaiting(waiting.map(toNeedsYouChat), todos);

        const asking = waiting.filter(({ asks }) => asks !== "nothing").length;
        expect(shown.chats).toHaveLength(asking);
        expect(shown.count).toBe(asking + commands.length + plainTodos.length);
      },
    ),
  );
});

it("counts a chat that only waits on C35 once: as the command below it", () => {
  const chat = {
    key: "c",
    questionGroups: [],
    permissions: [],
    waitingCommands: ["C35"],
  } as unknown as NeedsYouChat;
  const todo = { todo: COMMAND_TODO } as OwnerTodoRow;
  expect(projectWaiting([chat], [todo])).toEqual({ chats: [], count: 1 });
});

describe("listProjectManagers", () => {
  it("keeps live main agents of the project, newest activity first", () => {
    const sessions = {
      omen: session(
        [
          agent("old", { labels: MAIN, workspaceId: "w1", lastActivityAt: new Date("2026-12-01") }),
          agent("new", { labels: MAIN, workspaceId: "w1", lastActivityAt: new Date("2026-12-20") }),
          agent("archived", { labels: MAIN, workspaceId: "w1", archivedAt: new Date() }),
          agent("hidden", { labels: MAIN, workspaceId: "w1", background: true }),
          agent("helper", { labels: { role: "helper" }, workspaceId: "w1" }),
          agent("other-project", { labels: MAIN, workspaceId: "w2" }),
        ],
        { w1: "p1", w2: "p2" },
      ),
    };
    expect(listProjectManagers(sessions, [HOST]).map((row) => row.agentId)).toEqual(["new", "old"]);
  });

  it("places an agent with no known workspace by its folder", () => {
    const sessions = {
      omen: session([
        agent("inside", { labels: MAIN, cwd: "/home/k/git/paseo/packages" }),
        agent("sibling", { labels: MAIN, cwd: "/home/k/git/paseo-project-page" }),
      ]),
    };
    expect(listProjectManagers(sessions, [HOST]).map((row) => row.agentId)).toEqual(["inside"]);
  });
});

describe("findNewestProjectChat", () => {
  it("picks the most recently active top-level chat in the project", () => {
    const sessions = {
      omen: session(
        [
          agent("older", { workspaceId: "w1", lastActivityAt: new Date("2026-12-01") }),
          agent("newer", { workspaceId: "w1", lastActivityAt: new Date("2026-12-10") }),
          agent("child", {
            workspaceId: "w1",
            lastActivityAt: new Date("2026-12-20"),
            labels: parentAddressLabels({ serverId: "omen", agentId: "newer" }),
          }),
          // A project= label never places a chat; only its workspace or folder does.
          agent("labelled", {
            workspaceId: "w2",
            lastActivityAt: new Date("2026-12-20"),
            labels: { project: "paseo" },
          }),
        ],
        { w1: "p1", w2: "p2" },
      ),
    };
    expect(findNewestProjectChat(sessions, [HOST])?.agentId).toBe("newer");
  });
});

describe("listManagerSubagents", () => {
  it("finds children on any host, running ones first", () => {
    const manager = agent("mgr", { labels: MAIN, workspaceId: "w1" });
    const sessions = {
      omen: session(
        [
          manager,
          agent("idle-child", {
            labels: parentAddressLabels({ serverId: "omen", agentId: "mgr" }),
            lastActivityAt: new Date("2026-12-20T11:00:00Z"),
          }),
          agent("stranger", { labels: parentAddressLabels({ serverId: "omen", agentId: "x" }) }),
        ],
        { w1: "p1" },
      ),
      mac: session([
        agent("remote-child", {
          serverId: "mac",
          status: "running",
          labels: parentAddressLabels({ serverId: "omen", agentId: "mgr" }),
        }),
      ]),
    };
    const managers = listProjectManagers(sessions, [HOST]);
    expect(listManagerSubagents(sessions, managers).map((row) => row.agentId)).toEqual([
      "remote-child",
      "idle-child",
    ]);
  });
});

describe("filterRowsToProject", () => {
  it("keeps rows whose workspace is in the project on the same host", () => {
    const sessions = { omen: session([], { w1: "p1", w2: "p2" }) };
    const rows = [
      { serverId: "omen", workspaceId: "w1" },
      { serverId: "omen", workspaceId: "w2" },
      { serverId: "mac", workspaceId: "w1" },
    ];
    expect(filterRowsToProject(rows, sessions, [HOST])).toEqual([rows[0]]);
  });
});

describe("selectEarlierManagers", () => {
  it("keeps archived managers in the project folder that can be opened, last archived first", () => {
    const base = {
      serverId: "omen",
      title: "Paseo manager",
      cwd: "/home/k/git/paseo",
      createdAt: "2026-12-01T00:00:00Z",
    };
    const rows = selectEarlierManagers(
      [
        { ...base, agentId: "a", workspaceId: "w1", archivedAt: "2026-12-10T00:00:00Z" },
        { ...base, agentId: "b", workspaceId: "w1", archivedAt: "2026-12-19T00:00:00Z" },
        { ...base, agentId: "no-workspace", workspaceId: null, archivedAt: "2026-12-19T00:00:00Z" },
        {
          ...base,
          agentId: "elsewhere",
          workspaceId: "w9",
          cwd: "/home/k/git/other",
          archivedAt: "2026-12-19T00:00:00Z",
        },
      ],
      [HOST],
    );
    expect(rows.map((row) => row.agentId)).toEqual(["b", "a"]);
  });
});

describe("buildProjectFiles", () => {
  it("lists Markdown files once each, newest first, with the folder's name filter", () => {
    const files = buildProjectFiles([
      {
        folder: "/home/k/git/paseo/.agents/briefs",
        tag: "brief",
        namePrefixes: null,
        entries: [
          { name: "old.md", kind: "file", modifiedAt: "2026-12-01T00:00:00Z" },
          { name: "notes.txt", kind: "file", modifiedAt: "2026-12-20T00:00:00Z" },
          { name: "archive", kind: "directory", modifiedAt: "2026-12-20T00:00:00Z" },
        ],
      },
      {
        folder: "/home/k/git/agent-home/decisions/",
        tag: "decisions",
        namePrefixes: projectDecisionsPrefixes("Paseo", "paseo"),
        entries: [
          { name: "paseo-glasshouse.md", kind: "file", modifiedAt: "2026-12-20T00:00:00Z" },
          { name: "fitup.md", kind: "file", modifiedAt: "2026-12-20T00:00:00Z" },
        ],
      },
      {
        folder: "/home/k/git/paseo/.agents/briefs",
        tag: "brief",
        namePrefixes: null,
        entries: [{ name: "old.md", kind: "file", modifiedAt: "2026-12-01T00:00:00Z" }],
      },
    ]);
    expect(files.map((file) => [file.tag, file.path])).toEqual([
      ["decisions", "/home/k/git/agent-home/decisions/paseo-glasshouse.md"],
      ["brief", "/home/k/git/paseo/.agents/briefs/old.md"],
    ]);
  });
});

describe("resolveBriefLabel", () => {
  const root = "/home/k/git/paseo";
  const homeDirectory = "/home/k";

  it("points inside the project when the repo is the project folder", () => {
    expect(
      resolveBriefLabel({ label: "paseo:.agents/briefs/x.md", projectRoot: root, homeDirectory }),
    ).toBe("/home/k/git/paseo/.agents/briefs/x.md");
  });

  it("points into ~/git/<repo> for another repo", () => {
    expect(
      resolveBriefLabel({ label: "agent-home:briefs/y.md", projectRoot: root, homeDirectory }),
    ).toBe("/home/k/git/agent-home/briefs/y.md");
  });

  it("refuses labels without a path or that climb out", () => {
    for (const label of ["paseo", "paseo:", ":x.md", "paseo:../secret.md"]) {
      expect(resolveBriefLabel({ label, projectRoot: root, homeDirectory })).toBeNull();
    }
  });
});
