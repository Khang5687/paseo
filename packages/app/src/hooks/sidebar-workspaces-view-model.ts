import { deriveEffectiveWorkspaceStatus } from "@/workspace-status";
import equal from "fast-deep-equal";
import type { PrHint } from "@/git/pr-hint";
import { selectPrHintFromStatus } from "@/git/pr-hint";
import { type HostProjectListItem } from "@/projects/host-project-model";
import type { PendingCreateAttempt } from "@/stores/create-flow-store";
import { resolveWorkspaceBranch, type WorkspaceDescriptor } from "@/stores/session-store";
import type {
  WorkspaceStructureHostPlacement,
  WorkspaceStructureProject,
} from "@/projects/workspace-structure";
import { projectNameForWorkspace } from "@/components/sidebar/workspace-meta-row/workspace-meta-facts";
import { aggregateSidebarStateBuckets } from "@/utils/sidebar-agent-state";
import { shortenPath } from "@/utils/shorten-path";
import type { WorkspaceAgentActivity } from "@/utils/workspace-agent-activity";
import { resolveWorkspaceMapKeyByIdentity } from "@/utils/workspace-identity";

const EMPTY_PROJECTS: SidebarProjectEntry[] = [];

export type SidebarStateBucket = WorkspaceDescriptor["status"];

export interface SidebarWorkspacePlacement {
  workspaceKey: string;
  serverId: string;
  workspaceId: string;
  /** Null, with the other project fields, when the workspace belongs to no project. */
  projectViewKey: string | null;
  projectName: string | null;
  projectRootPath?: string;
  workspaceDirectory?: string;
  projectKind: WorkspaceStructureProject["projectKind"] | null;
  workspaceKind: WorkspaceDescriptor["workspaceKind"];
  background?: boolean;
  name: string;
}

export interface SidebarStatusWorkspacePlacement extends SidebarWorkspacePlacement {
  statusBucket: SidebarStateBucket;
  statusEnteredAt: Date | null;
  /** Everything the workspace's agents wait on, from the descriptor. 0 from an older daemon. */
  waitingOn: number;
  /** The workspace's active heartbeats, from the descriptor. 0 from an older daemon. */
  heartbeatCount: number;
  /**
   * `statusBucket` is needs_input only because C-number commands wait on you: the dot takes the
   * command colour. False from an older daemon.
   */
  commandsOnly?: boolean;
}

export interface SidebarWorkspaceEntry extends SidebarStatusWorkspacePlacement {
  // The times the Created and Last prompt sorts order by. Null from a host that predates them.
  createdAt: Date | null;
  lastUserMessageAt: Date | null;
  workspaceDirectory: string;
  workspaceDirectoryLabel: string;
  // Raw user-set title (null when the name is derived from branch/directory).
  // Prefills the rename input and signals whether a reset is available.
  title: string | null;
  pinnedAt?: string | null;
  labels?: string[];
  // Checkout branch (null when not a git checkout or detached HEAD).
  currentBranch: string | null;
  archivingAt: string | null;
  /** Fork (docs/save-before-archive.md): the host saves the chats before archiving, or failed to. */
  archiveSaveStatus?: "saving" | "failed" | null;
  /** Why the save failed; null otherwise. */
  archiveSaveReason?: string | null;
  /** True once its main agents handed over, false before; null when nothing is handed over. */
  archiveHandoverDone?: boolean | null;
  diffStat: { additions: number; deletions: number } | null;
  prHint: PrHint | null;
  archiveHasUncommittedChanges: boolean | null;
  archiveUnpushedCommitCount: number | null;
  scripts: WorkspaceDescriptor["scripts"];
  hasRunningScripts: boolean;
  /** When a heartbeat on one of its chats next fires. */
  nextRunAt: string | null;
  /** The job its working chat waits on ("" when unnamed); null when it is not waiting. */
  waitingOnJob: string | null;
  /** "3 of 7 steps" while its working chat goes through its own to-do list; null otherwise. */
  steps?: { completed: number; total: number } | null;
  /** A chat here is paused after its turn (docs/pause.md). */
  paused?: boolean;
  /** The paused chat is a main agent on hold with its subagents. */
  onHold?: boolean;
  // A new main agent here that the user has not opened yet: the row shows a "New" tag.
  isNew?: boolean;
}

export interface SidebarProjectEntry {
  viewKey: string;
  projectName: string;
  projectKind: WorkspaceStructureProject["projectKind"];
  iconWorkingDir: string;
  hosts: WorkspaceStructureHostPlacement[];
  workspaces: SidebarWorkspacePlacement[];
}

