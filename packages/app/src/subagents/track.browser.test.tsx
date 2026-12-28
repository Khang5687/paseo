import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AssistantFileLinkResolverProvider } from "@/assistant-file-links";
import {
  ComposerEditingSessionsProvider,
  WorkspaceComposerEditingSessionsProvider,
} from "@/composer/editing-session";
import { PaneProvider } from "@/panels/pane-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { SheetPaneHostProvider, type SheetPaneHost } from "@/screens/workspace/sheet-pane";
import { WorkspaceProvider, WorkspaceScreenModelProvider } from "@/workspace/context";
import { workspaceRef } from "@/workspace/ref";
import { createTestWorkspaceScreenModel } from "@/workspace/screen-model/testing";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { i18n } from "@/i18n/i18next";
import type { ProviderSubagentDescriptorPayload } from "@getpaseo/protocol/messages";
import { SubagentsTrack } from "./track";
import { toSubagentRow, type SubagentRow } from "./select";
import { useProviderSubagentStore } from "./provider-store";
import { testPane } from "@/test/pane";

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

const SERVER_ID = "server-1";
const OTHER_SERVER_ID = "server-2";
const WORKSPACE_ID = "workspace-here";
const PROJECT_ID = "project-app";
const WORKSPACE_REF = workspaceRef(SERVER_ID, WORKSPACE_ID);
const WORKSPACE_MODEL = createTestWorkspaceScreenModel(WORKSPACE_REF);
const SHEET_PANE_HOST: SheetPaneHost = {
  isWorkspaceFocused: true,
};
const noop = () => undefined;
const noSheet = () => null;
const PANE = testPane({
  workspace: WORKSPACE_REF,
  tabId: "agent_parent",
  target: { kind: "agent", agentId: "parent" },
});
const queryClient = new QueryClient();
const NO_OP_OPEN_FILE = () => undefined;
const CREATED_AT = new Date("2026-03-08T10:00:00.000Z");

function workspace(id: string, overrides: Partial<WorkspaceDescriptor> = {}): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id,
    projectId: PROJECT_ID,
    projectDisplayName: "app",
    projectCustomName: null,
    projectRootPath: "/work/app",
    workspaceDirectory: `/work/${id}`,
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
    ...overrides,
  };
}

function pullRequest(
  number: number,
  overrides: Record<string, unknown> = {},
): WorkspaceDescriptor["githubRuntime"] {
  return {
    featuresEnabled: true,
    pullRequest: {
      url: `https://github.com/acme/app/pull/${number}`,
      title: "Phase 2",
      state: "open",
      baseRefName: "main",
      headRefName: "phase-2",
      isMerged: false,
      checksStatus: "success",
      ...overrides,
    },
  } as WorkspaceDescriptor["githubRuntime"];
}

function row(
  id: string,
  workspaceId: string | undefined,
  title: string,
  serverId: string = SERVER_ID,
): SubagentRow {
  return {
    kind: "paseo",
    address: { serverId, agentId: id },
    id,
    provider: "claude",
    title,
    description: null,
    subtitle: null,
    status: "idle",
    workspaceId,
    turn: { phase: "idle", cancellationRequestId: null },
    requiresAttention: false,
    createdAt: CREATED_AT,
  };
}

function agentFor(subagent: SubagentRow): Agent {
  return {
    serverId: SERVER_ID,
    id: subagent.id,
    provider: "claude",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    lastUserMessageAt: null,
    lastActivityAt: CREATED_AT,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    runtimeInfo: undefined,
    lastUsage: undefined,
    lastError: null,
    title: subagent.title,
    cwd: "/work/app",
    model: null,
    thinkingOptionId: undefined,
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    archivedAt: null,
    parentAgentId: null,
    labels: {},
    projectPlacement: null,
  };
}

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

function seed(workspaces: WorkspaceDescriptor[], rows: SubagentRow[]): void {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null as unknown as DaemonClient);
  store.setWorkspaces(SERVER_ID, new Map(workspaces.map((entry) => [entry.id, entry])));
  store.setAgents(SERVER_ID, new Map(rows.map((entry) => [entry.id, agentFor(entry)])));
}

