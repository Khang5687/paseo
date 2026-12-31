import { v4 as uuidv4 } from "uuid";
import type { AgentPermissionRequest } from "../../agent/agent-sdk-types.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import type { OwnedOperation, SessionDelivery } from "../owned-subscriptions/index.js";
import { VoiceSession, type VoiceSessionOptions } from "./voice-session.js";
import {
  createVoiceNavMemory,
  type VoiceFindChatsAnswer,
  type VoiceFindChatsQuery,
  type VoiceNavMemory,
} from "./voice-navigate.js";
import { MEDIA_PICK_TIMEOUT_MS, type VoiceMediaPick } from "./voice-attach-media.js";

/** How long a voice command waits for the app to say what its other hosts have. */
export const FIND_CHATS_TIMEOUT_MS = 3000;

type VoiceMessage = Extract<
  SessionInboundMessage,
  {
    type:
      | "voice_audio_chunk"
      | "abort_request"
      | "audio_played"
      | "set_voice_mode"
      | "voice.navigate.find_chats.response"
      | "voice.attach_media.response"
      | "voice.wake"
      | "voice.capture"
      | "voice.wake_error"
      | "dictation_stream_start"
      | "dictation_stream_chunk"
      | "dictation_stream_finish"
      | "dictation_stream_cancel";
  }
>;

type FindChatsResponse = Extract<VoiceMessage, { type: "voice.navigate.find_chats.response" }>;
type AttachMediaResponse = Extract<VoiceMessage, { type: "voice.attach_media.response" }>;

/**
 * Questions this daemon asked an app about its other hosts, by request id. An answer counts only
 * from the socket that was asked; no answer within `FIND_CHATS_TIMEOUT_MS` resolves null, and the
 * voice command goes on with this host's chats.
 */
export class FindChatsRequests {
  private readonly requests = new Map<
    string,
    {
      source: object;
      resolve: (answer: VoiceFindChatsAnswer | null) => void;
      timeout: ReturnType<typeof setTimeout>;
    }
  >();

  ask(
    source: object,
    emit: (message: SessionOutboundMessage) => void,
    query: VoiceFindChatsQuery,
  ): Promise<VoiceFindChatsAnswer | null> {
    const requestId = uuidv4();
    // The server's lib predates Promise.withResolvers.
    return new Promise((resolve) => {
      const timeout = setTimeout(() => this.settle(requestId, null), FIND_CHATS_TIMEOUT_MS);
      this.requests.set(requestId, { source, resolve, timeout });
      emit({ type: "voice.navigate.find_chats.request", payload: { requestId, query } });
    });
  }

  answer(source: object, payload: FindChatsResponse["payload"]): void {
    if (this.requests.get(payload.requestId)?.source !== source) return;
    this.settle(payload.requestId, { hostName: payload.hostName, matches: payload.matches });
  }

  private settle(requestId: string, answer: VoiceFindChatsAnswer | null): void {
    const request = this.requests.get(requestId);
    if (!request) return;
    clearTimeout(request.timeout);
    this.requests.delete(requestId);
    request.resolve(answer);
  }
}

/**
 * Photo pickers this daemon asked an app to open, by request id. An answer counts only from the
 * socket that was asked; a picker still open after `MEDIA_PICK_TIMEOUT_MS` resolves null.
 */
export class MediaPickRequests {
  private readonly requests = new Map<
    string,
    {
      source: object;
      resolve: (pick: VoiceMediaPick | null) => void;
      timeout: ReturnType<typeof setTimeout>;
    }
  >();

  ask(
    source: object,
    emit: (message: SessionOutboundMessage) => void,
    agentId: string,
  ): Promise<VoiceMediaPick | null> {
    const requestId = uuidv4();
    return new Promise((resolve) => {
      const timeout = setTimeout(() => this.settle(requestId, null), MEDIA_PICK_TIMEOUT_MS);
      this.requests.set(requestId, { source, resolve, timeout });
      emit({ type: "voice.attach_media.request", payload: { requestId, agentId } });
    });
  }

  answer(source: object, payload: AttachMediaResponse["payload"]): void {
    if (this.requests.get(payload.requestId)?.source !== source) return;
    this.settle(payload.requestId, {
      attachments: payload.attachments,
      tooLarge: payload.tooLarge ?? [],
      failed: payload.failed === true,
    });
  }

