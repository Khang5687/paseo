import { AppState } from "react-native";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { readAttachmentBytes } from "@/attachments/service";
import { getFileUploadLimitBytes } from "@/attachments/upload-limit-setting";
import { createSentUserMessage, type ComposerOutbox } from "@/composer/actions";
import { agentMessageText } from "@/composer/spoken-text";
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
import { countOutboxPhotos, type OutboxEntry, type OutboxSendResult } from "./model";
import { createSendOrder, type SendPlace } from "./order";
import { takeOverSavedEntries } from "./saved-list";
import { useOutboxStore } from "./store";

export type { OutboxEntry } from "./model";

/** How long a waiting message holds the process and the sockets once the app left the screen. */
const KEEP_ALIVE_WAIT_MS = 5 * 60_000;

/** A message the host has not answered by then says "Sending". */
const ANSWER_MS = 3000;

interface RunningSend {
  entry: OutboxEntry;
  cancel: AbortController;
  /** Counts the wait for the host; undefined while the host is connected. */
  restTimer: ReturnType<typeof setTimeout> | undefined;
  /** Counts the wait for an answer; undefined while the host is away. */
  answerTimer: ReturnType<typeof setTimeout> | undefined;
  /** The host stayed away too long to hold the process and the sockets for it. */
  isResting: boolean;
}

const running = new Map<string, RunningSend>();
const takePlace = createSendOrder();
const idleWaiters = new Set<() => void>();
let releaseSockets: (() => void) | null = null;
let isAppAway = false;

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

