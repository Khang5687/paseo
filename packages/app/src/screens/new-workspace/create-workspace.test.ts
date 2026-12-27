import type {
  CreateWorkspaceRequestOptions,
  DaemonClient,
} from "@getpaseo/client/internal/daemon-client";
import type { ServerInfoStatusPayload } from "@getpaseo/protocol/messages";
import { wrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __setAttachmentStoreForTests } from "@/attachments/store";
import type { AttachmentMetadata, AttachmentStore } from "@/attachments/types";
import type { HostProjectListItem } from "@/projects/host-projects";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import {
  createNewWorkspace,
  prepareNewWorkspaceChat,
  type CreationIdentity,
  type NewWorkspacePlacement,
} from "./create-workspace";

const SERVER_ID = "host";

/** What the device keeps; an app that is killed and opened again reads the same. */
const device = vi.hoisted(() => new Map<string, string>());
const storage = vi.hoisted(() => ({ isUnreadable: false }));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => {
      if (storage.isUnreadable && key.includes("sent")) throw new Error("SQLITE_IOERR");
      return device.get(key) ?? null;
    },
    setItem: async (key: string, value: string) => {
      device.set(key, value);
    },
    removeItem: async (key: string) => {
      device.delete(key);
    },
  },
}));

type WorkspaceCreatePayload = Awaited<ReturnType<DaemonClient["createWorkspace"]>>;

function workspacePayload(input: {
  id: string;
  projectId: string | null;
  workspaceDirectory: string;
}): NonNullable<WorkspaceCreatePayload["workspace"]> {
  const owned = input.projectId !== null;
  return {
    id: input.id,
    projectId: input.projectId,
    projectDisplayName: owned ? "API" : null,
    projectRootPath: owned ? "/work/api" : null,
    projectKind: owned ? "git" : null,
    workspaceDirectory: input.workspaceDirectory,
    workspaceKind: "directory",
    name: input.id,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    activityAt: null,
    diffStat: null,
    scripts: [],
  };
}

const HOST_DISCONNECTED = "Host is not connected";
const MESSAGES = {
  createFailed: "Failed",
  hostCannotCreateWithNoProject: "Update the host",
  chooseProject: "Choose a project",
};

const NO_PROJECT_WORKSPACE = workspacePayload({
  id: "ws-1",
  projectId: null,
  workspaceDirectory: "/home/me/.paseo/workspaces/ws-1",
});

function recordingClient(
  workspace: NonNullable<WorkspaceCreatePayload["workspace"]>,
  host: { connected: boolean; projectlessWorkspaces: boolean } = {
    connected: true,
    projectlessWorkspaces: true,
  },
) {
  const requests: CreateWorkspaceRequestOptions[] = [];
  return {
    requests,
    resolveClient: () => {
      if (!host.connected) throw new Error(HOST_DISCONNECTED);
      return {
        getLastServerInfoMessage: (): ServerInfoStatusPayload => ({
          status: "server_info",
          serverId: SERVER_ID,
          hostname: null,
          version: null,
          features: { projectlessWorkspaces: host.projectlessWorkspaces },
        }),
        createWorkspace,
      };
    },
  };

  async function createWorkspace(request: CreateWorkspaceRequestOptions) {
    requests.push(request);
    const payload: WorkspaceCreatePayload = {
      requestId: "r",
      workspace,
      setupTerminalId: null,
      error: null,
    };
    return payload;
  }
}

function create(placement: NewWorkspacePlacement, client: ReturnType<typeof recordingClient>) {
  const merged: WorkspaceDescriptor[] = [];
  const agent: NonNullable<CreateWorkspaceRequestOptions["agent"]> = {
    config: { provider: "mock", cwd: "" },
    initialPrompt: "Sketch a parser",
  };
  const result = createNewWorkspace({
    placement,
    idempotencyKey: "draft-1",
    launchTarget: { kind: "chat" },
    resolveClient: client.resolveClient,
    metadata: {},
    withInitialAgent: true,
    agent,
    prompt: "Sketch a parser",
    attachments: [],
    mergeWorkspaces: (_serverId, workspaces) => merged.push(...workspaces),
    serverId: SERVER_ID,
    messages: MESSAGES,
  });
  return { result, merged, agent };
}

