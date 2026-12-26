import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { readAttachmentBytes } from "@/attachments/service";
import { getFileUploadLimitBytes } from "@/attachments/upload-limit-setting";
import type { ComposerOutbox } from "@/composer/actions";
import {
  readDeliveryCursor,
  toDeliveryCheckClient,
} from "@/composer/submission/host-delivery-check";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { getAppSettings } from "@/hooks/use-settings";
import { i18n } from "@/i18n/i18next";
import { clearQuestionAnswers, pushAnswersBeforeSend } from "@/questions/answer-store";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { deliverOutboxEntry, type OutboxClient, type OutboxDelivery } from "./deliver";
import { startSendKeepAlive, stopSendKeepAlive, registerSendKeepAliveTask } from "./keep-alive";
import { countOutboxPhotos, type OutboxEntry } from "./model";
import { createSendOrder } from "./order";
import { useOutboxStore, waitForOutboxHydration } from "./store";

export type { OutboxEntry } from "./model";

/** How a message left the list; `returned`: it was not sent, and its words are back with him. */
export type OutboxResult = "delivered" | "queued" | "returned";
/** `waiting`: the host is away. The message stays on the list, and the promise says how it ends. */
export type OutboxSendResult = "delivered" | "queued" | { waiting: Promise<OutboxResult> };

/** How long a waiting message holds the process and the sockets once the app left the screen. */
const KEEP_ALIVE_WAIT_MS = 5 * 60_000;

interface RunningSend {
  entry: OutboxEntry;
  cancel: AbortController;
  /** Counts the wait for the host; undefined while the host is connected. */
  restTimer: ReturnType<typeof setTimeout> | undefined;
  /** The host stayed away too long to hold the process and the sockets for it. */
  isResting: boolean;
}

const running = new Map<string, RunningSend>();
const takePlace = createSendOrder();
const idleWaiters = new Set<() => void>();
let releaseSockets: (() => void) | null = null;

function connectedClient(serverId: string): OutboxClient | null {
  const client = getHostRuntimeStore().getClient(serverId);
  return client?.isConnected ? toOutboxClient(client, serverId) : null;
}

function toOutboxClient(client: DaemonClient, serverId: string): OutboxClient {
  return {
    ...toDeliveryCheckClient(client, serverId),
    uploadFile: (input) => client.uploadFile(input),
    sendAgentMessage: (agentId, text, options) => client.sendAgentMessage(agentId, text, options),
  };
}

/** Waits as long as it takes: only he takes a message off the list while its host is away. */
function waitForClient(serverId: string, cancelled: AbortSignal): Promise<OutboxClient | null> {
  // Executor form: no shipped app code relies on Promise.withResolvers under Hermes.
  return new Promise((resolve) => {
    const finish = (client: OutboxClient | null) => {
      unsubscribe();
      cancelled.removeEventListener("abort", handleCancel);
      resolve(client);
    };
    const handleCancel = () => finish(null);
    const unsubscribe = getHostRuntimeStore().subscribe(serverId, () => {
      const client = connectedClient(serverId);
      if (client) finish(client);
    });
    cancelled.addEventListener("abort", handleCancel);
  });
}

function setWaiting(send: RunningSend, waiting: boolean): void {
  const { id, serverId, agentId } = send.entry;
  clearTimeout(send.restTimer);
  send.isResting = false;
  send.restTimer = waiting
    ? setTimeout(() => {
        send.isResting = true;
        refreshKeepAlive();
      }, KEEP_ALIVE_WAIT_MS)
    : undefined;
  useOutboxStore.getState().setWaiting(id, waiting);
  useSessionStore.getState().setAgentMessageSubmissionWaiting(serverId, agentId, id, waiting);
  refreshKeepAlive();
}

async function run(entry: OutboxEntry, onWaiting?: () => void): Promise<OutboxDelivery> {
  const { id, serverId, agentId } = entry;
  const send: RunningSend = {
    entry,
    cancel: new AbortController(),
    restTimer: undefined,
    isResting: false,
  };
  const place = takePlace(JSON.stringify([serverId, agentId]), entry.createdAt);
  running.set(id, send);
  refreshKeepAlive();
  try {
    return await deliverOutboxEntry(entry, {
      waitForClient: async () => {
        const current = connectedClient(serverId);
        if (current) return current;
        setWaiting(send, true);
        onWaiting?.();
        const store = getHostRuntimeStore();
        store.reconnectNow(serverId);
        const client = await waitForClient(serverId, send.cancel.signal);
        setWaiting(send, false);
        return client;
      },
      place,
      beforeSend: async ({ questionIds }) => {
        if (questionIds) await pushAnswersBeforeSend({ serverId, agentId, questionIds });
      },
      readBytes: readAttachmentBytes,
      uploadLimitBytes: getFileUploadLimitBytes,
      save: (next) => {
        send.entry = next;
        // A send that already finished must not come back from a late progress write.
        if (running.has(id)) useOutboxStore.getState().put(next);
      },
    });
  } finally {
    running.delete(id);
    place.leave();
    refreshKeepAlive();
  }
}

/** The message is with its host, and so is what it answered. */
function settleDelivered({ id, serverId, agentId, questionIds }: OutboxEntry): void {
  useOutboxStore.getState().remove(id);
  if (questionIds) clearQuestionAnswers({ serverId, agentId, questionIds });
}

/**
 * The end of a send no composer waits for: it waited for its host, or the app was closed. A real
 * failure stays on the list with its reason, and the chat's composer hands the message back.
 */
