import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import { createTestIdleAgent } from "@/test/agent";
import {
  findChatByRef,
  listTakers,
  parseChatRef,
  searchTakers,
  type TakerGroup,
  type TakerHost,
} from "./taker-chats";

const SERVER = "srv_omen";
const LEAVING = "11111111-aaaa-4aaa-8aaa-000000000001";
const BOARD = "0cf5451b-1a2d-46b9-ac99-bb0f9b0a6e22";
const BIBLE = "7ba20c7a-0000-4000-8000-000000000003";

function chat(id: string, title: string, workspaceId: string, extra: Partial<Agent> = {}): Agent {
  return { ...createTestIdleAgent({ serverId: SERVER, id, workspaceId, title }), ...extra };
}

function workspace(name: string, projectId: string, extra: object = {}) {
  return {
    name,
    title: null,
    projectId,
    projectDisplayName: projectId,
    projectCustomName: null,
    archivingAt: null,
    ...extra,
  };
}

function hostOf(
  agents: Agent[],
  workspaces: Array<[string, ReturnType<typeof workspace>]> = [],
): TakerHost {
  return {
    serverId: SERVER,
    agents: new Map(agents.map((agent) => [agent.id, agent])),
    workspaces: new Map([
      ["ws-leaving", workspace("Release manager", "paseo")],
      ["ws-paseo", workspace("Sidebar rail", "paseo")],
      ["ws-bible", workspace("Trình đọc", "bible-scroll-app", { projectCustomName: "Bible app" })],
      ...workspaces,
    ]),
    leavingWorkspaceIds: new Set(["ws-leaving"]),
  };
}

const at = (minute: number) => ({ lastActivityAt: new Date(2026, 11, 28, 12, minute) });
const leaving = chat(LEAVING, "Release manager", "ws-leaving", at(59));
const board = chat(BOARD, "Sidebar", "ws-paseo", at(1));
const bible = chat(BIBLE, "Bản dịch được chọn", "ws-bible", at(30));

const titles = (groups: TakerGroup[]) =>
  groups.map((group) => [group.projectName, ...group.chats.map((found) => found.title)]);

describe("the chats that can take over", () => {
  it("lists chats of every project, the leaving chat's own first, and leaves that chat out", () => {
    const newer = chat("22222222", "Fork build", "ws-paseo", at(2));
    const groups = listTakers(hostOf([leaving, board, bible, newer]), "paseo", new Map());
    expect(titles(groups)).toEqual([
      ["paseo", "Fork build", "Sidebar"],
      ["Bible app", "Bản dịch được chọn"],
    ]);
  });

  it("offers a chat with no role, and only top chats that stay", () => {
    const parent = { [PARENT_AGENT_ID_LABEL]: BOARD };
    const host = hostOf(
      [
        chat("a", "Plain chat", "ws-paseo"),
        chat("b", "Subagent", "ws-paseo", { labels: parent }),
        chat("c", "Archived", "ws-paseo", { archivedAt: new Date() }),
        chat("d", "Background", "ws-paseo", { background: true }),
        chat("e", "Being saved", "ws-saving"),
        chat("f", "Being archived", "ws-archiving"),
      ],
      [
        ["ws-saving", workspace("Saving", "paseo", { archiveSave: { status: "saving" } })],
        ["ws-archiving", workspace("Archiving", "paseo", { archivingAt: "2026-12-28" })],
      ],
    );
    const [group] = listTakers(host, "paseo", new Map());
    expect(group?.chats.map((found) => [found.title, found.blocked])).toEqual([
      ["Plain chat", null],
    ]);
  });

  it.each<[string, Partial<Agent>, string]>([
    ["a main agent on hold", { pausedAt: "2026-12-28", labels: { role: "main" } }, "onHold"],
    ["a paused chat", { pausedAt: "2026-12-28" }, "paused"],
    ["a chat hidden from agents", { hiddenFromAgents: true }, "hidden"],
    ["a chat that takes over another", { labels: { role: "incoming" } }, "incoming"],
    ["a chat with another role", { labels: { role: "helper" } }, "role"],
  ])("shows %s with its reason", (_name, extra, blocked) => {
    const [group] = listTakers(hostOf([chat("a", "Board", "ws-paseo", extra)]), "paseo", new Map());
    expect(group?.chats[0]?.blocked).toBe(blocked);
  });

  it("keeps the rows in place when a chat gets busy while the list is open", () => {
    const placedAt = new Map<string, number>();
    const newer = chat("22222222", "Fork build", "ws-paseo", at(2));
    listTakers(hostOf([board, newer]), "paseo", placedAt);
    const later = listTakers(hostOf([{ ...board, ...at(50) }, newer]), "paseo", placedAt);
    expect(titles(later)).toEqual([["paseo", "Fork build", "Sidebar"]]);
  });
});

