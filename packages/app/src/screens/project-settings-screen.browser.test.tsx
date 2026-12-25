import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PortalProvider } from "@gorhom/portal";
import { NavigationContext } from "expo-router/react-navigation";
import { I18nextProvider } from "react-i18next";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ToastProvider } from "@/contexts/toast-context";
import { i18n } from "@/i18n/i18next";
import ProjectSettingsScreen from "@/screens/project-settings-screen";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { seedSessionWorkspaces } from "@/test/seed-session";
import {
  clearProjectSession,
  createFakeClient,
  PROJECT_ID,
  REPO_ROOT,
  SEEDED_PROJECT,
  seedProjectSession,
  SERVER_ID,
} from "@/test/project-settings-host";

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

const TEST_NAVIGATION = {
  isFocused: () => true,
  addListener: () => () => {},
} as never;

function ViewportProviders({ children }: { children: ReactNode }) {
  return (
    <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
      <ViewportProvider>
        <CompactViewportContext.Provider value={true}>
          <PortalProvider>{children}</PortalProvider>
        </CompactViewportContext.Provider>
      </ViewportProvider>
    </SafeAreaInsetsContext.Provider>
  );
}

function Providers({ queryClient, children }: { queryClient: QueryClient; children: ReactNode }) {
  return (
    <NavigationContext.Provider value={TEST_NAVIGATION}>
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ToastProvider>
            <ViewportProviders>{children}</ViewportProviders>
          </ToastProvider>
        </I18nextProvider>
      </QueryClientProvider>
    </NavigationContext.Provider>
  );
}

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  clearProjectSession();
});

async function mountProjectSettings(options?: {
  removeProjectImpl?: (projectId: string) => Promise<{ removedWorkspaceIds: string[] }>;
  projectRemoveSupported?: boolean;
}) {
  await page.viewport(390, 844);
  const { client, removeProject } = createFakeClient({
    removeProjectImpl: options?.removeProjectImpl,
  });
  seedProjectSession({ client, projectRemoveSupported: options?.projectRemoveSupported });
  const onBackToProjects = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <Providers queryClient={queryClient}>
        <ProjectSettingsScreen
          serverId={SERVER_ID}
          projectId={PROJECT_ID}
          onBackToProjects={onBackToProjects}
        />
      </Providers>,
    );
  });
  mounted.push({ root, container });
  await expect
    .poll(() => container.querySelector('[data-testid="project-settings-remove-button"]'))
    .not.toBeNull();
  return {
    container,
    removeProject,
    onBackToProjects,
    unmount: () => {
      act(() => root.unmount());
    },
    renderWithProject: (nextProjectId: string) => {
      act(() => {
        root.render(
          <Providers queryClient={queryClient}>
            <ProjectSettingsScreen
              serverId={SERVER_ID}
              projectId={nextProjectId}
              onBackToProjects={onBackToProjects}
            />
          </Providers>,
        );
      });
    },
  };
}

