import { v4 as uuidv4 } from "uuid";
import { z } from "zod";
import type pino from "pino";
import type { ToolPolicy } from "@getpaseo/protocol/agent-types";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type {
  SessionInboundMessage,
  SessionOutboundMessage,
  UploadedFileAttachment,
} from "../../messages.js";
import { TTSManager } from "../../agent/tts-manager.js";
import { STTManager } from "../../agent/stt-manager.js";
import type { SpeechToTextProvider, TextToSpeechProvider } from "../../speech/speech-provider.js";
import type { TurnDetectionProvider } from "../../speech/turn-detection-provider.js";
import { maybePersistTtsDebugAudio } from "../../agent/tts-debug.js";
import { isPaseoDictationDebugEnabled } from "../../agent/recordings-debug.js";
import {
  DictationStreamManager,
  type DictationStreamOutboundMessage,
} from "../../dictation/dictation-stream-manager.js";
import { createVoiceTurnController, type VoiceTurnController } from "./voice-turn-controller.js";
import {
  buildVoiceModeSystemPrompt,
  buildVoiceModeToolPolicy,
  stripVoiceModeSystemPrompt,
  stripVoiceModeToolPolicy,
} from "../../voice-config.js";
import { VOICE_ACTIVE_ELSEWHERE_REASON_CODE } from "@getpaseo/protocol/voice";
import { VoiceModeAlreadyActiveError } from "../../voice-types.js";
import type { VoiceCallerContext, VoiceSpeakHandler } from "../../voice-types.js";
import type { ManagedAgent } from "../../agent/agent-manager.js";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentSessionConfig,
} from "../../agent/agent-sdk-types.js";
import { prepareTextForSpeech } from "./speech-text.js";
import {
  buildPermissionReminderSpeech,
  buildPermissionSpeech,
  buildQuestionSpeech,
  buildUnclearAnswerSpeech,
  interpretSpokenAnswer,
  parseSpokenQuestions,
  type SpokenQuestion,
} from "./spoken-question.js";
import {
  CANCELLED_SPEECH,
  OVER_REMINDER_SPEECH,
  SHORT_WORD_CONFIRM_MS,
  VoiceSendGate,
} from "./send-gate.js";
import { SEND_CUE_FORMAT, sendCuePcm, wakeCuePcm } from "./send-cue.js";
import { isCancelCommand, type VoiceSendMode } from "./send-words.js";
import { dropWakeWord } from "./wake-word-text.js";
import type { SpokenTextCleaner, VoiceCleanupContext } from "./voice-cleanup.js";
import type { Dictation, VoiceTermsService } from "../../speech/voice-term-candidates.js";
import { voiceTermsTraceFields, type VoiceTerms } from "../../speech/voice-terms.js";
import {
  DEFAULT_REPLY_WINDOW_MS,
  VoiceMicFlow,
  type VoiceListenMode,
  type VoiceListenState,
} from "./mic-flow.js";
import { VOICE_OFF_SPEECH, isStopListeningCommand } from "./stop-listening.js";
import { matchStopWord, opensWithEchoOfSpeech } from "./stop-words.js";
import type { VoiceChat, VoiceChatProject } from "@getpaseo/protocol/voice/chat-directory";
import { pickHostMatch, scoreGoToTarget } from "@getpaseo/protocol/voice/chat-match";
import {
  NO_CHAT_SPEECH,
  NO_PREVIOUS_CHAT_SPEECH,
  NO_MACHINE_SPEECH,
  buildAlreadyHereSpeech,
  buildArrivedSpeech,
  buildChatListSpeech,
  buildChooseHostSpeech,
  buildHostOfflineSpeech,
  buildNoChatsSpeech,
  buildOnlyChatSpeech,
  buildPreviousOfflineSpeech,
  createVoiceNavMemory,
  findVoiceChat,
  parseVoiceNavCommand,
  resolveChatPick,
  resolveHostPick,
  type VoiceFindChatsAnswer,
  type VoiceFindChatsQuery,
  type VoiceHostRef,
  type VoiceNavMemory,
  type VoiceChatTarget,
} from "./voice-navigate.js";
import {
  OPENING_PICKER_SPEECH,
  buildMediaPickSpeech,
  isAttachMediaCommand,
  type VoiceMediaPick,
} from "./voice-attach-media.js";
import {
  SIDE_HELPER_FAILED_SPEECH,
  SIDE_HELPER_TIMEOUT_MS,
  SIDE_HELPER_WAIT_MS,
  SIDE_HELPER_WAIT_SPEECH,
  SIDE_HELPER_WAKE_SPEECH,
  parseSideHelperCall,
  type SideHelperCall,
} from "./voice-side-helper.js";
import {
  SIDE_TOPIC_FOLLOW_UP_MS,
  SIDE_TOPIC_NEW_SPEECH,
  SIDE_TOPIC_SLOW_SPEECH,
  SIDE_TOPIC_TIMEOUT_MS,
  parseAskChat,
  parseSideTopicFollowUp,
  resolveAskChat,
  sideTopicSpeech,
  type VoiceSideTopicThread,
} from "./voice-side-topic.js";
import {
  HELPER_CONFIRM_SILENCE_MS,
  HELPER_DROPPED_SPEECH,
  HELPER_FAILED_ACTION_SPEECH,
  classifyConfirmation,
  type SideHelperReply,
  type VoiceHelperAction,
} from "./voice-helper-actions.js";
import type { LocalSpeechModelId } from "../../speech/providers/local/models.js";
import { toResolver, type Resolvable } from "../../speech/provider-resolver.js";
import type { SpeechReadinessSnapshot, SpeechReadinessState } from "../../speech/speech-runtime.js";
import { parsePcmRateFromFormat } from "../../speech/audio.js";
import {
  MicLevelMeter,
  VoiceTrace,
  playbackStopReason,
  shortTurnId,
  type VoiceTraceStore,
} from "./voice-trace.js";

type VoiceCaptureInfo = Extract<SessionInboundMessage, { type: "voice.capture" }>["capture"];

/** How long a send beep the app has not acked stays known to the trace, for a late ack. */
const UNPLAYED_BEEP_KEPT_MS = 60_000;
const PCM_SAMPLE_RATE = 16000;
const PCM_CHANNELS = 1;
const PCM_BITS_PER_SAMPLE = 16;
const PCM_BYTES_PER_MS = (PCM_SAMPLE_RATE * PCM_CHANNELS * (PCM_BITS_PER_SAMPLE / 8)) / 1000;
const MIN_STREAMING_SEGMENT_DURATION_MS = 1000;
const MIN_STREAMING_SEGMENT_BYTES = Math.round(
  PCM_BYTES_PER_MS * MIN_STREAMING_SEGMENT_DURATION_MS,
);
const AgentIdSchema = z.guid();

type ProcessingPhase = "idle" | "transcribing";

interface VoiceModeBaseConfig {
  systemPrompt?: string;
  toolPolicy?: ToolPolicy;
}

/** A project whose chat names were read out, waiting for the pick. */
interface PendingChatPick {
  project: VoiceChatProject;
  host?: VoiceHostRef;
}

/** A project (and chat) a go-to names on one machine; `host` unset is this machine. */
interface NavChoice {
  project: VoiceChatProject;
  chat: VoiceChat | null;
  host?: VoiceHostRef;
  /** The machine's name in the app, this one included: what "Omen or Mac?" says. */
  hostName: string;
  online: boolean;
  score: number;
}

/** What the app sends with `set_voice_mode` when it moved voice here from another host. */
export interface VoiceArrival {
  speech?: string;
  previous?: { serverId: string; agentId: string };
}

/**
 * A "Paseo, ..." action waiting on the owner: a read-back to confirm, or "Which one?" after
 * the words named a project with several chats. One at a time.
 */
interface PendingHelperStep {
  reply: Extract<SideHelperReply, { kind: "confirm" | "pick" }>;
  /** Unclear replies so far; the second one drops the action. */
  unclear: number;
  /** Past this, quiet drops the action even while speech seems to go on (a stuck VAD). */
  expiresAt: number;
}

/** A reply still being spoken when the quiet timer ends gets this much longer. */
const HELPER_SPEECH_GRACE_MS = 1000;
/** Longest a pending action can wait, however long the owner keeps talking. */
const HELPER_PENDING_MAX_MS = 30_000;
const HELPER_PICK_AGAIN_SPEECH = "Which one? Say a name or a number.";

/** Speech that began while the agent spoke; `stopped` once a stop word cut the agent's voice. */
interface SpeechOverPlayback {
  startedAt: number;
  stopped: boolean;
}
/** Finished sentences kept for the echo check of speech that outlasts them. */
const RECENT_SPEECH_KEPT = 3;
/**
 * Speech that outlasts the agent's voice is its echo only when at least this many of the agent's
 * words came back in a row; a one- or two-word answer often repeats an option it just read.
 */
const ECHO_MIN_WORDS_AFTER_SPEECH = 3;
/** Talk over the agent's voice shorter than this is noise, not a message. */
const OVER_VOICE_MIN_WORDS = 3;
/** Quiet after the agent's last clip before talk kept over its voice is sent. */
const OVER_VOICE_SEND_AFTER_MS = 1_000;
/** Said in the earbuds when 10 s of talk gave no words (`warnNoText`). */
const NO_TEXT_WARNING_SPEECH = "I'm not getting your words.";
/** A turn this long with no text was real talk, not a cough: the trace marks it lost. */
const LOST_TURN_MIN_SPEECH_MS = 2_000;

/** Why a turn's text never came, or null when it is not lost (it has text, or was too short to count). */
function lostTurnReason(turn: {
  text: string;
  speechMs: number;
  timedOut: boolean;
  isLowConfidence: boolean | undefined;
}): string | null {
  if (turn.text || turn.speechMs < LOST_TURN_MIN_SPEECH_MS) return null;
  if (turn.timedOut) return "speech-to-text timed out";
  return turn.isLowConfidence ? "low confidence" : "no text";
}

/** The mic flow on this session's settings; "always" with the default window when none are set. */
function createMicFlow(
  voice: VoiceSessionOptions["voice"],
  hooks: { emit: (state: VoiceListenState) => void; onClosed: () => void },
): VoiceMicFlow {
  return new VoiceMicFlow({
    getMode: voice?.listenMode ?? (() => "always" as const),
    getReplyWindowMs: voice?.replyWindowMs ?? (() => DEFAULT_REPLY_WINDOW_MS),
    ...hooks,
  });
}

interface PendingSpokenQuestion {
  agentId: string;
  request: AgentPermissionRequest;
  questions: SpokenQuestion[];
  /** The question being asked now; a card with several questions is read one at a time. */
  index: number;
  answers: Record<string, string>;
}

interface AudioBufferState {
  chunks: Buffer[];
  format: string;
  isPCM: boolean;
  totalPCMBytes: number;
}

interface VoiceTranscriptionResultPayload {
  text: string;
  requestId: string;
  language?: string;
  duration?: number;
  avgLogprob?: number;
  isLowConfidence?: boolean;
  byteLength?: number;
  format?: string;
  debugRecordingPath?: string;
  /** The trace already has a `turn.lost` for this empty turn. */
  lostTraced?: boolean;
}

interface VoiceFeatureUnavailableContext {
  reasonCode: SpeechReadinessSnapshot["voiceFeature"]["reasonCode"];
  message: string;
  retryable: boolean;
  missingModelIds: LocalSpeechModelId[];
}

interface VoiceFeatureUnavailableResponseMetadata {
  reasonCode?: SpeechReadinessSnapshot["voiceFeature"]["reasonCode"];
  retryable?: boolean;
  missingModelIds?: LocalSpeechModelId[];
}

class VoiceFeatureUnavailableError extends Error {
  readonly reasonCode: SpeechReadinessSnapshot["voiceFeature"]["reasonCode"];
  readonly retryable: boolean;
  readonly missingModelIds: LocalSpeechModelId[];

  constructor(context: VoiceFeatureUnavailableContext) {
    super(context.message);
    this.name = "VoiceFeatureUnavailableError";
    this.reasonCode = context.reasonCode;
    this.retryable = context.retryable;
    this.missingModelIds = [...context.missingModelIds];
  }
}

function convertPCMToWavBuffer(
  pcmBuffer: Buffer,
  sampleRate: number,
  channels: number,
  bitsPerSample: number,
): Buffer {
  const headerSize = 44;
  const wavBuffer = Buffer.alloc(headerSize + pcmBuffer.length);
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;

  wavBuffer.write("RIFF", 0);
  wavBuffer.writeUInt32LE(36 + pcmBuffer.length, 4);
  wavBuffer.write("WAVE", 8);
  wavBuffer.write("fmt ", 12);
  wavBuffer.writeUInt32LE(16, 16);
  wavBuffer.writeUInt16LE(1, 20);
  wavBuffer.writeUInt16LE(channels, 22);
  wavBuffer.writeUInt32LE(sampleRate, 24);
  wavBuffer.writeUInt32LE(byteRate, 28);
  wavBuffer.writeUInt16LE(blockAlign, 32);
  wavBuffer.writeUInt16LE(bitsPerSample, 34);
  wavBuffer.write("data", 36);
  wavBuffer.writeUInt32LE(pcmBuffer.length, 40);
  pcmBuffer.copy(wavBuffer, 44);

  return wavBuffer;
}

/**
 * The agent-facing operations VoiceSession needs from the session that owns it.
 * VoiceSession owns all voice/audio state; it reaches back through this narrow
 * seam only to deliver transcripts to the agent, drive TTS playback, and
 * abort/inspect the active agent run.
 */