describe("createNewWorkspace", () => {
  it("asks the host for a directory of its own when the workspace has no project", async () => {
    const recording = recordingClient(
      workspacePayload({
        id: "ws-1",
        projectId: null,
        workspaceDirectory: "/home/me/.paseo/workspaces/ws-1",
      }),
    );
    const { result, merged, agent } = create({ kind: "no-project" }, recording);

    const created = await result;

    expect(recording.requests).toHaveLength(1);
    expect(recording.requests[0]).toMatchObject({
      source: { kind: "managed_directory" },
      agent,
      firstAgentContext: { prompt: "Sketch a parser", attachments: [] },
    });
    expect(created.workspace.projectId).toBeNull();
    expect(created.workspace.workspaceDirectory).toBe("/home/me/.paseo/workspaces/ws-1");
    expect(merged.map((workspace) => [workspace.id, workspace.status])).toEqual([
      ["ws-1", "running"],
    ]);
  });

  it("creates a workspace in the project's directory", async () => {
    const project: HostProjectListItem = {
      viewKey: "api",
      projectKey: null,
      projectName: "API",
      projectKind: "git",
      iconWorkingDir: "/work/api",
      hosts: [
        {
          serverId: SERVER_ID,
          projectId: "api",
          iconWorkingDir: "/work/api",
          worktreeSupport: "supported",
        },
      ],
      workspaceKeys: [],
    };
    const recording = recordingClient(
      workspacePayload({ id: "ws-2", projectId: "api", workspaceDirectory: "/work/api" }),
    );
    const { result } = create(
      {
        kind: "project",
        project,
        isolation: "local",
        sourceDirectory: "/work/api",
        worktreeSlug: "calm-otter",
        checkoutRequest: undefined,
        branchName: null,
      },
      recording,
    );

    await result;

    expect(recording.requests[0]?.source).toEqual({
      kind: "directory",
      path: "/work/api",
      projectId: "api",
    });
  });

  it("reports a host that is still connecting, not an old host, when creating with no project", async () => {
    const recording = recordingClient(NO_PROJECT_WORKSPACE, {
      connected: false,
      projectlessWorkspaces: false,
    });

    await expect(create({ kind: "no-project" }, recording).result).rejects.toThrow(
      HOST_DISCONNECTED,
    );
    expect(recording.requests).toEqual([]);
  });

  it("asks to update a connected host that cannot create a workspace with no project", async () => {
    const oldHost = { connected: true, projectlessWorkspaces: false };
    const noProject = recordingClient(NO_PROJECT_WORKSPACE, oldHost);
    const nothingChosen = recordingClient(NO_PROJECT_WORKSPACE, oldHost);

    await expect(create({ kind: "no-project" }, noProject).result).rejects.toThrow(
      MESSAGES.hostCannotCreateWithNoProject,
    );
    await expect(create({ kind: "unset" }, nothingChosen).result).rejects.toThrow(
      MESSAGES.hostCannotCreateWithNoProject,
    );
    expect([...noProject.requests, ...nothingChosen.requests]).toEqual([]);
  });

  it("asks for a project when nothing is chosen on a host that can create with no project", async () => {
    const recording = recordingClient(NO_PROJECT_WORKSPACE);

    await expect(create({ kind: "unset" }, recording).result).rejects.toThrow(
      MESSAGES.chooseProject,
    );
    expect(recording.requests).toEqual([]);
  });
});

const PHOTO: AttachmentMetadata = {
  id: "img1",
  mimeType: "image/jpeg",
  storageType: "web-indexeddb",
  storageKey: "img1",
  fileName: "photo.jpg",
  byteSize: 1,
  createdAt: 1,
};

const PROJECT: HostProjectListItem = {
  viewKey: "api",
  projectKey: null,
  projectName: "API",
  projectKind: "git",
  iconWorkingDir: "/work/api",
  hosts: [
    {
      serverId: SERVER_ID,
      projectId: "api",
      iconWorkingDir: "/work/api",
      worktreeSupport: "supported",
    },
  ],
  workspaceKeys: [],
};

/** A host that answers one creation key with one workspace, and counts what it was sent. */
function creatingHost() {
  const workspaces = new Map<string, string>();
  const uploads: string[] = [];
  const link = { isLost: false, fails: false };
  /** A host keeps a creation that failed, and answers its key with that error from then on. */
  const failed = new Set<string>();
  const client = {
    getLastServerInfoMessage: () => ({ features: { uploadedImageAttachments: true } }),
    uploadFile: async ({ fileName, mimeType }: { fileName: string; mimeType: string }) => {
      const id = `upload_${uploads.push(fileName)}`;
      const path = `/uploads/${id}`;
      const file = { type: "uploaded_file", id, fileName, mimeType, size: 1, path };
      return { requestId: id, file, error: null };
    },
    createWorkspace: async (request: { idempotencyKey: string }) => {
      if (link.fails) failed.add(request.idempotencyKey);
      if (failed.has(request.idempotencyKey)) return { workspace: null, error: "fetch failed" };
      const id = workspaces.get(request.idempotencyKey) ?? `ws-${workspaces.size + 1}`;
      workspaces.set(request.idempotencyKey, id);
      // The workspace is made, and the app is gone before it hears so.
      if (link.isLost) throw new Error("closed");
      const workspace = workspacePayload({ id, projectId: "api", workspaceDirectory: "/work/api" });
      return { workspace, error: null, requestId: id, setupTerminalId: null };
    },
  } as unknown as DaemonClient;
  return { client, workspaces, uploads, link };
}

