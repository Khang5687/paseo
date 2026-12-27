import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AudioCaptureStartError, type AudioCaptureStartFailure } from "@/audio";
import { DictationStreamSender } from "@/dictation/dictation-stream-sender";
import { deleteKeptDictation, keepDictation, loadKeptDictation } from "@/dictation/kept/store";
import { completeDictation } from "@/dictation/result";
import { useDictationAudioSource } from "@/hooks/use-dictation-audio-source";
import { generateMessageId } from "@/types/stream";
import { AttemptGuard } from "@/utils/attempt-guard";
import {
  DURATION_TICK_MS,
  PCM_DICTATION_FORMAT,
  toError,
  type DictationStatus,
  type UseDictationOptions,
  type UseDictationResult,
} from "./use-dictation.shared";

// 16 kHz, 16-bit mono, as in PCM_DICTATION_FORMAT.
const PCM_BYTES_PER_SECOND = 16_000 * 2;

/** The failed audio in the sender, waiting for Retry or X. */
interface FailedTake {
  /** Where its copy is kept on the device, or null when it lives in memory only. */
  keepKey: string | null;
}

function pcmSeconds(base64Segments: readonly string[]): number {
  let base64Length = 0;
  for (const segment of base64Segments) {
    base64Length += segment.length;
  }
  return Math.round((base64Length * 3) / 4 / PCM_BYTES_PER_SECOND);
}

export function awaitsDictationDecision(status: DictationStatus) {
  return status.kind === "failed" || status.kind === "empty";
}