export interface VoiceSessionHost {
  emit(msg: SessionOutboundMessage): void;
  loadAgent(agentId: string): Promise<ManagedAgent>;
  /** Why an agent of this provider would have no `speak` tool, or null when it has one. */
  reloadAgentSession(
    agentId: string,
    overrides: Partial<AgentSessionConfig>,
    options?: { requireVoiceSpeak?: boolean },
  ): Promise<ManagedAgent>;
  respondToPermission(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<void>;
  rewriteClosedAgentConfig(options: {
    agentId: string;
    config: Pick<AgentSessionConfig, "systemPrompt" | "toolPolicy">;
  }): Promise<void>;
  sendSpokenInput(
    agentId: string,
    text: string,
    /** `attachments`: photos and videos picked after "attach a photo", already uploaded. */
    options: { speakToolReady: boolean; attachments?: UploadedFileAttachment[] },
  ): Promise<void>;
  /**
   * Adds words to the end of the chat's message box draft (daemon-owned, so every app shows it).
   * Rejects when the words could not be kept there.
   */
  saveSpokenDraft?(agentId: string, text: string): Promise<void>;
  interruptAgentIfRunning(agentId: string): Promise<void>;
  hasActiveAgentRun(agentId: string | null): boolean;
  /** Resolves once the agent has no run in flight, or the signal aborts. */
  waitForAgentIdle(agentId: string, signal?: AbortSignal): Promise<void>;
  /**
   * Projects and chats a spoken "go to" can name on this host. Other hosts' chats come from the
   * app (`findChatsOnOtherHosts`), which knows every host.
   */
  listVoiceChats(): Promise<VoiceChatProject[]>;
  /**
   * Asks the app that has voice on which of its other hosts has a name or a chat. Set per socket
   * by `VoiceSessions`; resolves null when the app does not answer in time.
   */
  findChatsOnOtherHosts?(query: VoiceFindChatsQuery): Promise<VoiceFindChatsAnswer | null>;
  /**
   * Answers a "Paseo, ..." question from this daemon's chat data, or proposes an action for the
   * owner to confirm. Absent: the words go to the chat like any other. Aborting `signal` cancels
   * the model call.
   */
  askSideHelper?(input: {
    question: string;
    currentAgentId: string | null;
    signal: AbortSignal;
  }): Promise<SideHelperReply>;
  /** Runs an action the owner confirmed out loud; resolves to what to say ("Sent."). */
  runSideHelperAction?(action: VoiceHelperAction): Promise<string>;
  /**
   * The chat's title and workspace, a spelling reference for word cleanup, and its folder, which
   * picks the word files.
   */
  describeSpokenContext?(agentId: string): Promise<VoiceCleanupContext & { cwd?: string }>;
  /**
   * Asks a chat's "By the way" copy (docs/by-the-way.md) and resolves once it answered: a new
   * topic when `topicId` is null, a follow-up in that topic otherwise. `answer` is null when the
   * copy failed. Absent: "Paseo, ask <chat> …" goes to the side helper like any question.
   */
  askSideTopic?(input: {
    agentId: string;
    topicId: string | null;
    question: string;
    signal: AbortSignal;
  }): Promise<{ topicId: string; answer: string | null }>;
  /**
   * Asks the app that has voice on to open its photo and video picker for `agentId`'s chat. Set
   * per socket by `VoiceSessions`; resolves null when the app does not answer in time.
   */
  pickMedia?(agentId: string): Promise<VoiceMediaPick | null>;
}

export interface VoiceSessionOptions {
  host: VoiceSessionHost;
  logger: pino.Logger;
  sessionId: string;
  onIdle?: () => void;
  sttLanguage?: string;
  tts: Resolvable<TextToSpeechProvider | null>;
  stt: Resolvable<SpeechToTextProvider | null>;
  voice?: {
    turnDetection?: Resolvable<TurnDetectionProvider | null>;
    /** The host's send mode, read at every utterance so a settings change applies at once. */
    sendMode?: () => VoiceSendMode;
    /** The host's read-back speed, read at every sentence so a settings change applies at once. */
    speechSpeed?: () => number;
    /** Whether the send beep plays, read at every utterance so a settings change applies at once. */
    sendBeep?: () => boolean;
    /** Whether 10 s of talk with no words is spoken and buzzed (`warnNoText`); read each time. */
    noTextWarning?: () => boolean;
    /** Where each voice turn is written down (`voice-trace.ts`); none: nothing is traced. */
    trace?: VoiceTraceStore;
    /**
     * Whether smart end-of-talk is on, read at every utterance so a settings change applies at
     * once. It only acts in the "auto" send mode.
     */
    smartEnd?: () => boolean;
    /** "always" or "wake" (the mic flow), read at every chunk so a settings change applies at once. */
    listenMode?: () => VoiceListenMode;
    /** How long the mic stays open after the agent speaks, in "wake" mode. */
    replyWindowMs?: () => number;
    /**
     * "Clean up my words": cleans a spoken message (voice mode) and a dictation before they go
     * on. None: the raw words go on.
     */
    cleanup?: SpokenTextCleaner;
    /** The owner's word files, for speech-to-text and cleanup. None: the built-in words only. */
    terms?: VoiceTermsService;
  };
  voiceBridge?: {
    registerVoiceSpeakHandler?: (agentId: string, handler: VoiceSpeakHandler) => void;
    unregisterVoiceSpeakHandler?: (agentId: string) => void;
    registerVoiceCallerContext?: (agentId: string, context: VoiceCallerContext) => void;
    unregisterVoiceCallerContext?: (agentId: string) => void;
  };
  dictation?: {
    finalTimeoutMs?: number;
    stt?: Resolvable<SpeechToTextProvider | null>;
    sttLanguage?: string;
    /** `features.dictation.wholeRecording`, read at each dictation. */
    wholeRecording?: () => boolean;
    getSpeechReadiness?: () => SpeechReadinessSnapshot;
  };
  /** Kept by the caller per socket, so "go back" and the arrival speech survive a move. */
  navMemory?: VoiceNavMemory;
}

/**
 * Owns the voice half of a client session: speech-to-text/text-to-speech
 * managers, dictation streaming, the barge-in audio-buffering state machine,
 * voice-turn detection, and the MCP voice bridge. The session delegates the
 * voice/dictation/abort message types here and otherwise knows nothing about
 * audio buffering or processing phases.
 */
export class VoiceSession {
  private readonly host: VoiceSessionHost;
  private readonly sessionLogger: pino.Logger;
  private readonly sessionId: string;
  private readonly sttLanguage: string;

  private abortController: AbortController;
  private closed = false;
  private readonly onIdle: (() => void) | undefined;
  private processingPhase: ProcessingPhase = "idle";

  private isVoiceMode = false;
  /** Set from the moment the detector hears the user until their turn ends. */
  private userTurn: { ended: Promise<boolean>; end: (playHeldSpeech: boolean) => void } | null =
    null;

  private readonly dictationStreamManager: DictationStreamManager;
  private readonly resolveVoiceTurnDetection: () => TurnDetectionProvider | null;
  private voiceTurnController: VoiceTurnController | null = null;
  private voiceInputChunkCount = 0;
  private voiceInputBytes = 0;
  private voiceInputWindowStartedAt = Date.now();

  // Audio buffering for interruption handling
  private pendingAudioSegments: Array<{ audio: Buffer; format: string }> = [];
  private bufferTimeout: ReturnType<typeof setTimeout> | null = null;
  private audioBuffer: AudioBufferState | null = null;

  // Optional TTS debug capture (persisted per utterance)
  private readonly ttsDebugStreams = new Map<string, { format: string; chunks: Buffer[] }>();

  private readonly ttsManager: TTSManager;
  private readonly sttManager: STTManager;

  private readonly registerVoiceSpeakHandler?: (
    agentId: string,
    handler: VoiceSpeakHandler,
  ) => void;
  private readonly unregisterVoiceSpeakHandler?: (agentId: string) => void;
  private readonly registerVoiceCallerContext?: (
    agentId: string,
    context: VoiceCallerContext,
  ) => void;
  private readonly unregisterVoiceCallerContext?: (agentId: string) => void;
  private readonly getSpeechReadiness?: () => SpeechReadinessSnapshot;

  private voiceModeAgentId: string | null = null;
  private voiceModeBaseConfig: VoiceModeBaseConfig | null = null;
  /** Set while voice mode started during a run and the voice prompt waits for the run to end. */
  private deferredVoicePrompt: AbortController | null = null;

  private pendingQuestion: PendingSpokenQuestion | null = null;
  private readonly announcedRequestIds = new Set<string>();
  /** Permission prompts read aloud and still waiting for an on-screen answer. */
  private readonly pendingPermissionIds = new Set<string>();
  private announcementChain: Promise<void> = Promise.resolve();
  /** When a spoken utterance becomes a message: send mode, beep, hold and "cancel". */
  private readonly sendGate: VoiceSendGate;
  private readonly navMemory: VoiceNavMemory;
  /** The app moves voice on `voice.navigate`; only then is speech read as a navigation command. */
  private navigationEnabled = false;
  /** The app also finds chats on its other hosts and moves voice there. */
  private navigationHostsEnabled = false;
  /** The app ends voice on `voice.stop`; only then is speech read as a stop command. */
  private stopListeningEnabled = false;
  /** "Stop listening" was said; "Voice off." plays, then the app ends voice. */
  private stopListeningPending = false;
  /** Chat names were read out; the next utterance picks one. */
  private pendingChatPick: PendingChatPick | null = null;
  /** The same name is on several machines; the next utterance picks the machine. */
  private pendingHostPick: NavChoice[] | null = null;
  /** Send gate state: a held message, or over-mode text waiting for its "over". */
  private expectingShortWord = false;
  /** Speech clips being played now; the VAD keeps its long window while any plays. */
  private activePlaybacks = 0;
  private appliedSpeechConfirmMs: number | null = null;
  private appliedSmartEnd: boolean | null = null;
  private readonly resolveSmartEnd: () => boolean;
  private readonly resolveNoTextWarning: () => boolean;
  private readonly resolveSendMode: () => VoiceSendMode;
  /** "Paseo." was said alone; the next utterance is the side question. */
  private sideHelperWoken = false;
  /** The side question being answered; a newer one or voice off cancels it. */
  private sideHelperRun: AbortController | null = null;
  /** The action waiting for "yes" (or for "which one?"), and its quiet timer. */
  private helperPending: PendingHelperStep | null = null;
  private helperSilenceTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The side topic voice last asked: "and…" or "what about…" before `until` follows up in it.
   * After "new question" alone, `awaitingQuestion`: the next words start a fresh topic there.
   */
  private sideTopicThread: VoiceSideTopicThread | null = null;
  /** When speech becomes turns: always, or asleep/reply window/wake word (`mic-flow.ts`). */
  private readonly micFlow: VoiceMicFlow;
  /** Waits for the agent's run to end after a spoken message, so a silent reply opens the mic. */
  private runEndWatch: AbortController | null = null;
  /** The utterance that began over the agent's voice, until its transcript is handled. */
  private speechOverPlayback: SpeechOverPlayback | null = null;
  /** Each voice turn, written down so a missed or wrong turn can be explained afterward. */
  private readonly trace: VoiceTrace;
  /** When the VAD last heard speech stop: the pause before the next turn. */
  private lastSpeechStoppedAt: number | null = null;
  /** Send beeps and wake cues not yet acknowledged by the app, by audio id. */
  private readonly unplayedSendBeeps = new Map<
    string,
    { cue: "beep" | "wake"; sentAt: number; turn: string | null; released: boolean }
  >();
  /** The app shows the owner's words as he talks (`voice.live_text`). */
  private liveTextEnabled = false;
  private lastLiveText = "";
  /** The app buzzes the phone on `voice.alert`. */
  private alertsEnabled = false;
  /** The app shows "Say 'over' to send" on `voice.waiting_over`. */
  private waitingOverEnabled = false;
  /** Mic level once a second for the trace, while the mic is open. */
  private readonly micLevel = new MicLevelMeter();
  /** What the agent is saying now and just said, so its echo never counts as the owner's words. */
  private readonly speakingNow: string[] = [];
  private recentSpeech: string[] = [];
  /** Talk over the agent's voice with no stop word, sent when the voice ends (`keepTalkOverVoice`). */
  private heldOverVoice: string | null = null;
  private heldOverVoiceTimer: ReturnType<typeof setTimeout> | undefined;
  /** The app opens its photo and video picker on "attach a photo". */
  private attachMediaEnabled = false;
  /** Set while the picker is open on the app: speech is dropped until it closes. */
  private mediaPick: object | null = null;
  /** Picked and uploaded; they go with the next spoken message. */
  private pendingMediaAttachments: UploadedFileAttachment[] = [];
  private readonly wordCleanup: SpokenTextCleaner | undefined;
  private readonly voiceTerms: VoiceTermsService | undefined;
  /** The voice chat's words, read again at every utterance so an edited file applies. */
  private chatTerms: VoiceTerms | undefined;

  private createDictationStreamManager(options: VoiceSessionOptions): DictationStreamManager {
    const { dictation, voice } = options;
    const cleanup = voice?.cleanup;
    const terms = voice?.terms;
    return new DictationStreamManager({
      ...(terms
        ? {
            loadTerms: async (agentId: string | null) =>
              terms.load((await this.readSpokenContext(agentId)).cwd ?? null),
            onFinal: (agentId: string, noted: Dictation) => terms.noteDictation(agentId, noted),
          }
        : {}),
      logger: this.sessionLogger,
      sessionId: this.sessionId,
      emit: (msg) => this.handleDictationManagerMessage(msg),
      stt: dictation?.stt ?? null,
      language: dictation?.sttLanguage,
      finalTimeoutMs: dictation?.finalTimeoutMs,
      wholeRecording: dictation?.wholeRecording,
      onIdle: this.onIdle,
      trace: voice?.trace,
      cleanup: cleanup
        ? {
            clean: (text, agentId, trace) => this.cleanSpokenText(text, agentId, trace),
            budgetMs: () => cleanup.budgetMs(),
          }
        : undefined,
    });
  }

  constructor(options: VoiceSessionOptions) {
    const { host, logger, sessionId, sttLanguage, tts, stt, voice, voiceBridge, dictation } =
      options;
    this.host = host;
    this.onIdle = options.onIdle;
    this.sessionLogger = logger;
    this.sessionId = sessionId;
    this.sttLanguage = sttLanguage ?? "en";
    this.abortController = new AbortController();
    this.trace = new VoiceTrace(voice?.trace, () => this.voiceModeAgentId);
    this.wordCleanup = voice?.cleanup;
    this.voiceTerms = voice?.terms;

    this.resolveVoiceTurnDetection = toResolver(voice?.turnDetection ?? null);
    this.registerVoiceSpeakHandler = voiceBridge?.registerVoiceSpeakHandler;
    this.unregisterVoiceSpeakHandler = voiceBridge?.unregisterVoiceSpeakHandler;
    this.registerVoiceCallerContext = voiceBridge?.registerVoiceCallerContext;
    this.unregisterVoiceCallerContext = voiceBridge?.unregisterVoiceCallerContext;
    this.getSpeechReadiness = dictation?.getSpeechReadiness;

    this.ttsManager = new TTSManager(this.sessionId, this.sessionLogger, tts, {
      speed: voice?.speechSpeed,
      onFallback: (reason) => this.trace.event("tts.fallback", { reason }, { turn: null }),
    });
    this.sttManager = new STTManager(this.sessionId, this.sessionLogger, stt, {
      language: sttLanguage,
    });
    this.dictationStreamManager = this.createDictationStreamManager(options);
    this.resolveSendMode = voice?.sendMode ?? (() => "auto" as const);
    this.resolveSmartEnd = voice?.smartEnd ?? (() => false);
    this.resolveNoTextWarning = voice?.noTextWarning ?? (() => true);
    this.sendGate = new VoiceSendGate({
      getMode: this.resolveSendMode,
      isSmartEnd: this.resolveSmartEnd,
      send: (text) => this.deliverSpokenMessage(text),
      playSendCue: () => {
        if (voice?.sendBeep?.() !== false) this.playSendCue();
      },
      speak: (text) => this.queueAnnouncement(text),
      setExpectingShortWord: (expecting) => {
        this.expectingShortWord = expecting;
        this.refreshSpeechConfirm();
      },
      onSendError: (error) => this.reportSendError(error),
      saveDraft: (text) => this.saveSpokenDraft(text),
      setWaitingForOver: (waiting) => {
        if (this.waitingOverEnabled) {
          this.emit({ type: "voice.waiting_over", payload: { waiting } });
        }
      },
      remindOver: () => this.queueAnnouncement(OVER_REMINDER_SPEECH, { clip: true }),
      trace: (event, fields) => this.trace.event(event, fields),
    });
    this.navMemory = options.navMemory ?? createVoiceNavMemory();
    this.micFlow = createMicFlow(voice, {
      emit: (state) => this.emitListenState(state),
      onClosed: () => this.voiceTurnController?.dropListeningAudio(),
    });
  }

  get hasDemand(): boolean {
    return (
      this.isVoiceMode ||
      this.dictationStreamManager.hasDemand ||
      this.processingPhase !== "idle" ||
      this.audioBuffer !== null ||
      this.pendingAudioSegments.length > 0
    );
  }

  isActiveForAgent(agentId: string): boolean {
    return this.isVoiceMode && this.voiceModeAgentId === agentId;
  }

  handleDictationChunk(params: {
    dictationId: string;
    seq: number;
    audioBase64: string;
    format: string;
  }): Promise<void> {
    return this.dictationStreamManager.handleChunk(params);
  }

  handleDictationFinish(dictationId: string, finalSeq: number): Promise<void> {
    return this.dictationStreamManager.handleFinish(dictationId, finalSeq);
  }

  handleDictationCancel(dictationId: string): void {
    this.dictationStreamManager.handleCancel(dictationId);
  }

  async handleDictationStreamStart(
    msg: Extract<SessionInboundMessage, { type: "dictation_stream_start" }>,
  ): Promise<void> {
    const unavailable = this.resolveVoiceFeatureUnavailableContext("dictation");
    if (unavailable) {
      this.emit({
        type: "dictation_stream_error",
        payload: {
          dictationId: msg.dictationId,
          error: unavailable.message,
          retryable: unavailable.retryable,
          reasonCode: unavailable.reasonCode,
          missingModelIds: unavailable.missingModelIds,
        },
      });
      return;
    }
    await this.dictationStreamManager.handleStart(
      msg.dictationId,
      msg.format,
      msg.agentId ? { agentId: msg.agentId } : {},
    );
  }

  private toVoiceFeatureUnavailableContext(
    state: SpeechReadinessState,
  ): VoiceFeatureUnavailableContext {
    return {
      reasonCode: state.reasonCode,
      message: state.message,
      retryable: state.retryable,
      missingModelIds: [...state.missingModelIds],
    };
  }

  private resolveModeReadinessState(
    readiness: SpeechReadinessSnapshot,
    mode: "voice_mode" | "dictation",
  ): SpeechReadinessState {
    if (mode === "voice_mode") {
      return readiness.realtimeVoice;
    }
    return readiness.dictation;
  }

