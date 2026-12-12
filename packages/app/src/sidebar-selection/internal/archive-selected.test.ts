import { describe, expect, it, vi } from "vitest";
import type { WorkspaceOpenWorkChat } from "@getpaseo/protocol/messages";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import type { ToastApi } from "@/components/toast-host";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import type {
  SaveBeforeArchiveAsk,
  SaveBeforeArchiveChoice,
} from "@/workspace/save-before-archive";
import {
  archiveSelectedWorkspaces,
  type BulkArchiveClient,
  type BulkArchiveWorkspacesDeps,
} from "./archive-selected";

function makeEntry(
  overrides: Partial<SidebarWorkspaceEntry> & { workspaceId: string },
): SidebarWorkspaceEntry {
  return {
    workspaceKey: `srv:${overrides.workspaceId}`,
    serverId: "srv",
    projectViewKey: "prj-view",
    projectName: "Repo",
    projectRootPath: "/repo",
    workspaceDirectory: `/repo/${overrides.workspaceId}`,
    workspaceDirectoryLabel: overrides.workspaceId,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: overrides.workspaceId,
    title: null,
    currentBranch: overrides.workspaceId,
    statusBucket: "done",
    statusEnteredAt: null,
    waitingOn: 0,
    heartbeatCount: 0,
    createdAt: null,
    lastUserMessageAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    pinnedAt: null,
    background: false,
    labels: [],
    scripts: [],
    hasRunningScripts: false,
    nextRunAt: null,
    waitingOnJob: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    ...overrides,
  };
}

function createFakeToast(): { toast: ToastApi; errors: string[] } {
  const errors: string[] = [];
  return {
    errors,
    toast: {
      show: () => () => {},
      copied: () => {},
      error: (message) => errors.push(message),
    },
  };
}

function createFakeClient(
  openWork: Record<string, WorkspaceOpenWorkChat[]> = {},
): BulkArchiveClient & { saved: string[] } {
  const saved: string[] = [];
  return {
    saved,
    archiveWorkspace: async () => ({ error: null }),
    undoWorkspaceArchive: async () => {},
    getCheckoutStatus: async () =>
      ({
        isGit: true,
        isDirty: false,
        aheadOfOrigin: 0,
      }) as Awaited<ReturnType<BulkArchiveClient["getCheckoutStatus"]>>,
    getWorkspaceOpenWork: async (workspaceIds) =>
      workspaceIds
        .filter((workspaceId) => openWork[workspaceId])
        .map((workspaceId) => ({ workspaceId, chats: openWork[workspaceId]! })),
    saveAndArchiveWorkspaces: async (workspaceIds) => {
      saved.push(...workspaceIds);
      return workspaceIds;
    },
  };
}

const SAVE_DEPS_OFF = {
  supportsSaveBeforeArchive: () => false,
  askSaveBeforeArchive: vi.fn(),
};

function createSaveDeps(
  client: BulkArchiveClient,
  choice: SaveBeforeArchiveChoice | null,
): BulkArchiveWorkspacesDeps & { archived: string[]; asked: SaveBeforeArchiveAsk[] } {
  const archived: string[] = [];
  const asked: SaveBeforeArchiveAsk[] = [];
  return {
    archived,
    asked,
    getClient: () => client,
    supportsUndo: () => true,
    readWorktreeRisk: async () => ({ isDirty: false, aheadOfOrigin: 0 }),
    confirmRiskyBulkArchive: vi.fn(async () => true),
    archiveWithUndo: async (input) => {
      archived.push(...input.entries.map((entry) => entry.workspace.workspaceId));
      return { failures: [], showPartialFailure: () => false };
    },
    archiveWithoutUndo: async () => "archived",
    hasActiveUndo: () => false,
    purgeWorkspaceState: vi.fn(),
    redirectActiveWorkspace: vi.fn(),
    supportsSaveBeforeArchive: () => true,
    askSaveBeforeArchive: async (ask) => {
      asked.push(ask);
      return choice;
    },
  };
}

const OPEN_CHAT: WorkspaceOpenWorkChat = {
  agentId: "a1",
  title: "Fork build",
  items: ["You: install the Mac app (C4)"],
};