export interface SidebarWorkspacePlacementModel {
  /** Every placement: the projects' workspaces, then the ones that belong to no project. */
  workspaces: SidebarWorkspacePlacement[];
  projects: SidebarProjectEntry[];
  /** Workspaces that belong to no project, across every host. */
  unownedWorkspaces: SidebarWorkspacePlacement[];
  projectNamesByViewKey: Map<string, string>;
}

export interface SidebarWorkspaceSession {
  serverId: string;
  workspaces: Map<string, WorkspaceDescriptor>;
  workspaceAgentActivity: Map<string, WorkspaceAgentActivity>;
}

interface SidebarWorkspaceSessionSource {
  workspaces: Map<string, WorkspaceDescriptor>;
  workspaceAgentActivity: Map<string, WorkspaceAgentActivity>;
}

export function selectSidebarWorkspaceSessions(
  sessions: Record<string, SidebarWorkspaceSessionSource | undefined>,
  serverIds: readonly string[],
): SidebarWorkspaceSession[] {
  const selected: SidebarWorkspaceSession[] = [];
  for (const serverId of serverIds) {
    const session = sessions[serverId];
    if (!session) {
      continue;
    }
    selected.push({
      serverId,
      workspaces: session.workspaces,
      workspaceAgentActivity: session.workspaceAgentActivity,
    });
  }
  return selected;
}

export function areSidebarWorkspaceSessionsEqual(
  left: readonly SidebarWorkspaceSession[],
  right: readonly SidebarWorkspaceSession[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    const leftSession = left[index];
    const rightSession = right[index];
    if (
      !leftSession ||
      !rightSession ||
      leftSession.serverId !== rightSession.serverId ||
      leftSession.workspaces !== rightSession.workspaces ||
      leftSession.workspaceAgentActivity !== rightSession.workspaceAgentActivity
    ) {
      return false;
    }
  }
  return true;
}

export function createSidebarWorkspaceEntry(input: {
  serverId: string;
  workspace: WorkspaceDescriptor;
  projectViewKey?: string | null;
  pendingCreateAttempts?: Record<string, PendingCreateAttempt>;
  workspaceAgentActivity?: ReadonlyMap<string, WorkspaceAgentActivity>;
}): SidebarWorkspaceEntry {
  const projectViewKey =
    input.projectViewKey === undefined ? input.workspace.projectId : input.projectViewKey;
  const effectiveStatus = deriveEffectiveWorkspaceStatus(input);
  const activity = input.workspaceAgentActivity?.get(input.workspace.id);
  return {
    workspaceKey: `${input.serverId}:${input.workspace.id}`,
    serverId: input.serverId,
    workspaceId: input.workspace.id,
    projectViewKey,
    projectName: projectNameForWorkspace(input.workspace),
    projectRootPath: input.workspace.projectRootPath ?? undefined,
    workspaceDirectory: input.workspace.workspaceDirectory,
    workspaceDirectoryLabel:
      input.workspace.worktreeSlug ?? shortenPath(input.workspace.workspaceDirectory),
    projectKind: input.workspace.projectKind,
    workspaceKind: input.workspace.workspaceKind,
    background: input.workspace.background,
    name: input.workspace.name,
    title: input.workspace.title ?? null,
    pinnedAt: input.workspace.pinnedAt,
    labels: input.workspace.labels ?? EMPTY_WORKSPACE_LABELS,
    currentBranch: resolveWorkspaceBranch(input.workspace),
    statusBucket: effectiveStatus.status,
    statusEnteredAt: effectiveStatus.enteredAt,
    waitingOn: input.workspace.waitingOn ?? 0,
    heartbeatCount: input.workspace.heartbeatCount ?? 0,
    commandsOnly: effectiveStatus.commandsOnly,
    createdAt: input.workspace.createdAt,
    lastUserMessageAt: input.workspace.lastUserMessageAt,
    archivingAt: input.workspace.archivingAt,
    ...archiveSaveFields(input.workspace.archiveSave),
    diffStat: input.workspace.diffStat,
    prHint: selectPrHintFromStatus(
      input.workspace.githubRuntime?.pullRequest,
      input.workspace.forge,
    ),
    archiveHasUncommittedChanges: input.workspace.gitRuntime?.isDirty ?? null,
    archiveUnpushedCommitCount: input.workspace.gitRuntime?.aheadOfOrigin ?? null,
    scripts: input.workspace.scripts,
    hasRunningScripts: input.workspace.scripts.some((script) => script.lifecycle === "running"),
    ...activityFields(activity),
  };
}