  private getVoiceFeatureUnavailableResponseMetadata(
    error: unknown,
  ): VoiceFeatureUnavailableResponseMetadata {
    if (!(error instanceof VoiceFeatureUnavailableError)) {
      return {};
    }
    return {
      reasonCode: error.reasonCode,
      retryable: error.retryable,
      missingModelIds: error.missingModelIds,
    };
  }

  private resolveVoiceFeatureUnavailableContext(
    mode: "voice_mode" | "dictation",
  ): VoiceFeatureUnavailableContext | null {
    const readiness = this.getSpeechReadiness?.();
    if (!readiness) {
      return null;
    }

    const modeReadiness = this.resolveModeReadinessState(readiness, mode);
    if (!modeReadiness.enabled) {
      return this.toVoiceFeatureUnavailableContext(modeReadiness);
    }
    if (!readiness.voiceFeature.available) {
      return this.toVoiceFeatureUnavailableContext(readiness.voiceFeature);
    }
    if (!modeReadiness.available) {
      return this.toVoiceFeatureUnavailableContext(modeReadiness);
    }
    return null;
  }

  /**
   * Handle voice mode toggle. `navigation`: the app moves voice when told to (`voice.navigate`).
   * `navigationHosts`: it also finds chats on its other hosts. `micFlow`: it shows the mic states
   * (`voice.listen_state`) and sends `voice.wake`. `arrival`: voice came from another host.
   * `attachMedia`: the app opens its photo picker on "attach a photo".
   */
  async handleSetVoiceMode(
    enabled: boolean,
    agentId?: string,
    requestId?: string,
    options: {
      navigation?: boolean;
      navigationHosts?: boolean;
      stopListening?: boolean;
      micFlow?: boolean;
      arrival?: VoiceArrival;
      attachMedia?: boolean;
      liveText?: boolean;
      alerts?: boolean;
      waitingOver?: boolean;
    } = {},
  ): Promise<void> {
    const startedAt = Date.now();
    try {
      this.sessionLogger.info(
        { enabled, requestedAgentId: agentId ?? null, requestId: requestId ?? null },
        "set_voice_mode started",
      );
      if (enabled) {
        const unavailable = this.resolveVoiceFeatureUnavailableContext("voice_mode");
        if (unavailable) {
          throw new VoiceFeatureUnavailableError(unavailable);
        }

        const normalizedAgentId = this.parseVoiceTargetAgentId(agentId ?? "", "set_voice_mode");

        if (
          this.isVoiceMode &&
          this.voiceModeAgentId &&
          this.voiceModeAgentId !== normalizedAgentId
        ) {
          this.sessionLogger.info(
            {
              previousAgentId: this.voiceModeAgentId,
              nextAgentId: normalizedAgentId,
              elapsedMs: Date.now() - startedAt,
            },
            "set_voice_mode disabling previous active voice agent",
          );
          await this.disableVoiceModeForActiveAgent(true);
          this.endMediaPick();
        }

        if (!this.isVoiceMode || this.voiceModeAgentId !== normalizedAgentId) {
          this.sessionLogger.info(
            { agentId: normalizedAgentId, elapsedMs: Date.now() - startedAt },
            "set_voice_mode enabling voice for agent",
          );
          const refreshedAgentId = await this.enableVoiceModeForAgent(normalizedAgentId);
          this.voiceModeAgentId = refreshedAgentId;
          if (this.closed) {
            await this.disableVoiceModeForActiveAgent(true);
            return;
          }
          this.sessionLogger.info(
            { agentId: refreshedAgentId, elapsedMs: Date.now() - startedAt },
            "set_voice_mode agent enable complete",
          );
        }

        this.sessionLogger.info(
          { agentId: this.voiceModeAgentId, elapsedMs: Date.now() - startedAt },
          "set_voice_mode starting voice turn controller",
        );
        await this.startVoiceTurnController();
        this.sessionLogger.info(
          { agentId: this.voiceModeAgentId, elapsedMs: Date.now() - startedAt },
          "set_voice_mode voice turn controller started",
        );
        this.isVoiceMode = !this.closed;
        this.trace.event(
          "voice.on",
          { sendMode: this.resolveSendMode(), ...this.chatTermsTraceFields() },
          { turn: null },
        );
        this.setNavigation(options);
        this.stopListeningPending = false;
        this.startMicFlow(options.micFlow);
        this.liveTextEnabled = options.liveText === true;
        this.alertsEnabled = options.alerts === true;
        this.waitingOverEnabled = options.waitingOver === true;
        this.refreshSpeechConfirm();
        this.recordVoiceArrival(normalizedAgentId, options.arrival);
        this.prepareSideHelperCue();
        this.prepareStopListeningCue();
        this.prepareNoTextWarning();
        this.prepareOverReminder();
        this.sessionLogger.info(
          {
            agentId: this.voiceModeAgentId,
            elapsedMs: Date.now() - startedAt,
          },
          "Voice mode enabled for existing agent",
        );
        if (requestId) {
          this.emit({
            type: "set_voice_mode_response",
            payload: {
              requestId,
              enabled: true,
              agentId: this.voiceModeAgentId,
              accepted: true,
              error: null,
            },
          });
        }
        return;
      }

      this.sessionLogger.info(
        { agentId: this.voiceModeAgentId, elapsedMs: Date.now() - startedAt },
        "set_voice_mode disabling active voice mode",
      );
      this.trace.event("voice.off", {}, { turn: null });
      await this.disableVoiceModeForActiveAgent(true);
      this.trace.turn = null;
      this.isVoiceMode = false;
      this.liveTextEnabled = false;
      this.alertsEnabled = false;
      this.waitingOverEnabled = false;
      this.navigationEnabled = false;
      this.navigationHostsEnabled = false;
      this.stopListeningEnabled = false;
      this.stopListeningPending = false;
      this.endMediaPick();
      this.refreshSpeechConfirm();
      this.pendingChatPick = null;
      this.pendingHostPick = null;
      this.cancelSideHelper();
      this.sideTopicThread = null;
      this.sessionLogger.info({ elapsedMs: Date.now() - startedAt }, "Voice mode disabled");
      if (requestId) {
        this.emit({
          type: "set_voice_mode_response",
          payload: {
            requestId,
            enabled: false,
            agentId: null,
            accepted: true,
            error: null,
          },
        });
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Failed to set voice mode";
      const unavailable = this.getVoiceFeatureUnavailableResponseMetadata(error);
      this.sessionLogger.error(
        {
          err: error,
          enabled,
          requestedAgentId: agentId ?? null,
          elapsedMs: Date.now() - startedAt,
        },
        "set_voice_mode failed",
      );
      if (requestId) {
        this.emit({
          type: "set_voice_mode_response",
          payload: {
            requestId,
            enabled: this.isVoiceMode,
            agentId: this.voiceModeAgentId,
            accepted: false,
            error: errorMessage,
            ...unavailable,
            ...(error instanceof VoiceModeAlreadyActiveError
              ? { reasonCode: VOICE_ACTIVE_ELSEWHERE_REASON_CODE, retryable: false }
              : {}),
          },
        });
        return;
      }
      throw error;
    }
  }

  private parseVoiceTargetAgentId(rawId: string, source: string): string {
    const parsed = AgentIdSchema.safeParse(rawId.trim());
    if (!parsed.success) {
      throw new Error(`${source}: agentId must be a UUID`);
    }
    return parsed.data;
  }

  private async enableVoiceModeForAgent(agentId: string): Promise<string> {
    const startedAt = Date.now();
    this.sessionLogger.info({ agentId }, "enableVoiceModeForAgent.ensureAgentLoaded.start");
    const existing = await this.host.loadAgent(agentId);
    if (this.closed) throw new Error("Voice source is closed");
    this.sessionLogger.info(
      { agentId, elapsedMs: Date.now() - startedAt },
      "enableVoiceModeForAgent.ensureAgentLoaded.done",
    );

    this.registerVoiceBridgeForAgent(agentId);

    const baseConfig: VoiceModeBaseConfig = {
      systemPrompt: stripVoiceModeSystemPrompt(existing.config.systemPrompt),
      toolPolicy: stripVoiceModeToolPolicy(existing.config.toolPolicy),
    };
    this.voiceModeBaseConfig = baseConfig;
    const refreshOverrides: Partial<AgentSessionConfig> = {
      systemPrompt: buildVoiceModeSystemPrompt(baseConfig.systemPrompt, true),
      toolPolicy: buildVoiceModeToolPolicy(baseConfig.toolPolicy),
    };

    if (this.host.hasActiveAgentRun(agentId)) {
      // The reload that installs the voice prompt would cancel the run. Voice starts now and
      // the prompt follows once the run ends, so spoken input meanwhile carries no speak tool.
      this.sessionLogger.info({ agentId }, "enableVoiceModeForAgent.reload deferred: run active");
      const deferred = new AbortController();
      this.deferredVoicePrompt = deferred;
      void this.reloadAgentWhenIdle(agentId, refreshOverrides, deferred.signal)
        .then(() => {
          if (this.deferredVoicePrompt === deferred) this.deferredVoicePrompt = null;
          return undefined;
        })
        .catch((error) => {
          this.sessionLogger.warn({ err: error, agentId }, "Deferred voice prompt reload failed");
        });
      return agentId;
    }

    try {
      this.sessionLogger.info(
        { agentId, elapsedMs: Date.now() - startedAt },
        "enableVoiceModeForAgent.reloadAgentSession.start",
      );
      const refreshed = await this.host.reloadAgentSession(agentId, refreshOverrides, {
        requireVoiceSpeak: true,
      });
      this.sessionLogger.info(
        { agentId, refreshedAgentId: refreshed.id, elapsedMs: Date.now() - startedAt },
        "enableVoiceModeForAgent.reloadAgentSession.done",
      );
      return refreshed.id;
    } catch (error) {
      this.unregisterVoiceSpeakHandler?.(agentId);
      this.unregisterVoiceCallerContext?.(agentId);
      this.voiceModeBaseConfig = null;
      throw error;
    }
  }

  /** A reload cancels the agent's run in flight, so it waits for the run to end. */
  private async reloadAgentWhenIdle(
    agentId: string,
    overrides: Partial<AgentSessionConfig>,
    signal?: AbortSignal,
  ): Promise<void> {
    while (this.host.hasActiveAgentRun(agentId)) {
      await this.host.waitForAgentIdle(agentId, signal);
      if (signal?.aborted) return;
    }
    this.sessionLogger.info({ agentId }, "Applying deferred voice prompt: run ended");
    await this.host.reloadAgentSession(agentId, overrides);
  }

  private async disableVoiceModeForActiveAgent(restoreAgentConfig: boolean): Promise<void> {
    // A message in its send hold was already confirmed by the beep; it goes before voice ends.
    await this.sendGate.flush().catch((error) => this.reportSendError(error));
    this.pendingQuestion = null;
    this.pendingPermissionIds.clear();
    this.stopMicFlow();
    this.dropHeldOverVoice("voice turned off before the agent's voice ended");
    await this.stopVoiceTurnController();
    this.emitLiveText("");
    this.micLevel.reset();

    const agentId = this.voiceModeAgentId;
    if (!agentId) {
      this.voiceModeBaseConfig = null;
      return;
    }

    this.deferredVoicePrompt?.abort();
    this.unregisterVoiceSpeakHandler?.(agentId);
    this.unregisterVoiceCallerContext?.(agentId);

    // Restoring the prompt reloads the session, and a reload cancels a run in flight.
    // A prompt that never reached the agent needs no restoring.
    if (restoreAgentConfig && this.voiceModeBaseConfig && !this.deferredVoicePrompt) {
      const baseConfig = this.voiceModeBaseConfig;
      const restoredConfig = {
        systemPrompt: buildVoiceModeSystemPrompt(baseConfig.systemPrompt, false),
        toolPolicy: baseConfig.toolPolicy,
      };
      const restoring = this.reloadAgentWhenIdle(agentId, restoredConfig).catch(async (error) => {
        this.sessionLogger.warn(
          { err: error, agentId },
          "Failed to reload agent while disabling voice mode, restoring its stored config instead",
        );
        try {
          await this.host.rewriteClosedAgentConfig({ agentId, config: restoredConfig });
        } catch (rewriteError) {
          this.sessionLogger.error(
            { err: rewriteError, agentId },
            "Failed to restore agent config while disabling voice mode",
          );
        }
      });
      // Voice mode ends now; the restore may wait for a run to end.
      if (!this.host.hasActiveAgentRun(agentId)) await restoring;
    }
    this.deferredVoicePrompt = null;

    this.voiceModeBaseConfig = null;
    this.voiceModeAgentId = null;
  }

  private handleDictationManagerMessage(msg: DictationStreamOutboundMessage): void {
    this.emit(msg as unknown as SessionOutboundMessage);
  }

  private async startVoiceTurnController(): Promise<void> {
    if (this.voiceTurnController) {
      this.sessionLogger.info("startVoiceTurnController skipped: already running");
      return;
    }

    const turnDetection = this.resolveVoiceTurnDetection();
    if (!turnDetection) {
      throw new Error("Voice turn detection is not configured");
    }
    const stt = this.sttManager.getProvider();
    if (!stt) {
      throw new Error("Voice speech-to-text is not configured");
    }

    if (this.voiceTerms) await this.refreshChatTerms();

    this.sessionLogger.info(
      { providerId: turnDetection.id },
      "startVoiceTurnController creating controller",
    );

    const controller = createVoiceTurnController({
      logger: this.sessionLogger.child({ component: "voice-turn-controller" }),
      turnDetection,
      stt,
      sttLanguage: this.sttLanguage,
      ...(this.voiceTerms ? { terms: () => this.chatTerms } : {}),
      captureAudio: () => this.trace.wantsAudio,
      callbacks: {
        onSpeechStarted: async ({ turnId }) => {
          this.sessionLogger.debug("Voice VAD speech_started");
          if (this.voiceTerms) void this.refreshChatTerms();
          const now = Date.now();
          this.trace.event(
            "vad.speech_start",
            {
              pauseMs: this.lastSpeechStoppedAt === null ? null : now - this.lastSpeechStoppedAt,
              overAgentVoice: this.activePlaybacks > 0,
            },
            { turn: shortTurnId(turnId) },
          );
          this.micFlow.ownerSpeechStarted();
          this.sendGate.handleSpeechStarted();
          this.refreshSmartEnd();
          if (this.activePlaybacks > 0) {
            // While the agent speaks only a stop word stops it (`stop-words.ts`); until one is
            // heard the app is not told, because the app stops its player on `isSpeaking`.
            this.speechOverPlayback = { startedAt: now, stopped: false };
            return;
          }
          this.speechOverPlayback = null;
          this.startOwnerSpeech();
        },
        onPartialTranscript: async ({ segmentId, transcript }) => {
          this.sessionLogger.debug(
            { segmentId, transcriptLength: transcript.trim().length },
            "Voice partial transcript",
          );
          const over = this.speechOverPlayback;
          if (over && !over.stopped) this.stopOnStopWord(over, transcript, "partial");
          this.emitLiveText(transcript);
        },
        onSpeechStopped: async ({ turnId, speechMs }) => {
          this.lastSpeechStoppedAt = Date.now();
          this.trace.event("vad.speech_stop", { speechMs }, { turn: shortTurnId(turnId) });
          // Speech over the agent's voice with no stop word yet: nothing to show until its
          // transcript says whether it was a stop word, a reply, or side talk.
          if (this.speechOverPlayback?.stopped === false) return;
          this.handleVoiceSpeechStopped();
          this.setPhase("transcribing");
          this.emit({
            type: "activity_log",
            payload: {
              id: uuidv4(),
              timestamp: new Date(),
              type: "system",
              content: "Transcribing audio...",
            },
          });
        },
        onSmartEndVerdict: ({ turnId, ...verdict }) => {
          this.trace.event("vad.smart_end", verdict, {
            turn: turnId ? shortTurnId(turnId) : null,
          });
        },
        onFinalTranscript: async ({
          transcript,
          language,
          durationMs,
          avgLogprob,
          isLowConfidence,
          provider,
          fallbackReason,
          turnId,
          speechMs,
          waitMs,
          partialCount,
          outcome,
          usedPartial,
          audio,
        }) => {
          const turn = shortTurnId(turnId);
          this.trace.turn = turn;
          this.emitLiveText("");
          const audioPath = audio
            ? this.trace.saveTurnAudio(turn, audio.pcm16, audio.sampleRate)
            : null;
          if (fallbackReason) this.trace.event("stt.fallback", { reason: fallbackReason });
          this.trace.event("stt.final", {
            text: transcript,
            provider,
            speechMs,
            waitMs,
            partials: partialCount,
            outcome,
            ...this.chatTermsTraceFields(),
            ...(usedPartial ? { usedPartial } : {}),
            ...(isLowConfidence ? { lowConfidence: true, avgLogprob } : {}),
            audio: audioPath,
          });
          const requestId = uuidv4();
          const transcriptText = isLowConfidence ? "" : transcript.trim();
          if (isLowConfidence) {
            this.sessionLogger.debug(
              { text: transcript, avgLogprob },
              "Filtered low-confidence transcription (likely non-speech)",
            );
          }
          this.sessionLogger.info(
            {
              requestId,
              isVoiceMode: this.isVoiceMode,
              transcriptLength: transcriptText.length,
              transcript: transcriptText,
            },
            "Transcription result",
          );
          // Real talk that came back with no text: kept for `paseo voice recover`.
          const lostReason = lostTurnReason({
            text: transcriptText,
            speechMs,
            timedOut: outcome === "timeout",
            isLowConfidence,
          });
          if (lostReason) {
            this.trace.event("turn.lost", {
              reason: lostReason,
              speechMs,
              text: transcript,
              audio: audioPath,
            });
          }
          try {
            const resolved = this.resolveSpeechOverPlayback(transcriptText);
            if (resolved === null) return;
            const text = this.takeHeldOverVoice(resolved);
            await this.handleTranscriptionResultPayload({
              text,
              requestId,
              ...(language ? { language } : {}),
              duration: durationMs,
              ...(avgLogprob !== undefined ? { avgLogprob } : {}),
              ...(isLowConfidence !== undefined ? { isLowConfidence } : {}),
              ...(lostReason ? { lostTraced: true } : {}),
            });
          } finally {
            this.micFlow.ownerTurnEnded();
            this.sendGate.handleTurnEnded();
          }
        },
        onError: (error) => {
          this.sessionLogger.error({ err: error }, "Voice turn controller failed");
        },
        onTurnLost: ({ turnId, reason, speechMs, partialText, audio }) => {
          const turn = shortTurnId(turnId);
          this.emitLiveText("");
          this.sendGate.handleTurnEnded();
          this.trace.event(
            "turn.lost",
            {
              reason,
              speechMs,
              text: partialText,
              audio: audio ? this.trace.saveTurnAudio(turn, audio.pcm16, audio.sampleRate) : null,
            },
            { turn },
          );
        },
        onNoText: ({ turnId, speechMs }) => {
          this.warnNoText(turnId, speechMs);
        },
      },
    });

    this.sessionLogger.info("startVoiceTurnController connecting controller");
    this.voiceTurnController = controller;
    // A new controller starts on the default window.
    this.appliedSpeechConfirmMs = null;
    this.appliedSmartEnd = null;
    this.refreshSmartEnd();
    await controller.start();
    if (this.closed) await controller.stop();
    this.sessionLogger.info("startVoiceTurnController connected");
  }

  private async stopVoiceTurnController(): Promise<void> {
    if (!this.voiceTurnController) {
      return;
    }

    const controller = this.voiceTurnController;
    this.voiceTurnController = null;
    await controller.stop();
    this.clearSpeechInProgress("voice turn controller stopped", false);
  }

  private handleVoiceSpeechStopped(): void {
    this.sessionLogger.info("voice_input_state emitting isSpeaking=false");
    this.emit({
      type: "voice_input_state",
      payload: {
        isSpeaking: false,
      },
    });
  }

  private async ensureAudioBufferForFormat(
    chunkFormat: string,
    isPCMChunk: boolean,
  ): Promise<AudioBufferState> {
    if (!this.audioBuffer) {
      this.audioBuffer = {
        chunks: [],
        format: chunkFormat,
        isPCM: isPCMChunk,
        totalPCMBytes: 0,
      };
      return this.audioBuffer;
    }
    if (this.audioBuffer.isPCM !== isPCMChunk) {
      this.sessionLogger.debug(
        {
          oldFormat: this.audioBuffer.isPCM ? "pcm" : this.audioBuffer.format,
          newFormat: chunkFormat,
        },
        `Audio format changed mid-stream, flushing current buffer`,
      );
      const finalized = this.finalizeBufferedAudio();
      if (finalized) {
        await this.processCompletedAudio(finalized.audio, finalized.format);
      }
      this.audioBuffer = {
        chunks: [],
        format: chunkFormat,
        isPCM: isPCMChunk,
        totalPCMBytes: 0,
      };
      return this.audioBuffer;
    }
    if (!this.audioBuffer.isPCM) {
      this.audioBuffer.format = chunkFormat;
    }
    return this.audioBuffer;
  }

  private async forwardAudioChunkToVoiceTurn(
    msg: Extract<SessionInboundMessage, { type: "voice_audio_chunk" }>,
    chunkFormat: string,
  ): Promise<void> {
    if (!this.voiceTurnController) {
      throw new Error("Voice mode is enabled but the voice turn controller is not running");
    }
    // A sleeping mic hears nothing: no VAD, no transcript, no turn.
    if (!this.micFlow.acceptsAudio()) {
      this.micLevel.reset();
      return;
    }
    if (chunkFormat.toLowerCase().includes("pcm")) {
      const level = this.micLevel.add(
        Buffer.from(msg.audio, "base64"),
        parsePcmRateFromFormat(chunkFormat, 16000) ?? 16000,
      );
      if (level) this.trace.event("mic.level", { ...level }, { turn: null });
    }
    const chunkBytes = Buffer.byteLength(msg.audio, "base64");
    this.voiceInputChunkCount += 1;
    this.voiceInputBytes += chunkBytes;
    const now = Date.now();
    if (this.voiceInputChunkCount % 50 === 0 || now - this.voiceInputWindowStartedAt >= 1000) {
      this.sessionLogger.info(
        {
          chunkCount: this.voiceInputChunkCount,
          audioBytes: this.voiceInputBytes,
          windowMs: now - this.voiceInputWindowStartedAt,
          format: chunkFormat,
        },
        "Voice input chunk summary",
      );
      this.voiceInputWindowStartedAt = now;
      this.voiceInputChunkCount = 0;
      this.voiceInputBytes = 0;
    }
    await this.voiceTurnController.appendClientChunk({
      audioBase64: msg.audio,
      format: chunkFormat,
    });
  }

  async handleAudioChunk(
    msg: Extract<SessionInboundMessage, { type: "voice_audio_chunk" }>,
  ): Promise<void> {
    if (!this.isVoiceMode) {
      this.sessionLogger.warn(
        "Received voice_audio_chunk while voice mode is disabled; transcript will be emitted but voice assistant turn is skipped",
      );
    }

    const chunkFormat = msg.format || "audio/wav";

    if (this.isVoiceMode) {
      await this.forwardAudioChunkToVoiceTurn(msg, chunkFormat);
      return;
    }

    const chunkBuffer = Buffer.from(msg.audio, "base64");
    const isPCMChunk = chunkFormat.toLowerCase().includes("pcm");

    const buffer = await this.ensureAudioBufferForFormat(chunkFormat, isPCMChunk);

    buffer.chunks.push(chunkBuffer);
    if (buffer.isPCM) {
      buffer.totalPCMBytes += chunkBuffer.length;
    }

    // In non-voice mode, use streaming threshold to process chunks
    const reachedStreamingThreshold =
      !this.isVoiceMode && buffer.isPCM && buffer.totalPCMBytes >= MIN_STREAMING_SEGMENT_BYTES;

    if (!msg.isLast && reachedStreamingThreshold) {
      return;
    }

    const bufferedState = this.audioBuffer;
    const finalized = this.finalizeBufferedAudio();
    if (!finalized) {
      return;
    }

    if (!msg.isLast && reachedStreamingThreshold) {
      this.sessionLogger.debug(
        {
          minDuration: MIN_STREAMING_SEGMENT_DURATION_MS,
          pcmBytes: bufferedState?.totalPCMBytes ?? 0,
        },
        `Minimum chunk duration reached (~${MIN_STREAMING_SEGMENT_DURATION_MS}ms, ${
          bufferedState?.totalPCMBytes ?? 0
        } PCM bytes) – triggering STT`,
      );
    } else {
      this.sessionLogger.debug(
        { audioBytes: finalized.audio.length, chunks: bufferedState?.chunks.length ?? 0 },
        `Complete audio segment (${finalized.audio.length} bytes, ${bufferedState?.chunks.length ?? 0} chunk(s))`,
      );
    }

    await this.processCompletedAudio(finalized.audio, finalized.format);
  }

  private finalizeBufferedAudio(): { audio: Buffer; format: string } | null {
    if (!this.audioBuffer) {
      return null;
    }

    const bufferState = this.audioBuffer;
    this.audioBuffer = null;

    if (bufferState.isPCM) {
      const pcmBuffer = Buffer.concat(bufferState.chunks);
      const wavBuffer = convertPCMToWavBuffer(
        pcmBuffer,
        PCM_SAMPLE_RATE,
        PCM_CHANNELS,
        PCM_BITS_PER_SAMPLE,
      );
      return {
        audio: wavBuffer,
        format: "audio/wav",
      };
    }

    return {
      audio: Buffer.concat(bufferState.chunks),
      format: bufferState.format,
    };
  }

  private async processCompletedAudio(audio: Buffer, format: string): Promise<void> {
    if (this.processingPhase === "transcribing") {
      this.sessionLogger.debug(
        { phase: this.processingPhase, segmentCount: this.pendingAudioSegments.length + 1 },
        `Buffering audio segment (phase: ${this.processingPhase})`,
      );
      this.pendingAudioSegments.push({
        audio,
        format,
      });
      this.setBufferTimeout();
      return;
    }

    if (this.pendingAudioSegments.length > 0) {
      this.pendingAudioSegments.push({
        audio,
        format,
      });
      this.sessionLogger.debug(
        { segmentCount: this.pendingAudioSegments.length },
        `Processing ${this.pendingAudioSegments.length} buffered segments together`,
      );

      const pendingSegments = [...this.pendingAudioSegments];
      this.pendingAudioSegments = [];
      this.clearBufferTimeout();

      const combinedAudio = Buffer.concat(pendingSegments.map((segment) => segment.audio));
      const combinedFormat = pendingSegments[pendingSegments.length - 1].format;

      await this.processAudio(combinedAudio, combinedFormat);
      return;
    }

    await this.processAudio(audio, format);
  }

  private async flushPendingAudioSegments(reason: string): Promise<void> {
    if (this.processingPhase === "transcribing" || this.pendingAudioSegments.length === 0) {
      return;
    }

    const pendingSegments = [...this.pendingAudioSegments];
    this.pendingAudioSegments = [];
    this.clearBufferTimeout();

    this.sessionLogger.debug(
      { reason, segmentCount: pendingSegments.length },
      `Flushing ${pendingSegments.length} buffered audio segment(s)`,
    );

    const combinedAudio = Buffer.concat(pendingSegments.map((segment) => segment.audio));
    const combinedFormat = pendingSegments[pendingSegments.length - 1].format;

    await this.processAudio(combinedAudio, combinedFormat);
  }

  /**
   * Process audio through STT and then LLM
   */
  private async processAudio(audio: Buffer, format: string): Promise<void> {
    this.setPhase("transcribing");

    this.emit({
      type: "activity_log",
      payload: {
        id: uuidv4(),
        timestamp: new Date(),
        type: "system",
        content: "Transcribing audio...",
      },
    });

    try {
      const requestId = uuidv4();
      const result = await this.sttManager.transcribe(audio, format, {
        requestId,
        label: this.isVoiceMode ? "voice" : "buffered",
      });

      const transcriptText = result.text.trim();
      this.sessionLogger.info(
        {
          requestId,
          isVoiceMode: this.isVoiceMode,
          transcriptLength: transcriptText.length,
          transcript: transcriptText,
        },
        "Transcription result",
      );

      await this.handleTranscriptionResultPayload({
        text: result.text,
        language: result.language,
        duration: result.duration,
        requestId,
        avgLogprob: result.avgLogprob,
        isLowConfidence: result.isLowConfidence,
        byteLength: result.byteLength,
        format: result.format,
        debugRecordingPath: result.debugRecordingPath,
      });
    } catch (error) {
      this.setPhase("idle");
      this.clearSpeechInProgress("transcription error");
      this.createAbortController("transcription error");
      await this.flushPendingAudioSegments("transcription error");
      this.emit({
        type: "activity_log",
        payload: {
          id: uuidv4(),
          timestamp: new Date(),
          type: "error",
          content: `Transcription error: ${getErrorMessage(error)}`,
        },
      });
      throw error;
    }
  }

  private async handleTranscriptionResultPayload(
    result: VoiceTranscriptionResultPayload,
  ): Promise<void> {
    // The wake word already woke the mic on the device; what follows it is the message.
    const text = dropWakeWord(result.text);
    const transcriptText = text.trim();

    this.emit({
      type: "transcription_result",
      payload: {
        text,
        ...(result.language ? { language: result.language } : {}),
        ...(result.duration !== undefined ? { duration: result.duration } : {}),
        requestId: result.requestId,
        ...(result.avgLogprob !== undefined ? { avgLogprob: result.avgLogprob } : {}),
        ...(result.isLowConfidence !== undefined
          ? { isLowConfidence: result.isLowConfidence }
          : {}),
        ...(result.byteLength !== undefined ? { byteLength: result.byteLength } : {}),
        ...(result.format ? { format: result.format } : {}),
        ...(result.debugRecordingPath ? { debugRecordingPath: result.debugRecordingPath } : {}),
      },
    });

    if (!transcriptText) {
      this.sessionLogger.debug("Empty transcription (false positive), not aborting");
      if (!result.lostTraced) {
        this.trace.event("turn.dropped", {
          reason: result.isLowConfidence ? "low confidence" : "empty transcript",
        });
      }
      this.setPhase("idle");
      this.clearSpeechInProgress("empty transcription");
      // Detected speech stopped playback. The agent's run goes on, so its next spoken
      // reply must not start on the aborted signal.
      this.createAbortController("empty transcript");
      // Noise during a send hold: the held message goes once its window is over.
      if (this.isVoiceMode) await this.sendGate.settleHeldMessage("");
      await this.flushPendingAudioSegments("empty transcription");
      return;
    }

    // Has content - abort any in-progress stream now
    this.createAbortController(`new transcript: ${transcriptText.slice(0, 40)}`);

    if (result.debugRecordingPath) {
      this.emit({
        type: "activity_log",
        payload: {
          id: uuidv4(),
          timestamp: new Date(),
          type: "system",
          content: `Saved input audio: ${result.debugRecordingPath}`,
          metadata: {
            recordingPath: result.debugRecordingPath,
            ...(result.format ? { format: result.format } : {}),
            requestId: result.requestId,
          },
        },
      });
    }

    this.emit({
      type: "activity_log",
      payload: {
        id: uuidv4(),
        timestamp: new Date(),
        type: "transcript",
        content: text,
        metadata: {
          ...(result.language ? { language: result.language } : {}),
          ...(result.duration !== undefined ? { duration: result.duration } : {}),
        },
      },
    });

    this.clearSpeechInProgress("transcription complete");
    this.setPhase("idle");
    if (!this.isVoiceMode) {
      this.sessionLogger.debug(
        { requestId: result.requestId },
        "Skipping voice agent processing because voice mode is disabled",
      );
      this.trace.event("turn.dropped", { reason: "voice mode off" });
      await this.flushPendingAudioSegments("voice mode disabled");
      return;
    }

    const agentId = this.voiceModeAgentId;
    if (!agentId) {
      this.sessionLogger.warn(
        { requestId: result.requestId },
        "Skipping voice agent processing because no agent is currently voice-enabled",
      );
      await this.flushPendingAudioSegments("no active voice agent");
      return;
    }

    await this.routeUtterance(text);
  }

  /**
   * "Stop listening": voice goes off exactly like the End voice button, after a short "Voice
   * off." The held message and any text waiting for "over" are dropped, a side question or
   * read-back is cancelled, and the app is told to end voice once the line has played, because
   * ending voice stops the audio at once. The agent's run is not touched. Voice stays off until
   * the owner turns it on again.
   */
  private stopListening(): void {
    this.stopListeningPending = true;
    this.sendGate.discard();
    this.cancelSideHelper();
    this.sideTopicThread = null;
    this.pendingChatPick = null;
    this.pendingHostPick = null;
    this.queueAnnouncement(VOICE_OFF_SPEECH, { clip: true });
    this.announcementChain = this.announcementChain.then(() =>
      this.closed || !this.isVoiceMode
        ? undefined
        : this.emit({ type: "voice.stop", payload: { reason: "stop_listening" } }),
    );
  }

  /** True when the words are used up: voice is already stopping, or they are "stop listening". */
  private takeStopListening(text: string): boolean {
    if (this.stopListeningPending) return true;
    if (!this.stopListeningEnabled || !isStopListeningCommand(text)) return false;
    this.stopListening();
    return true;
  }

  /** "Paseo" alone, a side question, or the owner calling the question off. */
  private async routeSideHelperCall(sideCall: SideHelperCall | { kind: "cancel" }): Promise<void> {
    if (sideCall.kind === "wake") {
      this.sideHelperWoken = true;
      this.queueAnnouncement(SIDE_HELPER_WAKE_SPEECH);
    } else if (sideCall.kind === "cancel") {
      this.queueAnnouncement(CANCELLED_SPEECH);
    } else if (
      // "Paseo, stop listening" is the same command.
      !this.takeStopListening(sideCall.question) &&
      !(
        this.navigationEnabled &&
        parseVoiceNavCommand(sideCall.question) &&
        (await this.handleNavigation(sideCall.question))
      )
    ) {
      if (!(await this.startAskChat(sideCall.question))) this.startSideHelper(sideCall.question);
    }
  }

  /** Where a voice-mode utterance goes: the held message, a command, a card, or the agent. */
  private async routeUtterance(text: string): Promise<void> {
    // "stop listening", checked first so it works while a message is held, a read-back waits for
    // its yes, or the agent was just talking. Once it is said, later words are ignored until
    // voice is turned on again. It never reaches the agent.
    if (this.takeStopListening(text)) {
      this.trace.event("turn.route", { to: "stop listening" });
      await this.flushPendingAudioSegments("stop listening");
      return;
    }

    // The photo picker is open on the phone: nothing said now is meant for voice.
    if (this.mediaPick) {
      this.sessionLogger.debug("Dropping speech while the photo picker is open");
      this.trace.event("turn.dropped", { reason: "photo picker open" });
      await this.flushPendingAudioSegments("photo picker open");
      return;
    }

    // A message waiting out its hold: "cancel" drops it, talk joins it (auto mode), and a command
    // sends it first so it reaches the chat it was spoken in.
    if (await this.sendGate.settleHeldMessage(text, { command: this.isVoiceCommand(text) })) {
      await this.flushPendingAudioSegments("held message settled");
      return;
    }

    // A read-back waits for "yes" or "no", or "Which one?" for a chat name.
    if (this.helperPending && this.takeHelperPendingReply(text)) {
      this.trace.event("turn.route", { to: "side helper reply" });
      await this.flushPendingAudioSegments("side helper action reply");
      return;
    }

    // "and…" or "what about…" soon after a spoken side answer follows up in that side topic;
    // "new question" starts a fresh one in the same chat.
    const topicTurn = this.takeSideTopicTurn(text);
    if (topicTurn) {
      this.trace.event("turn.route", { to: `side topic (${topicTurn})` });
      await this.flushPendingAudioSegments("side topic");
      return;
    }

    // "Paseo, ..." asks the side helper. A navigation command after the name still moves voice.
    const sideCall = this.readSideHelperCall(text);
    if (sideCall) {
      this.trace.event("turn.route", { to: `side helper (${sideCall.kind})` });
      await this.routeSideHelperCall(sideCall);
      await this.flushPendingAudioSegments("side helper");
      return;
    }

    // "Attach a photo": the app opens its picker; what is picked goes with the next message.
    if (this.attachMediaEnabled && isAttachMediaCommand(text)) {
      this.trace.event("turn.route", { to: "attach media" });
      this.startMediaPick();
      await this.flushPendingAudioSegments("photo picker");
      return;
    }

    // "go to fitup", "list chats", "go back", or the chat picked after its name was read out.
    if (this.navigationEnabled && (await this.handleNavigation(text))) {
      this.trace.event("turn.route", { to: "navigation" });
      await this.flushPendingAudioSegments("voice navigation");
      return;
    }

    // A pending question card takes the reply as its answer; sending it as chat would leave the card open.
    if (this.pendingQuestion && (await this.answerPendingQuestion(text))) {
      this.trace.event("turn.route", { to: "question card" });
      await this.flushPendingAudioSegments("answered question card");
      return;
    }

    // A permission prompt is answered on screen only. The words must not approve it or reach the
    // agent as chat.
    if (this.pendingPermissionIds.size > 0) {
      this.trace.event("turn.dropped", { reason: "permission prompt waiting" });
      this.queueAnnouncement(buildPermissionReminderSpeech());
      await this.flushPendingAudioSegments("permission prompt waiting");
      return;
    }

    this.trace.event("turn.route", { to: "chat" });
    await this.sendGate.handleUtterance(text);
    await this.flushPendingAudioSegments("transcription complete");
  }

  /**
   * True when `routeUtterance` would hand these words to something other than the agent's chat:
   * a helper reply, "Paseo, ...", "attach a photo", navigation, a question card or a permission
   * prompt. Reads state only; the handlers below still decide.
   */
  private isVoiceCommand(text: string): boolean {
    return (
      this.helperPending !== null ||
      this.sideHelperWoken ||
      (this.host.askSideHelper !== undefined && parseSideHelperCall(text) !== null) ||
      this.isSideTopicTurn(text) ||
      (this.attachMediaEnabled && isAttachMediaCommand(text)) ||
      (this.navigationEnabled &&
        (parseVoiceNavCommand(text) !== null ||
          this.pendingChatPick !== null ||
          this.pendingHostPick !== null)) ||
      this.pendingQuestion !== null ||
      this.pendingPermissionIds.size > 0
    );
  }

  private setNavigation(options: {
    navigation?: boolean;
    navigationHosts?: boolean;
    stopListening?: boolean;
    attachMedia?: boolean;
  }): void {
    this.navigationEnabled = options.navigation === true;
    this.navigationHostsEnabled = this.navigationEnabled && options.navigationHosts === true;
    this.stopListeningEnabled = options.stopListening === true;
    this.attachMediaEnabled = options.attachMedia === true && this.host.pickMedia !== undefined;
  }

  /**
   * Asks the app to open its picker and stops listening until it closes. The answer is spoken
   * ("Attached 2. Say your message.") and its files wait for the next spoken message. An answer
   * that comes after voice went off or moved to another chat is dropped.
   */
  private startMediaPick(): void {
    const pickMedia = this.host.pickMedia?.bind(this.host);
    const agentId = this.voiceModeAgentId;
    if (!pickMedia || !agentId || this.mediaPick) return;
    const run = {};
    this.mediaPick = run;
    this.queueAnnouncement(OPENING_PICKER_SPEECH);
    const finish = (pick: VoiceMediaPick | null) => {
      if (this.mediaPick !== run || this.voiceModeAgentId !== agentId || this.closed) return;
      this.mediaPick = null;
      if (pick) this.pendingMediaAttachments.push(...pick.attachments);
      this.queueAnnouncement(buildMediaPickSpeech(pick));
    };
    pickMedia(agentId).then(finish, (error: unknown) => {
      this.sessionLogger.warn({ err: error }, "Photo picker failed");
      finish({ attachments: [], tooLarge: [], failed: true });
    });
  }

  /** Voice is off: forget an open picker and anything picked but not yet sent. */
  private endMediaPick(): void {
    this.mediaPick = null;
    this.pendingMediaAttachments = [];
  }

  /** Returns true when the utterance was a navigation command (or the reply to "Which one?"). */
  private async handleNavigation(transcript: string): Promise<boolean> {
    const command = parseVoiceNavCommand(transcript);
    const chatPick = this.pendingChatPick;
    const hostPick = this.pendingHostPick;
    this.pendingChatPick = null;
    this.pendingHostPick = null;
    if (!command) return this.answerNavigationPick(transcript, chatPick, hostPick);

    let directory: VoiceChatProject[];
    try {
      directory = await this.host.listVoiceChats();
    } catch (error) {
      this.sessionLogger.warn({ err: error }, "Failed to list chats for a voice command");
      this.queueAnnouncement("I couldn't read your chats.");
      return true;
    }
    const here = findVoiceChat(directory, this.voiceModeAgentId);

    if (command.kind === "go_back") {
      await this.goBack(directory);
      return true;
    }

    if (command.kind === "list_chats") {
      if (!here) {
        this.queueAnnouncement("This chat is not in a project I know.");
        return true;
      }
      this.offerChats(here.project);
      return true;
    }

    return this.goTo(command.target, directory, here?.project.projectId ?? null);
  }

  /** The reply after a list of chats or machines was read out; false when none is waiting. */
  private answerNavigationPick(
    transcript: string,
    chatPick: PendingChatPick | null,
    hostPick: NavChoice[] | null,
  ): boolean {
    if (!chatPick && !hostPick) return false;
    if (isCancelCommand(transcript)) {
      this.queueAnnouncement(CANCELLED_SPEECH);
    } else if (hostPick) {
      const index = resolveHostPick(
        transcript,
        hostPick.map((choice) => choice.hostName),
      );
      if (index === null) this.queueAnnouncement(NO_MACHINE_SPEECH);
      else this.goToChoice(hostPick[index]);
    } else if (chatPick) {
      const chat = resolveChatPick(transcript, chatPick.project.chats);
      if (chat) this.moveVoiceTo({ project: chatPick.project, chat, host: chatPick.host });
      else this.queueAnnouncement(NO_CHAT_SPEECH);
    }
    return true;
  }

  /**
   * "Go to <name>": the best match here or on the app's other hosts. False when nothing anywhere
   * has the name: "go to the auth module and add logging" is talk for the agent.
   */
  private async goTo(
    target: string,
    directory: VoiceChatProject[],
    currentProjectId: string | null,
  ): Promise<boolean> {
    const local = scoreGoToTarget(target, directory, currentProjectId);
    // Asked on every go-to, not only when nothing matches here: the same project name on two
    // machines is a question, and a better name elsewhere ("fitup food scan") must win.
    const elsewhere = await this.findChatsOnOtherHosts({ kind: "name", target });
    const choices: NavChoice[] = [];
    if (local) {
      choices.push({
        project: local.target.project,
        chat: local.target.chat,
        hostName: elsewhere?.hostName ?? "",
        online: true,
        score: local.score,
      });
    }
    for (const match of elsewhere?.matches ?? []) {
      choices.push({
        project: match.project,
        chat: match.project.chats.find((chat) => chat.agentId === match.chatAgentId) ?? null,
        host: { serverId: match.serverId, hostName: match.hostName },
        hostName: match.hostName,
        online: match.online,
        score: match.score,
      });
    }
    const pick = pickHostMatch(choices);
    if (!pick) return false;
    if (pick.kind === "offline") {
      this.queueAnnouncement(buildHostOfflineSpeech(pick.match.project, pick.match.hostName));
    } else if (pick.kind === "choose") {
      this.pendingHostPick = pick.matches;
      this.queueAnnouncement(buildChooseHostSpeech(pick.matches));
    } else {
      this.goToChoice(pick.match);
    }
    return true;
  }

  /** A named chat moves voice there; a named project with several chats reads their names. */
  private goToChoice(choice: NavChoice): void {
    if (choice.chat) {
      this.moveVoiceTo({ project: choice.project, chat: choice.chat, host: choice.host });
      return;
    }
    const chats = choice.project.chats;
    if (chats.length === 1) {
      this.moveVoiceTo({ project: choice.project, chat: chats[0], host: choice.host });
    } else {
      this.offerChats(choice.project, choice.host);
    }
  }

  /** "Go back": the chat voice came from, on this host or the one voice came from. */
  private async goBack(directory: VoiceChatProject[]): Promise<void> {
    const previous = this.navMemory.previous;
    if (!previous) {
      this.queueAnnouncement(NO_PREVIOUS_CHAT_SPEECH);
      return;
    }
    const { serverId, agentId } = previous;
    if (serverId === null) {
      const target = findVoiceChat(directory, agentId);
      if (target) this.moveVoiceTo(target);
      else this.queueAnnouncement(NO_PREVIOUS_CHAT_SPEECH);
      return;
    }
    const answer = await this.findChatsOnOtherHosts({ kind: "chat", serverId, agentId });
    const match = answer?.matches[0];
    const chat = match?.project.chats.find((candidate) => candidate.agentId === agentId);
    if (!match || !chat) {
      this.queueAnnouncement(NO_PREVIOUS_CHAT_SPEECH);
    } else if (!match.online) {
      this.queueAnnouncement(buildPreviousOfflineSpeech(match.hostName));
    } else {
      this.moveVoiceTo({
        project: match.project,
        chat,
        host: { serverId: match.serverId, hostName: match.hostName },
      });
    }
  }

  /** The app's answer about its other hosts; null when it cannot look or did not answer. */
  private async findChatsOnOtherHosts(
    query: VoiceFindChatsQuery,
  ): Promise<VoiceFindChatsAnswer | null> {
    if (!this.navigationHostsEnabled || !this.host.findChatsOnOtherHosts) return null;
    try {
      return await this.host.findChatsOnOtherHosts(query);
    } catch (error) {
      this.sessionLogger.warn({ err: error }, "Failed to find chats on other hosts");
      return null;
    }
  }

  /** Reads the project's chat names and waits for a pick; one chat or none is just said. */
  private offerChats(project: VoiceChatProject, host?: VoiceHostRef): void {
    if (project.chats.length === 0) {
      this.queueAnnouncement(buildNoChatsSpeech(project, host));
      return;
    }
    if (project.chats.length === 1) {
      this.queueAnnouncement(buildOnlyChatSpeech(project, project.chats[0]));
      return;
    }
    this.pendingChatPick = { project, host };
    this.queueAnnouncement(buildChatListSpeech(project, host));
  }

  /**
   * Asks the app to open the chat and turn voice on there. The app restarts voice for the new
   * chat, so the confirmation is spoken once voice is on there (`recordVoiceArrival`): from this
   * socket's memory for a chat here, or from `arrival.speech` on the other host.
   */
  private moveVoiceTo(target: VoiceChatTarget): void {
    if (target.host) {
      this.emit({
        type: "voice.navigate",
        payload: {
          agentId: target.chat.agentId,
          workspaceId: target.chat.workspaceId,
          serverId: target.host.serverId,
          speech: buildArrivedSpeech(target),
        },
      });
      return;
    }
    if (target.chat.agentId === this.voiceModeAgentId) {
      this.queueAnnouncement(buildAlreadyHereSpeech(target));
      return;
    }
    this.clearHelperPending();
    this.navMemory.arrival = { agentId: target.chat.agentId, speech: buildArrivedSpeech(target) };
    this.emit({
      type: "voice.navigate",
      payload: { agentId: target.chat.agentId, workspaceId: target.chat.workspaceId },
    });
  }

  /** Voice is on in `agentId`: remember where it came from and say where it is now. */
  private recordVoiceArrival(agentId: string, arrival?: VoiceArrival): void {
    const memory = this.navMemory;
    if (arrival?.previous) {
      memory.previous = { serverId: arrival.previous.serverId, agentId: arrival.previous.agentId };
    } else if (memory.currentAgentId && memory.currentAgentId !== agentId) {
      memory.previous = { serverId: null, agentId: memory.currentAgentId };
    }
    memory.currentAgentId = agentId;
    const speech =
      arrival?.speech ?? (memory.arrival?.agentId === agentId ? memory.arrival.speech : null);
    if (speech) this.queueAnnouncement(speech);
    memory.arrival = null;
  }

  /** The side question in this utterance, or null when the host has no side helper. */
  private readSideHelperCall(text: string): SideHelperCall | { kind: "cancel" } | null {
    if (!this.host.askSideHelper) return null;
    if (!this.sideHelperWoken) return parseSideHelperCall(text);
    // "Paseo." came alone; these words are the question, unless they call it off.
    this.sideHelperWoken = false;
    if (isCancelCommand(text)) return { kind: "cancel" };
    return parseSideHelperCall(text) ?? { kind: "question", question: text.trim() };
  }

  /**
   * Asks the side helper and speaks its answer; nothing reaches the chat. A slow answer gets
   * "One sec." first, and one that takes too long or fails gets "Sorry, no answer." A cancel
   * (voice off, abort, the next question) ends it silently. A proposed action is read back and
   * waits for the owner's yes (`answerHelperPending`).
   */
  private startSideHelper(question: string): void {
    const askSideHelper = this.host.askSideHelper?.bind(this.host);
    if (!askSideHelper) return;
    // Re-makes the cue when the speed changed since voice went on; it has 1.5 s before it is due.
    this.prepareSideHelperCue();
    this.cancelSideHelper();
    const run = new AbortController();
    this.sideHelperRun = run;
    const timeout = new AbortController();
    let finished = false;
    const finish = (reply: SideHelperReply | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutTimer);
      clearTimeout(waitTimer);
      if (this.sideHelperRun === run) this.sideHelperRun = null;
      if (reply && !run.signal.aborted) this.presentHelperReply(reply);
    };
    const failed: SideHelperReply = { kind: "speech", text: SIDE_HELPER_FAILED_SPEECH };
    const timeoutTimer = setTimeout(() => {
      this.sessionLogger.warn({ question }, "Voice helper took too long");
      finish(failed);
      timeout.abort(new Error("The voice helper took too long"));
    }, SIDE_HELPER_TIMEOUT_MS);
    const waitTimer = setTimeout(
      () => this.queueAnnouncement(SIDE_HELPER_WAIT_SPEECH, { clip: true }),
      SIDE_HELPER_WAIT_MS,
    );
    run.signal.addEventListener("abort", () => finish(null), { once: true });
    void (async () => {
      try {
        const reply = await askSideHelper({
          question,
          currentAgentId: this.voiceModeAgentId,
          signal: AbortSignal.any([run.signal, timeout.signal]),
        });
        finish(reply.kind === "speech" && !reply.text.trim() ? failed : reply);
      } catch (error) {
        if (!finished) this.sessionLogger.warn({ err: error, question }, "Voice helper failed");
        finish(failed);
      }
    })();
  }