/** What a workspace screen provides around every pane: editing sessions, caches, file links. */
function WorkspaceEnvironment({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ComposerEditingSessionsProvider>
        <WorkspaceComposerEditingSessionsProvider workspaceKey={WORKSPACE_REF.key} tabIds={[]}>
          <AssistantFileLinkResolverProvider
            workspaceRoot="/work/app"
            onOpenWorkspaceFile={NO_OP_OPEN_FILE}
          >
            {children}
          </AssistantFileLinkResolverProvider>
        </WorkspaceComposerEditingSessionsProvider>
      </ComposerEditingSessionsProvider>
    </QueryClientProvider>
  );
}

function PaneEnvironment({ children }: { children: ReactNode }) {
  return (
    <WorkspaceProvider workspace={WORKSPACE_REF}>
      <WorkspaceScreenModelProvider model={WORKSPACE_MODEL}>
        <SheetPaneHostProvider value={SHEET_PANE_HOST}>
          <PaneProvider {...PANE}>{children}</PaneProvider>
        </SheetPaneHostProvider>
      </WorkspaceScreenModelProvider>
    </WorkspaceProvider>
  );
}

function providerRow(
  id: string,
  status: Extract<SubagentRow, { kind: "provider" }>["status"] = "completed",
  title = "Explore",
): Extract<SubagentRow, { kind: "provider" }> {
  return {
    kind: "provider",
    id,
    parentAgentId: "parent",
    provider: "claude",
    title,
    description: `Task ${id}`,
    subtitle: null,
    status,
    requiresAttention: status === "failed",
    createdAt: CREATED_AT,
  };
}

function mountTrack(
  rows: SubagentRow[],
  handlers: {
    onOpenSubagent?: () => void;
    onArchiveProviderSubagent?: (parentAgentId: string, subagentId: string) => void;
    onArchiveFinished?: () => void;
  } = {},
): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const node: ReactNode = (
    <CoreRegistriesProvider>
      <WorkspaceEnvironment>
        <PaneEnvironment>
          <SubagentsTrack
            serverId={SERVER_ID}
            workspaceId={WORKSPACE_ID}
            rows={rows}
            onOpenSubagent={handlers.onOpenSubagent ?? noop}
            onOpenProviderSubagent={noop}
            sheetTabFor={noSheet}
            onArchiveSubagent={noop}
            onArchiveProviderSubagent={handlers.onArchiveProviderSubagent}
            onArchiveFinished={handlers.onArchiveFinished}
          />
        </PaneEnvironment>
      </WorkspaceEnvironment>
    </CoreRegistriesProvider>
  );
  act(() => root.render(node));
  mounted.push({ root, container });
  return container;
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  useSessionStore.getState().clearSession(SERVER_ID);
  useSessionStore.getState().clearSession(OTHER_SERVER_ID);
  useProviderSubagentStore.setState({
    descriptors: new Map(),
    hiddenFromTrack: new Set(),
    pendingArchivedIds: new Set(),
    trackedParents: new Map(),
  });
  vi.restoreAllMocks();
});

function click(element: Element): void {
  act(() => {
    (element as HTMLElement).click();
  });
}

