import type { TFunction } from "i18next";
import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import type { AgentLifecycleStatus } from "@getpaseo/protocol/agent-lifecycle";
import {
  deriveAgentStateBucket,
  getAgentWaitingOn,
  isAgentWaitingOnlyOnCommands,
  type AgentStateBucketInput,
} from "@getpaseo/protocol/agent-state-bucket";
import { countWaitingCommandTodos } from "@getpaseo/protocol/owner-todo-commands";
import { countUnheldQuestions } from "@getpaseo/protocol/question-hold";
import type { ProjectStatusKind } from "@/hooks/sidebar-workspaces-view-model";
import type { NeedsYouChat, OwnerTodoRow } from "@/needs-you/model";
import { hostSupportsFeature } from "@/runtime/host-features";
import type { Agent, SessionState } from "@/stores/session-store";
import { workspaceAgentStatus } from "@/utils/workspace-agent-activity";

/**
 * The project page (owner decisions q541-q546, docs/project-page.md): one page per sidebar
 * project with its manager, what the manager says is left, what waits on the owner, the
 * manager's subagents, open PRs and files. Everything here is pure; the hooks feed it.
 */

/** One host's copy of the project: the sidebar project's placement on that host. */
export interface ProjectPageHost {
  serverId: string;
  projectId: string;
  /** The project's folder on that host. */
  iconWorkingDir: string;
}

interface WorkspaceInput {
  projectId?: string | null;
}

/** The parts of a session agent the page reads. */
export type ProjectPageAgentInput = Pick<
  Agent,
  | "id"
  | "serverId"
  | "status"
  | "turn"
  | "title"
  | "cwd"
  | "workspaceId"
  | "labels"
  | "archivedAt"
  | "background"
  | "lastActivityAt"
  | "createdAt"
  | "requiresAttention"
  | "attentionReason"
  | "pendingPermissions"
  | "openQuestions"
  | "ownerTodos"
  | "backgroundWork"
  | "waitingOn"
  | "pausedAt"
  | "pausedBy"
>;

/** The parts of a host's session the page reads. */
export interface ProjectPageSessionInput {
  agents: ReadonlyMap<string, ProjectPageAgentInput>;
  workspaces: ReadonlyMap<string, WorkspaceInput>;
  serverInfo?: SessionState["serverInfo"];
}

/** What a chat is doing, as its sidebar row says it. */
export interface ProjectPageChatState {
  /** Its dot; null for a chat that is done and was opened. */
  kind: ProjectStatusKind | null;
  /** How many jobs and subagents it waits on. */
  waitingOn: number;
  /** Paused after its turn, or on hold with its subagents (docs/pause.md). */
  pause: "paused" | "onHold" | null;
}

export interface ProjectPageAgent {
  key: string;
  serverId: string;
  agentId: string;
  workspaceId: string | null;
  title: string;
  status: AgentLifecycleStatus;
  state: ProjectPageChatState;
  lastActivityAt: Date;
  /** Its `brief=<repo>:<path>` label, the brief it works from; null when it has none. */
  briefLabel: string | null;
}

/** The label that makes an agent a project's manager (its main agent). */
export const MANAGER_ROLE_LABEL = { key: "role", value: "main" } as const;

function normalizeFolder(value: string): string {
  const slashed = value.replace(/\\/g, "/");
  return slashed.length > 1 ? slashed.replace(/\/+$/, "") : slashed;
}

/** Whether `path` is `root` or inside it. */
export function isPathInside(path: string, root: string): boolean {
  const candidate = normalizeFolder(path.trim());
  const folder = normalizeFolder(root.trim());
  if (!candidate || !folder) return false;
  if (folder === "/") return candidate.startsWith("/");
  return candidate === folder || candidate.startsWith(`${folder}/`);
}

/**
 * Whether a host's agent works in the project: its workspace belongs to the project on that host,
 * or, for an agent with no known workspace, its folder is inside the project's folder.
 */
function isAgentInProject(
  agent: Pick<ProjectPageAgentInput, "cwd" | "workspaceId">,
  host: ProjectPageHost,
  workspaces: ReadonlyMap<string, WorkspaceInput>,
): boolean {
  const workspace = agent.workspaceId ? workspaces.get(agent.workspaceId) : undefined;
  if (workspace) return workspace.projectId === host.projectId;
  return isPathInside(agent.cwd, host.iconWorkingDir);
}

