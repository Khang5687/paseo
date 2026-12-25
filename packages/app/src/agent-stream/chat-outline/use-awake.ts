import { useCallback, useEffect, useRef, useState } from "react";
import type { NearBottom } from "../near-bottom";
import type { ActivePromptSource } from "./model";

const REST_MS = 2500;
const LEAVE_MS = 200;
/** A chat that opens where it was left moves by itself first. That is not the reader. */
const OPENING_MS = 1500;

export type AwakePhase = "asleep" | "awake" | "leaving";

/**
 * The handle shows while the reader moves through the chat and leaves when they rest. It wakes on
 * a new row at the top of the screen, not on every scroll frame, and at the end of the chat it
 * sleeps.
 */
export function useAwake(input: {
  enabled: boolean;
  reading: ActivePromptSource;
  nearBottom: NearBottom;
}): { phase: AwakePhase; hold: (held: boolean) => void } {
  const { enabled, reading, nearBottom } = input;
  const [phase, setPhase] = useState<AwakePhase>("asleep");
  const heldRef = useRef(false);
  const stayRef = useRef<() => void>(undefined);
  const lastMoveRef = useRef(0);

  useEffect(() => {
    if (!enabled) {
      setPhase("asleep");
      return;
    }
    const enabledAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const leave = () => {
      setPhase((current) => (current === "asleep" ? current : "leaving"));
      timer = setTimeout(() => {
        timer = undefined;
        setPhase("asleep");
      }, LEAVE_MS);
    };
    const rest = () => {
      const left = heldRef.current ? REST_MS : lastMoveRef.current + REST_MS - Date.now();
      if (left <= 0) leave();
      else timer = setTimeout(rest, left);
    };
    const move = () => {
      if (heldRef.current) return;
      if (nearBottom.get()) {
        if (timer === undefined) return;
        clearTimeout(timer);
        leave();
        return;
      }
      const now = Date.now();
      if (now - enabledAt < OPENING_MS) return;
      const isResting = now - lastMoveRef.current >= REST_MS;
      lastMoveRef.current = now;
      if (timer !== undefined && !isResting) return;
      clearTimeout(timer);
      timer = setTimeout(rest, REST_MS);
      setPhase("awake");
    };
    stayRef.current = () => {
      // Too late to stay: nothing is there to touch.
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = setTimeout(rest, REST_MS);
      setPhase("awake");
    };
    const stopReading = reading.subscribe(move);
    const stopNearBottom = nearBottom.subscribe(move);
    return () => {
      stopReading();
      stopNearBottom();
      stayRef.current = undefined;
      clearTimeout(timer);
    };
  }, [enabled, nearBottom, reading]);

  const hold = useCallback((held: boolean) => {
    heldRef.current = held;
    lastMoveRef.current = Date.now();
    if (held) stayRef.current?.();
  }, []);
  return { phase, hold };
}