function archiveSaveFields(
  save: WorkspaceDescriptor["archiveSave"],
): Pick<SidebarWorkspaceEntry, "archiveSaveStatus" | "archiveSaveReason" | "archiveHandoverDone"> {
  return {
    archiveSaveStatus: save?.status ?? null,
    archiveSaveReason: save?.reason ?? null,
    archiveHandoverDone: save?.handover?.done ?? null,
  };
}

function activityFields(
  activity: WorkspaceAgentActivity | undefined,
): Pick<
  SidebarWorkspaceEntry,
  "nextRunAt" | "waitingOnJob" | "steps" | "paused" | "onHold" | "isNew"
> {
  return {
    nextRunAt: activity?.nextRunAt ?? null,
    waitingOnJob: activity?.waitingOn ?? null,
    steps: activity?.steps ?? null,
    paused: activity?.paused === true,
    onHold: activity?.onHold === true,
    isNew: activity?.hasUnseenAgent ?? false,
  };
}

const EMPTY_WORKSPACE_LABELS: string[] = [];

export interface ProjectStatusSession {
  workspaces: Map<string, WorkspaceDescriptor>;
  workspaceAgentActivity: Map<string, WorkspaceAgentActivity>;
  /** Subagent workspace id -> its parent's workspace id; only the chat list reads it. */
  workspaceParents?: ReadonlyMap<string, string>;
}

export interface ProjectStatusInput {
  workspaces: readonly SidebarWorkspacePlacement[];
  sessions: Record<string, ProjectStatusSession | undefined>;
  pendingCreateAttempts?: Record<string, PendingCreateAttempt>;
}

/**
 * Effective status of each of a project's workspaces the session knows about.
 *
 * Workspaces the session hasn't hydrated yet are skipped rather than counted as done —
 * an unknown workspace shouldn't drag an aggregate anywhere. Reuses the same
 * activity-index + effective-status pipeline as per-workspace rows (one pass over the
 * session's agents per server, not per workspace) rather than re-deriving it.
 */
function forEachKnownProjectWorkspace(
  input: ProjectStatusInput,
  visit: (serverId: string, session: ProjectStatusSession, workspace: WorkspaceDescriptor) => void,
): void {
  const workspaceIdsByServer = new Map<string, string[]>();
  for (const placement of input.workspaces) {
    const existing = workspaceIdsByServer.get(placement.serverId);
    if (existing) {
      existing.push(placement.workspaceId);
    } else {
      workspaceIdsByServer.set(placement.serverId, [placement.workspaceId]);
    }
  }

  for (const [serverId, workspaceIds] of workspaceIdsByServer) {
    const session = input.sessions[serverId];
    if (!session) continue;
    for (const workspaceId of workspaceIds) {
      const workspaceKey = resolveWorkspaceMapKeyByIdentity({
        workspaces: session.workspaces,
        workspaceId,
      });
      const workspace = workspaceKey ? session.workspaces.get(workspaceKey) : undefined;
      if (workspace) visit(serverId, session, workspace);
    }
  }
}

interface ProjectWorkspaceStatus {
  serverId: string;
  workspace: WorkspaceDescriptor;
  status: SidebarStateBucket;
  /** Running, but its turn is blocked on a job. */
  waiting: boolean;
  /** Asks you only for C-number commands. */
  commandsOnly: boolean;
  activity: WorkspaceAgentActivity | undefined;
}

function collectProjectWorkspaceStatuses(input: ProjectStatusInput): ProjectWorkspaceStatus[] {
  const statuses: ProjectWorkspaceStatus[] = [];
  forEachKnownProjectWorkspace(input, (serverId, session, workspace) => {
    const effective = deriveEffectiveWorkspaceStatus({
      serverId,
      workspace,
      pendingCreateAttempts: input.pendingCreateAttempts,
      workspaceAgentActivity: session.workspaceAgentActivity,
    });
    const activity = session.workspaceAgentActivity.get(workspace.id);
    const blockedOnJob = (activity?.waitingOn ?? null) !== null;
    statuses.push({
      serverId,
      workspace,
      status: effective.status,
      waiting: effective.status === "running" && blockedOnJob,
      commandsOnly: effective.commandsOnly,
      activity,
    });
  });
  return statuses;
}

