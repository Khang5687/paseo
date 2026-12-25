import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { readAttachmentBytes } from "@/attachments/service";
import { getFileUploadLimitBytes } from "@/attachments/upload-limit-setting";
import { i18n } from "@/i18n/i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { ComposerOutbox } from "@/composer/actions";
import type { MessageDelivery } from "@/composer/submission/delivery";
import {
  readDeliveryCursor,
  toDeliveryCheckClient,
  waitForConnectedClient,
} from "@/composer/submission/host-delivery-check";
import { deliverOutboxEntry, type OutboxClient } from "./deliver";
import { startSendKeepAlive, stopSendKeepAlive, registerSendKeepAliveTask } from "./keep-alive";
import { countOutboxPhotos, type OutboxEntry } from "./model";
import { useOutboxStore, waitForOutboxHydration } from "./store";

export type { OutboxEntry } from "./model";

const running = new Map<string, OutboxEntry>();
const idleWaiters = new Set<() => void>();
let releaseSockets: (() => void) | null = null;

function toOutboxClient(client: DaemonClient, serverId: string): OutboxClient {
  return {
    ...toDeliveryCheckClient(client, serverId),
    uploadFile: (input) => client.uploadFile(input),
    sendAgentMessage: (agentId, text, options) => client.sendAgentMessage(agentId, text, options),
  };
}

function run(entry: OutboxEntry): Promise<Exclude<MessageDelivery, "missing">> {
  running.set(entry.id, entry);
  refreshKeepAlive();
  return deliverOutboxEntry(entry, {
    waitForClient: async (timeoutMs) => {
      const client = await waitForConnectedClient(entry.serverId, timeoutMs);
      return client ? toOutboxClient(client, entry.serverId) : null;
    },
    readBytes: readAttachmentBytes,
    uploadLimitBytes: getFileUploadLimitBytes,
    save: (next) => {
      // A send that already finished must not come back from a late progress write.
      if (running.has(next.id)) useOutboxStore.getState().put(next);
    },
    offlineMessage: i18n.t("composer.errors.notSentHostOffline"),
  }).finally(() => {
    running.delete(entry.id);
    refreshKeepAlive();
  });
}

/**
 * Sends a message with photos through the to-send list: saved on the device first, retried after
 * a lost connection, and kept going after the app leaves the screen. Resolves like a send; throws
 * a real failure, after which the composer hands the message back.
 */
export async function sendThroughOutbox(
  entry: OutboxEntry,
): Promise<Exclude<MessageDelivery, "missing">> {
  useOutboxStore.getState().put(entry);
  try {
    return await run(entry);
  } finally {
    useOutboxStore.getState().remove(entry.id);
  }
}

/** The to-send list for one send from a chat's composer. Create it before sending. */
export function createComposerOutbox(serverId: string, agentId: string): ComposerOutbox {
  return { serverId, since: readDeliveryCursor(serverId, agentId), send: sendThroughOutbox };
}

/**
 * Sends what was left on the to-send list when the app closed. No composer waits for these, so a
 * real failure stays on the list with its reason, and the chat's composer hands it back.
 */
export async function resumeOutbox(): Promise<void> {
  await waitForOutboxHydration();
  for (const entry of Object.values(useOutboxStore.getState().entries)) {
    if (entry.failure !== null || running.has(entry.id)) continue;
    void run(entry).then(
      () => useOutboxStore.getState().remove(entry.id),
      (error: unknown) => {
        const latest = useOutboxStore.getState().entries[entry.id] ?? entry;
        const failure =
          error instanceof Error && error.message
            ? error.message
            : i18n.t("composer.errors.failedToSend");
        useOutboxStore.getState().put({ ...latest, failure });
      },
    );
  }
}

/** Resolves once nothing on the to-send list is sending: the Android service's JS task. */
export function whenOutboxIdle(): Promise<void> {
  if (running.size === 0) return Promise.resolve();
  // Executor form: no shipped app code relies on Promise.withResolvers under Hermes.
  return new Promise((resolve) => idleWaiters.add(resolve));
}

function refreshKeepAlive(): void {
  if (running.size === 0) {
    stopSendKeepAlive();
    releaseSockets?.();
    releaseSockets = null;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
    return;
  }
  // The phone closes host sockets 10 s after the app leaves the screen; not while photos upload.
  releaseSockets ??= getHostRuntimeStore().holdSocketsOpen();
  const entries = [...running.values()];
  const photos = entries.reduce((sum, entry) => sum + countOutboxPhotos(entry), 0);
  const first = entries[0]!;
  const chat =
    useSessionStore.getState().sessions[first.serverId]?.agents.get(first.agentId)?.title ??
    i18n.t("composer.sendInBackground.untitledChat");
  startSendKeepAlive({
    title: i18n.t("composer.sendInBackground.notice", { count: photos, chat }),
    channelName: i18n.t("composer.sendInBackground.channel"),
  });
}

/** Starts the to-send list at app launch: the Android service's task, then what was left. */
export function startSendOutbox(): void {
  registerSendKeepAliveTask(whenOutboxIdle);
  void resumeOutbox();
}