/** Stops waiting for the turn when the host goes away, so the message waits for its host again. */
async function myTurnWhileConnected(serverId: string, place: SendPlace): Promise<boolean> {
  const store = getHostRuntimeStore();
  const hostAway = new AbortController();
  const check = () => {
    if (!store.getClient(serverId)?.isConnected) hostAway.abort();
  };
  const unsubscribe = store.subscribe(serverId, check);
  check();
  try {
    return await place.myTurn(hostAway.signal);
  } finally {
    unsubscribe();
  }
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

/**
 * Starts the wait for the host's answer. A connection can die without a word, and the regular
 * sign of life takes up to 45 s to notice, so a message with no answer asks for one at once.
 */
function awaitAnswer(send: RunningSend): void {
  const { id, serverId } = send.entry;
  stopAwaitingAnswer(send);
  send.answerTimer = setTimeout(() => {
    useOutboxStore.getState().setUnanswered(id, true);
    const store = getHostRuntimeStore();
    // The sign of life waits its turn behind a file, and a slow file must not end the connection.
    if (!store.getClient(serverId)?.isUploading) store.reconnectNow(serverId);
  }, ANSWER_MS);
}

function stopAwaitingAnswer(send: RunningSend): void {
  clearTimeout(send.answerTimer);
  send.answerTimer = undefined;
  useOutboxStore.getState().setUnanswered(send.entry.id, false);
}

async function run(entry: OutboxEntry, onWaiting?: () => void): Promise<OutboxDelivery> {
  const { id, serverId, agentId } = entry;
  const send: RunningSend = {
    entry,
    cancel: new AbortController(),
    restTimer: undefined,
    answerTimer: undefined,
    isResting: false,
  };
  const place = takePlace(JSON.stringify([serverId, agentId]), entry.createdAt);
  running.set(id, send);
  refreshKeepAlive();
  try {
    return await deliverOutboxEntry(entry, {
      waitForClient: async () => {
        const current = connectedClient(serverId);
        if (current) {
          awaitAnswer(send);
          return current;
        }
        stopAwaitingAnswer(send);
        setWaiting(send, true);
        onWaiting?.();
        const store = getHostRuntimeStore();
        store.reconnectNow(serverId);
        const client = await waitForClient(serverId, send.cancel.signal);
        setWaiting(send, false);
        awaitAnswer(send);
        return client;
      },
      place: {
        myTurn: () => myTurnWhileConnected(serverId, place),
        // Messages that waited go one after the other: a host works on several at once, and one
        // with photos takes longer than the words behind it.
        setLeft: (hasLeft) => place.setLeft(hasLeft && !(id in useOutboxStore.getState().waiting)),
      },
      beforeSend: async ({ questionIds }) => {
        if (questionIds) await pushAnswersBeforeSend({ serverId, agentId, questionIds });
      },
      readBytes: readAttachmentBytes,
      uploadLimitBytes: getFileUploadLimitBytes,
      save: (next) => {
        send.entry = next;
        // A photo arrived, or the message itself went out.
        if (send.answerTimer !== undefined) awaitAnswer(send);
        // A send that already finished must not come back from a late progress write.
        if (running.has(id)) useOutboxStore.getState().put(next);
      },
    });
  } finally {
    running.delete(id);
    stopAwaitingAnswer(send);
    place.leave();
    refreshKeepAlive();
  }
}

/**
 * Ends a send no composer waits for: it waited for its host, or the app was closed. A real failure
 * stays on the list with its reason, and the chat's composer hands the message back.
 */
async function settleAlone(entry: OutboxEntry, delivery: Promise<OutboxDelivery>): Promise<void> {
  const { id, serverId, agentId, questionIds } = entry;
  try {
    const result = await delivery;
    const row = createMessageSubmissionWriter(serverId);
    if (result === "delivered") row.accept(agentId, id);
    // The host's queue shows a queued message, and the box one he took back.
    else row.reject(agentId, id);
    if (result === "cancelled") return;
    useOutboxStore.getState().remove(id);
    if (questionIds) clearQuestionAnswers({ serverId, agentId, questionIds });
  } catch (error) {
    createMessageSubmissionWriter(serverId).reject(agentId, id);
    returnToBox(useOutboxStore.getState().entries[id] ?? entry, error);
  }
}

/** The chat's composer takes the message from the list, with the reason it did not go out. */
function returnToBox(entry: OutboxEntry, error: unknown): void {
  const failure =
    error instanceof Error && error.message
      ? error.message
      : i18n.t("composer.errors.failedToSend");
  useOutboxStore.getState().put({ ...entry, failure });
}

/** Whether an earlier message of this chat waited for the host and is not there yet. */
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
export async function sendThroughOutbox(sent: OutboxEntry): Promise<OutboxSendResult> {
  // Messages that waited together arrive together: the second must not cut off the first.
  const entry: OutboxEntry =
    sent.activeTurnBehavior === "interrupt" && isBehindWaitingMessage(sent)
      ? { ...sent, activeTurnBehavior: "steer" }
      : sent;
  useOutboxStore.getState().put(entry);
  let handleWaiting = () => {};
  // Executor form: no shipped app code relies on Promise.withResolvers under Hermes.
  const hostIsAway = new Promise<"waiting">((resolve) => {
    handleWaiting = () => resolve("waiting");
  });
  const delivery = run(entry, handleWaiting);
  let result: OutboxDelivery | "waiting";
  try {
    result = await Promise.race([delivery, hostIsAway]);
  } catch (error) {
    useOutboxStore.getState().remove(entry.id);
    throw error;
  }
  if (result === "waiting") {
    showLeftMessages(entry.serverId, entry.agentId);
    void settleAlone(entry, delivery);
    return "waiting";
  }
  useOutboxStore.getState().remove(entry.id);
  // Only a waiting message can be taken back.
  return result === "queued" ? "queued" : "delivered";
}

/** Takes a message back. Does nothing once it left this device, for the host may have it. */
export function cancelOutboxMessage(id: string): void {
  const send = running.get(id);
  const store = useOutboxStore.getState();
  if (!send || !store.waiting[id] || send.entry.sendStarted) return;
  send.cancel.abort();
  // The answers are still on their cards, which come back. Words go back to the chat's box.
  if (send.entry.questionIds) store.remove(id);
  else store.put({ ...send.entry, failure: "" });
}

/**
 * Shows the chat's messages that wait on the list and have no row: those meant for the host's
 * queue, and those left when the app closed. A row lives in memory only, and a message that is on
 * the way must not look lost.
 */
export function showLeftMessages(serverId: string, agentId: string): void {
  const session = useSessionStore.getState().sessions[serverId];
  if (!session) return;
  const shown = new Set(
    [
      ...(session.agentStreamTail.get(agentId) ?? []),
      ...(session.agentStreamHead.get(agentId) ?? []),
    ].flatMap((item) => (item.kind === "user_message" ? [item.clientMessageId ?? item.id] : [])),
  );
  const { entries, waiting } = useOutboxStore.getState();
  for (const entry of Object.values(entries).sort((a, b) => a.createdAt - b.createdAt)) {
    if (entry.serverId !== serverId || entry.agentId !== agentId) continue;
    if (entry.failure !== null || !(entry.id in waiting) || shown.has(entry.id)) continue;
    if (session.messageSubmissions.get(agentId)?.some((it) => it.clientMessageId === entry.id)) {
      continue;
    }
    const message = createSentUserMessage({
      clientMessageId: entry.id,
      text: entry.shownText ?? agentMessageText(entry.text, entry.spoken),
      attachments: entry.attachments,
      attachmentSubmitFormat: entry.attachmentSubmitFormat,
      timestamp: new Date(entry.createdAt),
    });
    createMessageSubmissionWriter(serverId).begin(agentId, message, {
      waitsForHost: waiting[entry.id],
    });
  }
}

/** The to-send list for one send to a chat. Create it before sending. */
export function createComposerOutbox(serverId: string, agentId: string): ComposerOutbox {
  return { serverId, since: readDeliveryCursor(serverId, agentId), send: sendThroughOutbox };
}

/** The message did not go out and is in the chat's message box now. */
export class MessageReturnedError extends Error {}

/** For a send that starts outside the message box: a message that fails to go out lands there. */
export function createReturningOutbox(serverId: string, agentId: string): ComposerOutbox {
  return {
    ...createComposerOutbox(serverId, agentId),
    send: async (entry) => {
      try {
        return await sendThroughOutbox(entry);
      } catch (error) {
        returnToBox(entry, error);
        throw new MessageReturnedError("The message is back in the box", { cause: error });
      }
    },
  };
}

/** Sends what a closed app or window left on the to-send list. */
function resumeSend(entry: OutboxEntry): void {
  const store = useOutboxStore.getState();
  store.put(entry);
  if (entry.failure !== null) return;
  // From the start, so its card or row does not say that nothing was sent.
  store.setWaiting(entry.id, false);
  void settleAlone(entry, run(entry));
}

/** Resolves once nothing on the to-send list needs the process: the Android service's JS task. */
function whenOutboxIdle(): Promise<void> {
  if (listKeptAlive().length === 0) return Promise.resolve();
  // Executor form: no shipped app code relies on Promise.withResolvers under Hermes.
  return new Promise((resolve) => idleWaiters.add(resolve));
}

/**
 * Photos take time, and so may a host's return. Words on their way take neither, unless the app
 * leaves the screen first: their link may be dead without a word yet, and by the time that shows,
 * Android no longer lets an app off the screen start its service.
 */
function listKeptAlive(): OutboxEntry[] {
  return [...running.values()]
    .filter((send) => !send.isResting)
    .filter(
      (send) => isAppAway || send.restTimer !== undefined || countOutboxPhotos(send.entry) > 0,
    )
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
  AppState.addEventListener("change", (state) => {
    isAppAway = state === "background";
    refreshKeepAlive();
  });
  takeOverSavedEntries(resumeSend);
}