export interface ProjectActivity {
  /** Newest chat activity across the project's workspaces; null when none is known. */
  lastActivityMs: number | null;
  needsInput: boolean;
}

/**
 * When a project last saw chat activity, and whether a chat in it waits on you. Activity is the
 * newest of a workspace's creation, last prompt, status change, and agent status change.
 */
export function deriveProjectActivity(input: ProjectStatusInput): ProjectActivity {
  let lastActivityMs: number | null = null;
  let needsInput = false;
  forEachKnownProjectWorkspace(input, (serverId, session, workspace) => {
    const times = [
      workspace.createdAt,
      workspace.lastUserMessageAt,
      workspace.statusEnteredAt,
      session.workspaceAgentActivity.get(workspace.id)?.enteredAt ?? null,
    ];
    for (const time of times) {
      const ms = time?.getTime();
      if (
        ms !== undefined &&
        !Number.isNaN(ms) &&
        (lastActivityMs === null || ms > lastActivityMs)
      ) {
        lastActivityMs = ms;
      }
    }
    const status = deriveEffectiveWorkspaceStatus({
      serverId,
      workspace,
      pendingCreateAttempts: input.pendingCreateAttempts,
      workspaceAgentActivity: session.workspaceAgentActivity,
    }).status;
    if (status === "needs_input") needsInput = true;
  });
  return { lastActivityMs, needsInput };
}

export interface ProjectStatusSummary {
  /** Most urgent status among the project's workspaces. */
  bucket: SidebarStateBucket;
  /** Working, and every working workspace waits on a background job: an hourglass, not a ring. */
  waiting: boolean;
  /** Asks you, and every workspace that asks wants only commands run: the command colour. */
  commandsOnly: boolean;
}

/**
 * Most urgent status among a project's workspaces. Backs the status badge on a collapsed
 * project row, which otherwise hides every workspace-level signal it contains.
 */
export function deriveProjectStatus(input: ProjectStatusInput): ProjectStatusSummary {
  const statuses = collectProjectWorkspaceStatuses(input);
  const bucket = aggregateSidebarStateBuckets(statuses.map((entry) => entry.status));
  const working = statuses.filter((entry) => entry.status === "running");
  const asking = statuses.filter((entry) => entry.status === "needs_input");
  return {
    bucket,
    waiting: bucket === "running" && working.every((entry) => entry.waiting),
    commandsOnly: bucket === "needs_input" && asking.every((entry) => entry.commandsOnly),
  };
}

/** How many of a project's workspaces sit in each status that gets a dot on the project strip. */
export interface ProjectStatusCounts {
  /** Asks you a question or a permission. */
  needsInput: number;
  /** Asks you only to run C-number commands. */
  command: number;
  failed: number;
  /** Finished and not opened yet. */
  attention: number;
  /** Working on its own turn. */
  running: number;
  /** Waiting on background jobs or subagents, or running with its turn blocked on a job. */
  waiting: number;
}

const PROJECT_STATUS_COUNT_KEYS = [
  "needsInput",
  "command",
  "failed",
  "attention",
  "running",
  "waiting",
] as const satisfies readonly (keyof ProjectStatusCounts)[];

// Listing every key through `satisfies` keeps a new count from being forgotten here;
// the type below fails to compile when a key is missing.
type MissingCountKeys = Exclude<
  keyof ProjectStatusCounts,
  (typeof PROJECT_STATUS_COUNT_KEYS)[number]
>;
const assertAllCountKeys: [MissingCountKeys] extends [never] ? true : never = true;
void assertAllCountKeys;

export function sameProjectStatusCounts(a: ProjectStatusCounts, b: ProjectStatusCounts): boolean {
  return PROJECT_STATUS_COUNT_KEYS.every((key) => a[key] === b[key]);
}

/** The dotted status a project status count tallies. */
export type ProjectStatusKind = keyof ProjectStatusCounts;

/** Which dot a workspace gets on the project strip; null for a done chat already opened. */
function projectStatusKind(entry: ProjectWorkspaceStatus): ProjectStatusKind | null {
  switch (entry.status) {
    case "needs_input":
      return entry.commandsOnly ? "command" : "needsInput";
    case "failed":
      return "failed";
    case "attention":
      return "attention";
    case "running":
      return entry.waiting ? "waiting" : "running";
    case "waiting":
      return "waiting";
    default:
      return null;
  }
}

