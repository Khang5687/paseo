import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  awaitsDictationDecision,
  dictationStore,
  selectDictation,
  type DictationTarget,
} from "@/dictation";
import { useDictation } from "@/hooks/use-dictation";
import { useAppSettings } from "@/hooks/use-settings";
import { useStableEvent } from "@/hooks/use-stable-event";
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
  const { serverId, agentId, ready } = input.dictation;
  const { settings } = useAppSettings();
  const editorId = useId();
  const targetKey = `photo-pins:${editorId}`;
  const target = useMemo<DictationTarget>(
    () => ({ key: targetKey, sendsTo: targetKey, open: null, agentId }),
    [agentId, targetKey],
  );
  const [listening, setListening] = useState<ListeningPin | null>(null);
  // Gesture callbacks and the transcript read the pin without waiting for a render.
  const listeningRef = useRef<ListeningPin | null>(null);
  const startingRef = useRef<Promise<void> | null>(null);

  const finish = useCallback(() => {
    const pin = listeningRef.current;
    listeningRef.current = null;
    setListening(null);
    return pin;
  }, []);

  const handleFailed = useStableEvent(() => {
    const pin = finish();
    if (pin) input.onFailed(pin.index);
  });

  const receiveTranscript = useStableEvent((text: string) => {
    const words = text.trim();
    if (words.length === 0) {
      handleFailed();
      return;
    }
    const pin = finish();
    if (pin) input.onWords(pin.index, words);
  });

  useLayoutEffect(() => {
    const detach = dictationStore.attachComposer(target, { isOnScreen: true, receiveTranscript });
    return () => {
      detach();
      // Closing the photo drops the words with the pins.
      void dictationStore.cancel(target.key);
    };
  }, [receiveTranscript, target]);

  const voice = useDictation({
    target,
    serverId,
    muteAudioWhileDictating: settings.muteAudioWhileDictating,
  });

  // A take that ended empty or failed waits for Retry or X in the composer, and one whose host
  // went away waits for the host; here the pin's note box takes its place.
  const { status, canSaveRecording, cancelDictation } = voice;
  const isStuck =
    awaitsDictationDecision(status) || (status.kind === "uploading" && canSaveRecording);
  useEffect(() => {
    if (!isStuck) return;
    void cancelDictation();
    handleFailed();
  }, [cancelDictation, handleFailed, isStuck]);

  const { startDictation, confirmDictation } = voice;
  const start = useCallback(
    async (index: number) => {
      if (!ready || listeningRef.current) return false;
      const pin: ListeningPin = { index, phase: "listening" };
      listeningRef.current = pin;
      setListening(pin);
      const starting = startDictation();
      startingRef.current = starting;
      await starting;
      startingRef.current = null;
      if (selectDictation(dictationStore.getState(), targetKey).status.kind === "recording") {
        return true;
      }
      finish();
      return false;
    },
    [finish, ready, startDictation, targetKey],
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