function pauseOf(agent: ProjectPageAgentInput): ProjectPageChatState["pause"] {
  if (agent.pausedBy) return "onHold";
  return agent.pausedAt ? "paused" : null;
}

/** The same rule the host gives the chat's sidebar row, so the two never tell him different things. */
export function chatState(
  agent: ProjectPageAgentInput,
  serverInfo: ProjectPageSessionInput["serverInfo"],
): ProjectPageChatState {
  const input: AgentStateBucketInput = {
    status: agent.status === "initializing" ? "running" : workspaceAgentStatus(agent),
    pendingPermissionCount: agent.pendingPermissions.length,
    requiresAttention: agent.requiresAttention,
    attentionReason: agent.attentionReason,
    openQuestionCount: countUnheldQuestions(agent.openQuestions),
    waitingCommandCount: hostSupportsFeature(serverInfo, "ownerTodoCommands")
      ? countWaitingCommandTodos(agent.ownerTodos)
      : 0,
    backgroundWork: agent.backgroundWork,
    waitingOn: agent.waitingOn,
    onHold: Boolean(agent.pausedBy),
  };
  return {
    kind: chatStateKind(input),
    waitingOn: getAgentWaitingOn(input),
    pause: pauseOf(agent),
  };
}

function chatStateKind(input: AgentStateBucketInput): ProjectStatusKind | null {
  const bucket = deriveAgentStateBucket(input);
  if (bucket === "done") return null;
  if (bucket !== "needs_input") return bucket;
  return isAgentWaitingOnlyOnCommands(input) ? "command" : "needsInput";
}

/** That state in words. `since` is how long ago the chat last did something. */
export function describeChatState(
  state: ProjectPageChatState,
  since: string,
  t: TFunction,
): string {
  switch (state.kind) {
    case "needsInput":
    case "command":
      return t("sidebar.statusBucket.needsInput");
    case "failed":
      return t("sidebar.statusBucket.failed");
    case "running":
      return t("sidebar.statusBucket.working");
    default:
      break;
  }
  if (state.pause === "onHold") return t("spend.onHold");
  if (state.pause === "paused") return t("spend.paused");
  if (state.kind === "waiting") {
    return t("projectPage.waitingOnCount", { count: state.waitingOn });
  }
  if (state.kind === "attention") return t("sidebar.statusBucket.readyToReview");
  return t("projectPage.idleSince", { time: since });
}

function toPageAgent(
  agent: ProjectPageAgentInput,
  serverInfo: ProjectPageSessionInput["serverInfo"],
): ProjectPageAgent {
  return {
    key: `${agent.serverId}:${agent.id}`,
    serverId: agent.serverId,
    agentId: agent.id,
    workspaceId: agent.workspaceId ?? null,
    title: agent.title?.trim() || agent.id.slice(0, 8),
    status: agent.status,
    state: chatState(agent, serverInfo),
    lastActivityAt: agent.lastActivityAt,
    briefLabel: agent.labels.brief?.trim() || null,
  };
}

/** Not archived and not in a hidden (background) workspace. */
function isLive(agent: ProjectPageAgentInput): boolean {
  return !agent.archivedAt && agent.background !== true;
}

/** The project's live chats that pass `keep`, the one active most recently first. */
function listProjectChats(
  sessions: Readonly<Record<string, ProjectPageSessionInput | undefined>>,
  hosts: readonly ProjectPageHost[],
  keep: (agent: ProjectPageAgentInput) => boolean,
): ProjectPageAgent[] {
  const rows: ProjectPageAgent[] = [];
  for (const host of hosts) {
    const session = sessions[host.serverId];
    if (!session) continue;
    for (const agent of session.agents.values()) {
      if (!isLive(agent) || !keep(agent)) continue;
      if (!isAgentInProject(agent, host, session.workspaces)) continue;
      rows.push(toPageAgent(agent, session.serverInfo));
    }
  }
  return rows.sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime());
}

/**
 * The project's live managers, the one active most recently first (owner q546: after a swap the
 * new manager is on top). A chat that is idle or closed but not archived is still live. The
 * project is the sidebar project the chat's workspace or folder belongs to, never a `project=`
 * label: chats carry that label inconsistently, and hand-started ones have none.
 */