export function countProjectWorkspaceStatuses(input: ProjectStatusInput): ProjectStatusCounts {
  const counts: ProjectStatusCounts = {
    needsInput: 0,
    command: 0,
    failed: 0,
    attention: 0,
    running: 0,
    waiting: 0,
  };
  for (const entry of collectProjectWorkspaceStatuses(input)) {
    const kind = projectStatusKind(entry);
    if (kind) counts[kind] += 1;
  }
  return counts;
}

/** One chat behind a project's status dots: what the project menu and the rail peek list. */
export interface ProjectStatusChat {
  workspaceKey: string;
  serverId: string;
  workspaceId: string;
  name: string;
  kind: ProjectStatusKind;
  /** "3 of 7 steps" while it works through its own to-do list. */
  steps: { completed: number; total: number } | null;
  /** The job its turn is blocked on ("" when unnamed); null when it is not blocked on one. */
  waitingOn: string | null;
  /**
   * Its row is not on screen in the sidebar list: folded under its parent chat's row, or its
   * project row is collapsed.
   */
  hidden: boolean;
}

export interface ProjectStatusChatsInput extends ProjectStatusInput {
  /** Threads whose subagent rows the user unfolded; every other thread folds them. */
  expandedThreadKeys?: ReadonlySet<string>;
  projectCollapsed?: boolean;
}

/**
 * The chats behind a project's status dots, in dot order: asking you, commands waiting, failed,
 * done, working, waiting. Built from the same pass as `countProjectWorkspaceStatuses`, so the list and the dots
 * never disagree.
 */
export function listProjectStatusChats(input: ProjectStatusChatsInput): ProjectStatusChat[] {
  const projectWorkspaceKeys = new Set(input.workspaces.map((entry) => entry.workspaceKey));
  const chats: ProjectStatusChat[] = [];
  for (const entry of collectProjectWorkspaceStatuses(input)) {
    const kind = projectStatusKind(entry);
    if (!kind) continue;
    chats.push({
      workspaceKey: `${entry.serverId}:${entry.workspace.id}`,
      serverId: entry.serverId,
      workspaceId: entry.workspace.id,
      name: entry.workspace.name,
      kind,
      steps: kind === "running" ? (entry.activity?.steps ?? null) : null,
      waitingOn: kind === "waiting" ? (entry.activity?.waitingOn ?? null) : null,
      hidden:
        input.projectCollapsed === true ||
        isFoldedUnderThread({
          serverId: entry.serverId,
          workspaceId: entry.workspace.id,
          parents: input.sessions[entry.serverId]?.workspaceParents,
          projectWorkspaceKeys,
          expandedThreadKeys: input.expandedThreadKeys,
        }),
    });
  }
  // Array sort is stable, so chats of one status keep the sidebar's order.
  return chats.sort(
    (a, b) => PROJECT_STATUS_COUNT_KEYS.indexOf(a.kind) - PROJECT_STATUS_COUNT_KEYS.indexOf(b.kind),
  );
}

/**
 * Whether the sidebar folds this workspace's row under a thread row: some parent up its chain is
 * in the same project and not unfolded. The same rule as `createWorkspaceRowNester`.
 */
function isFoldedUnderThread(input: {
  serverId: string;
  workspaceId: string;
  parents: ReadonlyMap<string, string> | undefined;
  projectWorkspaceKeys: ReadonlySet<string>;
  expandedThreadKeys: ReadonlySet<string> | undefined;
}): boolean {
  const seen = new Set<string>([input.workspaceId]);
  let parentId = input.parents?.get(input.workspaceId);
  while (parentId !== undefined && !seen.has(parentId)) {
    const parentKey = `${input.serverId}:${parentId}`;
    if (!input.projectWorkspaceKeys.has(parentKey)) return false;
    if (!input.expandedThreadKeys?.has(parentKey)) return true;
    seen.add(parentId);
    parentId = input.parents?.get(parentId);
  }
  return false;
}