function byTestId(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function openPanel(): void {
  const pill = byTestId("subagents-track-header");
  if (!pill) throw new Error("subagents pill did not render");
  click(pill);
}

function isPanelOpen(): boolean {
  return byTestId("subagents-track-header")?.getAttribute("aria-expanded") === "true";
}

function metaText(id: string): string | null {
  return byTestId(`subagents-track-row-meta-${id}`)?.textContent ?? null;
}

describe("subagent rows in another workspace", () => {
  it("draws the same row as before for a child in this workspace", () => {
    const here = row("same", WORKSPACE_ID, "Same workspace");
    seed([workspace(WORKSPACE_ID)], [here]);
    mountTrack([here]);
    openPanel();

    expect(byTestId("subagents-track-row-same")).not.toBeNull();
    expect(byTestId("subagents-track-row-meta-same")).toBeNull();
  });

  it("leaves a git worktree in this project with no change request and no diff at two lines", () => {
    const elsewhere = row("far", "workspace-far", "Quiet");
    seed(
      [
        workspace(WORKSPACE_ID),
        workspace("workspace-far", { gitRuntime: { currentBranch: "quiet-branch" } }),
      ],
      [elsewhere],
    );
    mountTrack([elsewhere]);
    openPanel();

    expect(byTestId("subagents-track-row-far")).not.toBeNull();
    expect(byTestId("subagents-track-row-meta-far")).toBeNull();
    expect(byTestId("subagents-track-row-far")?.textContent).not.toContain("quiet-branch");
  });

  it("names the change request, checks and diff of an open change request, and not the branch", () => {
    const elsewhere = row("far", "workspace-far", "Phase 2");
    seed(
      [
        workspace(WORKSPACE_ID),
        workspace("workspace-far", {
          gitRuntime: { currentBranch: "shell-layout-phase-2" },
          githubRuntime: pullRequest(12514),
          forge: "github",
          diffStat: { additions: 214, deletions: 38 },
        }),
      ],
      [elsewhere],
    );
    mountTrack([elsewhere]);
    openPanel();

    expect(metaText("far")).toBe("12514passed+214-38");
  });

  it("says Merged for a merged change request and keeps its checks", () => {
    const elsewhere = row("far", "workspace-far", "Phase 2");
    seed(
      [
        workspace(WORKSPACE_ID),
        workspace("workspace-far", {
          gitRuntime: { currentBranch: "phase-2" },
          githubRuntime: pullRequest(12481, { state: "merged", isMerged: true }),
        }),
      ],
      [elsewhere],
    );
    mountTrack([elsewhere]);
    openPanel();

    expect(metaText("far")).toBe("12481 Mergedpassed");
  });

  it("shows the diff alone when there is no change request", () => {
    const elsewhere = row("far", "workspace-far", "Density");
    seed(
      [
        workspace(WORKSPACE_ID),
        workspace("workspace-far", {
          gitRuntime: { currentBranch: "density-tokens" },
          diffStat: { additions: 86, deletions: 12 },
        }),
      ],
      [elsewhere],
    );
    mountTrack([elsewhere]);
    openPanel();

    expect(metaText("far")).toBe("+86-12");
    expect(document.querySelector('[role="link"]')).toBeNull();
  });

  it("names a folder that is not a git repository", () => {
    const elsewhere = row("far", "workspace-far", "Notes");
    seed(
      [
        workspace(WORKSPACE_ID),
        workspace("workspace-far", { name: "research-notes", workspaceKind: "directory" }),
      ],
      [elsewhere],
    );
    mountTrack([elsewhere]);
    openPanel();

    expect(metaText("far")).toBe("research-notes");
  });

  it("leads with the project when the child belongs to another project", () => {
    const elsewhere = row("far", "workspace-far", "Plugins");
    seed(
      [
        workspace(WORKSPACE_ID),
        workspace("workspace-far", {
          projectId: "project-plugins",
          projectDisplayName: "plugins",
          gitRuntime: { currentBranch: "sdk-peer-range" },
        }),
      ],
      [elsewhere],
    );
    mountTrack([elsewhere]);
    openPanel();

    expect(metaText("far")).toBe("plugins");
  });

  it("names the host of a child on another host even when no host badge is configured", () => {
    const remote = row("remote", "workspace-remote", "Phase 2", OTHER_SERVER_ID);
    seed([workspace(WORKSPACE_ID)], [remote]);
    const store = useSessionStore.getState();
    store.initializeSession(OTHER_SERVER_ID, null as unknown as DaemonClient);
    store.setWorkspaces(
      OTHER_SERVER_ID,
      new Map([
        [
          "workspace-remote",
          workspace("workspace-remote", { gitRuntime: { currentBranch: "phase-2" } }),
        ],
      ]),
    );
    mountTrack([remote]);
    openPanel();

    expect(metaText("remote")).toBe(`${OTHER_SERVER_ID}app`);
  });

  it("keeps the change request on the line when the host name is very long", () => {
    const longHost = `host-${"x".repeat(120)}`;
    const remote = row("remote", "workspace-remote", "Phase 2", longHost);
    seed([workspace(WORKSPACE_ID)], [remote]);
    const store = useSessionStore.getState();
    store.initializeSession(longHost, null as unknown as DaemonClient);
    store.setWorkspaces(
      longHost,
      new Map([
        [
          "workspace-remote",
          workspace("workspace-remote", {
            gitRuntime: { currentBranch: "phase-2" },
            githubRuntime: pullRequest(12514),
            forge: "github",
          }),
        ],
      ]),
    );
    mountTrack([remote]);
    openPanel();

    const meta = byTestId("subagents-track-row-meta-remote");
    const link = meta?.querySelector('[role="link"]');
    expect(link).not.toBeNull();
    expect(link!.getBoundingClientRect().right).toBeLessThanOrEqual(
      meta!.getBoundingClientRect().right,
    );
    useSessionStore.getState().clearSession(longHost);
  });

  it("keeps today's row when the client does not know the workspace", () => {
    const elsewhere = row("far", "workspace-archived", "Gone");
    seed([workspace(WORKSPACE_ID)], [elsewhere]);
    mountTrack([elsewhere]);
    openPanel();

    expect(byTestId("subagents-track-row-far")).not.toBeNull();
    expect(byTestId("subagents-track-row-meta-far")).toBeNull();
  });

  it("keeps today's row when the daemon sends no workspace id", () => {
    const old = row("old", undefined, "From an old daemon");
    seed([workspace(WORKSPACE_ID)], [old]);
    mountTrack([old]);
    openPanel();

    expect(byTestId("subagents-track-row-old")).not.toBeNull();
    expect(byTestId("subagents-track-row-meta-old")).toBeNull();
  });
});

describe("the change request link on a subagent row", () => {
  function seedOpenChangeRequest(): SubagentRow {
    const elsewhere = row("far", "workspace-far", "Phase 2");
    seed(
      [
        workspace(WORKSPACE_ID),
        workspace("workspace-far", {
          gitRuntime: { currentBranch: "phase-2" },
          githubRuntime: pullRequest(12514),
          forge: "github",
        }),
      ],
      [elsewhere],
    );
    return elsewhere;
  }

  it("opens the change request and leaves the panel and the subagent alone", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const onOpenSubagent = vi.fn();
    mountTrack([seedOpenChangeRequest()], { onOpenSubagent });
    openPanel();

    const link = document.querySelector('[role="link"]');
    expect(link).not.toBeNull();
    click(link as Element);

    expect(open).toHaveBeenCalledWith(
      "https://github.com/acme/app/pull/12514",
      "_blank",
      "noopener,noreferrer",
    );
    expect(onOpenSubagent).not.toHaveBeenCalled();
    expect(isPanelOpen()).toBe(true);
  });

  it("still opens the subagent when the rest of the row is chosen", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const onOpenSubagent = vi.fn();
    mountTrack([seedOpenChangeRequest()], { onOpenSubagent });
    openPanel();

    click(byTestId("subagents-track-row-far") as Element);

    expect(onOpenSubagent).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });
});