export function listProjectManagers(
  sessions: Readonly<Record<string, ProjectPageSessionInput | undefined>>,
  hosts: readonly ProjectPageHost[],
): ProjectPageAgent[] {
  return listProjectChats(
    sessions,
    hosts,
    (agent) => agent.labels[MANAGER_ROLE_LABEL.key] === MANAGER_ROLE_LABEL.value,
  );
}

/** The project's most recently active live chat that is not a subagent; shown when no manager. */
export function findNewestProjectChat(
  sessions: Readonly<Record<string, ProjectPageSessionInput | undefined>>,
  hosts: readonly ProjectPageHost[],
): ProjectPageAgent | null {
  return (
    listProjectChats(
      sessions,
      hosts,
      (agent) => getParentAddressFromLabels(agent.labels, agent.serverId) === null,
    )[0] ?? null
  );
}

export function isAgentRunning(agent: Pick<ProjectPageAgent, "state">): boolean {
  return agent.state.kind === "running";
}

/**
 * The managers' live subagents, on any host, running ones first, then the newest. The parent is
 * read from the labels, as the subagents track does, so a subagent on another host counts.
 */
export function listManagerSubagents(
  sessions: Readonly<Record<string, ProjectPageSessionInput | undefined>>,
  managers: readonly ProjectPageAgent[],
): ProjectPageAgent[] {
  if (managers.length === 0) return [];
  const managerKeys = new Set(managers.map((manager) => manager.key));
  const rows: ProjectPageAgent[] = [];
  for (const [serverId, session] of Object.entries(sessions)) {
    if (!session) continue;
    for (const agent of session.agents.values()) {
      if (!isLive(agent)) continue;
      const parent = getParentAddressFromLabels(agent.labels, serverId);
      if (!parent || !managerKeys.has(`${parent.serverId}:${parent.agentId}`)) continue;
      rows.push(toPageAgent(agent, session.serverInfo));
    }
  }
  return rows.sort((a, b) => {
    const running = Number(isAgentRunning(b)) - Number(isAgentRunning(a));
    return running !== 0 ? running : b.lastActivityAt.getTime() - a.lastActivityAt.getTime();
  });
}

/** Whether a chat on `serverId` in host project `projectId` is in this project. */
export function isInProjectHosts(
  hosts: readonly ProjectPageHost[],
  serverId: string,
  projectId: string | null | undefined,
): boolean {
  if (!projectId) return false;
  return hosts.some((host) => host.serverId === serverId && host.projectId === projectId);
}

/** A row that names its chat's host and workspace, such as a Needs you to-do. */
interface WorkspaceRowInput {
  serverId: string;
  workspaceId: string;
}

/** The rows whose workspace belongs to the project. */
export function filterRowsToProject<T extends WorkspaceRowInput>(
  rows: readonly T[],
  sessions: Readonly<Record<string, ProjectPageSessionInput | undefined>>,
  hosts: readonly ProjectPageHost[],
): T[] {
  return rows.filter((row) =>
    isInProjectHosts(
      hosts,
      row.serverId,
      sessions[row.serverId]?.workspaces.get(row.workspaceId)?.projectId,
    ),
  );
}

/** Whether the chat waits on nothing but commands. Each one is a to-do with its own Run. */
function waitsOnlyOnCommands(chat: NeedsYouChat): boolean {
  return (
    chat.waitingCommands.length > 0 &&
    chat.questionGroups.length === 0 &&
    chat.permissions.length === 0
  );
}

/**
 * What the Waiting on you card lists and counts: each thing once. A chat that only waits on
 * commands is left out, because those commands are the to-dos below it.
 */
export function projectWaiting(
  chats: readonly NeedsYouChat[],
  todos: readonly Pick<OwnerTodoRow, "todo">[],
): { chats: NeedsYouChat[]; count: number } {
  const listed = chats.filter((chat) => !waitsOnlyOnCommands(chat));
  return { chats: listed, count: listed.length + todos.filter((row) => !row.todo.old).length };
}

/** An archived manager, as the host's agent history returns it. */
export interface EarlierManagerInput {
  serverId: string;
  agentId: string;
  workspaceId: string | null;
  title: string | null;
  cwd: string;
  createdAt: string;
  archivedAt: string | null;
}

export interface EarlierManager {
  key: string;
  serverId: string;
  agentId: string;
  workspaceId: string;
  title: string;
  startedAt: Date;
  archivedAt: Date;
}

/**
 * Archived managers whose folder is in the project, the one archived last first (owner q546).
 * Only ones with a workspace can be opened, so the rest are left out.
 */
