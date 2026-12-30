import { createStore, type StoreApi } from "zustand/vanilla";
import type { AudioCaptureStartFailure } from "@/audio";
import type { OutputMute } from "@/audio/output-mute";
import type { LocalFilePayload } from "@/utils/save-local-file";
import type {
  DictationAudioSourceConfig,
  DictationAudioSourceController,
} from "./audio-source.types";
import type { DaemonDictationClientSource } from "./daemon-transport-client";
import type { KeptDictation } from "./kept/store";
import { createDictationMicrophone } from "./microphone";
import {
  DictationSession,
  IDLE_DICTATION,
  type DictationKeeper,
  type DictationNotice,
  type DictationSnapshot,
} from "./session";

export interface TargetDictationSession extends DictationSnapshot {
  readonly target: DictationTarget;
}

export interface DictationStoreState {
  /** The target holding the microphone, or null. */
  readonly activeCaptureTargetKey: string | null;
  readonly sessionsByTargetKey: Readonly<Record<string, TargetDictationSession>>;
  /** Targets whose composer is in front of the user. A mounted composer can be hidden. */
  readonly onScreenTargetKeys: ReadonlySet<string>;
}

export interface DictationStoreDeps {
  createAudioSource: (config: DictationAudioSourceConfig) => DictationAudioSourceController;
  outputMute: OutputMute;
  saveLocalFile: (file: LocalFilePayload) => Promise<unknown>;
  /** Calls `listener` with the host's current client right away, then on every change. */
  subscribeHostClient: (
    serverId: string,
    listener: (client: DaemonDictationClientSource | null) => void,
  ) => () => void;
  /** Drafts share their input's key; see `DictationTarget.key`. */
  appendToDraft: (input: { draftKey: string; text: string }) => void;
  /** Recordings without a transcript, on the device, so closing the app does not lose them. */
  keptDictations?: {
    load: (key: string) => Promise<KeptDictation | null>;
    save: (dictation: Omit<KeptDictation, "savedAt">) => Promise<void>;
    remove: (key: string) => Promise<void>;
  };
}

/** Where a target's recording is kept until it is transcribed or discarded. */
export interface DictationKeepPlace {
  /** One per composer, see `keptDictationKey`. */
  readonly key: string;
  readonly serverId: string;
}

/** What is being dictated to. It outlives the composer that shows it. */
export interface DictationTarget {
  /**
   * The key of the input's draft, which identifies the input. Every composer showing it uses the
   * same key, and the draft takes the transcript when no composer is attached.
   */
  readonly key: string;
  /**
   * Where sending from this input goes. It can change while the input stays, such as when another
   * host is chosen. A transcript is only sent to where it was going when the user chose to send.
   */
  readonly sendsTo: string;
  /** Brings the composer back on screen, or null when nothing leads back to it. */
  readonly open: (() => void) | null;
  /** The chat dictated to, for the daemon's voice trace. None in a draft, which has no agent yet. */
  readonly agentId?: string;
  /** Without it a failed recording lives in memory only. */
  readonly keep?: DictationKeepPlace;
}

export interface StartDictationInput {
  target: DictationTarget;
  serverId: string;
  muteOutput: boolean;
}

export interface DictationComposer {
  /** In front of the user. A composer stays mounted while hidden. */
  isOnScreen: boolean;
  receiveTranscript: (text: string, options: { autoSend: boolean }) => void;
}

interface AttachedComposer extends DictationComposer {
  readonly target: DictationTarget;
}

/**
 * Every dictation in the app. Sessions belong to their target, not to the composer showing them:
 * a composer can leave and come back while its recording runs, transcribes or waits for a retry.
 */
export interface DictationStore extends Pick<
  StoreApi<DictationStoreState>,
  "getState" | "getInitialState" | "subscribe"
> {
  /** Resolves with why the microphone could not be opened, or null. */
  start(input: StartDictationInput): Promise<AudioCaptureStartFailure | null>;
  confirm(targetKey: string, options: { autoSend: boolean }): Promise<void>;
  /** Takes back `autoSend` while the recording is transcribed: its words stay in the box. */
  keepInBox(targetKey: string): void;
  /** Drops the target's recording, whatever state it is in. */
  cancel(targetKey: string): Promise<void>;
  retry(targetKey: string): void;
  saveRecording(targetKey: string): Promise<void>;
  /**
   * Transcripts go to an attached composer, preferring one on screen, and to the draft when there
   * is none. Attach again to change whether the composer is on screen. A running dictation takes
   * over the new `target`, whose `open` leads back to this composer.
   */
  attachComposer(target: DictationTarget, composer: DictationComposer): () => void;
  /** Shows the recording kept for this target, if any, as attaching its first composer does. */
  restore(target: DictationTarget): void;
  /** Words spoken to a target that went away: this one's input takes them, and `notice` says so. */
  insert(targetKey: string, text: string, notice: DictationNotice): void;
  subscribeNotices(listener: (notice: DictationNotice) => void): () => void;
}