describe("searching by name", () => {
  const groups = listTakers(hostOf([board, bible]), "paseo", new Map());

  it.each([
    ["its title", "sideb", ["Sidebar"]],
    ["its workspace", "rail", ["Sidebar"]],
    ["its project", "bible app", ["Bản dịch được chọn"]],
    ["words from the title and the project", "dịch bible", ["Bản dịch được chọn"]],
    ["words typed without marks", "ban dich duoc", ["Bản dịch được chọn"]],
    ["an empty search", " ", ["Sidebar", "Bản dịch được chọn"]],
    ["a word nothing holds", "sidebar bible", []],
  ])("finds a chat by %s", (_name, query, expected) => {
    const found = searchTakers(groups, query).flatMap((group) => group.chats);
    expect(found.map((match) => match.title)).toEqual(expected);
  });
});

describe("a pasted id or link", () => {
  it.each([
    [BOARD, { serverId: null, id: BOARD }],
    [` ${BOARD.toUpperCase()}\n`, { serverId: null, id: BOARD }],
    ["0cf5451b", { serverId: null, id: "0cf5451b" }],
    [`paseo://h/${SERVER}/agent/${BOARD}`, { serverId: SERVER, id: BOARD }],
    ["0cf5451", null],
    ["Board", null],
    ["https://example.com", null],
  ])("reads %s", (text, expected) => {
    expect(parseChatRef(text)).toEqual(expected);
  });

  const find = (text: string, agents: Agent[], others: Agent[][] = []) =>
    findChatByRef(
      parseChatRef(text)!,
      hostOf(agents),
      others.map((list) => ({ agents: new Map(list.map((agent) => [agent.id, agent])) })),
    );

  it.each([BIBLE, "7ba20c7a", `paseo://h/${SERVER}/agent/${BIBLE}`])(
    "finds a chat of another project by %s",
    (text) => {
      expect(find(text, [leaving, board, bible])).toMatchObject({
        kind: "chat",
        chat: { id: BIBLE, projectName: "Bible app", blocked: null },
      });
    },
  );

  it("finds a subagent, which cannot take over", () => {
    const subagent = { ...bible, labels: { [PARENT_AGENT_ID_LABEL]: BOARD } };
    expect(find(BIBLE, [board, subagent])).toMatchObject({
      kind: "chat",
      chat: { blocked: "subagent" },
    });
  });

  it("says why an id has no chat to pick", () => {
    const twin = { ...board, id: "0cf5451b-ffff" };
    const archived = { ...board, archivedAt: new Date() };
    const problem = (name: string) => ({ kind: "problem", problem: name });
    expect(find("0cf5451b", [board, twin])).toEqual(problem("ambiguous"));
    expect(find(BOARD, [archived])).toEqual(problem("archived"));
    expect(find(LEAVING, [leaving])).toEqual(problem("leaving"));
    expect(find(BOARD, [bible], [[board]])).toEqual(problem("otherHost"));
    expect(find(`paseo://h/srv_mac/agent/${BOARD}`, [board])).toEqual(problem("otherHost"));
  });

  it("asks the host for an id this device does not know", () => {
    expect(find(BOARD, [bible])).toEqual({ kind: "askHost" });
  });
});
