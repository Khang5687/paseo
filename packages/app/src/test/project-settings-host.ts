import { act } from "react";
import { vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import { getHostRuntimeStore, type HostRuntimeController } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { seedSessionWorkspaces } from "@/test/seed-session";
import type { HostProfile } from "@/types/host-connection";

export const SERVER_ID = "srv-project-settings";
export const PROJECT_ID = "prj-settings-1";
export const REPO_ROOT = "/repo/paseo";

function makeHost(): HostProfile {
  const now = "2026-12-10T00:00:00.000Z";
  return {
    serverId: SERVER_ID,
    label: "Local",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: now,
    updatedAt: now,
  };
}

export const SEEDED_PROJECT = {
  projectId: PROJECT_ID,
  projectKey: PROJECT_ID,
  projectDisplayName: "paseo",
  projectCustomName: null,
  projectRootPath: REPO_ROOT,
  projectKind: "git" as const,
};

export function createFakeClient(options?: {
  readProjectConfigImpl?: () => Promise<unknown>;
  removeProjectImpl?: (projectId: string) => Promise<{ removedWorkspaceIds: string[] }>;
}): {
  client: DaemonClient;
  removeProject: ReturnType<typeof vi.fn>;
} {
  const removeProject = vi.fn(
    options?.removeProjectImpl ?? (async () => ({ removedWorkspaceIds: [] })),
  );
  const client = {
    isConnected: true,
    getLastServerInfoMessage: () => null,
    supportsBackgroundWorkspaces: () => false,
    on: () => () => {},
    subscribeRawMessages: () => () => {},
    observeEvents: () => ({ subscribe: () => () => {}, release: async () => {} }),
    listLabels: async () => ({ labels: [] }),
    listProjects: async () => ({ projects: [SEEDED_PROJECT] }),
    listWorkspaces: async () => ({ workspaces: [] }),
    fetchWorkspaces: async () => ({ workspaces: [] }),
    fetchAgents: async () => ({ agents: [] }),
    readProjectConfig: vi.fn(
      options?.readProjectConfigImpl ??
        (async () => ({
          ok: true,
          requestId: "req-1",
          repoRoot: REPO_ROOT,
          config: {},
          revision: { mtimeMs: 1, size: 2 },
        })),
    ),
    writeProjectConfig: vi.fn(),
    removeProject,
  } as unknown as DaemonClient;
  return { client, removeProject };
}

export function seedProjectSession(input: {
  client: DaemonClient;
  projectRemoveSupported?: boolean;
}): void {
  const runtime = getHostRuntimeStore() as unknown as {
    setHostsAndSync: (hosts: HostProfile[]) => void;
    acceptProjectSnapshot: (serverId: string, project: typeof SEEDED_PROJECT) => void;
    controllers: Map<string, HostRuntimeController>;
  };
  act(() => {
    runtime.setHostsAndSync([makeHost()]);
    const controller = runtime.controllers.get(SERVER_ID) as unknown as {
      updateSnapshot: (patch: Record<string, unknown>) => void;
    };
    controller?.updateSnapshot({
      connectionStatus: "online",
      client: input.client,
    });
    useSessionStore.getState().initializeSession(SERVER_ID, input.client, 1);
    useSessionStore.getState().updateSessionServerInfo(SERVER_ID, {
      serverId: SERVER_ID,
      hostname: "localhost",
      version: "0.20.3",
      features: {
        projectRemove: input.projectRemoveSupported ?? true,
      },
    });
    runtime.acceptProjectSnapshot(SERVER_ID, SEEDED_PROJECT);
    seedSessionWorkspaces(SERVER_ID, new Map(), [SEEDED_PROJECT]);
  });
}

export function setProjectHostStatus(connectionStatus: "online" | "offline"): void {
  const runtime = getHostRuntimeStore() as unknown as {
    controllers: Map<string, { updateSnapshot: (patch: Record<string, unknown>) => void }>;
  };
  act(() => runtime.controllers.get(SERVER_ID)?.updateSnapshot({ connectionStatus }));
}

export function clearProjectSession(): void {
  const runtime = getHostRuntimeStore() as unknown as {
    setHostsAndSync: (hosts: HostProfile[]) => void;
  };
  act(() => {
    runtime.setHostsAndSync([]);
    useSessionStore.getState().clearSession(SERVER_ID);
  });
}