describe("archiveSelectedWorkspaces save before archive", () => {
  const selection = () => [
    makeEntry({ workspaceId: "w1", name: "Fork build" }),
    makeEntry({ workspaceId: "w2", name: "Sidebar rail" }),
    makeEntry({ workspaceId: "w3", name: "Upstream sync" }),
  ];

  it("asks once for all, saves the open ones and archives the clean one now", async () => {
    const client = createFakeClient({ w1: [OPEN_CHAT], w3: [{ ...OPEN_CHAT, agentId: "a3" }] });
    const deps = createSaveDeps(client, "save");
    const onArchiveStarted = vi.fn();

    const ok = await archiveSelectedWorkspaces({
      workspaces: selection(),
      toast: createFakeToast().toast,
      onArchiveStarted,
      deps,
    });

    expect(ok).toBe(true);
    expect(deps.asked).toEqual([
      {
        workspaces: [
          { name: "Fork build", chats: [OPEN_CHAT] },
          { name: "Upstream sync", chats: [{ ...OPEN_CHAT, agentId: "a3" }] },
        ],
        totalCount: 3,
      },
    ]);
    expect(client.saved).toEqual(["w1", "w3"]);
    expect(deps.archived).toEqual(["w2"]);
    expect(onArchiveStarted).toHaveBeenCalledOnce();
  });

  it("Archive all now archives every selected workspace and saves none", async () => {
    const client = createFakeClient({ w1: [OPEN_CHAT] });
    const deps = createSaveDeps(client, "now");

    const ok = await archiveSelectedWorkspaces({
      workspaces: selection(),
      toast: createFakeToast().toast,
      onArchiveStarted: vi.fn(),
      deps,
    });

    expect(ok).toBe(true);
    expect(client.saved).toEqual([]);
    expect(deps.archived).toEqual(["w1", "w2", "w3"]);
  });

  it("Cancel keeps every workspace and select mode", async () => {
    const client = createFakeClient({ w1: [OPEN_CHAT] });
    const deps = createSaveDeps(client, null);
    const onArchiveStarted = vi.fn();

    const ok = await archiveSelectedWorkspaces({
      workspaces: selection(),
      toast: createFakeToast().toast,
      onArchiveStarted,
      deps,
    });

    expect(ok).toBe(false);
    expect(client.saved).toEqual([]);
    expect(deps.archived).toEqual([]);
    expect(onArchiveStarted).not.toHaveBeenCalled();
  });

  it("a workspace whose save failed is archived without asking again", async () => {
    const client = createFakeClient({ w1: [OPEN_CHAT] });
    const deps = createSaveDeps(client, "save");

    const ok = await archiveSelectedWorkspaces({
      workspaces: [makeEntry({ workspaceId: "w1", archiveSaveStatus: "failed" })],
      toast: createFakeToast().toast,
      onArchiveStarted: vi.fn(),
      deps,
    });

    expect(ok).toBe(true);
    expect(deps.asked).toEqual([]);
    expect(deps.archived).toEqual(["w1"]);
  });
});