/** One bounded projection per sidebar; unchanged placements survive project reordering. */
export function createSidebarWorkspacePlacementSelector(): (
  structure: SidebarPlacementStructure,
) => SidebarWorkspacePlacementModel {
  let previous: SidebarWorkspacePlacementModel | null = null;
  return (structure) => {
    const next = buildSidebarWorkspacePlacementModel(structure);
    const previousProjects = new Map(
      previous?.projects.map((project) => [project.viewKey, project]),
    );
    const previousWorkspaces = new Map(
      previous?.workspaces.map((workspace) => [workspace.workspaceKey, workspace]),
    );
    next.projects = next.projects.map((project) => {
      const prior = previousProjects.get(project.viewKey);
      if (prior && equal(prior, project)) return prior;
      project.workspaces = project.workspaces.map((workspace) => {
        const priorWorkspace = previousWorkspaces.get(workspace.workspaceKey);
        return priorWorkspace && equal(priorWorkspace, workspace) ? priorWorkspace : workspace;
      });
      return project;
    });
    const unownedWorkspaces = next.unownedWorkspaces.map((workspace) => {
      const priorWorkspace = previousWorkspaces.get(workspace.workspaceKey);
      return priorWorkspace && equal(priorWorkspace, workspace) ? priorWorkspace : workspace;
    });
    next.unownedWorkspaces =
      previous && equal(previous.unownedWorkspaces, unownedWorkspaces)
        ? previous.unownedWorkspaces
        : unownedWorkspaces;
    next.workspaces = [
      ...next.projects.flatMap((project) => project.workspaces),
      ...next.unownedWorkspaces,
    ];
    previous = next;
    return next;
  };
}

export interface SidebarPlacementStructure {
  projects: readonly HostProjectListItem[];
  unownedWorkspaceKeys: readonly string[];
  /** The hosts the keys come from, so a key splits into its host and workspace id. */
  serverIds: readonly string[];
}

export function buildSidebarWorkspacePlacementModel(
  input: SidebarPlacementStructure,
): SidebarWorkspacePlacementModel {
  const projects = buildSidebarProjectsFromHostProjects({ projects: input.projects });
  const unownedWorkspaces = input.unownedWorkspaceKeys.map((workspaceKey) =>
    createUnownedWorkspacePlacement({ workspaceKey, serverIds: input.serverIds }),
  );
  return {
    projects,
    unownedWorkspaces,
    workspaces: [...projects.flatMap((project) => project.workspaces), ...unownedWorkspaces],
    projectNamesByViewKey: new Map(
      projects.map((project) => [project.viewKey, project.projectName]),
    ),
  };
}

function createUnownedWorkspacePlacement(input: {
  workspaceKey: string;
  serverIds: readonly string[];
}): SidebarWorkspacePlacement {
  const identity = resolveWorkspaceKeyIdentity({
    serverIds: input.serverIds,
    workspaceKey: input.workspaceKey,
  });
  return {
    workspaceKey: identity.workspaceKey,
    serverId: identity.serverId,
    workspaceId: identity.workspaceId,
    projectViewKey: null,
    projectName: null,
    workspaceDirectory: undefined,
    projectKind: null,
    workspaceKind: "directory",
    name: identity.workspaceId,
  };
}

function createStructuralWorkspaceEntry(input: {
  project: HostProjectListItem;
  workspaceKey: string;
}): SidebarWorkspacePlacement {
  const identity = resolveWorkspaceKeyIdentity({
    serverIds: input.project.hosts.map((host) => host.serverId),
    workspaceKey: input.workspaceKey,
  });

  return {
    workspaceKey: identity.workspaceKey,
    serverId: identity.serverId,
    workspaceId: identity.workspaceId,
    projectViewKey: input.project.viewKey,
    projectName: input.project.projectName,
    projectRootPath: input.project.iconWorkingDir,
    workspaceDirectory: undefined,
    projectKind: input.project.projectKind,
    workspaceKind: "checkout",
    name: identity.workspaceId,
  };
}

function resolveWorkspaceKeyIdentity(input: {
  serverIds: readonly string[];
  workspaceKey: string;
}): {
  workspaceKey: string;
  serverId: string;
  workspaceId: string;
} {
  const serverIdsByLongestPrefix = [...input.serverIds].sort(
    (left, right) => right.length - left.length,
  );

  for (const serverId of serverIdsByLongestPrefix) {
    const prefix = `${serverId}:`;
    if (!input.workspaceKey.startsWith(prefix)) continue;
    const workspaceId = input.workspaceKey.slice(prefix.length);
    if (!workspaceId) continue;
    return {
      workspaceKey: input.workspaceKey,
      serverId,
      workspaceId,
    };
  }

  const separatorIndex = input.workspaceKey.indexOf(":");
  if (separatorIndex > 0) {
    return {
      workspaceKey: input.workspaceKey,
      serverId: input.workspaceKey.slice(0, separatorIndex),
      workspaceId: input.workspaceKey.slice(separatorIndex + 1),
    };
  }

  const serverId = input.serverIds[0] ?? input.workspaceKey;
  return {
    workspaceKey: `${serverId}:${input.workspaceKey}`,
    serverId,
    workspaceId: input.workspaceKey,
  };
}

