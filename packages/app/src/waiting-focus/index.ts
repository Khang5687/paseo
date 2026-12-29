import { useLayoutEffect } from "react";
import { focusWithRetries } from "@/utils/web-focus";
import { isFocusNowhere } from "./contains-focus";
import { onNextWordOrPress } from "./next-input";

/** The box in a chat that waits for his answer. */
export interface WaitingBoxAddress {
  serverId: string;
  agentId: string;
  /** The box over the messages (a permission, a plan, a question box), or the questions bar. */
  kind: "permission" | "questions";
}

interface WaitingBox extends WaitingBoxAddress {
  focus(): void;
  hasFocus(): boolean;
}

/** A chat that has not shown its box by then gets no focus: he may be busy with something else. */
const WANTED_MS = 5_000;

/** The boxes of the chat he is in. */
const boxes = new Set<WaitingBox>();
let wanted: { address: WaitingBoxAddress; forget: () => void } | null = null;
let stopTrying: (() => void) | null = null;

const isSame = (left: WaitingBoxAddress, right: WaitingBoxAddress) =>
  left.serverId === right.serverId && left.agentId === right.agentId && left.kind === right.kind;

/** Gives up on a box on its way, such as when he goes on to another chat before it shows. */
export function forgetWaitingBox(): void {
  stopTrying?.();
  stopTrying = null;
  wanted?.forget();
  wanted = null;
}

/**
 * Tries until the box keeps the focus from one try to the next: the Command Center or a menu that
 * is still closing over it can take the focus back a moment after the box got it.
 */
function take(box: WaitingBox): void {
  stopTrying?.();
  let keepsFocus = false;
  stopTrying = focusWithRetries({
    focus: () => {
      keepsFocus = box.hasFocus();
      if (!keepsFocus) box.focus();
    },
    isFocused: () => keepsFocus,
    onSuccess: forgetWaitingBox,
    onTimeout: forgetWaitingBox,
  });
}

/**
 * Puts the keyboard in a chat's box, now or as soon as the chat shows it. What he types or clicks
 * before that wins. A box that never shows, such as one answered on another device, leaves the
 * keyboard to `focusInstead`.
 */
export function focusWaitingBox(address: WaitingBoxAddress, focusInstead: () => void): void {
  forgetWaitingBox();
  const stopListening = onNextWordOrPress(forgetWaitingBox);
  const timer = setTimeout(() => {
    forgetWaitingBox();
    if (isFocusNowhere()) focusInstead();
  }, WANTED_MS);
  wanted = {
    address,
    forget: () => {
      stopListening();
      clearTimeout(timer);
    },
  };
  for (const box of boxes) {
    if (isSame(box, address)) take(box);
  }
}

/** Whether the keyboard is in this box, or on its way there. */
export function isInWaitingBox(address: WaitingBoxAddress): boolean {
  if (wanted && isSame(wanted.address, address)) return true;
  return [...boxes].some((box) => isSame(box, address) && box.hasFocus());
}

/** Whether the box belongs to the chat he is in. */
export function isWaitingBoxHere(address: WaitingBoxAddress): boolean {
  return [...boxes].some((box) => isSame(box, address));
}

/** Whether a box has the keyboard or is about to: the message box then leaves it alone. */
export function isWaitingBoxTakingFocus(): boolean {
  return wanted !== null || [...boxes].some((box) => box.hasFocus());
}

/** Makes a box reachable while its chat is the one he is in. `null` for a box that is not. */
export function useWaitingBox(box: WaitingBox | null): void {
  useLayoutEffect(() => {
    if (!box) return undefined;
    boxes.add(box);
    if (wanted && isSame(wanted.address, box)) take(box);
    return () => {
      boxes.delete(box);
    };
  }, [box]);
}