  private settle(requestId: string, pick: VoiceMediaPick | null): void {
    const request = this.requests.get(requestId);
    if (!request) return;
    clearTimeout(request.timeout);
    this.requests.delete(requestId);
    request.resolve(pick);
  }
}

interface ActiveVoiceSource {
  voice: VoiceSession;
  owner: OwnedOperation;
  pending: Set<Promise<void>>;
  closing: boolean;
}

/** Audio conversations belong to their requesting socket, including bootstrap and finalization. */
export class VoiceSessions {
  private readonly sources = new Map<object, ActiveVoiceSource>();
  /** Outlives each socket's voice session: moving to another chat starts a new one. */
  private readonly navMemory = new WeakMap<object, VoiceNavMemory>();
  /** Questions to the app about its other hosts. */
  private readonly findChats = new FindChatsRequests();
  /** Photo pickers open on the app. */
  private readonly mediaPicks = new MediaPickRequests();

  constructor(
    private readonly options: VoiceSessionOptions,
    private readonly delivery: SessionDelivery,
    private readonly demandChanged: () => void,
  ) {}

  get hasDemand(): boolean {
    return [...this.sources.values()].some((source) => !source.closing);
  }

  isActiveForAgent(agentId: string): boolean {
    return [...this.sources.values()].some(
      (source) => !source.closing && source.voice.isActiveForAgent(agentId),
    );
  }

  /** The agent asked the listener a question or for permission: read it aloud on the socket that has voice on. */
  announcePermissionRequest(agentId: string, request: AgentPermissionRequest): void {
    for (const source of this.sources.values()) {
      if (!source.closing && source.voice.isActiveForAgent(agentId)) {
        source.voice.announcePermissionRequest(agentId, request);
      }
    }
  }

  handlePermissionResolved(agentId: string, requestId: string): void {
    for (const source of this.sources.values()) {
      source.voice.handlePermissionResolved(agentId, requestId);
    }
  }

  /** The owner sent a chat a message: a name they fixed in a dictation is a new word candidate. */
  noteOwnerMessage(agentId: string, text: string, readCwd: () => Promise<string | null>): void {
    void this.options.voice?.terms?.noteSent(agentId, text, readCwd);
  }

  handleMessage(message: VoiceMessage): Promise<void> {
    const source = this.delivery.currentSource;
    if (!source) throw new Error("Voice request has no source");
    // An answer to a question this daemon asked: it never starts a voice session.
    if (message.type === "voice.navigate.find_chats.response") {
      this.findChats.answer(source, message.payload);
      return Promise.resolve();
    }
    if (message.type === "voice.attach_media.response") {
      this.mediaPicks.answer(source, message.payload);
      return Promise.resolve();
    }
    // A wake only opens the mic of a voice session that is already on.
    if (message.type === "voice.wake") {
      const active = this.sources.get(source);
      if (active && !active.closing) active.voice.handleWake(message.source);
      return Promise.resolve();
    }
    // A capture report only describes a voice session that is already on.
    if (message.type === "voice.capture") {
      const active = this.sources.get(source);
      if (active && !active.closing) active.voice.handleCaptureInfo(message.capture);
      return Promise.resolve();
    }
    // A wake word failure only matters to a voice session that is already on.
    if (message.type === "voice.wake_error") {
      const active = this.sources.get(source);
      if (active && !active.closing) active.voice.handleWakeWordError(message.message);
      return Promise.resolve();
    }
    const existing = this.sources.get(source);
    if (existing?.closing) return existing.owner.release().then(() => this.handleMessage(message));
    const active = existing ?? this.startSource(source);
    const pending = Promise.resolve().then(() => {
      return active.closing
        ? this.emitClosingDictationError(message)
        : this.dispatch(active.voice, message);
    });
    active.pending.add(pending);
    const finished = () => {
      active.pending.delete(pending);
      this.releaseIdle(active);
      return undefined;
    };
    void pending.then(finished, finished);
    return pending;
  }

