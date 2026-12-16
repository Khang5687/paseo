import { createHash } from "node:crypto";
import type {
  AgentMessagesCopyPut,
  AgentMessagesCopyStatePayload,
} from "@getpaseo/client/internal/daemon-client";
import { INDEX_SIZE_LIMIT_BYTES } from "./backfill.js";
import type { CopiedChat, IndexedScope, MessageSearchStore } from "./store.js";

/**
 * Copies of another host's searchable messages. A host that sleeps (the source) pushes its own
 * index rows to an always-on host (the target), which keeps them under the source's serverId, so
 * a search there still finds the source's chats while it sleeps. The target keeps, per chat, the
 * same scope bookkeeping as its own index; the source reads it, and sends what changed since.
 */

/** Messages per history batch, as the indexer reads them. */
const BATCH = 100;
/** Text sent in one put, so a large first copy goes as many small requests. */
const PUT_TEXT_BYTES = 512 * 1024;
const PUT_CHATS = 200;

export type CopyHistory = NonNullable<AgentMessagesCopyPut["histories"]>[number];

/** What the source needs from the target: its two copy requests. */
export interface MessageCopyTarget {
  getMessageCopyState(): Promise<AgentMessagesCopyStatePayload>;
  putMessageCopy(put: AgentMessagesCopyPut): Promise<{ full: boolean }>;
}

/** A chat's own fields without the hash, as the source describes it. */
export type CopiedChatFields = Omit<CopiedChat, "hash">;

export function withHash(chat: CopiedChatFields): CopiedChat {
  const hash = createHash("sha1").update(JSON.stringify(chat)).digest("base64url");
  return { ...chat, hash };
}

function isFull(store: MessageSearchStore): boolean {
  return store.sizeBytes() >= INDEX_SIZE_LIMIT_BYTES;
}

/** How far a target's copy of one source goes. */
export type MessageCopyState = Omit<AgentMessagesCopyStatePayload, "requestId" | "error">;

/** Target side: how far the copy of `host` goes. */
export function readCopyState(store: MessageSearchStore, host: string): MessageCopyState {
  const chatHashes: Record<string, string> = {};
  for (const chat of store.copiedChats(host).values()) chatHashes[chat.agentId] = chat.hash;
  return { scopes: [...store.scopes(host).values()], chatHashes, full: isFull(store) };
}

/**
 * Target side: applies one put from `host`. Removals and chat fields always apply; messages only
 * while the index is under its size limit, the same limit that stops reading old chats.
 */
export function takeCopy(
  store: MessageSearchStore,
  host: string,
  put: AgentMessagesCopyPut,
): { full: boolean } {
  for (const agentId of put.removed ?? []) store.removeAgent(agentId, host);
  store.saveCopiedChats(host, put.chats ?? []);
  const histories = put.histories ?? [];
  if (histories.length > 0 && isFull(store)) return { full: true };
  for (const { reset, messages, ...scope } of histories) {
    store.saveBatch({ host, scope, reset, messages });
  }
  return { full: histories.length > 0 && isFull(store) };
}

/** Where the copy of one chat starts its next pass, or null when it is current. */
function nextPass(
  local: IndexedScope,
  remote: IndexedScope | undefined,
): { scope: IndexedScope; reset: boolean } | null {
  if (!remote || remote.epoch !== local.epoch || remote.retirementCount !== local.retirementCount) {
    return {
      scope: {
        agentId: local.agentId,
        epoch: local.epoch,
        retirementCount: local.retirementCount,
        syncedSeq: 0,
        targetSeq: local.syncedSeq,
        cursor: -1,
      },
      reset: true,
    };
  }
  // A pass cut short keeps its end, so messages that grew behind its cursor are sent next pass.
  if (remote.cursor !== -1) return { scope: remote, reset: false };
  if (remote.syncedSeq === local.syncedSeq) return null;
  return { scope: { ...remote, targetSeq: local.syncedSeq }, reset: false };
}

/**
 * Source side: brings the target's copy up to this host's index. `chats` are the chats search may
 * show, each with an indexed history; anything else the target holds is removed. Only histories
 * the index holds up to date are sent. Returns whether the target refused messages for size.
 */
export async function sendCopy(input: {
  store: MessageSearchStore;
  chats: readonly CopiedChat[];
  target: MessageCopyTarget;
}): Promise<{ full: boolean }> {
  const { store, target } = input;
  const state = await target.getMessageCopyState();
  const remote = new Map(state.scopes.map((scope) => [scope.agentId, scope]));
  const wanted = new Map(input.chats.map((chat) => [chat.agentId, chat]));
  const held = new Set([...remote.keys(), ...Object.keys(state.chatHashes)]);
  const removed = [...held].filter((agentId) => !wanted.has(agentId));
  const changed = input.chats.filter((chat) => state.chatHashes[chat.agentId] !== chat.hash);
  for (let index = 0; index < Math.max(removed.length, changed.length); index += PUT_CHATS) {
    await target.putMessageCopy({
      removed: removed.slice(index, index + PUT_CHATS),
      chats: changed.slice(index, index + PUT_CHATS),
    });
  }
  if (state.full) return { full: true };

  const local = store.scopes();
  let pending: CopyHistory[] = [];
  let pendingBytes = 0;
  const flush = async (): Promise<boolean> => {
    if (pending.length === 0) return false;
    const { full } = await target.putMessageCopy({ histories: pending });
    pending = [];
    pendingBytes = 0;
    return full;
  };
  for (const agentId of wanted.keys()) {
    const own = local.get(agentId);
    if (!own || own.cursor !== -1) continue;
    const pass = nextPass(own, remote.get(agentId));
    if (!pass) continue;
    let { scope, reset } = pass;
    for (;;) {
      const messages = store.localMessages(agentId, {
        sinceSeq: scope.syncedSeq,
        afterSeqStart: scope.cursor,
        limit: BATCH,
      });
      const done = messages.length < BATCH;
      scope = done
        ? { ...scope, syncedSeq: scope.targetSeq, cursor: -1 }
        : { ...scope, cursor: messages.at(-1)!.seqStart };
      pending.push({ ...scope, reset, messages });
      reset = false;
      for (const message of messages) pendingBytes += message.text.length;
      if (pendingBytes >= PUT_TEXT_BYTES && (await flush())) return { full: true };
      if (done) break;
    }
  }
  return { full: await flush() };
}
