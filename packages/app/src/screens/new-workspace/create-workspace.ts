import AsyncStorage from "@react-native-async-storage/async-storage";
import type {
  CreateWorkspaceRequestOptions,
  DaemonClient,
} from "@getpaseo/client/internal/daemon-client";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type {
  AgentAttachment,
  AgentSnapshotPayload,
  CreationSnapshot,
} from "@getpaseo/protocol/messages";
import { unwrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import { z } from "zod";
import { prepareImageAttachmentsForSend, type PreparedImagePayload } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import { promptAsSent, SentDraftSchema, warnUnsaved } from "@/composer/draft/create-agent-request";
import { draftCreationKey } from "@/composer/draft/creation-key";
import type { LaunchTarget } from "@/new-workspace-launch/target";
import { getHostProjectId, type HostProjectListItem } from "@/projects/host-projects";
import { hostSupportsFeature } from "@/runtime/host-features";
import { normalizeWorkspaceDescriptor } from "@/stores/session-store";
import { readValidatedJson } from "@/storage/validated-storage";
import { startsNewBranch, type PickerCheckoutRequest } from "../new-workspace-picker-item";

/** The ids the screen makes up for a creation. */
export interface CreationIdentity {
  draftId: string;
  worktreeSlug: string;
}

/** A new workspace's first chat, ready to go out. */
export interface SentChat {
  /** The screen's own ids, or those an earlier send of this chat went out with. */
  identity: CreationIdentity;
  /** The first message as it goes out. */
  prompt: string | undefined;
  imagePayload: PreparedImagePayload;
  /** Ends it, once the workspace has the chat or the host refused it: the next send is a new one. */
  forget: () => Promise<void>;
}

const SentChatSchema = SentDraftSchema.extend({
  draftId: z.string(),
  worktreeSlug: z.string(),
  sentAt: z.number(),
});

/** A send after a killed app comes within minutes. Past this, the same words are a new chat. */
const SENT_CHAT_TTL_MS = 60 * 60 * 1000;

/**
 * A new workspace's first chat as it goes out. An app killed before the chat was handed over sends
 * the same one again, and its creation key makes the host answer with the first workspace. So until
 * `forget`, the device keeps what a second send would make differently: the ids, the uploads' names
 * and the dictation tag.
 */
export async function prepareNewWorkspaceChat(input: {
  draftKey: string;
  identity: CreationIdentity;
  prompt: string | undefined;
  images: AttachmentMetadata[];
  resolveClient: () => DaemonClient;
}): Promise<SentChat> {
  const key = `paseo-sent-new-workspace:${input.draftKey}`;
  const saved = await readValidatedJson(AsyncStorage, key, SentChatSchema).catch(() => null);
  const sent = saved && Date.now() - saved.sentAt < SENT_CHAT_TTL_MS ? saved : null;
  const identity: CreationIdentity = sent
    ? { draftId: sent.draftId, worktreeSlug: sent.worktreeSlug }
    : input.identity;
  const uploads = new Map(sent?.uploads);
  const imagePayload =
    input.images.length > 0
      ? await prepareImageAttachmentsForSend({
          client: input.resolveClient(),
          images: input.images,
          uploads,
        })
      : {};
  const prompt = promptAsSent(sent?.prompt, input.prompt);
  // Saved before the request leaves. Typed words are in the box already, so they are not saved.
  const value = JSON.stringify({
    ...identity,
    sentAt: Date.now(),
    prompt: prompt && unwrapSpokenInput(prompt) !== null ? prompt : undefined,
    uploads: [...uploads],
  });
  await AsyncStorage.setItem(key, value).catch(warnUnsaved);
  return {
    identity,
    prompt,
    imagePayload,
    forget: () => AsyncStorage.removeItem(key).catch(warnUnsaved),
  };
}

/** Where the new workspace is created. */
export type NewWorkspacePlacement =
  /** A directory of its own that the host creates. */
  | { kind: "no-project" }
  | {
      kind: "project";
      project: HostProjectListItem;
      isolation: "local" | "worktree";
      sourceDirectory: string;
      worktreeSlug: string;
      checkoutRequest: PickerCheckoutRequest | undefined;
      /** Names the new branch of a worktree cut from a branch. */
      branchName: string | null;
    }
  /** Nothing chosen: the host had no project to offer, or the screen is still resolving one. */
  | { kind: "unset" };

type CreatingPlacement = Exclude<NewWorkspacePlacement, { kind: "unset" }>;
type CreatingClient = Pick<DaemonClient, "createWorkspace" | "getLastServerInfoMessage">;

type WorkspaceSource = CreateWorkspaceRequestOptions["source"];

export interface WorkspaceCreationResult {
  workspace: ReturnType<typeof normalizeWorkspaceDescriptor>;
  agent?: AgentSnapshotPayload;
}

function workspaceSourceFor(placement: CreatingPlacement, serverId: string): WorkspaceSource {
  if (placement.kind === "no-project") {
    return { kind: "managed_directory" };
  }
  const projectId = getHostProjectId(placement.project, serverId);
  if (!projectId) throw new Error("Project is not available on the selected host");
  if (placement.isolation === "local") {
    return { kind: "directory", path: placement.sourceDirectory, projectId };
  }
  return {
    kind: "worktree",
    cwd: placement.sourceDirectory,
    projectId,
    worktreeSlug: placement.worktreeSlug,
    ...placement.checkoutRequest,
    ...(placement.branchName && startsNewBranch(placement.checkoutRequest)
      ? { branchName: placement.branchName }
      : {}),
  };
}

function buildFirstAgentContext(input: {
  prompt: string;
  attachments: AgentAttachment[];
}): { prompt?: string; attachments?: AgentAttachment[] } | undefined {
  const trimmedPrompt = input.prompt.trim();
  if (!trimmedPrompt && input.attachments.length === 0) {
    return undefined;
  }

  return {
    ...(trimmedPrompt ? { prompt: trimmedPrompt } : {}),
    attachments: input.attachments,
  };
}

/**
 * Creates the workspace on the host and puts it in the store before the screen navigates.
 * `resolveClient` throws while the host is not connected. Only a connected client knows what its
 * host can do, so a host that is still connecting is never reported as one to update.
 */
export async function createNewWorkspace(input: {
  placement: NewWorkspacePlacement;
  idempotencyKey: string;
  launchTarget: LaunchTarget;
  resolveClient: () => CreatingClient;
  /** Stored on the created workspace. */
  metadata: Readonly<Record<string, JsonValue>>;
  withInitialAgent: boolean;
  agent?: CreateWorkspaceRequestOptions["agent"];
  onEvent?: (snapshot: CreationSnapshot) => void;
  /** The host answered that it made no workspace. It answers the same key that way from then on. */
  onRefused?: () => Promise<void>;
  prompt: string;
  attachments: AgentAttachment[];
  mergeWorkspaces: (
    serverId: string,
    workspaces: ReturnType<typeof normalizeWorkspaceDescriptor>[],
  ) => void;
  serverId: string;
  messages: { createFailed: string; hostCannotCreateWithNoProject: string; chooseProject: string };
}): Promise<WorkspaceCreationResult> {
  const client = input.resolveClient();
  const { placement } = input;
  // COMPAT(projectlessWorkspaces): added in v0.22.0, remove gate after 2027-06-10.
  const createsWithNoProject = hostSupportsFeature(
    client.getLastServerInfoMessage(),
    "projectlessWorkspaces",
  );
  if (placement.kind !== "project" && !createsWithNoProject) {
    throw new Error(input.messages.hostCannotCreateWithNoProject);
  }
  if (placement.kind === "unset") {
    throw new Error(input.messages.chooseProject);
  }
  const firstAgentContext = buildFirstAgentContext({
    prompt: input.prompt,
    attachments: input.attachments,
  });
  const request: Omit<CreateWorkspaceRequestOptions, "idempotencyKey" | "onEvent"> = {
    agent: input.agent,
    source: workspaceSourceFor(placement, input.serverId),
    ...(firstAgentContext ? { firstAgentContext } : {}),
    ...(Object.keys(input.metadata).length > 0 ? { metadata: { ...input.metadata } } : {}),
  };
  const payload = await client.createWorkspace({
    ...request,
    idempotencyKey: draftCreationKey(input.idempotencyKey, {
      request,
      launchTarget: input.launchTarget,
    }),
    onEvent: input.onEvent,
  });
  if (payload.error || !payload.workspace) {
    if (!payload.workspace) await input.onRefused?.();
    throw new Error(payload.error ?? input.messages.createFailed);
  }
  const normalizedWorkspace = normalizeWorkspaceDescriptor(payload.workspace);
  const workspaceForInitialMerge = input.withInitialAgent
    ? { ...normalizedWorkspace, status: "running" as const, statusEnteredAt: new Date() }
    : normalizedWorkspace;
  input.mergeWorkspaces(input.serverId, [workspaceForInitialMerge]);
  return { workspace: normalizedWorkspace, agent: payload.agent };
}