describe("ProjectSettingsScreen remove project", () => {
  it("asks for confirmation and leaves project intact when canceled", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { container, removeProject, onBackToProjects } = await mountProjectSettings();

    const removeButton = container.querySelector<HTMLElement>(
      '[data-testid="project-settings-remove-button"]',
    )!;
    await act(async () => {
      removeButton.click();
    });

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy.mock.calls[0]?.[0]).toContain("Remove project?");
    expect(confirmSpy.mock.calls[0]?.[0]).not.toContain("from the sidebar");
    expect(removeProject).not.toHaveBeenCalled();
    expect(onBackToProjects).not.toHaveBeenCalled();
  });

  it("includes active workspace and running agent counts in the remove confirmation", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { container, removeProject } = await mountProjectSettings();
    const now = new Date("2026-12-10T00:00:00.000Z");

    act(() => {
      const workspace: WorkspaceDescriptor = {
        createdAt: null,
        lastUserMessageAt: null,
        id: "ws-settings-1",
        projectId: PROJECT_ID,
        projectDisplayName: "paseo",
        projectRootPath: REPO_ROOT,
        workspaceDirectory: `${REPO_ROOT}/ws-settings-1`,
        projectKind: "git",
        workspaceKind: "local_checkout",
        name: "main",
        status: "running",
        statusEnteredAt: null,
        archivingAt: null,
        diffStat: null,
        scripts: [],
      };
      const runningAgent: Agent = {
        serverId: SERVER_ID,
        id: "agent-settings-1",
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
        cwd: workspace.workspaceDirectory,
        workspaceId: workspace.id,
        model: null,
        parentAgentId: null,
        labels: {},
      };
      seedSessionWorkspaces(SERVER_ID, new Map([[workspace.id, workspace]]), [SEEDED_PROJECT]);
      useSessionStore.getState().setAgents(SERVER_ID, new Map([[runningAgent.id, runningAgent]]));
    });

    const removeButton = container.querySelector<HTMLElement>(
      '[data-testid="project-settings-remove-button"]',
    )!;
    await act(async () => {
      removeButton.click();
    });

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy.mock.calls[0]?.[0]).toContain("1 workspace");
    expect(confirmSpy.mock.calls[0]?.[0]).toContain("stop 1 running agent");
    expect(removeProject).not.toHaveBeenCalled();
  });

  it("removes the project and navigates back to projects when confirmed, without flashing NoProject", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let resolveRemove!: (value: { removedWorkspaceIds: string[] }) => void;
    const { container, removeProject, onBackToProjects } = await mountProjectSettings({
      removeProjectImpl: () =>
        new Promise((resolve) => {
          resolveRemove = resolve;
        }),
    });

    const removeButton = container.querySelector<HTMLElement>(
      '[data-testid="project-settings-remove-button"]',
    )!;
    await act(async () => {
      removeButton.click();
    });

    expect(removeProject).toHaveBeenCalledWith(PROJECT_ID);
    expect(onBackToProjects).not.toHaveBeenCalled();

    // Simulate host pushing project removal before RPC response resolves.
    act(() => {
      useSessionStore.getState().setProjects(SERVER_ID, []);
    });
    expect(container.textContent).not.toContain("This project isn't editable on this host.");

    await act(async () => {
      resolveRemove({ removedWorkspaceIds: [] });
    });

    await expect.poll(() => onBackToProjects.mock.calls.length).toBe(1);
  });

  it("shows an error toast and stays on Project Settings when the host does not support projectRemove", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { container, removeProject, onBackToProjects } = await mountProjectSettings({
      projectRemoveSupported: false,
    });

    const removeButton = container.querySelector<HTMLElement>(
      '[data-testid="project-settings-remove-button"]',
    )!;
    await act(async () => {
      removeButton.click();
    });

    expect(removeProject).not.toHaveBeenCalled();
    expect(onBackToProjects).not.toHaveBeenCalled();
    await expect
      .poll(() => document.body.textContent)
      .toContain("Update the host to remove projects.");
  });

  it("shows an error toast and stays on Project Settings when removal fails", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { container, removeProject, onBackToProjects } = await mountProjectSettings({
      removeProjectImpl: async () => {
        throw new Error("Boom");
      },
    });

    const removeButton = container.querySelector<HTMLElement>(
      '[data-testid="project-settings-remove-button"]',
    )!;
    await act(async () => {
      removeButton.click();
    });

    expect(removeProject).toHaveBeenCalledWith(PROJECT_ID);
    expect(onBackToProjects).not.toHaveBeenCalled();
    await expect.poll(() => document.body.textContent).toContain("Boom");
  });

  it("skips navigation when the user leaves Project Settings before removal completes", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let resolveRemove!: (value: { removedWorkspaceIds: string[] }) => void;
    const { container, removeProject, onBackToProjects, unmount } = await mountProjectSettings({
      removeProjectImpl: () =>
        new Promise((resolve) => {
          resolveRemove = resolve;
        }),
    });

    const removeButton = container.querySelector<HTMLElement>(
      '[data-testid="project-settings-remove-button"]',
    )!;
    await act(async () => {
      removeButton.click();
    });
    expect(removeProject).toHaveBeenCalledWith(PROJECT_ID);

    unmount();
    await act(async () => {
      resolveRemove({ removedWorkspaceIds: [] });
    });

    expect(onBackToProjects).not.toHaveBeenCalled();
  });

  it("skips navigation when switching to another project before removal completes", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let resolveRemove!: (value: { removedWorkspaceIds: string[] }) => void;
    const { container, removeProject, onBackToProjects, renderWithProject } =
      await mountProjectSettings({
        removeProjectImpl: () =>
          new Promise((resolve) => {
            resolveRemove = resolve;
          }),
      });

    const removeButton = container.querySelector<HTMLElement>(
      '[data-testid="project-settings-remove-button"]',
    )!;
    await act(async () => {
      removeButton.click();
    });
    expect(removeProject).toHaveBeenCalledWith(PROJECT_ID);

    renderWithProject("prj-other");
    await act(async () => {
      resolveRemove({ removedWorkspaceIds: [] });
    });

    expect(onBackToProjects).not.toHaveBeenCalled();
  });
});