  private cancelSideHelper(): void {
    this.sideHelperWoken = false;
    this.sideHelperRun?.abort(new Error("Voice helper question cancelled"));
    this.sideHelperRun = null;
    this.clearHelperPending();
  }

  /**
   * "Paseo, ask <chat> <question>": true when the words name a chat on this host, and the
   * question went to a new side topic of it. False leaves the question to the side helper.
   */
  private async startAskChat(question: string): Promise<boolean> {
    if (!this.host.askSideTopic) return false;
    const words = parseAskChat(question);
    if (!words) return false;
    let directory: VoiceChatProject[];
    try {
      directory = await this.host.listVoiceChats();
    } catch (error) {
      this.sessionLogger.warn({ err: error }, "Failed to list chats for a side topic");
      return false;
    }
    const here = findVoiceChat(directory, this.voiceModeAgentId);
    const target = resolveAskChat(words, directory, {
      projectId: here?.project.projectId ?? null,
      chat: here?.chat ?? null,
    });
    if (!target) return false;
    this.startSideTopic({ agentId: target.chat.agentId, topicId: null, question: target.question });
    return true;
  }

  /** The last spoken side topic while its follow-up window is open. */
  private liveSideTopicThread(): VoiceSideTopicThread | null {
    const thread = this.sideTopicThread;
    if (!thread || !this.host.askSideTopic) return null;
    if (Date.now() > thread.until) {
      this.sideTopicThread = null;
      return null;
    }
    return thread;
  }

