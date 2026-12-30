/**
 * What every terminal emulator implements: raw terminal bytes in, user intent out.
 * Keep this free of any emulator library's types so a new target can implement it alone.
 */
import type { Ref } from "react";
import type { TerminalInputModeState } from "@getpaseo/protocol/terminal-input-mode";
import type { InlinePathTarget } from "@/assistant-file-links/parse";
import type { TerminalFile } from "../terminal/file-paste";
import type { TerminalCharacterWidths } from "../terminal/character-widths";
import type { PendingTerminalModifiers, TerminalDataInput } from "../utils/terminal-keys";
import type { TerminalRendererReadyChange } from "../utils/terminal-renderer-readiness";
import type {
  TerminalNoteHighlight,
  TerminalNoteReveal,
  TerminalSelectionAnchor,
  TerminalSelectionNoteContext,
} from "../terminal/notes/terminal-note-types";

export type TerminalOutputData = Uint8Array;

/** Colors are CSS color strings. */
export interface TerminalTheme {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionForeground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export interface TerminalFindHandle {
  setWidgetSize(size: { width: number; height: number }): void;
  search(query: string, direction?: "next" | "previous"): void;
  clear(): void;
}

export interface TerminalFindResult {
  resultIndex: number;
  resultCount: number;
  limited: boolean;
  placement: "top" | "bottom";
}

export interface TerminalClipboardWriter {
  writeText: (text: string) => Promise<void>;
}

export interface TerminalResizeEvent {
  rows: number;
  cols: number;
  shouldClaim: boolean;
  forceClaim?: boolean;
}

export interface TerminalKeyEvent {
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
}

export interface TerminalLocalFileLinkSource {
  text: string;
  path: string;
  lineStart?: number;
  lineEnd?: number;
}

export type TerminalLocalFileLinkTarget = InlinePathTarget;

export type TerminalReplayCommitResult = "committed" | "discarded";

export interface TerminalEmulatorHandle {
  find?: TerminalFindHandle;
  writeOutput: (data: TerminalOutputData) => void;
  /**
   * Applies a replay event. On `"end"`, returns a promise settling with `"committed"` once
   * the replacement view is painted/applied, `"discarded"` if cancelled or unmounted, or
   * `undefined` when the renderer ref is not mounted.
   */
  replay: (
    event: import("@getpaseo/client").TerminalReplayEvent,
  ) => Promise<TerminalReplayCommitResult> | void;
  paste: (text: string) => void;
  copySelection: (clipboard: TerminalClipboardWriter) => Promise<string>;
  clear: () => void;
  claimSize: () => void;
  showKeyboard: () => void;
  blur: () => void;
  /** The selection an "Add note" draft quotes, or null without a selection. */
  getSelectionNoteContext: () => TerminalSelectionNoteContext | null;
  /** Scroll to a note's quote and select it; false when the buffer no longer holds it. */
  revealNote: (input: TerminalNoteReveal) => boolean;
}

export interface TerminalEmulatorProps {
  ref: Ref<TerminalEmulatorHandle>;
  streamKey: string;
  supportsTerminalInputModeReplay: boolean | null;
  characterWidths: TerminalCharacterWidths;
  allowPaste?: boolean;
  testId?: string;
  terminalTheme: TerminalTheme;
  scrollbackLines: number;
  fontFamily?: string;
  fontSize?: number;
  keyboardInset?: number;
  isKeyboardVisible?: boolean;
  /**
   * Native only: the program reads a hidden line, so the keyboard acts as a password field.
   * The web terminal types into xterm's own textarea, which has no password mode.
   */
  secretInput?: boolean;
  swipeGesturesEnabled?: boolean;
  onSwipeLeft?: () => void;
  onSwipeRight?: () => void;
  onFindRequest?: () => void;
  onFindResult?: (result: TerminalFindResult) => void;
  onInput?: (input: TerminalDataInput) => Promise<void> | void;
  onFocus?: () => Promise<void> | void;
  onResize?: (input: TerminalResizeEvent) => Promise<void> | void;
  onTerminalKey?: (input: TerminalKeyEvent) => Promise<void> | void;
  onPendingModifiersConsumed?: () => Promise<void> | void;
  onInputModeChange?: (state: TerminalInputModeState) => Promise<void> | void;
  onSelectionChange?: (hasSelection: boolean) => void;
  /** Web only: where the selection sits, for a floating action next to it. */
  onSelectionAnchorChange?: (anchor: TerminalSelectionAnchor | null) => void;
  /** Web only: notes drawn over their quotes. */
  noteHighlights?: readonly TerminalNoteHighlight[];
  /** Electron only: label of the context menu's "Add note" item; omitted hides the item. */
  contextMenuAddNoteLabel?: string;
  onContextMenuAddNote?: () => void;
  onResolveLocalFileLink?: (
    source: TerminalLocalFileLinkSource,
  ) => Promise<TerminalLocalFileLinkTarget | null> | TerminalLocalFileLinkTarget | null;
  onOpenLocalFileLink?: (
    target: TerminalLocalFileLinkTarget,
    disposition: "main" | "side",
  ) => Promise<void> | void;
  onLocalFileLinkContextMenu?: (
    target: TerminalLocalFileLinkTarget,
    point: { x: number; y: number },
  ) => Promise<void> | void;
  onOpenExternalUrl?: (url: string) => Promise<void> | void;
  onRendererReadyChange?: (change: TerminalRendererReadyChange) => void;
  pendingModifiers?: PendingTerminalModifiers;
  focusRequestToken?: number;
  resizeRequestToken?: number;
  onFilePaste?: (file: Promise<TerminalFile | null>) => void;
}