export function useDictation(options: UseDictationOptions): UseDictationResult {
  const { t } = useTranslation();
  const {
    targetKey,
    client,
    agentId,
    keepKey,
    onTranscript,
    onPartialTranscript,
    onError,
    onPermanentFailure,
    canStart,
    canConfirm,
    enableDuration = false,
  } = options;

  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [partialTranscript, setPartialTranscript] = useState("");
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [startError, setStartError] = useState<AudioCaptureStartFailure | null>(null);
  const clearStartError = useCallback(() => setStartError(null), []);
  const [status, setStatus] = useState<DictationStatus>({ kind: "idle" });
  const latestPartialTranscriptRef = useRef("");

  const onTranscriptRef = useRef(onTranscript);
  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  const onPartialTranscriptRef = useRef(onPartialTranscript);
  useEffect(() => {
    onPartialTranscriptRef.current = onPartialTranscript;
  }, [onPartialTranscript]);

  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const onPermanentFailureRef = useRef(onPermanentFailure);
  useEffect(() => {
    onPermanentFailureRef.current = onPermanentFailure;
  }, [onPermanentFailure]);

  const isRecordingRef = useRef(isRecording);
  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);
  const isRecordingActive = useCallback(() => isRecordingRef.current, []);

  const isProcessingRef = useRef(isProcessing);
  useEffect(() => {
    isProcessingRef.current = isProcessing;
  }, [isProcessing]);

  // duration is used for UI only; no need to mirror into a ref.

  const durationIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptGuardRef = useRef(new AttemptGuard());
  // Cancelled when the target changes. Separate from transcription: cancelling that keeps a start.
  const startGuardRef = useRef(new AttemptGuard());
  // These guard the one microphone, so they stay held across a target change until it lets go.
  const actionGateRef = useRef({ starting: false, cancelling: false });
  // A confirm waits on the host, so each target gets a gate of its own.
  const confirmGateRef = useRef({ busy: false });
  // A recorder hands over its last audio as it stops, after the stream was already cancelled.
  const discardsAudioRef = useRef(false);

  const senderRef = useRef<DictationStreamSender | null>(null);
  if (!senderRef.current) {
    senderRef.current = new DictationStreamSender({
      client,
      format: PCM_DICTATION_FORMAT,
      agentId,
      createDictationId: generateMessageId,
    });
  }
  useEffect(() => {
    senderRef.current?.setClient(client);
  }, [client]);
  useEffect(() => {
    senderRef.current?.setAgentId(agentId);
  }, [agentId]);

  const failedTakeRef = useRef<FailedTake | null>(null);
  // Set while the kept dictation for `keepKey` is being loaded; a start waits for it.
  const restoringRef = useRef<Promise<void> | null>(null);

  const stopDurationTracking = useCallback(() => {
    if (durationIntervalRef.current) {
      clearInterval(durationIntervalRef.current);
      durationIntervalRef.current = null;
    }
  }, []);

  const startDurationTracking = useCallback(() => {
    if (!enableDuration) {
      return;
    }
    if (durationIntervalRef.current) {
      return;
    }
    durationIntervalRef.current = setInterval(() => {
      setDuration((prev) => prev + 1);
    }, DURATION_TICK_MS);
  }, [enableDuration]);

  useEffect(() => {
    if (!enableDuration) {
      stopDurationTracking();
      setDuration(0);
    }
  }, [enableDuration, stopDurationTracking]);

  const reportError = useCallback(
    (err: unknown, context?: string) => {
      const normalized = toError(err);
      if (normalized.name === "AttemptCancelledError") {
        return;
      }
      if (context) {
        console.error(`[useDictation] ${context}`, normalized);
      } else {
        console.error("[useDictation]", normalized);
      }
      setError(normalized.message);
      onErrorRef.current?.(normalized);
    },
    [setError],
  );

  const clearTranscriptState = useCallback(() => {
    latestPartialTranscriptRef.current = "";
    setPartialTranscript("");
  }, []);

  const clearStreamingState = useCallback(() => {
    senderRef.current?.clearAll();
    clearTranscriptState();
  }, [clearTranscriptState]);

  const startNewStream = useCallback(async (reason: string) => {
    await senderRef.current?.restartStream(reason);
  }, []);

  const ensureFinalTranscript = useCallback(async (finalSeq: number): Promise<string> => {
    const result = await senderRef.current!.finish(finalSeq);
    return result.text;
  }, []);

  useEffect(() => {
    if (!client) {
      return;
    }
    return client.subscribeConnectionStatus((next) => {
      if (next.status !== "connected") {
        return;
      }
      if (!isRecordingRef.current) {
        return;
      }
      void startNewStream("reconnect").catch((err) => {
        reportError(err, "Failed to restart dictation stream after reconnect");
      });
    });
  }, [client, reportError, startNewStream]);

  useEffect(() => {
    if (!client) {
      return;
    }
    return client.on("dictation_stream_partial", (message) => {
      if (message.type !== "dictation_stream_partial") {
        return;
      }
      const activeDictationId = senderRef.current?.getDictationId();
      if (!activeDictationId) {
        return;
      }
      if (message.payload.dictationId !== activeDictationId) {
        return;
      }
      const next = message.payload.text ?? "";
      latestPartialTranscriptRef.current = next;
      setPartialTranscript(next);
      onPartialTranscriptRef.current?.(next, { requestId: generateMessageId() });
    });
  }, [client]);

  // The failed audio was sent or discarded: forget it here and on the device.
  const dropFailedTake = useCallback(() => {
    const take = failedTakeRef.current;
    failedTakeRef.current = null;
    if (!take?.keepKey) {
      return;
    }
    void deleteKeptDictation(take.keepKey).catch((err) => {
      console.error("[useDictation] Failed to delete the kept dictation", err);
    });
  }, []);

  const handleStreamingTranscriptionSuccess = useCallback(
    (text: string, requestId: string) => {
      setIsProcessing(false);
      isProcessingRef.current = false;
      const result = completeDictation({
        finalText: text,
        partialText: latestPartialTranscriptRef.current,
        recording: senderRef.current!,
      });
      if (result.kind === "empty") {
        setStatus(result);
        return;
      }
      setDuration(0);
      setStatus({ kind: "idle" });
      clearTranscriptState();
      dropFailedTake();
      onTranscriptRef.current?.(result.text, { requestId });
    },
    [clearTranscriptState, dropFailedTake],
  );

  // Rewrites the copy on every failure, so a Retry that fails again stores its own reason.
  const keepFailedTake = useCallback(
    async (segments: readonly string[], reason: string) => {
      const take = failedTakeRef.current ?? { keepKey: keepKey ?? null };
      failedTakeRef.current = take;
      if (!take.keepKey) {
        return;
      }
      try {
        await keepDictation({
          key: take.keepKey,
          agentId: agentId ?? null,
          format: PCM_DICTATION_FORMAT,
          error: reason,
          segments,
        });
      } catch (err) {
        console.error("[useDictation] Failed to keep the failed dictation", err);
      }
    },
    [agentId, keepKey],
  );
  const keepFailedTakeRef = useRef(keepFailedTake);
  useEffect(() => {
    keepFailedTakeRef.current = keepFailedTake;
  }, [keepFailedTake]);

  const handleDictationFailure = useCallback(
    (failure: unknown) => {
      const normalized = toError(failure);
      const failureId = generateMessageId();
      stopDurationTracking();
      setIsProcessing(false);
      isProcessingRef.current = false;
      isRecordingRef.current = false;
      setIsRecording(false);

      const sender = senderRef.current;
      if (sender?.hasSegments()) {
        setStatus({ kind: "failed" });
        void keepFailedTake(sender.getSegments(), normalized.message);
        onPermanentFailureRef.current?.(normalized, { requestId: failureId });
      } else {
        setStatus({ kind: "idle" });
      }

      reportError(normalized, "Failed to complete dictation");
    },
    [keepFailedTake, reportError, stopDurationTracking],
  );

  useEffect(() => {
    if (!keepKey) {
      return;
    }
    let isCurrent = true;
    async function restoreKeptDictation(key: string): Promise<void> {
      try {
        const kept = await loadKeptDictation(key);
        const isBusy =
          failedTakeRef.current !== null || isRecordingRef.current || isProcessingRef.current;
        // When busy, the kept copy stays on the device and shows on the next mount.
        if (!isCurrent || !kept || isBusy) {
          return;
        }
        senderRef.current?.restoreSegments(kept.segments);
        failedTakeRef.current = { keepKey: key };
        if (enableDuration) {
          setDuration(pcmSeconds(kept.segments));
        }
        setError(kept.error);
        setStatus({ kind: "failed" });
      } catch (err) {
        console.error("[useDictation] Failed to load the kept dictation", err);
      } finally {
        if (restoringRef.current === restoring) {
          restoringRef.current = null;
        }
      }
    }
    const restoring = restoreKeptDictation(keepKey);
    restoringRef.current = restoring;
    return () => {
      isCurrent = false;
    };
  }, [enableDuration, keepKey]);

  const audio = useDictationAudioSource({
    onPcmSegment: (audioData) => {
      if (discardsAudioRef.current) {
        return;
      }
      senderRef.current?.enqueueSegment(audioData);
    },
    onError: (err) => {
      onErrorRef.current?.(err);
    },
    onInterruption: () => {
      try {
        senderRef.current?.cancel();
      } catch {
        // no-op
      }
      handleDictationFailure(new Error("Dictation was interrupted by another audio source."));
    },
  });
  const audioStopRef = useRef(audio.stop);
  useEffect(() => {
    audioStopRef.current = audio.stop;
  }, [audio.stop]);

  const startDictation = useCallback(async () => {
    if (
      status.kind === "empty" ||
      actionGateRef.current.starting ||
      confirmGateRef.current.busy ||
      actionGateRef.current.cancelling
    ) {
      return;
    }
    // A failed dictation waits for Retry or X before a new one starts. Starting would replace its
    // audio in memory, and a failure of the new one would replace its kept copy, before the owner
    // decided; so its audio is never lost to a new recording.
    if (isRecordingRef.current || isProcessingRef.current || failedTakeRef.current) {
      return;
    }
    const startAllowed = canStart ? canStart() : true;
    if (!startAllowed) {
      return;
    }

    actionGateRef.current.starting = true;
    const startId = startGuardRef.current.next();
    if (restoringRef.current) {
      await restoringRef.current;
      if (failedTakeRef.current || !startGuardRef.current.isCurrent(startId)) {
        actionGateRef.current.starting = false;
        return;
      }
    }
    setError(null);
    setStartError(null);
    setPartialTranscript("");
    setDuration(0);
    setIsProcessing(false);
    setStatus({ kind: "recording" });
    clearStreamingState();

    let captureStarted = false;
    try {
      await audio.start();
      if (!startGuardRef.current.isCurrent(startId)) {
        await audio.stop();
        return;
      }
      captureStarted = true;
      discardsAudioRef.current = false;
      isRecordingRef.current = true;
      setIsRecording(true);
      startDurationTracking();
      if (client?.isConnected) {
        await startNewStream("start");
      }
    } catch (err) {
      await audio.stop().catch(() => undefined);
      if (!startGuardRef.current.isCurrent(startId)) {
        return;
      }
      stopDurationTracking();
      isRecordingRef.current = false;
      setIsRecording(false);
      setStatus({ kind: "idle" });
      if (captureStarted) {
        reportError(err, "Failed to start dictation stream");
      } else {
        console.error("[useDictation] Failed to start dictation capture", err);
        setStartError(err instanceof AudioCaptureStartError ? err.reason : "startFailed");
      }
    } finally {
      actionGateRef.current.starting = false;
    }
  }, [
    status,
    audio,
    canStart,
    clearStreamingState,
    client,
    reportError,
    startDurationTracking,
    startNewStream,
    stopDurationTracking,
  ]);

  const cancelDictation = useCallback(async () => {
    attemptGuardRef.current.cancel();
    if (actionGateRef.current.cancelling) {
      return;
    }
    if (!isRecordingRef.current && !isProcessingRef.current) {
      return;
    }
    actionGateRef.current.cancelling = true;
    stopDurationTracking();
    setError(null);
    // Cancelling a Retry keeps the failed audio for another Retry or X.
    const keepsFailedTake = failedTakeRef.current !== null;
    if (!keepsFailedTake) {
      setDuration(0);
    }

    try {
      try {
        senderRef.current?.cancel();
      } catch {
        // no-op
      }
      await audio.stop();
    } catch (err) {
      reportError(err, "Failed to cancel dictation");
    } finally {
      isRecordingRef.current = false;
      setIsRecording(false);
      setIsProcessing(false);
      isProcessingRef.current = false;
      if (keepsFailedTake) {
        setStatus({ kind: "failed" });
      } else {
        setStatus({ kind: "idle" });
        clearStreamingState();
      }
      actionGateRef.current.cancelling = false;
    }
  }, [audio, clearStreamingState, reportError, stopDurationTracking]);

  const confirmDictation = useCallback(async () => {
    const gate = confirmGateRef.current;
    if (gate.busy) {
      return;
    }
    if (!isRecordingRef.current || isProcessingRef.current) {
      return;
    }
    const confirmAllowed = canConfirm ? canConfirm() : true;
    if (!confirmAllowed) {
      return;
    }

    gate.busy = true;
    setError(null);
    stopDurationTracking();
    setIsProcessing(true);
    isProcessingRef.current = true;

    const attemptId = attemptGuardRef.current.next();

    try {
      await audio.stop();
      attemptGuardRef.current.assertCurrent(attemptId);

      setStatus({ kind: "uploading" });
      isRecordingRef.current = false;
      setIsRecording(false);

      const finalSeq = senderRef.current?.getFinalSeq() ?? -1;
      if (finalSeq < 0) {
        handleStreamingTranscriptionSuccess("", generateMessageId());
        return;
      }

      const transcriptText = await ensureFinalTranscript(finalSeq);
      attemptGuardRef.current.assertCurrent(attemptId);
      handleStreamingTranscriptionSuccess(transcriptText, generateMessageId());
    } catch (err) {
      if (!attemptGuardRef.current.isCurrent(attemptId)) {
        return;
      }
      handleDictationFailure(err);
    } finally {
      gate.busy = false;
    }
  }, [
    audio,
    canConfirm,
    handleDictationFailure,
    handleStreamingTranscriptionSuccess,
    stopDurationTracking,
    ensureFinalTranscript,
  ]);

  const retryFailedDictation = useCallback(async () => {
    if (!senderRef.current?.hasSegments()) {
      return;
    }
    setError(null);
    setStatus({ kind: "uploading" });
    setIsProcessing(true);
    isProcessingRef.current = true;

    const attemptId = attemptGuardRef.current.next();

    try {
      if (!client?.isConnected) {
        throw new Error(t("common.errors.daemonClientDisconnected"));
      }
      senderRef.current.resetStreamForReplay();
      const finalSeq = senderRef.current.getFinalSeq();
      const text = await ensureFinalTranscript(finalSeq);
      attemptGuardRef.current.assertCurrent(attemptId);
      handleStreamingTranscriptionSuccess(text, generateMessageId());
    } catch (err) {
      if (!attemptGuardRef.current.isCurrent(attemptId)) {
        return;
      }
      handleDictationFailure(err);
    }
  }, [
    client,
    ensureFinalTranscript,
    handleDictationFailure,
    handleStreamingTranscriptionSuccess,
    t,
  ]);

  const discardFailedDictation = useCallback(() => {
    setIsProcessing(false);
    isProcessingRef.current = false;
    setDuration(0);
    setStatus({ kind: "idle" });
    setError(null);
    clearStreamingState();
    dropFailedTake();
  }, [clearStreamingState, dropFailedTake]);

  // Clears memory only: a kept copy is not the owner's discard, so it shows again on the next mount.
  const reset = useCallback(() => {
    setIsRecording(false);
    isRecordingRef.current = false;
    setIsProcessing(false);
    isProcessingRef.current = false;
    stopDurationTracking();
    setDuration(0);
    setError(null);
    setStartError(null);
    setStatus({ kind: "idle" });
    clearStreamingState();
    failedTakeRef.current = null;
  }, [clearStreamingState, stopDurationTracking]);

  // A transcript belongs to the conversation it was spoken to, so a target change ends the
  // recording and any upload in flight. What was said is kept with that chat, which offers Retry
  // when it is shown again.
  const abandon = useCallback(() => {
    startGuardRef.current.cancel();
    attemptGuardRef.current.cancel();
    confirmGateRef.current = { busy: false };
    discardsAudioRef.current = true;
    const segments = senderRef.current?.getSegments() ?? [];
    if (segments.length > 0 && (isRecordingRef.current || isProcessingRef.current)) {
      void keepFailedTakeRef.current([...segments], "You left this chat before it was finished.");
    }
    senderRef.current?.cancel();
    if (isRecordingRef.current) {
      void audioStopRef.current().catch(() => undefined);
    }
    reset();
  }, [reset]);

  useLayoutEffect(() => abandon, [abandon, targetKey]);

  // The cleanup above drops the recording on unmount too, and the audio source stops itself.
  // Only the sender is left to release.
  useEffect(() => () => senderRef.current?.dispose(), []);

  return {
    isRecording,
    isRecordingActive,
    isProcessing,
    partialTranscript,
    volume: audio.volume,
    duration,
    error,
    startError,
    clearStartError,
    status: status.kind === "recording" && audio.isPaused ? { kind: "paused" } : status,
    startDictation,
    cancelDictation,
    confirmDictation,
    retryFailedDictation,
    discardFailedDictation,
    reset,
  };
}

export type {
  DictationStatus,
  UseDictationOptions,
  UseDictationResult,
} from "./use-dictation.shared";