  /** True when `takeSideTopicTurn` would take these words. Reads state only. */
  private isSideTopicTurn(text: string): boolean {
    const thread = this.liveSideTopicThread();
    return thread !== null && (thread.awaitingQuestion || parseSideTopicFollowUp(text) !== null);
  }

  /**
   * Follows up in the last spoken side topic ("and…", "what about…"), starts a fresh topic in
   * its chat ("new question, …"), or takes the question that "new question" alone waits for.
   * Returns what it did, or null when the words are not for the side topic.
   */
  private takeSideTopicTurn(text: string): "follow" | "new" | "question" | "cancel" | null {
    const thread = this.liveSideTopicThread();
    if (!thread) return null;
    const { agentId } = thread;
    if (thread.awaitingQuestion) {
      thread.awaitingQuestion = false;
      if (isCancelCommand(text)) {
        this.queueAnnouncement(CANCELLED_SPEECH);
        return "cancel";
      }
      const call = parseSideHelperCall(text);
      const question = call?.kind === "question" ? call.question : text.trim();
      this.startSideTopic({ agentId, topicId: null, question });
      return "question";
    }
    const turn = parseSideTopicFollowUp(text);
    if (!turn) return null;
    this.sideHelperWoken = false;
    if (turn.kind === "follow") {
      this.startSideTopic({ agentId, topicId: thread.topicId, question: turn.question });
      return "follow";
    }
    if (turn.question) {
      this.startSideTopic({ agentId, topicId: null, question: turn.question });
      return "new";
    }
    thread.awaitingQuestion = true;
    thread.until = Date.now() + SIDE_TOPIC_FOLLOW_UP_MS;
    this.queueAnnouncement(SIDE_TOPIC_NEW_SPEECH);
    return "new";
  }

