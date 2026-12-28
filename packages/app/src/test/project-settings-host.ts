import { act } from "react";
import { expect, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { queryClient } from "@/data/query-client";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { createConnectedHostClient, createHostConnection } from "@/test/connected-host";
import { seedSessionWorkspaces } from "@/test/seed-session";

export const SERVER_ID = "srv-project-settings";
export const PROJECT_ID = "prj-settings-1";
export const REPO_ROOT = "/repo/paseo";

export const SEEDED_PROJECT = {
  projectId: PROJECT_ID,
  projectKey: PROJECT_ID,
  projectDisplayName: "paseo",
  projectCustomName: null,
  projectRootPath: REPO_ROOT,
  projectKind: "git" as const,
};

export function createFakeClient(options?: {
  connection?: ReturnType<typeof createHostConnection>;
  projectRemoveSupported?: boolean;
  readProjectConfigImpl?: DaemonClient["readProjectConfig"];
  writeProjectConfigImpl?: DaemonClient["writeProjectConfig"];
  removeProjectImpl?: (projectId: string) => Promise<{ removedWorkspaceIds: string[] }>;
}): {
  connection: ReturnType<typeof createHostConnection>;
  client: DaemonClient;
  readProjectConfig: ReturnType<typeof vi.fn<DaemonClient["readProjectConfig"]>>;
  removeProject: ReturnType<typeof vi.fn<DaemonClient["removeProject"]>>;
  renameProject: ReturnType<typeof vi.fn<DaemonClient["renameProject"]>>;
  writeProjectConfig: ReturnType<typeof vi.fn<DaemonClient["writeProjectConfig"]>>;
} {
  const connection = options?.connection ?? createHostConnection();
  const removeProject = vi.fn<DaemonClient["removeProject"]>(
    options?.removeProjectImpl ?? (async () => ({ removedWorkspaceIds: [] })),
  );
  const renameProject = vi.fn<DaemonClient["renameProject"]>(async (_projectId, customName) => ({
    customName,
  }));
  const readProjectConfig = vi.fn<DaemonClient["readProjectConfig"]>(
    options?.readProjectConfigImpl ??
      (async () => ({
        ok: true,
        requestId: "req-1",
        repoRoot: REPO_ROOT,
        config: {},
        revision: { mtimeMs: 1, size: 2 },
      })),
  );
  const writeProjectConfig = vi.fn<DaemonClient["writeProjectConfig"]>(
    options?.writeProjectConfigImpl ??
      (async (input) => ({
        ok: true,
        requestId: "write-1",
        repoRoot: REPO_ROOT,
        config: input.config,
        revision: { mtimeMs: 2, size: 3 },
      })),
  );
  const client = createConnectedHostClient({
    serverId: SERVER_ID,
    connection,
    features: {
      projectRemove: options?.projectRemoveSupported ?? true,
    },
    answers: {
      listProjects: async () => ({
        requestId: "projects",
        projects: [SEEDED_PROJECT],
        sync: { generation: "g", headSeq: 1, mode: "snapshot" as const, removals: [] },
      }),
      readProjectConfig,
      writeProjectConfig,
      renameProject,
      removeProject,
    },
  });
  return {
    connection,
    client,
    readProjectConfig,
    removeProject,
    renameProject,
    writeProjectConfig,
  };
}

export async function seedProjectSession(input: {
  client: DaemonClient;
  projectRemoveSupported?: boolean;
}): Promise<void> {
  const runtime = getHostRuntimeStore();
  await runtime.upsertDirectConnection({
    serverId: SERVER_ID,
    endpoint: "127.0.0.1:1",
    existingClient: input.client,
  });
  await expect.poll(() => runtime.getSnapshot(SERVER_ID)?.connectionStatus).toBe("online");
  act(() => {
    useSessionStore.getState().updateSessionServerInfo(SERVER_ID, {
      serverId: SERVER_ID,
      hostname: "localhost",
      version: "0.23.0",
      features: {
        projectRemove: input.projectRemoveSupported ?? true,
      },
    });
    runtime.acceptProjectSnapshot(SERVER_ID, SEEDED_PROJECT);
    seedSessionWorkspaces(SERVER_ID, new Map(), [SEEDED_PROJECT]);
  });
}

export async function clearProjectSession(): Promise<void> {
  await getHostRuntimeStore().removeHost(SERVER_ID);
  act(() => {
    useSessionStore.getState().clearSession(SERVER_ID);
  });
  queryClient.clear();
}