  private startSource(source: object): ActiveVoiceSource {
    const owner = this.delivery.operation(isVoiceOutput, async () => {
      active.closing = true;
      this.demandChanged();
      // Cancel input immediately; restore agent configuration after bootstrap has settled.
      try {
        active.voice.cancel();
      } finally {
        await Promise.allSettled(active.pending);
        await active.voice.cleanup();
      }
      if (this.sources.get(source) === active) this.sources.delete(source);
    });
    const active: ActiveVoiceSource = {
      owner,
      pending: new Set(),
      closing: false,
      voice: new VoiceSession({
        ...this.options,
        host: {
          ...this.options.host,
          emit: (message) => owner.emit(message),
          findChatsOnOtherHosts: (query) =>
            this.findChats.ask(source, (message) => owner.emit(message), query),
          pickMedia: (agentId) =>
            this.mediaPicks.ask(source, (message) => owner.emit(message), agentId),
        },
        onIdle: () => this.releaseIdle(active),
        navMemory: this.navMemoryFor(source),
      }),
    };
    this.sources.set(source, active);
    this.demandChanged();
    return active;
  }

  private navMemoryFor(source: object): VoiceNavMemory {
    const existing = this.navMemory.get(source);
    if (existing) return existing;
    const created = createVoiceNavMemory();
    this.navMemory.set(source, created);
    return created;
  }

  private releaseIdle(source: ActiveVoiceSource): void {
    if (source.closing || source.pending.size > 0 || source.voice.hasDemand) return;
    void source.owner
      .release()
      .catch((error) =>
        this.options.logger.error({ err: error }, "Failed to release voice source"),
      );
  }

  private async emitClosingDictationError(message: VoiceMessage): Promise<void> {
    if (
      message.type !== "dictation_stream_start" &&
      message.type !== "dictation_stream_chunk" &&
      message.type !== "dictation_stream_finish"
    ) {
      return;
    }
    let owner: OwnedOperation;
    try {
      owner = this.delivery.operation(isVoiceOutput, () => {});
    } catch {
      // Socket is already detached/closed; nothing can be delivered.
      return;
    }
    try {
      owner.emit({
        type: "dictation_stream_error",
        payload: {
          dictationId: message.dictationId,
          error: "Voice session is closing",
          retryable: true,
        },
      });
    } finally {
      await owner.release();
    }
  }

  private async dispatch(voice: VoiceSession, message: VoiceMessage): Promise<void> {
    switch (message.type) {
      case "voice_audio_chunk":
        return voice.handleAudioChunk(message);
      case "abort_request":
        return voice.handleAbort();
      case "audio_played":
        return voice.handleAudioPlayed(message.id);
      case "set_voice_mode":
        return voice.handleSetVoiceMode(message.enabled, message.agentId, message.requestId, {
          navigation: message.navigation === true,
          navigationHosts: message.navigationHosts === true,
          stopListening: message.stopListening === true,
          micFlow: message.micFlow === true,
          arrival: message.arrival,
          attachMedia: message.attachMedia === true,
          liveText: message.liveText === true,
          alerts: message.alerts === true,
          waitingOver: message.waitingOver === true,
        });
      case "voice.navigate.find_chats.response":
      case "voice.attach_media.response":
      case "voice.wake":
      case "voice.capture":
      case "voice.wake_error":
        return;
      case "dictation_stream_start":
        return voice.handleDictationStreamStart(message);
      case "dictation_stream_chunk":
        return voice.handleDictationChunk({
          dictationId: message.dictationId,
          seq: message.seq,
          audioBase64: message.audio,
          format: message.format,
        });
      case "dictation_stream_finish":
        return voice.handleDictationFinish(message.dictationId, message.finalSeq);
      case "dictation_stream_cancel":
        return voice.handleDictationCancel(message.dictationId);
    }
  }
}

/** The messages a voice source may send its app; `SessionDelivery` drops the rest unlogged. */
export function isVoiceOutput(message: SessionOutboundMessage): boolean {
  switch (message.type) {
    case "audio_output":
    case "voice.live_text":
    case "voice.alert":
    case "voice.waiting_over":
    case "transcription_result":
    case "voice_input_state":
    case "voice.navigate":
    case "voice.stop":
    case "voice.listen_state":
    case "voice.navigate.find_chats.request":
    case "voice.attach_media.request":
    case "set_voice_mode_response":
    case "dictation_stream_ack":
    case "dictation_stream_partial":
    case "dictation_stream_final":
    case "dictation_stream_error":
    case "dictation_stream_finish_accepted":
    case "activity_log":
      return true;
    default:
      return false;
  }
}