  /**
   * Asks a side topic's copy and speaks the answer; nothing reaches the chat. A slow answer gets
   * "One sec." first. Past `SIDE_TOPIC_TIMEOUT_MS` voice stops waiting and says the answer will
   * be in the By the way panel, where the copy still puts it. A spoken answer opens the 2-minute
   * follow-up window.
   */
  private startSideTopic(input: {
    agentId: string;
    topicId: string | null;
    question: string;
  }): void {
    const askSideTopic = this.host.askSideTopic?.bind(this.host);
    if (!askSideTopic) return;
    this.prepareSideHelperCue();
    this.cancelSideHelper();
    const run = new AbortController();
    this.sideHelperRun = run;
    const timeout = new AbortController();
    let finished = false;
    const finish = (speech: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutTimer);
      clearTimeout(waitTimer);
      if (this.sideHelperRun === run) this.sideHelperRun = null;
      if (speech && !run.signal.aborted) this.queueAnnouncement(speech);
    };
    const timeoutTimer = setTimeout(() => {
      this.sessionLogger.warn({ agentId: input.agentId }, "Voice side topic took too long");
      finish(SIDE_TOPIC_SLOW_SPEECH);
      timeout.abort(new Error("The side topic took too long"));
    }, SIDE_TOPIC_TIMEOUT_MS);
    const waitTimer = setTimeout(
      () => this.queueAnnouncement(SIDE_HELPER_WAIT_SPEECH, { clip: true }),
      SIDE_HELPER_WAIT_MS,
    );
    run.signal.addEventListener("abort", () => finish(null), { once: true });
    void (async () => {
      try {
        const result = await askSideTopic({
          ...input,
          signal: AbortSignal.any([run.signal, timeout.signal]),
        });
        if (finished) return;
        this.sideTopicThread = {
          agentId: input.agentId,
          topicId: result.topicId,
          until: Date.now() + SIDE_TOPIC_FOLLOW_UP_MS,
          awaitingQuestion: false,
        };
        finish(result.answer?.trim() ? sideTopicSpeech(result.answer) : SIDE_HELPER_FAILED_SPEECH);
      } catch (error) {
        if (!finished) this.sessionLogger.warn({ err: error }, "Voice side topic failed");
        finish(SIDE_HELPER_FAILED_SPEECH);
      }
    })();
  }

  /** Speaks the helper's answer, or reads an action back and waits for the owner's reply. */
  private presentHelperReply(reply: SideHelperReply): void {
    if (reply.kind === "speech") {
      this.queueAnnouncement(reply.text);
      return;
    }
    this.helperPending = { reply, unclear: 0, expiresAt: Date.now() + HELPER_PENDING_MAX_MS };
    this.refreshSpeechConfirm();
    this.queueAnnouncement(reply.kind === "confirm" ? reply.readBack : reply.speech);
    this.armHelperSilence();
  }

  /** "Paseo, yes" answers the read-back; "Paseo, what's new?" is a new question. */
  private isHelperPendingReply(text: string): boolean {
    const pending = this.helperPending;
    if (!pending) return false;
    if (pending.reply.kind === "pick") return resolveChatPick(text, pending.reply.chats) !== null;
    return classifyConfirmation(text, pending.reply.yesWords) !== "unclear";
  }

  /**
   * The owner's reply to a read-back or to "Which one?". Yes runs the action; no, or a second
   * unclear reply, drops it with "Okay, not doing it."; the first unclear reply asks again.
   * Nothing said here reaches the chat.
   */
  private answerHelperPending(text: string): void {
    const pending = this.helperPending;
    if (!pending) return;
    const { reply } = pending;
    if (reply.kind === "pick") {
      const chat = resolveChatPick(text, reply.chats);
      if (chat) {
        this.clearHelperPending();
        this.presentHelperReply(reply.resume(chat.agentId));
        return;
      }
      if (classifyConfirmation(text) === "no") {
        this.dropHelperPending();
        return;
      }
      this.askHelperAgain(HELPER_PICK_AGAIN_SPEECH);
      return;
    }
    const answer = classifyConfirmation(text, reply.yesWords);
    if (answer === "yes") {
      this.clearHelperPending();
      this.runHelperAction(reply.action);
    } else if (answer === "no") {
      this.dropHelperPending();
    } else {
      this.askHelperAgain(reply.askAgain);
    }
  }

  private askHelperAgain(speech: string): void {
    const pending = this.helperPending;
    if (!pending) return;
    if (pending.unclear > 0) {
      this.dropHelperPending();
      return;
    }
    pending.unclear += 1;
    this.queueAnnouncement(speech);
    this.armHelperSilence();
  }

  private dropHelperPending(): void {
    this.clearHelperPending();
    this.queueAnnouncement(HELPER_DROPPED_SPEECH);
  }

  private clearHelperPending(): void {
    clearTimeout(this.helperSilenceTimer);
    this.helperSilenceTimer = undefined;
    if (!this.helperPending) return;
    this.helperPending = null;
    this.refreshSpeechConfirm();
  }

  /**
   * Quiet for `HELPER_CONFIRM_SILENCE_MS` after the last thing voice said drops the action. A
   * reply still being spoken or transcribed when the timer ends gets a little longer.
   */
  private armHelperSilence(): void {
    const pending = this.helperPending;
    clearTimeout(this.helperSilenceTimer);
    this.helperSilenceTimer = undefined;
    if (!pending) return;
    const onQuiet = () => {
      this.helperSilenceTimer = undefined;
      if (this.helperPending !== pending) return;
      if (this.userTurn && Date.now() < pending.expiresAt) {
        this.helperSilenceTimer = setTimeout(onQuiet, HELPER_SPEECH_GRACE_MS);
        return;
      }
      this.dropHelperPending();
    };
    void (async () => {
      await this.announcementChain;
      if (this.helperPending !== pending || this.closed) return;
      clearTimeout(this.helperSilenceTimer);
      this.helperSilenceTimer = setTimeout(onQuiet, HELPER_CONFIRM_SILENCE_MS);
    })();
  }

  /**
   * Gives the words to the pending action; false when they leave it. A new "Paseo, ..." replaces
   * it, except "Paseo, yes" and the like, which still answer it.
   */
  private takeHelperPendingReply(text: string): boolean {
    const call = this.host.askSideHelper ? parseSideHelperCall(text) : null;
    if (call === null) {
      this.answerHelperPending(text);
      return true;
    }
    if (call.kind === "question" && this.isHelperPendingReply(call.question)) {
      this.answerHelperPending(call.question);
      return true;
    }
    this.clearHelperPending();
    return false;
  }

  /** Runs a confirmed action and says how it went. */
  private runHelperAction(action: VoiceHelperAction): void {
    const run = this.host.runSideHelperAction?.bind(this.host);
    void (async () => {
      let speech = HELPER_FAILED_ACTION_SPEECH;
      try {
        if (run) speech = await run(action);
      } catch (error) {
        this.sessionLogger.warn({ err: error, action: action.type }, "Voice helper action failed");
      }
      if (this.isVoiceMode) this.queueAnnouncement(speech);
    })();
  }

  /** Makes "One sec." ahead of time, so it plays when due instead of after a synthesis. */
  private prepareSideHelperCue(): void {
    if (!this.host.askSideHelper) return;
    this.ttsManager.prepareSpeechClip(SIDE_HELPER_WAIT_SPEECH).catch((error) => {
      this.sessionLogger.warn({ err: error }, "Failed to prepare the voice helper cue");
    });
  }

  /** Makes "Voice off." ahead of time, when the app can stop voice by voice, so it plays at once. */
  private prepareStopListeningCue(): void {
    if (!this.stopListeningEnabled) return;
    this.ttsManager.prepareSpeechClip(VOICE_OFF_SPEECH).catch((error) => {
      this.sessionLogger.warn({ err: error }, "Failed to prepare the voice off cue");
    });
  }

  /**
   * Makes the no-text warning ahead of time. Kokoro runs in the speech worker, and a frozen worker
   * is one reason the words stop coming: made then, the warning would play only after the thaw.
   */
  private prepareNoTextWarning(): void {
    if (!this.resolveNoTextWarning()) return;
    this.ttsManager.prepareSpeechClip(NO_TEXT_WARNING_SPEECH).catch((error) => {
      this.sessionLogger.warn({ err: error }, "Failed to prepare the no-text warning");
    });
  }

  /** Makes "Say over to send." ahead of time in over mode, so the reminder plays at once. */
  private prepareOverReminder(): void {
    if (this.resolveSendMode() !== "over") return;
    this.ttsManager.prepareSpeechClip(OVER_REMINDER_SPEECH).catch((error) => {
      this.sessionLogger.warn({ err: error }, "Failed to prepare the over reminder");
    });
  }

  /**
   * Voice is going off with words that never got their "over": they go to the chat's message box,
   * cleaned like a message would be, for the owner to send or delete (owner Q492).
   */
  private async saveSpokenDraft(rawText: string): Promise<void> {
    const agentId = this.voiceModeAgentId;
    if (!agentId || !this.host.saveSpokenDraft) throw new Error("No chat to keep the words in.");
    // Words that were only filler stay as said: the owner decides what to keep.
    const text = (await this.cleanSpokenText(rawText, agentId, this.trace)) || rawText;
    await this.host.saveSpokenDraft(agentId, text);
  }

  /**
   * The words with fillers and spoken self-corrections cleaned up; the raw words when cleanup is
   * off or fails, `""` when they were only filler. Stop and send words were read on the raw
   * words before this.
   */
  private async cleanSpokenText(
    text: string,
    agentId: string | null,
    trace: VoiceTrace,
  ): Promise<string> {
    const cleanup = this.wordCleanup;
    if (!cleanup) return text;
    let context: VoiceCleanupContext = {};
    if (cleanup.budgetMs() > 0) {
      const { cwd, ...chat } = await this.readSpokenContext(agentId);
      context = this.voiceTerms
        ? { ...chat, terms: await this.voiceTerms.load(cwd ?? null) }
        : chat;
    }
    return cleanup.clean({ text, context, trace });
  }

  /** The chat's title, workspace and folder; empty with no chat yet or when it cannot be read. */
  private async readSpokenContext(
    agentId: string | null,
  ): Promise<VoiceCleanupContext & { cwd?: string }> {
    if (!agentId || !this.host.describeSpokenContext) return {};
    return this.host.describeSpokenContext(agentId).catch((error: unknown) => {
      this.sessionLogger.warn({ err: error, agentId }, "Failed to read the spoken chat context");
      return {};
    });
  }

  private async refreshChatTerms(): Promise<void> {
    const agentId = this.voiceModeAgentId;
    const { cwd } = await this.readSpokenContext(agentId);
    const terms = await this.voiceTerms?.load(cwd ?? null);
    // A slow read for the chat voice has since left must not replace the new chat's words.
    if (this.voiceModeAgentId === agentId) this.chatTerms = terms;
  }