export function selectDictation(
  state: DictationStoreState,
  targetKey: string | null,
): DictationSnapshot {
  if (targetKey === null) {
    return IDLE_DICTATION;
  }
  return state.sessionsByTargetKey[targetKey] ?? IDLE_DICTATION;
}

function isRunning(session: DictationSnapshot): boolean {
  const { kind } = session.status;
  return kind === "recording" || kind === "paused" || kind === "uploading";
}

/**
 * The dictation to show while its composer is off screen: the one being recorded, otherwise the
 * newest one still being transcribed.
 */
export function selectOffScreenDictationKey(state: DictationStoreState): string | null {
  const running = Object.keys(state.sessionsByTargetKey).filter(
    (targetKey) =>
      !state.onScreenTargetKeys.has(targetKey) && isRunning(selectDictation(state, targetKey)),
  );
  const recording = running.find((targetKey) => targetKey === state.activeCaptureTargetKey);
  return recording ?? running.at(-1) ?? null;
}

/** The microphone is held but silent, such as during a phone call. */
export function selectIsCapturePaused(state: DictationStoreState): boolean {
  const targetKey = state.activeCaptureTargetKey;
  return targetKey !== null && selectDictation(state, targetKey).status.kind === "paused";
}

export function createDictationStore(deps: DictationStoreDeps): DictationStore {
  const state = createStore<DictationStoreState>(() => ({
    activeCaptureTargetKey: null,
    sessionsByTargetKey: {},
    onScreenTargetKeys: new Set(),
  }));
  const sessions = new Map<string, DictationSession>();
  const composers = new Map<string, AttachedComposer[]>();
  /** Every place looked at since the app opened; later recordings there are in `sessions`. */
  const restoredPlaces = new Set<string>();
  const restoring = new Map<string, Promise<void>>();
  const noticeListeners = new Set<(notice: DictationNotice) => void>();
  const microphone = createDictationMicrophone({
    createAudioSource: deps.createAudioSource,
    outputMute: deps.outputMute,
    onHolderChange: (activeCaptureTargetKey) => state.setState({ activeCaptureTargetKey }),
  });

  function notify(notice: DictationNotice): void {
    for (const listener of noticeListeners) {
      listener(notice);
    }
  }

  function publishSession(session: TargetDictationSession): void {
    state.setState(({ sessionsByTargetKey }) => ({
      sessionsByTargetKey: { ...sessionsByTargetKey, [session.target.key]: session },
    }));
  }

  function removeSession(targetKey: string): void {
    sessions.delete(targetKey);
    state.setState(({ sessionsByTargetKey }) => {
      const { [targetKey]: _ended, ...remaining } = sessionsByTargetKey;
      return { sessionsByTargetKey: remaining };
    });
  }

  function createKeeper({ keep, agentId }: DictationTarget): DictationKeeper | undefined {
    const { keptDictations } = deps;
    if (!keep || !keptDictations) {
      return undefined;
    }
    const { key } = keep;
    return {
      save: (take) =>
        void keptDictations.save({ ...take, key, agentId: agentId ?? null }).catch((error) => {
          console.error("[dictation] Failed to keep the recording on the device", error);
        }),
      remove: () =>
        void keptDictations.remove(key).catch((error) => {
          console.error("[dictation] Failed to delete the kept recording", error);
        }),
    };
  }

  function createSession({ target, serverId, muteOutput }: StartDictationInput): DictationSession {
    const targetKey = target.key;
    const session = new DictationSession({
      targetKey,
      agentId: target.agentId,
      keeper: createKeeper(target),
      muteOutput,
      microphone,
      subscribeClient: (listener) => deps.subscribeHostClient(serverId, listener),
      saveLocalFile: deps.saveLocalFile,
      onChange: (next) => {
        const known = state.getState().sessionsByTargetKey[targetKey];
        publishSession({ ...next, target: known?.target ?? target });
      },
      onNotice: notify,
      onTranscript: (text, { sendTo }) => deliverTranscript(targetKey, text, sendTo),
      onEnded: () => removeSession(targetKey),
    });
    sessions.set(targetKey, session);
    return session;
  }

  async function restoreKept(target: DictationTarget, keep: DictationKeepPlace): Promise<void> {
    try {
      const kept = (await deps.keptDictations?.load(keep.key)) ?? null;
      if (!kept) {
        return;
      }
      if (sessions.has(target.key)) {
        // Another recording holds the target. The kept one shows the next time a composer attaches.
        restoredPlaces.delete(keep.key);
        return;
      }
      createSession({ target, serverId: keep.serverId, muteOutput: false }).restore(kept);
    } catch (error) {
      console.error("[dictation] Failed to load the kept recording", error);
    } finally {
      restoring.delete(keep.key);
    }
  }

  function restoreOnce(target: DictationTarget): void {
    const { keep } = target;
    if (!keep || !deps.keptDictations || restoredPlaces.has(keep.key)) {
      return;
    }
    restoredPlaces.add(keep.key);
    restoring.set(keep.key, restoreKept(target, keep));
  }

  function findRecipient(targetKey: string): AttachedComposer | undefined {
    const attached = composers.get(targetKey) ?? [];
    return attached.findLast(({ isOnScreen }) => isOnScreen) ?? attached.at(-1);
  }

  function deliverTranscript(targetKey: string, text: string, sendTo: string | null): void {
    const recipient = findRecipient(targetKey);
    // Never send what the user has not had a chance to read, or to where they did not choose.
    const autoSend =
      sendTo !== null && recipient?.isOnScreen === true && recipient.target.sendsTo === sendTo;
    if (recipient) {
      recipient.receiveTranscript(text, { autoSend });
    } else {
      deps.appendToDraft({ draftKey: targetKey, text });
    }
    if (sendTo !== null && !autoSend) {
      notify({ kind: "saved_to_draft" });
    }
  }

  function setComposers(targetKey: string, attached: AttachedComposer[]): void {
    if (attached.length > 0) {
      composers.set(targetKey, attached);
    } else {
      composers.delete(targetKey);
    }
    const isOnScreen = attached.some((composer) => composer.isOnScreen);
    const { onScreenTargetKeys } = state.getState();
    if (onScreenTargetKeys.has(targetKey) === isOnScreen) {
      return;
    }
    const next = new Set(onScreenTargetKeys);
    if (isOnScreen) {
      next.add(targetKey);
    } else {
      next.delete(targetKey);
    }
    state.setState({ onScreenTargetKeys: next });
  }

  return {
    getState: state.getState,
    getInitialState: state.getInitialState,
    subscribe: state.subscribe,

    async start(input) {
      const targetKey = input.target.key;
      // A kept recording waits on Retry or discard first: a new one would take its place.
      const kept = input.target.keep && restoring.get(input.target.keep.key);
      if (kept) {
        await kept;
      }
      if (sessions.has(targetKey)) {
        return null;
      }
      if (microphone.getHolderKey() !== null) {
        notify({ kind: "microphone_busy" });
        return null;
      }
      return createSession(input).start();
    },

    async confirm(targetKey, { autoSend }) {
      const target =
        findRecipient(targetKey)?.target ?? state.getState().sessionsByTargetKey[targetKey]?.target;
      await sessions
        .get(targetKey)
        ?.confirm({ sendTo: autoSend && target ? target.sendsTo : null });
    },

    keepInBox(targetKey) {
      sessions.get(targetKey)?.keepInBox();
    },

    async cancel(targetKey) {
      await sessions.get(targetKey)?.cancel();
    },

    retry(targetKey) {
      sessions.get(targetKey)?.retry();
    },

    async saveRecording(targetKey) {
      await sessions.get(targetKey)?.save();
    },

    attachComposer(target, composer) {
      const targetKey = target.key;
      const session = state.getState().sessionsByTargetKey[targetKey];
      if (session && session.target !== target) {
        publishSession({ ...session, target });
      }
      const attached = { ...composer, target };
      setComposers(targetKey, [...(composers.get(targetKey) ?? []), attached]);
      restoreOnce(target);
      return () =>
        setComposers(
          targetKey,
          (composers.get(targetKey) ?? []).filter((other) => other !== attached),
        );
    },

    restore: restoreOnce,

    insert(targetKey, text, notice) {
      deliverTranscript(targetKey, text, null);
      notify(notice);
    },

    subscribeNotices(listener) {
      noticeListeners.add(listener);
      return () => {
        noticeListeners.delete(listener);
      };
    },
  };
}