describe("archiveSelectedWorkspaces", () => {
  it("archives multiple workspaces with one undo batch and redirects active workspace first", async () => {
    const order: string[] = [];
    const client = createFakeClient();
    const { toast, errors } = createFakeToast();
    const confirmRiskyBulkArchive = vi.fn(async () => true);
    const deps: BulkArchiveWorkspacesDeps = {
      getClient: () => client,
      supportsUndo: () => true,
      readWorktreeRisk: async () => ({ isDirty: false, aheadOfOrigin: 0 }),
      confirmRiskyBulkArchive,
      archiveWithUndo: async (input) => {
        order.push(
          `archive:${input.entries.map((entry) => entry.workspace.workspaceId).join(",")}`,
        );
        return { failures: [], showPartialFailure: () => false };
      },
      archiveWithoutUndo: async () => "archived",
      hasActiveUndo: () => false,
      purgeWorkspaceState: vi.fn(),
      redirectActiveWorkspace: (workspace) => {
        order.push(`redirect:${workspace.workspaceId}`);
      },
      ...SAVE_DEPS_OFF,
    };

    const ok = await archiveSelectedWorkspaces({
      workspaces: [makeEntry({ workspaceId: "w1" }), makeEntry({ workspaceId: "w2" })],
      toast,
      onArchiveStarted: () => order.push("exit-selection"),
      deps,
    });

    expect(ok).toBe(true);
    expect(errors).toEqual([]);
    expect(order).toEqual(["redirect:w1", "redirect:w2", "exit-selection", "archive:w1,w2"]);
    expect(confirmRiskyBulkArchive).not.toHaveBeenCalled();
  });

  it("keeps select mode open when the user cancels a risky worktree confirmation", async () => {
    const client = createFakeClient();
    const { toast, errors } = createFakeToast();
    const onArchiveStarted = vi.fn();
    const archiveWithUndo = vi.fn(async () => ({
      failures: [],
      showPartialFailure: () => false,
    }));
    const confirmRiskyBulkArchive = vi.fn(async () => false);

    const ok = await archiveSelectedWorkspaces({
      workspaces: [
        makeEntry({ workspaceId: "w1", workspaceKind: "worktree", name: "feat-wip" }),
        makeEntry({ workspaceId: "w2", workspaceKind: "local_checkout", name: "main" }),
      ],
      toast,
      onArchiveStarted,
      deps: {
        getClient: () => client,
        supportsUndo: () => true,
        readWorktreeRisk: async () => ({ isDirty: true, aheadOfOrigin: 1 }),
        confirmRiskyBulkArchive,
        archiveWithUndo,
        archiveWithoutUndo: async () => "archived",
        hasActiveUndo: () => false,
        purgeWorkspaceState: vi.fn(),
        redirectActiveWorkspace: vi.fn(),
        ...SAVE_DEPS_OFF,
      },
    });

    expect(ok).toBe(false);
    expect(errors).toEqual([]);
    expect(confirmRiskyBulkArchive).toHaveBeenCalledWith({
      totalCount: 2,
      riskyWorkspaces: [
        {
          workspaceName: "feat-wip",
          diffStat: null,
          isDirty: true,
          aheadOfOrigin: 1,
        },
      ],
    });
    expect(onArchiveStarted).not.toHaveBeenCalled();
    expect(archiveWithUndo).not.toHaveBeenCalled();
  });

  it("shows a disconnect error and aborts before archiving when any host is offline", async () => {
    const { toast, errors } = createFakeToast();
    const onArchiveStarted = vi.fn();

    const ok = await archiveSelectedWorkspaces({
      workspaces: [makeEntry({ workspaceId: "w1" })],
      toast,
      onArchiveStarted,
      deps: {
        getClient: () => null,
        supportsUndo: () => true,
        readWorktreeRisk: vi.fn(),
        confirmRiskyBulkArchive: vi.fn(),
        archiveWithUndo: vi.fn(),
        archiveWithoutUndo: vi.fn(),
        hasActiveUndo: () => false,
        purgeWorkspaceState: vi.fn(),
        redirectActiveWorkspace: vi.fn(),
        ...SAVE_DEPS_OFF,
      },
    });

    expect(ok).toBe(false);
    expect(errors).toEqual(["Host is not connected"]);
    expect(onArchiveStarted).not.toHaveBeenCalled();
  });

  it("reports multi-workspace failures when more than one archive fails", async () => {
    const client = createFakeClient();
    const { toast, errors } = createFakeToast();

    const ok = await archiveSelectedWorkspaces({
      workspaces: [makeEntry({ workspaceId: "w1" }), makeEntry({ workspaceId: "w2" })],
      toast,
      onArchiveStarted: vi.fn(),
      deps: {
        getClient: () => client,
        supportsUndo: () => true,
        readWorktreeRisk: vi.fn(),
        confirmRiskyBulkArchive: vi.fn(),
        archiveWithUndo: async () => ({
          failures: [
            { workspace: { serverId: "srv", workspaceId: "w1" }, error: new Error("boom 1") },
            { workspace: { serverId: "srv", workspaceId: "w2" }, error: new Error("boom 2") },
          ],
          showPartialFailure: () => false,
        }),
        archiveWithoutUndo: vi.fn(),
        hasActiveUndo: () => false,
        purgeWorkspaceState: vi.fn(),
        redirectActiveWorkspace: vi.fn(),
        ...SAVE_DEPS_OFF,
      },
    });

    expect(ok).toBe(false);
    expect(errors).toEqual(["Failed to archive 2 workspaces"]);
  });

  it("keeps Undo open via showPartialFailure instead of replacing it with toast.error on partial failure", async () => {
    const client = createFakeClient();
    const { toast, errors } = createFakeToast();
    const partialErrors: string[] = [];

    const ok = await archiveSelectedWorkspaces({
      workspaces: [makeEntry({ workspaceId: "w1" }), makeEntry({ workspaceId: "w2" })],
      toast,
      onArchiveStarted: vi.fn(),
      deps: {
        getClient: () => client,
        supportsUndo: () => true,
        readWorktreeRisk: vi.fn(),
        confirmRiskyBulkArchive: vi.fn(),
        archiveWithUndo: async () => ({
          failures: [
            { workspace: { serverId: "srv", workspaceId: "w2" }, error: new Error("Host offline") },
          ],
          showPartialFailure: (message) => {
            partialErrors.push(message);
            return true;
          },
        }),
        archiveWithoutUndo: vi.fn(),
        hasActiveUndo: () => false,
        purgeWorkspaceState: vi.fn(),
        redirectActiveWorkspace: vi.fn(),
        ...SAVE_DEPS_OFF,
      },
    });

    expect(ok).toBe(false);
    expect(partialErrors).toEqual(["Host offline"]);
    expect(errors).toEqual([]);
  });

  it("warns before bulk archiving a local workspace that has a running agent", async () => {
    const client = createFakeClient();
    const { toast } = createFakeToast();
    const confirmRiskyBulkArchive = vi.fn(async () => false);
    const archiveWithUndo = vi.fn();
    const now = new Date("2026-12-10T00:00:00.000Z");

    useSessionStore.getState().initializeSession("srv", null as never, 1);
    useSessionStore.getState().setWorkspaces(
      "srv",
      new Map<string, WorkspaceDescriptor>([
        [
          "w1",
          {
            createdAt: null,
            lastUserMessageAt: null,
            id: "w1",
            projectId: "prj",
            projectDisplayName: "Repo",
            projectRootPath: "/repo",
            workspaceDirectory: "/repo/w1",
            projectKind: "git",
            workspaceKind: "local_checkout",
            name: "w1",
            status: "running",
            statusEnteredAt: null,
            archivingAt: null,
            diffStat: null,
            scripts: [],
          },
        ],
      ]),
    );
    useSessionStore.getState().setAgents(
      "srv",
      new Map<string, Agent>([
        [
          "a1",
          {
            serverId: "srv",
            id: "a1",
            provider: "codex",
            status: "running",
            turn: { phase: "open", turnId: "t1", startedAt: now, cancellationRequestId: null },
            createdAt: now,
            updatedAt: now,
            lastUserMessageAt: null,
            lastActivityAt: now,
            capabilities: {
              supportsStreaming: true,
              supportsSessionPersistence: true,
              supportsDynamicModes: false,
              supportsMcpServers: false,
              supportsReasoningStream: false,
              supportsToolInvocations: true,
            },
            currentModeId: null,
            availableModes: [],
            pendingPermissions: [],
            persistence: null,
            title: null,
            cwd: "/repo/w1",
            workspaceId: "w1",
            model: null,
            parentAgentId: null,
            labels: {},
          },
        ],
      ]),
    );

    try {
      const ok = await archiveSelectedWorkspaces({
        workspaces: [makeEntry({ workspaceId: "w1", workspaceKind: "local_checkout", name: "w1" })],
        toast,
        onArchiveStarted: vi.fn(),
        deps: {
          getClient: () => client,
          supportsUndo: () => true,
          readWorktreeRisk: vi.fn(),
          confirmRiskyBulkArchive,
          archiveWithUndo,
          archiveWithoutUndo: vi.fn(),
          hasActiveUndo: () => false,
          purgeWorkspaceState: vi.fn(),
          redirectActiveWorkspace: vi.fn(),
          ...SAVE_DEPS_OFF,
        },
      });

      expect(ok).toBe(false);
      expect(confirmRiskyBulkArchive).toHaveBeenCalledWith({
        totalCount: 1,
        riskyWorkspaces: [{ workspaceName: "w1", runningAgentCount: 1 }],
      });
      expect(archiveWithUndo).not.toHaveBeenCalled();
    } finally {
      useSessionStore.getState().clearSession("srv");
    }
  });

  it("routes a late failure from a superseded batch to fallbackErrorToast so a newer batch keeps its Undo", async () => {
    const client = createFakeClient();
    const sidebar = createFakeToast();
    const app = createFakeToast();

    const ok = await archiveSelectedWorkspaces({
      workspaces: [makeEntry({ workspaceId: "w1" })],
      toast: sidebar.toast,
      fallbackErrorToast: app.toast,
      onArchiveStarted: vi.fn(),
      deps: {
        getClient: () => client,
        supportsUndo: () => true,
        readWorktreeRisk: vi.fn(),
        confirmRiskyBulkArchive: vi.fn(),
        archiveWithUndo: async () => ({
          failures: [
            {
              workspace: { serverId: "srv", workspaceId: "w1" },
              error: new Error("Host timed out"),
            },
          ],
          // This batch's own undo window was closed when a newer batch superseded it.
          showPartialFailure: () => false,
        }),
        archiveWithoutUndo: vi.fn(),
        hasActiveUndo: () => true,
        purgeWorkspaceState: vi.fn(),
        redirectActiveWorkspace: vi.fn(),
        ...SAVE_DEPS_OFF,
      },
    });

    expect(ok).toBe(false);
    expect(sidebar.errors).toEqual([]);
    expect(app.errors).toEqual(["Host timed out"]);
  });
});