  private chatTermsTraceFields(): { termsCount?: number; termsFiles?: string[] } {
    const stt = this.sttManager.getProvider();
    return stt && this.chatTerms ? voiceTermsTraceFields(stt, this.chatTerms) : {};
  }

  private async deliverSpokenMessage(rawText: string): Promise<void> {
    const agentId = this.voiceModeAgentId;
    if (!agentId) {
      this.sessionLogger.warn("Dropping spoken message: no agent is voice-enabled");
      return;
    }
    // Taken before the send, so a message spoken during a slow send does not carry them again.
    const attachments = this.pendingMediaAttachments;
    this.pendingMediaAttachments = [];
    const text = await this.cleanSpokenText(rawText, agentId, this.trace);
    if (!text) {
      // Only filler: nothing to send. Photos picked for it wait for the next message.
      this.pendingMediaAttachments = [...attachments, ...this.pendingMediaAttachments];
      this.trace.event("turn.dropped", { reason: "only filler" });
      return;
    }
    this.trace.event("agent.send", {
      agentId,
      chars: text.length,
      text,
      attachments: attachments.length,
    });
    await this.host.sendSpokenInput(agentId, text, {
      speakToolReady: !this.deferredVoicePrompt,
      ...(attachments.length > 0 ? { attachments } : {}),
    });
    this.micFlow.messageSent();
    this.watchRunEnd(agentId);
  }

  /**
   * The mic sleeps after a send until the agent answers. Speech opens it; this opens it when the
   * run ends without any (a text-only reply, a failed send, a run that never started).
   */
  private watchRunEnd(agentId: string): void {
    this.runEndWatch?.abort();
    const watch = new AbortController();
    this.runEndWatch = watch;
    void (async () => {
      if (this.host.hasActiveAgentRun(agentId)) {
        await this.host.waitForAgentIdle(agentId, watch.signal);
      }
      if (watch.signal.aborted) return;
      this.runEndWatch = null;
      this.micFlow.agentRunEnded();
    })().catch((error) => {
      this.sessionLogger.warn({ err: error, agentId }, "Failed to watch the voice agent's run");
    });
  }

  /**
   * Without the app's opt-in the mic always listens: an app that cannot show or wake a sleeping
   * mic must never be left with one.
   */
  private startMicFlow(optIn: boolean | undefined): void {
    this.micFlow.start(optIn === true && this.isVoiceMode);
  }

  private stopMicFlow(): void {
    this.runEndWatch?.abort();
    this.runEndWatch = null;
    this.micFlow.stop();
  }

  private emitListenState(state: VoiceListenState): void {
    this.sessionLogger.debug({ listenState: state }, "voice listen state");
    this.trace.event("mic.state", { state }, { turn: null });
    this.emit({ type: "voice.listen_state", payload: state });
  }

  /**
   * What the device's voice capture used (mic source, echo canceller, noise suppressor), once per
   * voice start, so a chopped or echoing turn can be matched to the capture that made it.
   */
  handleCaptureInfo(capture: VoiceCaptureInfo): void {
    if (!this.isVoiceMode) return;
    this.trace.event("mic.capture", capture, { turn: null });
  }

  /**
   * The device's wake word detector failed and is off until voice restarts. The mic keeps its
   * flow: a tap still wakes it. Traced so a wake word that "stopped hearing" can be explained.
   */
  handleWakeWordError(message: string): void {
    if (!this.isVoiceMode) return;
    this.sessionLogger.warn({ wakeWordError: message }, "Device wake word failed");
    this.trace.event("wake.error", { message }, { turn: null });
  }

  /**
   * The wake word or a tap opens a sleeping mic, and stops the agent's voice if it is speaking
   * (the app stops its own player first). The soft cue plays when the mic was closed or the voice
   * was cut, so the owner hears that it is listening.
   */
  handleWake(source: string | undefined): void {
    if (!this.isVoiceMode) return;
    const wasSpeaking = this.activePlaybacks > 0;
    if (wasSpeaking) {
      this.ttsManager.cancelPendingPlaybacks("wake");
      this.createAbortController(`wake (${source ?? "unknown"})`);
    }
    const opened = this.micFlow.wake();
    this.trace.event("wake", { source: source ?? null, wasSpeaking, opened }, { turn: null });
    if (!opened && !wasSpeaking) return;
    this.sessionLogger.info({ source: source ?? null, wasSpeaking }, "Voice mic woken");
    this.sendAlert("wake");
    let audioId: string | null = null;
    this.ttsManager
      .playAudio(
        wakeCuePcm(),
        SEND_CUE_FORMAT,
        (msg) => {
          if (msg.type === "audio_output" && audioId === null) {
            audioId = msg.payload.groupId ?? msg.payload.id;
            this.unplayedSendBeeps.set(audioId, {
              cue: "wake",
              sentAt: Date.now(),
              turn: null,
              released: false,
            });
            this.trace.event("wake.cue_sent", { audioId }, { turn: null });
          }
          this.emit(msg);
        },
        this.abortController.signal,
      )
      .catch((error) => this.sessionLogger.warn({ err: error }, "Failed to play the wake cue"));
  }

  /** A short phone buzz on the app, when it asked for them (`set_voice_mode` `alerts`). */
  private sendAlert(kind: "wake" | "no_text"): void {
    if (!this.alertsEnabled) return;
    this.emit({ type: "voice.alert", payload: { kind } });
  }

  /** The text of the turn being spoken, when the app asked for it (`set_voice_mode` `liveText`). */
  private emitLiveText(text: string): void {
    if (!this.liveTextEnabled || text === this.lastLiveText) return;
    this.lastLiveText = text;
    this.emit({ type: "voice.live_text", payload: { text } });
  }

  /**
   * Ten seconds of talk and no words: the mic or speech-to-text is not working. The owner hears a
   * short line and the phone buzzes, once per turn, so a long talk is not lost unnoticed.
   */
  private warnNoText(turnId: string, speechMs: number): void {
    const warn = this.resolveNoTextWarning();
    this.trace.event("warn.no_text", { speechMs, warned: warn }, { turn: shortTurnId(turnId) });
    if (!warn) return;
    this.sendAlert("no_text");
    // The owner's speech stopped the last playback; the warning gets a signal of its own.
    const signal = this.abortController.signal.aborted
      ? this.createAbortController("no-text warning").signal
      : this.abortController.signal;
    this.ttsManager
      .playSpeechClip(NO_TEXT_WARNING_SPEECH, (msg) => this.emit(msg), signal)
      .catch((error) =>
        this.sessionLogger.warn({ err: error }, "Failed to play the no-text warning"),
      );
  }

  /** Talk kept over the agent's voice that voice ending throws away; the trace keeps its words. */
  private dropHeldOverVoice(reason: string): void {
    clearTimeout(this.heldOverVoiceTimer);
    this.heldOverVoiceTimer = undefined;
    const text = this.heldOverVoice;
    this.heldOverVoice = null;
    if (text) this.trace.event("turn.lost", { reason, text }, { turn: null });
  }

  /**
   * The beep that says a message is held. The trace records when it went out and whether the app
   * said it played, so a beep the owner never heard shows up as sent but not played.
   */
  private playSendCue(): void {
    const signal = this.abortController.signal;
    const turn = this.trace.turn;
    let audioId: string | null = null;
    // A beep never acked is forgotten after a minute.
    const now = Date.now();
    for (const [id, beep] of this.unplayedSendBeeps) {
      if (now - beep.sentAt > UNPLAYED_BEEP_KEPT_MS) this.unplayedSendBeeps.delete(id);
    }
    this.ttsManager
      .playAudio(
        sendCuePcm(),
        SEND_CUE_FORMAT,
        (msg) => {
          if (msg.type === "audio_output" && audioId === null) {
            audioId = msg.payload.groupId ?? msg.payload.id;
            this.unplayedSendBeeps.set(audioId, {
              cue: "beep",
              sentAt: Date.now(),
              turn,
              released: false,
            });
            this.trace.event("beep.sent", { audioId }, { turn });
          }
          this.emit(msg);
        },
        signal,
      )
      .then(() => this.noteBeepReleased(audioId, signal, turn))
      .catch((error) => this.sessionLogger.warn({ err: error }, "Failed to play the send cue"));
  }

  /** The beep's playback ended without the app's "played": stopped, or the app never answered. */
  private noteBeepReleased(audioId: string | null, signal: AbortSignal, turn: string | null): void {
    const beep = audioId === null ? undefined : this.unplayedSendBeeps.get(audioId);
    if (!beep) return;
    // The entry stays, so a late ack still shows that it played.
    beep.released = true;
    this.trace.event(
      "beep.unplayed",
      { audioId, reason: signal.aborted ? playbackStopReason(signal) : "playback cancelled" },
      { turn },
    );
  }

  private reportSendError(error: unknown): void {
    this.sessionLogger.warn({ err: error }, "Failed to send spoken message");
    this.emit({
      type: "activity_log",
      payload: {
        id: uuidv4(),
        timestamp: new Date(),
        type: "error",
        content: `Could not send your message: ${getErrorMessage(error)}`,
      },
    });
  }

  private registerVoiceBridgeForAgent(agentId: string): void {
    this.registerVoiceSpeakHandler?.(agentId, async ({ text, signal }) => {
      this.sessionLogger.info(
        {
          agentId,
          textLength: text.length,
          preview: text.slice(0, 160),
        },
        "Voice speak tool call received by session handler",
      );
      // The user is talking: play once their turn ends, not over them and not never.
      while (this.userTurn) {
        if (!(await this.waitForUserTurnEnd(signal))) return;
      }
      const spokenText = prepareTextForSpeech(text);
      if (spokenText) {
        await this.playSpeech(spokenText, "speak tool", signal);
      }
      this.sessionLogger.info(
        { agentId, textLength: text.length },
        "Voice speak tool call finished playback",
      );
      this.emit({
        type: "activity_log",
        payload: {
          id: uuidv4(),
          timestamp: new Date(),
          type: "assistant",
          content: text,
        },
      });
    });

    this.registerVoiceCallerContext?.(agentId, {
      childAgentDefaultLabels: {},
      allowCustomCwd: false,
      enableVoiceTools: true,
    });
  }

  /**
   * Speak text the agent did not send through the speak tool (a question card, a permission
   * prompt). Code and long paths are cut first; the chat log keeps the original.
   */
  private async speakAloud(text: string): Promise<void> {
    const spoken = prepareTextForSpeech(text);
    if (spoken) {
      await this.playSpeech(spoken, "read aloud");
    }
    this.logSpoken(text);
  }

  /** A short fixed line played from memory (`TTSManager.playSpeechClip`). */
  private async speakClipAloud(text: string): Promise<void> {
    const signal = this.abortController.signal;
    this.trace.event("tts.start", { source: "clip", text }, { turn: null });
    const done = this.startSpeaking(text);
    try {
      await this.ttsManager.playSpeechClip(text, (msg) => this.emit(msg), signal);
    } finally {
      done();
      this.trace.event(
        "tts.stop",
        { source: "clip", reason: playbackStopReason(signal) },
        { turn: null },
      );
    }
    this.logSpoken(text);
  }

  private logSpoken(text: string): void {
    this.emit({
      type: "activity_log",
      payload: { id: uuidv4(), timestamp: new Date(), type: "assistant", content: text },
    });
  }

  /**
   * Plays speech in voice mode; meanwhile only a stop word stops it (`stop-words.ts`). A speak
   * tool call passes its own signal: the call ending (the agent's turn ended) stops it too.
   */
  private async playSpeech(
    text: string,
    source: "speak tool" | "read aloud",
    toolSignal?: AbortSignal,
  ): Promise<void> {
    const sessionSignal = this.abortController.signal;
    const signal = toolSignal ? AbortSignal.any([toolSignal, sessionSignal]) : sessionSignal;
    this.trace.event("tts.start", { source, chars: text.length }, { turn: null });
    const done = this.startSpeaking(text);
    try {
      await this.ttsManager.generateAndWaitForPlayback(text, (msg) => this.emit(msg), signal, true);
    } finally {
      done();
      let reason = "played";
      if (sessionSignal.aborted) reason = playbackStopReason(sessionSignal);
      else if (toolSignal?.aborted) reason = "speak tool call ended";
      this.trace.event("tts.stop", { source, reason }, { turn: null });
    }
  }

  /**
   * Counts a playback and keeps its text for the echo check while it plays and a little after
   * (`opensWithEchoOfSpeech`). Returns the call that ends it.
   */
  private startSpeaking(text: string): () => void {
    this.activePlaybacks += 1;
    this.speakingNow.push(text);
    this.refreshSpeechConfirm();
    return () => {
      this.activePlaybacks -= 1;
      this.speakingNow.splice(this.speakingNow.indexOf(text), 1);
      this.recentSpeech = [...this.recentSpeech, text].slice(-RECENT_SPEECH_KEPT);
      this.refreshSpeechConfirm();
      this.scheduleHeldOverVoiceSend();
    };
  }

  /**
   * The VAD confirm window. A short word ("cancel", "over", "go back", a chat name, a stop word)
   * lasts under the default 800 ms, so it needs the short window to be heard at all. Short while a
   * send-gate word is expected, while speech plays (only a stop word acts on what is heard then),
   * and, when the app can move voice or turn it off by voice, all the time.
   */
  private refreshSpeechConfirm(): void {
    // The mic flow follows the same activity: a short word expected or speech playing keeps the
    // mic open without a countdown.
    this.micFlow.setActivity({
      playing: this.activePlaybacks > 0,
      expectingInput: this.expectingShortWord || this.helperPending !== null,
    });
    const short =
      this.expectingShortWord ||
      this.helperPending !== null ||
      this.activePlaybacks > 0 ||
      this.navigationEnabled ||
      this.stopListeningEnabled;
    const confirmMs = short ? SHORT_WORD_CONFIRM_MS : null;
    if (confirmMs === this.appliedSpeechConfirmMs) return;
    this.appliedSpeechConfirmMs = confirmMs;
    this.voiceTurnController?.setSpeechConfirmMs(confirmMs);
  }

  /**
   * Smart end-of-talk needs the "auto" send mode; "over" mode already waits for a spoken word.
   * Read at every utterance (and when voice starts, so the model is loaded before the first one).
   */
  private refreshSmartEnd(): void {
    const enabled = this.resolveSmartEnd() && this.resolveSendMode() === "auto";
    if (enabled === this.appliedSmartEnd) return;
    this.appliedSmartEnd = enabled;
    this.voiceTurnController?.setSmartEnd(enabled);
  }

  /** Announcements play one after another so two prompts never talk over each other. */
  private queueAnnouncement(text: string, options: { clip?: boolean } = {}): void {
    const speak = () => (options.clip ? this.speakClipAloud(text) : this.speakAloud(text));
    this.announcementChain = this.announcementChain
      .then(() => (this.closed ? undefined : speak()))
      .catch((error) => {
        this.sessionLogger.warn({ err: error }, "Failed to speak voice announcement");
      });
  }

  /**
   * The agent asked the listener something. Read it aloud as written; for a question card, the
   * next spoken reply answers it (see `answerPendingQuestion`). Permission prompts are read but
   * answered on screen: a misheard "yes" must never approve a command.
   */
  announcePermissionRequest(agentId: string, request: AgentPermissionRequest): void {
    if (!this.isActiveForAgent(agentId) || this.announcedRequestIds.has(request.id)) {
      return;
    }
    this.announcedRequestIds.add(request.id);

    const questions = request.kind === "question" ? parseSpokenQuestions(request.input) : null;
    if (!questions) {
      this.pendingPermissionIds.add(request.id);
      this.queueAnnouncement(buildPermissionSpeech(request));
      return;
    }
    this.pendingQuestion = { agentId, request, questions, index: 0, answers: {} };
    this.queueAnnouncement(
      buildQuestionSpeech(questions[0], { index: 0, total: questions.length }),
    );
  }

  /** The card was answered or withdrawn somewhere else (the screen, another client, the agent). */
  handlePermissionResolved(agentId: string, requestId: string): void {
    this.pendingPermissionIds.delete(requestId);
    if (
      this.pendingQuestion?.agentId === agentId &&
      this.pendingQuestion.request.id === requestId
    ) {
      this.pendingQuestion = null;
    }
  }

