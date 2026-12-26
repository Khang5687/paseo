import { useMemo } from "react";
import { useFetchQueries, useFetchQuery } from "@/data/query";
import { useForgeSearchQuery } from "@/git/use-forge-search-query";
import { useSidebarWorkspacesList } from "@/hooks/use-sidebar-workspaces-list";
import { useAnswerableChats, useOwnerTodos } from "@/needs-you/use-needs-you";
import { useHostFeature, useHostFeatureMap } from "@/runtime/host-features";
import { getHostRuntimeStore, useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import {
  buildProjectFiles,
  filterRowsToProject,
  isInProjectHosts,
  findNewestProjectChat,
  listManagerSubagents,
  listProjectManagers,
  projectDecisionsPrefixes,
  resolveBriefLabel,
  selectEarlierManagers,
  splitFilePath,
  type EarlierManager,
  type EarlierManagerInput,
  type ProjectFile,
  type ProjectFileFolder,
  type ProjectPageAgent,
  type ProjectPageHost,
} from "./model";
import { latestReplyNow, type ManagerNow } from "./now";

const ALL_HOSTS: readonly string[] = [];
/** How many timeline rows "Now" reads back for the manager's last status reply. */
const NOW_TIMELINE_ROWS = 80;
const EARLIER_MANAGERS_LIMIT = 50;

/** The sidebar project the page shows, from every host, whatever the sidebar's host filter. */
export function useProjectPageProject(viewKey: string) {
  const { projects, isInitialLoad } = useSidebarWorkspacesList({ hostFilters: ALL_HOSTS });
  const project = useMemo(
    () => projects.find((entry) => entry.viewKey === viewKey) ?? null,
    [projects, viewKey],
  );
  return { project, loading: isInitialLoad };
}

export interface ProjectPageAgents {
  managers: ProjectPageAgent[];
  subagents: ProjectPageAgent[];
  /** With no manager, the newest chat in the project, so the page still has a way in. */
  newestChat: ProjectPageAgent | null;
}

/** The live managers and their subagents, from the agents the app already holds. */
export function useProjectPageAgents(hosts: readonly ProjectPageHost[]): ProjectPageAgents {
  const sessions = useSessionStore((state) => state.sessions);
  return useMemo(() => {
    const managers = listProjectManagers(sessions, hosts);
    return {
      managers,
      subagents: listManagerSubagents(sessions, managers),
      newestChat: managers.length === 0 ? findNewestProjectChat(sessions, hosts) : null,
    };
  }, [hosts, sessions]);
}

/** Needs you's waiting chats and to-dos, kept to this project's workspaces. */
export function useProjectWaiting(hosts: readonly ProjectPageHost[]) {
  const sessions = useSessionStore((state) => state.sessions);
  const chats = useAnswerableChats();
  const todos = useOwnerTodos();
  return useMemo(
    () => ({
      chats: chats.filter((chat) => isInProjectHosts(hosts, chat.serverId, chat.projectId)),
      todos: filterRowsToProject(todos, sessions, hosts),
    }),
    [chats, hosts, sessions, todos],
  );
}

/**
 * "Now": the Goal and Left to do lines of the manager's last reply that has them (q545). The key
 * moves with the manager's status and, while it works, once a minute, so a new reply is read soon
 * after it lands without a fetch per streamed word.
 */
export function useManagerNow(manager: ProjectPageAgent | null) {
  const serverId = manager?.serverId ?? "";
  const agentId = manager?.agentId ?? "";
  const client = useHostRuntimeClient(serverId);
  const activityMinute = manager ? Math.floor(manager.lastActivityAt.getTime() / 60_000) : 0;
  return useFetchQuery<ManagerNow | null>({
    queryKey: ["project-page-now", serverId, agentId, manager?.status ?? null, activityMinute],
    queryFn: async () => {
      if (!client) return null;
      const page = await client.fetchAgentTimeline(agentId, {
        direction: "tail",
        limit: NOW_TIMELINE_ROWS,
        projection: "projected",
      });
      return latestReplyNow(page.entries);
    },
    enabled: Boolean(client && manager),
    dataShape: "value",
    staleTimeMs: 60_000,
  });
}

/** Archived managers of the project, on hosts that can list archived agents (q546). */
export function useEarlierManagers(hosts: readonly ProjectPageHost[]): EarlierManager[] {
  const serverIds = useMemo(() => [...new Set(hosts.map((host) => host.serverId))], [hosts]);
  // COMPAT(archivedAgentsFilter): added in v0.21.0, remove gate after 2027-06-08.
  const canList = useHostFeatureMap(serverIds, "archivedAgentsFilter");
  const results = useFetchQueries<EarlierManagerInput[]>(
    serverIds.map((serverId) => ({
      queryKey: ["project-page-earlier-managers", serverId],
      queryFn: async () => {
        const client = getHostRuntimeStore().getClient(serverId);
        if (!client) return [];
        const payload = await client.fetchAgentHistory({
          filter: { labels: { role: "main" }, archivedOnly: true, excludeSubagents: true },
          sort: [{ key: "archived_at", direction: "desc" }],
          page: { limit: EARLIER_MANAGERS_LIMIT },
        });
        return payload.entries.map(({ agent }) => ({
          serverId,
          agentId: agent.id,
          workspaceId: agent.workspaceId ?? null,
          title: agent.title,
          cwd: agent.cwd,
          createdAt: agent.createdAt,
          archivedAt: agent.archivedAt ?? null,
        }));
      },
      enabled: canList.get(serverId) === true,
      dataShape: "list",
      staleTimeMs: 5 * 60_000,
    })),
  );
  return selectEarlierManagers(
    results.flatMap((result) => result.data ?? []),
    hosts,
  );
}

/** Open PRs of the project's repo, through the host's forge reader (`forge.search`). */
export function useProjectPullRequests(host: ProjectPageHost | null) {
  const serverId = host?.serverId ?? "";
  const client = useHostRuntimeClient(serverId);
  const supportsForgeSearch = useHostFeature(serverId, "forgeSearch");
  return useForgeSearchQuery({
    client,
    serverId,
    cwd: host?.iconWorkingDir ?? "",
    query: "",
    kinds: ["change_request"],
    enabled: host !== null,
    supportsForgeSearch,
  });
}

/**
 * The project's briefs and decisions files on the manager's host: `.agents/briefs` and
 * `.agents/decisions` in the project folder, agent-home's decisions files named after the project,
 * and the files the managers' `brief=` labels name.
 */
export function useProjectFiles(input: {
  host: ProjectPageHost | null;
  projectName: string;
  briefLabels: readonly string[];
}): { files: ProjectFile[]; loading: boolean } {
  const serverId = input.host?.serverId ?? "";
  const root = input.host?.iconWorkingDir ?? "";
  const homeDirectory = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.homeDirectory ?? null,
  );
  const folders = useMemo(() => {
    if (!root) return [];
    const folderName =
      root
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() ?? "";
    const list: Omit<ProjectFileFolder, "entries">[] = [
      { folder: `${root}/.agents/briefs`, tag: "brief", namePrefixes: null },
      { folder: `${root}/.agents/decisions`, tag: "decisions", namePrefixes: null },
    ];
    if (homeDirectory) {
      list.push({
        folder: `${homeDirectory}/git/agent-home/decisions`,
        tag: "decisions",
        namePrefixes: projectDecisionsPrefixes(input.projectName, folderName),
      });
    }
    for (const label of input.briefLabels) {
      const path = resolveBriefLabel({ label, projectRoot: root, homeDirectory });
      if (!path) continue;
      const { folder, name } = splitFilePath(path);
      list.push({ folder, tag: "brief", namePrefixes: [name.toLowerCase()] });
    }
    return list;
  }, [homeDirectory, input.briefLabels, input.projectName, root]);

  const results = useFetchQueries<ProjectFileFolder["entries"]>(
    folders.map((folder) => ({
      queryKey: ["project-page-files", serverId, folder.folder],
      queryFn: async () => {
        const client = getHostRuntimeStore().getClient(serverId);
        if (!client) return [];
        try {
          return (await client.listDirectory(folder.folder, ".")).entries;
        } catch {
          // A project with no `.agents/briefs` folder simply has no briefs.
          return [];
        }
      },
      enabled: serverId.length > 0,
      dataShape: "list",
      staleTimeMs: 60_000,
    })),
  );
  const listed: ProjectFileFolder[] = [];
  for (const [index, folder] of folders.entries()) {
    listed.push({
      folder: folder.folder,
      tag: folder.tag,
      namePrefixes: folder.namePrefixes,
      entries: results[index]?.data ?? [],
    });
  }
  const files = buildProjectFiles(listed);
  return { files, loading: results.some((result) => result.isLoading) };
}