export function selectEarlierManagers(
  entries: readonly EarlierManagerInput[],
  hosts: readonly ProjectPageHost[],
): EarlierManager[] {
  const rows: EarlierManager[] = [];
  for (const entry of entries) {
    if (!entry.workspaceId || !entry.archivedAt) continue;
    const inProject = hosts.some(
      (host) => host.serverId === entry.serverId && isPathInside(entry.cwd, host.iconWorkingDir),
    );
    if (!inProject) continue;
    rows.push({
      key: `${entry.serverId}:${entry.agentId}`,
      serverId: entry.serverId,
      agentId: entry.agentId,
      workspaceId: entry.workspaceId,
      title: entry.title?.trim() || entry.agentId.slice(0, 8),
      startedAt: new Date(entry.createdAt),
      archivedAt: new Date(entry.archivedAt),
    });
  }
  return rows.sort((a, b) => b.archivedAt.getTime() - a.archivedAt.getTime());
}

export type ProjectFileTag = "brief" | "decisions";

export interface ProjectFile {
  /** Absolute path on the host. */
  path: string;
  name: string;
  tag: ProjectFileTag;
  modifiedAt: Date;
}

/** One listed folder: its absolute path, what its files are, and the host's listing. */
export interface ProjectFileFolder {
  folder: string;
  tag: ProjectFileTag;
  entries: readonly { name: string; kind: "file" | "directory"; modifiedAt: string }[];
  /** Keep only files whose name starts with one of these; null keeps every file. */
  namePrefixes: readonly string[] | null;
}

function joinFolder(folder: string, name: string): string {
  return `${folder.replace(/[\\/]+$/, "")}/${name}`;
}

/**
 * The project's Markdown briefs and decisions files, newest first, each path once. A file a
 * manager's `brief=` label names comes in as its own one-entry folder.
 */
export function buildProjectFiles(folders: readonly ProjectFileFolder[]): ProjectFile[] {
  const files = new Map<string, ProjectFile>();
  for (const folder of folders) {
    for (const entry of folder.entries) {
      if (entry.kind !== "file" || !entry.name.toLowerCase().endsWith(".md")) continue;
      const lowerName = entry.name.toLowerCase();
      if (folder.namePrefixes && !folder.namePrefixes.some((p) => lowerName.startsWith(p))) {
        continue;
      }
      const path = joinFolder(folder.folder, entry.name);
      if (files.has(path)) continue;
      files.set(path, {
        path,
        name: entry.name,
        tag: folder.tag,
        modifiedAt: new Date(entry.modifiedAt),
      });
    }
  }
  return [...files.values()].sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());
}

/** The start of a decisions file name that belongs to the project: `paseo-…` for "Paseo". */
export function projectDecisionsPrefixes(projectName: string, folderName: string): string[] {
  const slugs = new Set<string>();
  for (const name of [projectName, folderName]) {
    const slug = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (slug) {
      slugs.add(`${slug}-`);
      slugs.add(`${slug}.`);
    }
  }
  return [...slugs];
}

/**
 * Where a `brief=<repo>:<path>` label points: `<path>` inside the project's folder when `<repo>`
 * is the project's own folder name, else inside `<home>/git/<repo>`. Null when the label does not
 * have that shape or the home folder is unknown.
 */
export function resolveBriefLabel(input: {
  label: string | undefined;
  projectRoot: string;
  homeDirectory: string | null;
}): string | null {
  const label = input.label?.trim();
  if (!label) return null;
  const separator = label.indexOf(":");
  if (separator <= 0 || separator === label.length - 1) return null;
  const repo = label.slice(0, separator).trim();
  const relativePath = label
    .slice(separator + 1)
    .trim()
    .replace(/^\/+/, "");
  if (!repo || !relativePath || relativePath.split("/").includes("..")) return null;
  const root = normalizeFolder(input.projectRoot);
  if (root.split("/").pop() === repo) return joinFolder(root, relativePath);
  if (!input.homeDirectory) return null;
  return joinFolder(joinFolder(normalizeFolder(input.homeDirectory), `git/${repo}`), relativePath);
}

export function splitFilePath(path: string): { folder: string; name: string } {
  const index = path.lastIndexOf("/");
  return index <= 0
    ? { folder: "/", name: path.replace(/^\//, "") }
    : { folder: path.slice(0, index), name: path.slice(index + 1) };
}