describe("provider subagent row hover archive and archive finished popover close", () => {
  it("renders per-row hover Archive on finished provider rows without confirm or detach, and hides it on running provider rows", () => {
    const confirmSpy = vi.spyOn(window, "confirm");
    const onArchiveProviderSubagent = vi.fn();
    const finished = providerRow("prov-done", "completed");
    const running = providerRow("prov-run", "running");
    seed([workspace(WORKSPACE_ID)], []);
    mountTrack([finished, running], { onArchiveProviderSubagent });
    openPanel();

    const finishedArchive = byTestId("subagents-track-archive-prov-done");
    expect(finishedArchive).not.toBeNull();
    expect(byTestId("subagents-track-detach-prov-done")).toBeNull();
    expect(byTestId("subagents-track-archive-prov-run")).toBeNull();

    click(finishedArchive as Element);

    expect(onArchiveProviderSubagent).toHaveBeenCalledWith("parent", "prov-done");
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("closes the popover immediately on Archive finished when zero rows remain, and keeps it open when running rows remain", () => {
    const onArchiveFinished = vi.fn();
    const finishedOnly = [providerRow("prov-done", "completed")];
    seed([workspace(WORKSPACE_ID)], []);
    mountTrack(finishedOnly, { onArchiveFinished });
    openPanel();
    expect(isPanelOpen()).toBe(true);

    click(byTestId("subagents-track-archive-finished") as Element);

    expect(onArchiveFinished).toHaveBeenCalledTimes(1);
    expect(isPanelOpen()).toBe(false);
    expect(byTestId("subagents-track-archive-progress")).toBeNull();
  });

  it("keeps the popover open on Archive finished when running rows remain", () => {
    const onArchiveFinished = vi.fn();
    const mixed = [providerRow("prov-done", "completed"), providerRow("prov-run", "running")];
    seed([workspace(WORKSPACE_ID)], []);
    mountTrack(mixed, { onArchiveFinished });
    openPanel();
    expect(isPanelOpen()).toBe(true);

    click(byTestId("subagents-track-archive-finished") as Element);

    expect(onArchiveFinished).toHaveBeenCalledTimes(1);
    expect(isPanelOpen()).toBe(true);
  });
});

describe("a row says how many subagents its own subagent has", () => {
  const ALL_FEATURES = {
    providerSubagents: true,
    providerSubagentNesting: true,
    providerSubagentArchive: true,
    providerSubagentsStoredOnly: true,
  };

  beforeAll(async () => {
    if (!i18n.isInitialized) await i18n.init();
    await i18n.changeLanguage("en");
  });

  /** A host with these agents, and a client that answers with these in-process subagents. */
  function host(
    serverId: string,
    agents: Agent[],
    options: {
      features?: Record<string, boolean>;
      inProcess?: Record<string, ProviderSubagentDescriptorPayload[]>;
    } = {},
  ) {
    const list = vi.fn(async (parentAgentId: string, _options?: { storedOnly?: boolean }) => ({
      requestId: "request",
      parentAgentId,
      subagents: options.inProcess?.[parentAgentId] ?? [],
      error: null,
    }));
    const store = useSessionStore.getState();
    store.initializeSession(serverId, { listProviderSubagents: list } as unknown as DaemonClient);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: null,
      features: options.features ?? ALL_FEATURES,
    } as Parameters<typeof store.updateSessionServerInfo>[1]);
    store.setAgents(serverId, new Map(agents.map((entry) => [entry.id, entry])));
    return list;
  }

  function agent(
    id: string,
    parentAgentId: string,
    overrides: Partial<Agent> = {},
    parentServerId = SERVER_ID,
  ): Agent {
    const { serverId = SERVER_ID, status = "idle" } = overrides;
    return {
      ...agentFor(row(id, WORKSPACE_ID, `Agent ${id}`)),
      workspaceId: WORKSPACE_ID,
      serverId,
      status,
      turn:
        status === "running"
          ? { phase: "open", turnId: null, startedAt: null, cancellationRequestId: null }
          : { phase: "idle", cancellationRequestId: null },
      parentAgentId: parentServerId === serverId ? parentAgentId : null,
      labels: {
        "paseo.parent-agent-id": parentAgentId,
        "paseo.parent-server-id": parentServerId,
      },
      ...overrides,
    };
  }

  function inProcess(
    id: string,
    parentAgentId: string,
    overrides: Partial<ProviderSubagentDescriptorPayload> = {},
  ): ProviderSubagentDescriptorPayload {
    return {
      id,
      parentAgentId,
      provider: "claude",
      title: "Explore",
      description: `Task ${id}`,
      status: "completed",
      createdAt: "2026-03-08T10:01:00.000Z",
      updatedAt: "2026-03-08T10:02:00.000Z",
      toolCallId: null,
      ...overrides,
    };
  }

  function line(id: string): string | null {
    return byTestId(`subagents-track-row-facts-${id}`)?.textContent ?? null;
  }

  async function settle(): Promise<void> {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
  }

  it("counts none, one and many, working and done, and only the direct ones", () => {
    const rows = ["none", "one", "one-works", "mixed", "all-work"].map((id) => agent(id, "parent"));
    host(SERVER_ID, [
      ...rows,
      agent("a", "one"),
      agent("a-child", "a"),
      agent("b", "one-works", { status: "running" }),
      agent("c", "mixed", { status: "running" }),
      agent("d", "mixed", { status: "running" }),
      agent("e", "mixed"),
      agent("f", "all-work", { status: "running" }),
      agent("g", "all-work", { status: "running" }),
    ]);
    mountTrack(rows.map(toSubagentRow));
    openPanel();

    expect(line("none")).toBeNull();
    expect(line("one")).toBe("1 subagent");
    expect(line("one-works")).toBe("1 subagent working");
    expect(line("mixed")).toBe("3 subagents, 2 working");
    expect(line("all-work")).toBe("2 subagents working");
  });

  it("stands before the model and the other facts", () => {
    const rows = [agent("here", "parent", { model: "opus" })];
    host(SERVER_ID, [...rows, agent("a", "here")]);
    mountTrack(rows.map(toSubagentRow));
    openPanel();

    expect(line("here")).toMatch(/^1 subagent · opus/i);
  });

  it("counts across hosts, for a row on either of them", () => {
    const here = agent("here", "parent");
    const there = agent("there", "parent", { serverId: OTHER_SERVER_ID });
    host(SERVER_ID, [here, agent("a", "there", {}, OTHER_SERVER_ID)]);
    host(OTHER_SERVER_ID, [
      there,
      agent("b", "here", { serverId: OTHER_SERVER_ID, status: "running" }),
      agent("c", "there", { serverId: OTHER_SERVER_ID }, OTHER_SERVER_ID),
    ]);
    mountTrack([here, there].map(toSubagentRow));
    openPanel();

    expect(line("here")).toBe("1 subagent working");
    expect(byTestId("subagents-track-row-there")?.textContent).toContain("2 subagents");
  });

  it("leaves out hidden and archived subagents", () => {
    const rows = [agent("here", "parent"), agent("quiet", "parent")];
    host(SERVER_ID, [
      ...rows,
      agent("a", "here"),
      agent("hidden", "here", { background: true, status: "running" }),
      agent("old", "here", { archivedAt: CREATED_AT }),
      agent("hidden-too", "quiet", { background: true }),
    ]);
    mountTrack(rows.map(toSubagentRow));
    openPanel();

    expect(line("here")).toBe("1 subagent");
    expect(line("quiet")).toBeNull();
  });

  it("asks once per row for what a program runs inside itself, then follows it live", async () => {
    const rows = [agent("here", "parent"), agent("closed", "parent", { status: "closed" })];
    const list = host(SERVER_ID, [...rows, agent("a", "here")], {
      inProcess: {
        here: [inProcess("x", "here", { status: "running" }), inProcess("y", "here")],
        closed: [inProcess("z", "closed")],
      },
    });
    mountTrack(rows.map(toSubagentRow));
    await settle();
    expect(list).not.toHaveBeenCalled();

    openPanel();
    await vi.waitFor(() => {
      expect(line("here")).toBe("3 subagents, 1 working");
      expect(line("closed")).toBe("1 subagent");
    });
    // Stored only: a plain request starts the program of an agent whose history the host lacks.
    expect(list.mock.calls).toEqual([
      ["here", { storedOnly: true }],
      ["closed", { storedOnly: true }],
    ]);

    act(() =>
      useProviderSubagentStore
        .getState()
        .applyUpdate(SERVER_ID, { kind: "upsert", subagent: inProcess("x", "here") }),
    );
    expect(line("here")).toBe("3 subagents");

    openPanel();
    expect(isPanelOpen()).toBe(false);
    openPanel();
    await settle();
    expect(line("here")).toBe("3 subagents");
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("asks again when the first request failed and the list is opened again", async () => {
    const rows = [agent("here", "parent")];
    const list = host(SERVER_ID, rows, { inProcess: { here: [inProcess("x", "here")] } });
    list.mockRejectedValueOnce(new Error("Request timed out"));
    mountTrack(rows.map(toSubagentRow));
    openPanel();
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    await settle();
    expect(line("here")).toBeNull();

    openPanel();
    openPanel();
    await vi.waitFor(() => expect(line("here")).toBe("1 subagent"));
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("counts what it knows on an older host and asks for nothing that host cannot give", async () => {
    const rows = [agent("here", "parent"), agent("empty", "parent")];
    const list = host(SERVER_ID, [...rows, agent("a", "here")], { features: {} });
    mountTrack(rows.map(toSubagentRow));
    openPanel();
    await settle();

    expect(line("here")).toBe("1 subagent");
    expect(line("empty")).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });

  it("does not ask an older host about a closed agent, which would start its program", async () => {
    const rows = [agent("here", "parent"), agent("closed", "parent", { status: "closed" })];
    const list = host(SERVER_ID, rows, {
      features: {
        providerSubagents: true,
        providerSubagentNesting: true,
        providerSubagentArchive: true,
      },
    });
    mountTrack(rows.map(toSubagentRow));
    openPanel();
    await vi.waitFor(() => expect(list).toHaveBeenCalled());
    await settle();

    expect(list.mock.calls).toEqual([["here"]]);
  });

  it.each([
    { nesting: true, expected: "2 subagents, 1 working · Explore" },
    { nesting: false, expected: "Explore" },
  ])("counts a program's nested subagents when nesting is $nesting", ({ nesting, expected }) => {
    host(SERVER_ID, [agent("parent", "root")], {
      features: { ...ALL_FEATURES, providerSubagentNesting: nesting },
    });
    useProviderSubagentStore
      .getState()
      .replaceList(SERVER_ID, "parent", [
        inProcess("top", "parent"),
        inProcess("n1", "parent", { parentSubagentId: "top", status: "running" }),
        inProcess("n2", "parent", { parentSubagentId: "top" }),
        inProcess("n3", "parent", { parentSubagentId: "n1" }),
      ]);
    mountTrack([providerRow("top")]);
    openPanel();

    expect(line("top")).toBe(expected);
  });
});