/** One press of Send on a screen that opened with ids of its own. */
async function sendChat(host: ReturnType<typeof creatingHost>, opening: number, prompt = "Fix it") {
  const identity: CreationIdentity = {
    draftId: `draft_${opening}`,
    worktreeSlug: `slug-${opening}`,
  };
  const sent = await prepareNewWorkspaceChat({
    draftKey: "new-workspace:api",
    identity,
    prompt,
    images: [PHOTO],
    resolveClient: () => host.client,
  });
  await createNewWorkspace({
    placement: {
      kind: "project",
      project: PROJECT,
      isolation: "worktree",
      sourceDirectory: "/work/api",
      worktreeSlug: sent.identity.worktreeSlug,
      checkoutRequest: undefined,
      branchName: null,
    },
    idempotencyKey: sent.identity.draftId,
    launchTarget: { kind: "chat" },
    resolveClient: () => host.client,
    metadata: {},
    withInitialAgent: true,
    agent: {
      config: { provider: "codex", cwd: "/work/api" },
      initialPrompt: sent.prompt,
      clientMessageId: `${sent.identity.draftId}:initial-message`,
      attachments: sent.imagePayload.attachments,
    },
    prompt: "Fix it",
    attachments: [],
    mergeWorkspaces: () => {},
    serverId: SERVER_ID,
    messages: MESSAGES,
    onRefused: sent.forget,
  });
  return sent;
}

describe("prepareNewWorkspaceChat", () => {
  const photoStore = {
    storageType: "web-indexeddb",
    readBytes: async () => new Uint8Array([1]),
    garbageCollect: async () => {},
  } as unknown as AttachmentStore;

  afterEach(() => {
    __setAttachmentStoreForTests(null);
    device.clear();
    storage.isUnreadable = false;
    vi.useRealTimers();
  });

  it("makes one workspace when an app killed mid-send is opened and sends again", async () => {
    __setAttachmentStoreForTests(photoStore);
    const host = creatingHost();
    host.link.isLost = true;
    const spoken = wrapSpokenInput("Fix it", "dictation");
    await expect(sendChat(host, 1, spoken)).rejects.toThrow("closed");

    // Opened again: new ids on the screen, and the box holds the words without the dictation tag.
    host.link.isLost = false;
    const sent = await sendChat(host, 2);

    expect([...host.workspaces.values()]).toEqual(["ws-1"]);
    expect(host.uploads).toEqual(["photo.jpg"]);
    expect(sent.identity).toEqual({ draftId: "draft_1", worktreeSlug: "slug-1" });
  });

  it("makes a new workspace for the same words once the first one was handed over", async () => {
    __setAttachmentStoreForTests(photoStore);
    const host = creatingHost();
    const first = await sendChat(host, 1);
    await first.forget();

    await sendChat(host, 2);

    expect([...host.workspaces.values()]).toEqual(["ws-1", "ws-2"]);
  });

  it("treats the same words an hour after a lost send as a new chat", async () => {
    __setAttachmentStoreForTests(photoStore);
    vi.useFakeTimers({ toFake: ["Date"] });
    const host = creatingHost();
    host.link.isLost = true;
    await expect(sendChat(host, 1)).rejects.toThrow("closed");

    host.link.isLost = false;
    vi.advanceTimersByTime(61 * 60 * 1000);
    await sendChat(host, 2);

    expect([...host.workspaces.values()]).toEqual(["ws-1", "ws-2"]);
  });

  it("tries afresh after the host answered that the creation failed", async () => {
    __setAttachmentStoreForTests(photoStore);
    const host = creatingHost();
    host.link.fails = true;
    await expect(sendChat(host, 1)).rejects.toThrow("fetch failed");

    host.link.fails = false;
    await sendChat(host, 2);

    expect([...host.workspaces.values()]).toEqual(["ws-1"]);
  });

  it("makes the workspace on a device whose storage cannot be read", async () => {
    __setAttachmentStoreForTests(photoStore);
    const host = creatingHost();
    storage.isUnreadable = true;

    await sendChat(host, 1);

    expect([...host.workspaces.values()]).toEqual(["ws-1"]);
  });

  it("keeps the words of a typed chat off the device", async () => {
    __setAttachmentStoreForTests(photoStore);
    const host = creatingHost();
    host.link.isLost = true;
    await expect(sendChat(host, 1, "my secret plan")).rejects.toThrow("closed");

    expect([...device.values()].join()).not.toContain("secret");
  });
});