export function buildSidebarWorkspaceEntries(input: {
  placements: readonly SidebarWorkspacePlacement[];
  sessions: SidebarWorkspaceSession[];
  pendingCreateAttempts?: Record<string, PendingCreateAttempt>;
  previousEntries?: ReadonlyMap<string, SidebarWorkspaceEntry>;
}): ReadonlyMap<string, SidebarWorkspaceEntry> {
  if (input.placements.length === 0 || input.sessions.length === 0) {
    return new Map();
  }

  const sessionByServerId = new Map(input.sessions.map((session) => [session.serverId, session]));
  const entries = new Map<string, SidebarWorkspaceEntry>();
  const previousKeys = input.previousEntries?.keys();
  let unchanged = input.previousEntries !== undefined;

  for (const placement of input.placements) {
    const session = sessionByServerId.get(placement.serverId);
    if (!session) continue;
    const workspaceKey = resolveWorkspaceMapKeyByIdentity({
      workspaces: session.workspaces,
      workspaceId: placement.workspaceId,
    });
    const workspace = workspaceKey ? session.workspaces.get(workspaceKey) : null;
    if (!workspace) continue;

    const entry = createSidebarWorkspaceEntry({
      serverId: placement.serverId,
      workspace,
      projectViewKey: placement.projectViewKey,
      pendingCreateAttempts: input.pendingCreateAttempts,
      workspaceAgentActivity: session.workspaceAgentActivity,
    });
    const previousEntry = input.previousEntries?.get(placement.workspaceKey);
    const nextEntry =
      previousEntry && areSidebarWorkspaceEntriesEqual(previousEntry, entry)
        ? previousEntry
        : entry;
    entries.set(placement.workspaceKey, nextEntry);
    unchanged =
      previousKeys?.next().value === placement.workspaceKey &&
      previousEntry === nextEntry &&
      unchanged;
  }

  // Resuming a retained sidebar must not invalidate its project/filter projections
  // when the directory has not changed while it was hidden.
  return unchanged && input.previousEntries?.size === entries.size
    ? input.previousEntries
    : entries;
}

export function areSidebarWorkspaceEntriesEqual(
  left: SidebarWorkspaceEntry,
  right: SidebarWorkspaceEntry,
): boolean {
  return left === right || equal(left, right);
}

export function buildSidebarProjectsFromStructure(input: {
  projects: WorkspaceStructureProject[];
}): SidebarProjectEntry[] {
  return buildSidebarProjectsFromHostProjects({
    projects: input.projects.map((project) => ({
      viewKey: project.viewKey,
      projectKey: project.projectKey,
      projectName: project.projectName,
      projectKind: project.projectKind,
      iconWorkingDir: project.iconWorkingDir,
      hosts: project.hosts,
      workspaceKeys: project.workspaceKeys,
    })),
  });
}

export function buildSidebarProjectsFromHostProjects(input: {
  projects: readonly HostProjectListItem[];
}): SidebarProjectEntry[] {
  if (input.projects.length === 0) {
    return EMPTY_PROJECTS;
  }

  return input.projects.map((project) => ({
    viewKey: project.viewKey,
    projectName: project.projectName,
    projectKind: project.projectKind,
    iconWorkingDir: project.iconWorkingDir,
    hosts: project.hosts,
    workspaces: project.workspaceKeys.map((workspaceKey) =>
      createStructuralWorkspaceEntry({
        project,
        workspaceKey,
      }),
    ),
  }));
}

// Host labels disambiguate which machine a workspace lives on; they only earn their
// space once the visible sidebar spans more than one host. Counting distinct hosts
// across the visible projects (not all connected hosts) keeps labels off when a host
// filter pins the view to a single host.
export function shouldShowSidebarHostLabels(input: {
  projects: readonly { hosts: readonly { serverId: string }[] }[];
  unownedWorkspaces: readonly { serverId: string }[];
}): boolean {
  let firstServerId: string | undefined;
  for (const project of input.projects) {
    for (const host of project.hosts) {
      firstServerId ??= host.serverId;
      if (host.serverId !== firstServerId) return true;
    }
  }
  for (const workspace of input.unownedWorkspaces) {
    firstServerId ??= workspace.serverId;
    if (workspace.serverId !== firstServerId) return true;
  }
  return false;
}