async function settleAlone(
  entry: OutboxEntry,
  delivery: Promise<OutboxDelivery>,
): Promise<OutboxResult> {
  const { id, serverId, agentId } = entry;
  try {
    const result = await delivery;
    const row = createMessageSubmissionWriter(serverId);
    if (result === "delivered") row.accept(agentId, id);
    // The host's queue shows a queued message, and the box one he took back.
    else row.reject(agentId, id);
    if (result === "cancelled") return "returned";
    settleDelivered(entry);
    return result;
  } catch (error) {
    createMessageSubmissionWriter(serverId).reject(agentId, id);
    const failure =
      error instanceof Error && error.message
        ? error.message
        : i18n.t("composer.errors.failedToSend");
    const latest = useOutboxStore.getState().entries[id] ?? entry;
    useOutboxStore.getState().put({ ...latest, failure });
    return "returned";
  }
}

/** Whether a message of this chat still waits for the host. */
function isBehindWaitingMessage({ serverId, agentId }: OutboxEntry): boolean {
  const { waiting } = useOutboxStore.getState();
  return [...running.values()].some(
    ({ entry }) => entry.serverId === serverId && entry.agentId === agentId && entry.id in waiting,
  );
}

/**
 * Sends a message through the to-send list: saved on the device first, sent once the host is
 * there, behind the chat's earlier ones, and tried again after a lost connection. Resolves like a
 * send, or as soon as the host turns out to be away; throws a real failure, after which the
 * composer hands the message back.
 */
export function sendThroughOutbox(sent: OutboxEntry): Promise<OutboxSendResult> {
  // Messages that waited together arrive together: the second must not cut off the first.
  const entry: OutboxEntry =
    sent.activeTurnBehavior === "interrupt" && isBehindWaitingMessage(sent)
      ? { ...sent, activeTurnBehavior: "steer" }
      : sent;
  useOutboxStore.getState().put(entry);
  return new Promise((resolve, reject) => {
    let isAlone = false;
    const handleWaiting = () => {
      if (isAlone) return;
      isAlone = true;
      // On the next tick, because `delivery` is still being made on this one.
      resolve({ waiting: Promise.resolve().then(() => settleAlone(entry, delivery)) });
    };
    const delivery = run(entry, handleWaiting);
    delivery.then(
      (result) => {
        if (isAlone) return;
        settleDelivered(entry);
        // Only a waiting message can be taken back.
        resolve(result === "queued" ? "queued" : "delivered");
      },
      (error: unknown) => {
        if (isAlone) return;
        useOutboxStore.getState().remove(entry.id);
        reject(error);
      },
    );
  });
}

/** Takes back a message that waits for its host and never left this device; null: too late. */
export function cancelOutboxMessage(id: string): OutboxEntry | null {
  const send = running.get(id);
  const { waiting, remove } = useOutboxStore.getState();
  if (!send || send.entry.sendStarted || !(id in waiting)) return null;
  send.cancel.abort();
  remove(id);
  return send.entry;
}

/** The to-send list for one send to a chat. Create it before sending. */
export function createComposerOutbox(serverId: string, agentId: string): ComposerOutbox {
  return { serverId, since: readDeliveryCursor(serverId, agentId), send: sendThroughOutbox };
}

/** Sends what was left on the to-send list when the app closed. */
async function resumeOutbox(): Promise<void> {
  await waitForOutboxHydration();
  const left = Object.values(useOutboxStore.getState().entries).sort(
    (a, b) => a.createdAt - b.createdAt,
  );
  for (const entry of left) {
    if (entry.failure !== null || running.has(entry.id)) continue;
    void settleAlone(entry, run(entry));
  }
}

/** Resolves once nothing on the to-send list needs the process: the Android service's JS task. */
function whenOutboxIdle(): Promise<void> {
  if (listKeptAlive().length === 0) return Promise.resolve();
  // Executor form: no shipped app code relies on Promise.withResolvers under Hermes.
  return new Promise((resolve) => idleWaiters.add(resolve));
}

/** Photos take time, and so may a host's return. Words on a live connection take neither. */
function listKeptAlive(): OutboxEntry[] {
  return [...running.values()]
    .filter((send) => !send.isResting)
    .filter((send) => send.restTimer !== undefined || countOutboxPhotos(send.entry) > 0)
    .map((send) => send.entry);
}

function refreshKeepAlive(): void {
  if (listKeptAlive().length > 0) {
    void keepAlive();
    return;
  }
  stopSendKeepAlive();
  releaseSockets?.();
  releaseSockets = null;
  for (const resolve of idleWaiters) resolve();
  idleWaiters.clear();
}

async function keepAlive(): Promise<void> {
  const { sendPhotosInBackground } = await getAppSettings();
  const entries = listKeptAlive();
  const first = entries[0];
  if (!first || !sendPhotosInBackground) return;
  // The phone closes host sockets 10 s after the app leaves the screen; not while a send runs.
  releaseSockets ??= getHostRuntimeStore().holdSocketsOpen();
  const photos = entries.reduce((sum, entry) => sum + countOutboxPhotos(entry), 0);
  const chat =
    useSessionStore.getState().sessions[first.serverId]?.agents.get(first.agentId)?.title ??
    i18n.t("composer.sendInBackground.untitledChat");
  startSendKeepAlive({
    title:
      photos > 0
        ? i18n.t("composer.sendInBackground.notice", { count: photos, chat })
        : i18n.t("composer.sendInBackground.messageNotice", { chat }),
    channelName: i18n.t("composer.sendInBackground.channel"),
  });
}

/** Starts the to-send list at app launch: the Android service's task, then what was left. */
export function startSendOutbox(): void {
  registerSendKeepAliveTask(whenOutboxIdle);
  void resumeOutbox();
}
