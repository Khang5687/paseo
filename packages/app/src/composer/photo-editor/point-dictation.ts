import { useCallback, useEffect, useRef, useState } from "react";
import { awaitsDictationDecision, useDictation } from "@/hooks/use-dictation";
import type { PhotoEditorDictation } from "./types";

/** The pin whose note is being spoken: recording while held, then waiting for the words. */
export interface ListeningPin {
  index: number;
  phase: "listening" | "processing";
}

export interface PointDictation {
  listening: ListeningPin | null;
  /** Mic level, 0 to 1, for the ring. */
  volume: number;
  /** Starts voice typing for the pin at `index`; false when the mic could not start. */
  start: (index: number) => Promise<boolean>;
  /** The hold ended: stop recording and send the words for the pin. */
  stop: () => void;
}

/**
 * Talk while you point: the chat's own voice typing, with each result going to one pin's note
 * instead of the message box.
 */
export function usePointDictation(input: {
  dictation: PhotoEditorDictation;
  onWords: (index: number, text: string) => void;
  /** Nothing came back: the pin keeps an empty note to type into. */
  onFailed: (index: number) => void;
}): PointDictation {
  const { client, agentId, ready } = input.dictation;
  const [listening, setListening] = useState<ListeningPin | null>(null);
  // Gesture callbacks and the transcript callback read the pin without waiting for a render.
  const listeningRef = useRef<ListeningPin | null>(null);
  const startingRef = useRef<Promise<void> | null>(null);
  const callbacks = useRef({ onWords: input.onWords, onFailed: input.onFailed });
  callbacks.current = { onWords: input.onWords, onFailed: input.onFailed };

  const finish = useCallback(() => {
    const pin = listeningRef.current;
    listeningRef.current = null;
    setListening(null);
    return pin;
  }, []);

  const handleTranscript = useCallback(
    (text: string) => {
      const pin = finish();
      if (!pin) return;
      if (text.trim().length > 0) {
        callbacks.current.onWords(pin.index, text.trim());
      } else {
        callbacks.current.onFailed(pin.index);
      }
    },
    [finish],
  );

  const handleError = useCallback(() => {
    const pin = finish();
    if (pin) callbacks.current.onFailed(pin.index);
  }, [finish]);

  const canStart = useCallback(() => ready && (client?.isConnected ?? false), [client, ready]);

  const voice = useDictation({
    targetKey: `photo-pins:${agentId ?? ""}`,
    client,
    agentId,
    onTranscript: handleTranscript,
    onError: handleError,
    canStart,
  });

  // A take that ended empty or failed waits for Retry or X in the composer; here the pin's note
  // box takes its place.
  const { status, discardFailedDictation } = voice;
  useEffect(() => {
    if (!awaitsDictationDecision(status)) return;
    discardFailedDictation();
    handleError();
  }, [discardFailedDictation, handleError, status]);

  const { startDictation, confirmDictation, isRecordingActive } = voice;
  const start = useCallback(
    async (index: number) => {
      if (!canStart() || listeningRef.current) return false;
      const pin: ListeningPin = { index, phase: "listening" };
      listeningRef.current = pin;
      setListening(pin);
      const starting = startDictation();
      startingRef.current = starting;
      await starting;
      startingRef.current = null;
      if (isRecordingActive()) return true;
      finish();
      return false;
    },
    [canStart, finish, isRecordingActive, startDictation],
  );

  const stop = useCallback(() => {
    const pin = listeningRef.current;
    if (pin?.phase !== "listening") return;
    const processing: ListeningPin = { index: pin.index, phase: "processing" };
    listeningRef.current = processing;
    setListening(processing);
    // A hold shorter than the mic's start would otherwise leave it recording.
    void (startingRef.current ?? Promise.resolve()).then(() => confirmDictation());
  }, [confirmDictation]);

  return { listening, volume: voice.volume, start, stop };
}