export function applyStoredOrdering<T>(input: {
  items: T[];
  storedOrder: string[];
  getKey: (item: T) => string;
}): T[] {
  if (input.items.length <= 1 || input.storedOrder.length === 0) {
    return input.items;
  }

  const itemByKey = new Map<string, T>();
  for (const item of input.items) {
    itemByKey.set(input.getKey(item), item);
  }

  const prunedOrder: string[] = [];
  const seen = new Set<string>();
  for (const key of input.storedOrder) {
    if (!itemByKey.has(key) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    prunedOrder.push(key);
  }

  if (prunedOrder.length === 0) {
    return input.items;
  }

  const orderedSet = new Set(prunedOrder);
  const ordered: T[] = [];
  let orderedIndex = 0;

  for (const item of input.items) {
    const key = input.getKey(item);
    if (!orderedSet.has(key)) {
      ordered.push(item);
      continue;
    }

    const targetKey = prunedOrder[orderedIndex] ?? key;
    orderedIndex += 1;
    ordered.push(itemByKey.get(targetKey) ?? item);
  }

  return ordered;
}

export function appendMissingOrderKeys(input: {
  currentOrder: string[];
  visibleKeys: string[];
}): string[] {
  if (input.visibleKeys.length === 0) {
    return input.currentOrder;
  }

  const existingKeys = new Set(input.currentOrder);
  const missingKeys = input.visibleKeys.filter((key) => !existingKeys.has(key));
  if (missingKeys.length === 0) {
    return input.currentOrder;
  }

  return [...input.currentOrder, ...missingKeys];
}

export function prependMissingOrderKeys(input: {
  currentOrder: string[];
  visibleKeys: string[];
}): string[] {
  if (input.visibleKeys.length === 0) {
    return input.currentOrder;
  }

  const existingKeys = new Set(input.currentOrder);
  const missingKeys = input.visibleKeys.filter((key) => !existingKeys.has(key));
  if (missingKeys.length === 0) {
    return input.currentOrder;
  }

  return [...missingKeys, ...input.currentOrder];
}

export interface SidebarOrderUpdates {
  projectOrder: string[] | null;
  workspaceOrders: Array<{ projectViewKey: string; order: string[] }>;
}

export function computeSidebarOrderUpdates(input: {
  projects: SidebarProjectEntry[];
  persistedProjectOrder: string[];
  getWorkspaceOrder?: (projectViewKey: string) => string[];
}): SidebarOrderUpdates {
  if (input.projects.length === 0) {
    return { projectOrder: null, workspaceOrders: [] };
  }

  const nextProjectOrder = appendMissingOrderKeys({
    currentOrder: input.persistedProjectOrder,
    visibleKeys: input.projects.map((project) => project.viewKey),
  });
  const projectOrder = nextProjectOrder === input.persistedProjectOrder ? null : nextProjectOrder;

  const workspaceOrders: Array<{ projectViewKey: string; order: string[] }> = [];
  for (const project of input.projects) {
    if (!input.getWorkspaceOrder) break;
    const persistedWorkspaceOrder = input.getWorkspaceOrder(project.viewKey);
    const nextWorkspaceOrder = prependMissingOrderKeys({
      currentOrder: persistedWorkspaceOrder,
      visibleKeys: project.workspaces.map((workspace) => workspace.workspaceKey),
    });
    if (nextWorkspaceOrder !== persistedWorkspaceOrder) {
      workspaceOrders.push({ projectViewKey: project.viewKey, order: nextWorkspaceOrder });
    }
  }

  return { projectOrder, workspaceOrders };
}

export interface SidebarLoadingState {
  isLoading: boolean;
  isInitialLoad: boolean;
  isRevalidating: boolean;
}

export function deriveSidebarLoadingState(input: {
  isActive: boolean;
  hostRegistryLoaded: boolean;
  serverIds: string[];
  hydratedServerIds: string[];
  hasProjects: boolean;
}): SidebarLoadingState {
  const hasRegisteredHosts = input.serverIds.length > 0;
  const awaitingHostRegistry = !hasRegisteredHosts && !input.hostRegistryLoaded;
  const hydratedSet = new Set(input.hydratedServerIds);
  const hasPendingServer = input.serverIds.some((serverId) => !hydratedSet.has(serverId));

  const isLoading = input.isActive && (awaitingHostRegistry || hasPendingServer);
  const isInitialLoad = isLoading && !input.hasProjects;
  return { isLoading, isInitialLoad, isRevalidating: false };
}
