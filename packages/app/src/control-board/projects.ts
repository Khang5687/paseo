import type { NeedsYouChat } from "@/needs-you/model";
import type { WorkingChat } from "./model";
import type { ReadyChat } from "./ready";

// A project on the board (docs/control-board.md): its chats by what they wait on. A chat belongs
// to a project by its workspace's host and project id, the way the sidebar groups it, never by a
// `project=` label.

export interface BoardProjectHost {
  serverId: string;
  projectId: string;
}

export interface BoardProject {
  viewKey: string;
  hosts: readonly BoardProjectHost[];
}

export interface BoardProjectChats {
  needYou: NeedsYouChat[];
  working: WorkingChat[];
  finished: ReadyChat[];
  failed: ReadyChat[];
}

interface ChatPlace {
  serverId: string;
  projectId: string | null;
}

function inHosts(hosts: readonly BoardProjectHost[], chat: ChatPlace): boolean {
  if (!chat.projectId) return false;
  return hosts.some((host) => host.serverId === chat.serverId && host.projectId === chat.projectId);
}

export function groupProjectChats(
  project: BoardProject,
  lists: {
    needYou: readonly NeedsYouChat[];
    working: readonly WorkingChat[];
    ready: readonly ReadyChat[];
  },
): BoardProjectChats {
  const inProject = (chat: ChatPlace) => inHosts(project.hosts, chat);
  const ready = lists.ready.filter(inProject);
  return {
    needYou: lists.needYou.filter(inProject),
    working: lists.working.filter(inProject),
    finished: ready.filter((chat) => chat.kind === "finished"),
    failed: ready.filter((chat) => chat.kind === "failed"),
  };
}

/** The project a chat is in, by its host and project id; null for a chat in no project. */
export function findProjectViewKey(
  projects: readonly BoardProject[],
  chat: ChatPlace,
): string | null {
  return projects.find((project) => inHosts(project.hosts, chat))?.viewKey ?? null;
}
