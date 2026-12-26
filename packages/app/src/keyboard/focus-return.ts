import { hasFinePointer } from "@/hooks/pointer-capabilities";
import { focusWithRetries } from "@/utils/web-focus";

let focusMessageBox: (() => void) | null = null;
let isReturning = false;
/** What got the keyboard only because no place had it, until he uses it. */
let standIn: Element | null = null;

/** The app shell says how the open chat's message box gets the keyboard. */
export function registerMessageBoxFocus(focus: () => void): () => void {
  focusMessageBox = focus;
  return () => {
    if (focusMessageBox === focus) focusMessageBox = null;
  };
}

/** During one try here, which has its own retries: the message box must not add a second set. */
export function isReturningFocus(): boolean {
  return isReturning;
}

/** He never chose this place, so a terminal that opens can take the keyboard from it. */
export function holdsKeyboardAsStandIn(element: Element): boolean {
  return element === standIn;
}

function letGoOfStandIn(): void {
  standIn = null;
  for (const type of ["keydown", "pointerdown", "beforeinput"]) {
    window.removeEventListener(type, letGoOfStandIn, true);
  }
}

function tryMessageBox(): void {
  isReturning = true;
  try {
    focusMessageBox?.();
  } finally {
    isReturning = false;
  }
  if (isKeyboardNowhere()) return;
  standIn = document.activeElement;
  for (const type of ["keydown", "pointerdown", "beforeinput"]) {
    window.addEventListener(type, letGoOfStandIn, true);
  }
}

function isKeyboardNowhere(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || active === document.documentElement;
}

/**
 * For when no place had the keyboard, or it is gone, such as the menu row that opened a dialog: the
 * open chat's message box takes it, unless something else has it by then. Not by touch, where it
 * would pull the on-screen keyboard up.
 */
export function returnFocusToMessageBox(isStillWanted: () => boolean = () => true): void {
  if (!focusMessageBox || !hasFinePointer()) return;
  const isDone = () => !isKeyboardNowhere() || !isStillWanted();
  focusWithRetries({
    // A closing dialog hides the chat's own actions until React has taken it away.
    deferInitialAttempt: true,
    timeoutMs: 500,
    focus: () => {
      if (!isDone()) tryMessageBox();
    },
    isFocused: isDone,
  });
}

/**
 * Takes the keyboard away while a question box of the browser or the desktop app is up. The
 * returned function gives it back once he answered.
 */
export function lendFocus(): (answeredYes: boolean) => void {
  if (typeof document === "undefined") return () => {};
  const active = isKeyboardNowhere() ? null : (document.activeElement as HTMLElement);
  active?.blur?.();
  return (answeredYes) => {
    if (!isKeyboardNowhere()) return;
    if (active && document.contains(active)) active.focus();
    // After a yes, what he agreed to decides where he goes on.
    else if (!answeredYes) returnFocusToMessageBox();
  };
}