  /** Returns true when the reply was spent on the pending question card instead of going to the agent as chat. */
  private async answerPendingQuestion(transcript: string): Promise<boolean> {
    const pending = this.pendingQuestion;
    if (!pending) {
      return false;
    }
    const question = pending.questions[pending.index];
    const total = pending.questions.length;
    const reply = interpretSpokenAnswer(question, transcript);

    if (reply.kind === "repeat") {
      this.queueAnnouncement(buildQuestionSpeech(question, { index: pending.index, total }));
      return true;
    }
    if (reply.kind === "unclear") {
      this.queueAnnouncement(buildUnclearAnswerSpeech(question));
      return true;
    }

    if (reply.kind === "answer") {
      pending.answers[question.header] = reply.answer;
      pending.index += 1;
      if (pending.index < total) {
        this.queueAnnouncement(
          buildQuestionSpeech(pending.questions[pending.index], { index: pending.index, total }),
        );
        return true;
      }
    }

    this.pendingQuestion = null;
    const response: AgentPermissionResponse =
      reply.kind === "answer"
        ? {
            behavior: "allow",
            updatedInput: { ...pending.request.input, answers: pending.answers },
          }
        : { behavior: "deny", message: "Dismissed by user" };
    try {
      await this.host.respondToPermission(pending.agentId, pending.request.id, response);
    } catch (error) {
      this.sessionLogger.warn(
        { err: error, agentId: pending.agentId, requestId: pending.request.id },
        "Failed to answer question card by voice",
      );
      this.emit({
        type: "activity_log",
        payload: {
          id: uuidv4(),
          timestamp: new Date(),
          type: "error",
          content: `Could not send your answer: ${getErrorMessage(error)}`,
        },
      });
    }
    return true;
  }

  /**
   * Stop TTS playback: abort the session's speak signal and release the waiting playbacks.
   */
  private stopPlayback(reason: string): void {
    this.abortController.abort(reason);
    this.ttsManager.cancelPendingPlaybacks(reason);
  }

  private resetPhaseAfterAbort(): void {
    if (this.processingPhase === "transcribing") {
      // Still in STT phase - we'll buffer the next audio
      this.sessionLogger.debug("Will buffer next audio (currently transcribing)");
      // Phase stays as 'transcribing', handleAudioChunk will handle buffering
      return;
    }

    // Reset phase to idle and clear pending non-voice buffers.
    this.setPhase("idle");
    this.pendingAudioSegments = [];
    this.clearBufferTimeout();
  }

  /**
   * Handle abort request from client: the explicit Stop. Stops playback and interrupts the
   * agent's run. Detected speech does not come through here.
   */
  async handleAbort(): Promise<void> {
    this.sessionLogger.info(
      { phase: this.processingPhase },
      `Abort request, phase: ${this.processingPhase}`,
    );

    // Later speak calls get a fresh controller, so only playback in flight now is cancelled.
    this.createAbortController("abort request");
    this.ttsManager.cancelPendingPlaybacks("abort request");

    if (this.isVoiceMode && this.voiceModeAgentId) {
      try {
        await this.host.interruptAgentIfRunning(this.voiceModeAgentId);
      } catch (error) {
        const message = `Voice interruption failed: ${getErrorMessage(error)}`;
        this.emit({
          type: "activity_log",
          payload: {
            id: uuidv4(),
            timestamp: new Date(),
            type: "error",
            content: message,
            metadata: { voiceAbortFailed: true },
          },
        });
        throw error;
      }
    }

    this.resetPhaseAfterAbort();
  }

  /**
   * Handle audio playback confirmation from client
   */
  handleAudioPlayed(id: string): void {
    const [audioId] = id.split(":");
    const cue = this.unplayedSendBeeps.get(audioId);
    if (cue) {
      this.unplayedSendBeeps.delete(audioId);
      this.trace.event(
        cue.cue === "wake" ? "wake.cue_played" : "beep.played",
        {
          audioId,
          afterMs: Date.now() - cue.sentAt,
          ...(cue.released ? { afterRelease: true } : {}),
        },
        { turn: cue.turn },
      );
    }
    this.ttsManager.confirmAudioPlayed(id);
  }

  /** Your speech begins a turn: the app and the daemon stop the agent's voice at once. */
  private startOwnerSpeech(): void {
    this.emit({ type: "voice_input_state", payload: { isSpeaking: true } });
    this.handleVoiceSpeechStart();
  }

  /**
   * Speech over the agent's voice stops it only when it opens with a stop word that is not the
   * agent's own echo. A partial of one word waits for more: echo and a real "stop" look the same
   * until the next words show whether they follow the agent's sentence. Returns true when it
   * stopped the voice.
   */
  private stopOnStopWord(
    over: SpeechOverPlayback,
    transcript: string,
    heardIn: "partial" | "final",
  ): boolean {
    const match = matchStopWord(transcript);
    if (!match) return false;
    if (heardIn === "partial" && transcript.trim().split(/\s+/).length < 2) return false;
    // The agent's voice may have ended before the transcript came: its echo is in what it just said.
    const spoken = [...this.speakingNow, ...this.recentSpeech];
    if (opensWithEchoOfSpeech(transcript, spoken)) {
      this.trace.event("stop_word.echo", { phrase: match.phrase, heard: transcript, heardIn });
      return false;
    }
    over.stopped = true;
    const sinceSpeechStartMs = Date.now() - over.startedAt;
    this.sessionLogger.info(
      { phrase: match.phrase, heardIn, sinceSpeechStartMs },
      "Stop word stopped the agent's voice",
    );
    this.trace.event("stop_word", {
      phrase: match.phrase,
      heard: transcript,
      heardIn,
      sinceSpeechStartMs,
    });
    this.startOwnerSpeech();
    // Heard in the final transcript, the speech already ended: close the signal the app now shows.
    if (heardIn === "final") this.handleVoiceSpeechStopped();
    return true;
  }

  /**
   * What a finished utterance that began over the agent's voice sends, or null to drop it. A whole
   * "stop listening" stops the voice and keeps its words for the command path, stop word or not.
   * After a stop word: the words that followed it; a lone "over" stays "over", so the gate sends
   * what waits for it. With none: your reply when the agent had already finished and the words
   * are not its own echo; otherwise side talk, dropped.
   */
  private resolveSpeechOverPlayback(transcript: string): string | null {
    const over = this.speechOverPlayback;
    this.speechOverPlayback = null;
    if (!over) return transcript;
    if (this.stopListeningEnabled && isStopListeningCommand(transcript)) {
      if (!over.stopped) {
        over.stopped = true;
        this.startOwnerSpeech();
        this.handleVoiceSpeechStopped();
      }
      return transcript;
    }
    if (over.stopped || this.stopOnStopWord(over, transcript, "final")) {
      const match = matchStopWord(transcript);
      if (!match) return transcript;
      return match.phrase === "over" && !match.rest ? "over" : match.rest;
    }
    if (
      this.activePlaybacks === 0 &&
      transcript &&
      !opensWithEchoOfSpeech(transcript, this.recentSpeech, ECHO_MIN_WORDS_AFTER_SPEECH)
    ) {
      this.trace.event("over_voice.reply", { note: "the agent's voice had ended" });
      return transcript;
    }
    this.keepTalkOverVoice(transcript);
    return null;
  }

  /**
   * Talk over the agent's voice with no stop word does not stop the voice: it is kept and sent
   * when the voice ends. Under three words is noise ("mm", "yeah"), and the agent's own words
   * coming back are its echo; both are dropped.
   */
  private keepTalkOverVoice(transcript: string): void {
    const words = transcript.split(/\s+/).filter(Boolean).length;
    if (words < OVER_VOICE_MIN_WORDS) {
      this.trace.event("turn.dropped", {
        reason: `ignored: ${words} words over the agent's voice`,
      });
      return;
    }
    if (opensWithEchoOfSpeech(transcript, [...this.speakingNow, ...this.recentSpeech])) {
      this.trace.event("turn.dropped", { reason: "the agent's own voice heard back" });
      return;
    }
    this.heldOverVoice = this.heldOverVoice ? `${this.heldOverVoice} ${transcript}` : transcript;
    this.sessionLogger.info({ words }, "Kept talk over the agent's voice until it ends");
    this.trace.event("over_voice.kept", { words, text: transcript });
    this.scheduleHeldOverVoiceSend();
  }

  /** Talk kept over the agent's voice goes first in the next message. */
  private takeHeldOverVoice(text: string): string {
    const held = this.heldOverVoice;
    if (!held) return text;
    this.heldOverVoice = null;
    return text ? `${held} ${text}` : held;
  }

  /**
   * Sends the kept talk once the agent's voice has been quiet for a moment (a reply can be several
   * clips with short gaps) and the owner is not speaking.
   */
  private scheduleHeldOverVoiceSend(): void {
    clearTimeout(this.heldOverVoiceTimer);
    if (!this.heldOverVoice || this.activePlaybacks > 0) return;
    this.heldOverVoiceTimer = setTimeout(() => {
      this.heldOverVoiceTimer = undefined;
      if (this.activePlaybacks > 0 || this.speechOverPlayback || this.userTurn) return;
      const text = this.takeHeldOverVoice("");
      if (!text) return;
      this.trace.event("over_voice.send", { note: "the agent's voice ended" });
      void this.handleTranscriptionResultPayload({ text, requestId: uuidv4() }).catch((error) => {
        this.sessionLogger.error({ err: error }, "Failed to send talk kept over the agent's voice");
      });
    }, OVER_VOICE_SEND_AFTER_MS);
  }

  /**
   * Speech detection start: stop TTS playback at once. The agent's run is not touched; only
   * an explicit abort request (handleAbort) interrupts it.
   */
  private handleVoiceSpeechStart(): void {
    if (this.userTurn) {
      return;
    }

    const chunkReceivedAt = Date.now();
    const phaseBeforeAbort = this.processingPhase;
    const hadActiveStream = this.host.hasActiveAgentRun(this.voiceModeAgentId);

    let end!: (playHeldSpeech: boolean) => void;
    const ended = new Promise<boolean>((resolve) => {
      end = resolve;
    });
    this.userTurn = { ended, end };
    this.sessionLogger.debug("Voice speech detected – stopping playback, agent run continues");

    if (this.pendingAudioSegments.length > 0) {
      this.sessionLogger.debug(
        { segmentCount: this.pendingAudioSegments.length },
        `Dropping ${this.pendingAudioSegments.length} buffered audio segment(s) due to voice speech`,
      );
      this.pendingAudioSegments = [];
    }

    if (this.audioBuffer) {
      this.sessionLogger.debug(
        { chunks: this.audioBuffer.chunks.length, pcmBytes: this.audioBuffer.totalPCMBytes },
        `Clearing partial audio buffer (${this.audioBuffer.chunks.length} chunk(s)${
          this.audioBuffer.isPCM ? `, ${this.audioBuffer.totalPCMBytes} PCM bytes` : ""
        })`,
      );
      this.audioBuffer = null;
    }

    this.clearBufferTimeout();

    this.stopPlayback("speech detected");
    this.resetPhaseAfterAbort();

    const latencyMs = Date.now() - chunkReceivedAt;
    this.sessionLogger.debug(
      { latencyMs, phaseBeforeAbort, hadActiveStream },
      "[Telemetry] barge_in.playback_stop_latency",
    );
  }

  /** Resolves true when held speech may play; false when it was cancelled or voice stopped. */
  private async waitForUserTurnEnd(signal?: AbortSignal): Promise<boolean> {
    if (!this.userTurn) return true;
    if (!signal) return this.userTurn.ended;
    if (signal.aborted) return false;
    let onAbort: (() => void) | undefined;
    const cancelled = new Promise<boolean>((resolve) => {
      onAbort = () => resolve(false);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([this.userTurn.ended, cancelled]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  /**
   * Clear speech-in-progress flag once the user turn has completed
   */
  private clearSpeechInProgress(reason: string, playHeldSpeech = true): void {
    if (!this.userTurn) {
      return;
    }

    this.userTurn.end(playHeldSpeech);
    this.userTurn = null;
    this.sessionLogger.debug({ reason }, `Speech turn complete (${reason}) – resuming TTS`);
  }

  /**
   * Create new AbortController, aborting the previous one
   */
  private createAbortController(reason: string): AbortController {
    // The reason stays on the old signal, so the trace can say why the agent's voice stopped.
    this.abortController.abort(reason);
    this.abortController = new AbortController();
    this.ttsDebugStreams.clear();
    return this.abortController;
  }

  /**
   * Set the processing phase
   */
  private setPhase(phase: ProcessingPhase): void {
    this.processingPhase = phase;
    if (phase === "idle") this.onIdle?.();
    this.sessionLogger.debug({ phase }, `Phase: ${phase}`);
  }

  /**
   * Set timeout to process buffered audio segments
   */
  private setBufferTimeout(): void {
    this.clearBufferTimeout();

    this.bufferTimeout = setTimeout(async () => {
      this.sessionLogger.debug("Buffer timeout reached, processing pending segments");

      if (this.processingPhase === "transcribing") {
        this.sessionLogger.debug(
          { segmentCount: this.pendingAudioSegments.length },
          "Buffer timeout deferred because transcription is still in progress",
        );
        this.setBufferTimeout();
        return;
      }

      if (this.pendingAudioSegments.length > 0) {
        const segments = [...this.pendingAudioSegments];
        this.pendingAudioSegments = [];
        this.bufferTimeout = null;

        const combined = Buffer.concat(segments.map((s) => s.audio));
        await this.processAudio(combined, segments[0].format);
      }
    }, 10000); // 10 second timeout
  }

  /**
   * Clear buffer timeout
   */
  private clearBufferTimeout(): void {
    if (this.bufferTimeout) {
      clearTimeout(this.bufferTimeout);
      this.bufferTimeout = null;
    }
  }

  /**
   * Emit a message to the client. Captures TTS audio_output frames for optional
   * debug persistence before forwarding to the session emitter.
   */
  private emit(msg: SessionOutboundMessage): void {
    if (this.closed) return;
    if (
      msg.type === "audio_output" &&
      (process.env.TTS_DEBUG_AUDIO_DIR || isPaseoDictationDebugEnabled()) &&
      msg.payload.groupId &&
      typeof msg.payload.audio === "string"
    ) {
      const groupId = msg.payload.groupId;
      const existing =
        this.ttsDebugStreams.get(groupId) ??
        ({ format: msg.payload.format, chunks: [] } satisfies {
          format: string;
          chunks: Buffer[];
        });

      try {
        existing.chunks.push(Buffer.from(msg.payload.audio, "base64"));
        existing.format = msg.payload.format;
        this.ttsDebugStreams.set(groupId, existing);
      } catch {
        // ignore malformed base64
      }

      if (msg.payload.isLastChunk) {
        const final = this.ttsDebugStreams.get(groupId);
        this.ttsDebugStreams.delete(groupId);
        if (final && final.chunks.length > 0) {
          void (async () => {
            const recordingPath = await maybePersistTtsDebugAudio(
              Buffer.concat(final.chunks),
              { sessionId: this.sessionId, groupId, format: final.format },
              this.sessionLogger,
            );
            if (recordingPath) {
              this.host.emit({
                type: "activity_log",
                payload: {
                  id: uuidv4(),
                  timestamp: new Date(),
                  type: "system",
                  content: `Saved TTS audio: ${recordingPath}`,
                  metadata: { recordingPath, format: final.format, groupId },
                },
              });
            }
          })();
        }
      }
    }
    this.host.emit(msg);
  }

  /** Stop input synchronously, including a source disconnected during bootstrap. */
  cancel(): void {
    if (this.closed) return;
    this.closed = true;
    this.abortController.abort();
    this.stopMicFlow();
    this.cancelSideHelper();
    this.clearSpeechInProgress("session closed", false);
    this.clearBufferTimeout();
    this.pendingAudioSegments = [];
    this.audioBuffer = null;
    const failures: unknown[] = [];
    for (const cleanup of [
      () => this.ttsManager.cleanup(),
      () => this.sttManager.cleanup(),
      () => this.dictationStreamManager.cleanupAll(),
    ]) {
      try {
        cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Voice input cleanup failed");
  }

  /** Restore the agent only after the caller has drained its in-flight requests. */
  async cleanup(): Promise<void> {
    try {
      this.cancel();
    } finally {
      try {
        await this.stopVoiceTurnController();
      } finally {
        await this.disableVoiceModeForActiveAgent(true);
        this.isVoiceMode = false;
      }
    }
  }
}
