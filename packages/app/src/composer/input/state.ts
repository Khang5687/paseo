import { appendTranscript } from "@/utils/append-transcript";
import type { SendShortcut } from "@/hooks/use-settings";
import type { ActiveTurnBehavior } from "@getpaseo/protocol/messages";
import type { MessagePayload, TextReplacement } from "@/composer/types";
import type { PromptSelection } from "@/rich-text";

export type SendBehavior = ActiveTurnBehavior | "queue";

export function resolveActiveSendBehavior(
  sendBehavior: SendBehavior,
  hasPendingPermission: boolean,
  hostHasMessageQueue: boolean,
): SendBehavior {
  if (sendBehavior !== "queue") return sendBehavior;
  if (hasPendingPermission) return "interrupt";
  // COMPAT(agentMessageQueue): added in v0.18.2, remove gate after 2027-06-01.
  // Steering keeps the running turn alive on a host that cannot hold the message.
  return hostHasMessageQueue ? "queue" : "steer";
}

/**
 * The turn behavior for a send that cannot queue: a queued message's Send now, review feedback,
 * and either send action while queueing is unavailable. The alternate comes first because it is
 * the action people reach for to skip the default; when both queue, steer, which keeps the
 * running turn alive.
 */
export function resolveSendNowBehavior(settings: {
  sendBehavior: SendBehavior;
  alternateSendBehavior: SendBehavior;
}): ActiveTurnBehavior {
  if (settings.alternateSendBehavior !== "queue") return settings.alternateSendBehavior;
  if (settings.sendBehavior !== "queue") return settings.sendBehavior;
  return "steer";
}

interface ComposerSurfaceState {
  opacity: 0 | 1;
  pointerEvents: "auto" | "none";
}

export interface ComposerSurfacePresentation {
  input: ComposerSurfaceState;
  overlay: ComposerSurfaceState;
}

const INPUT_PRESENTATION: ComposerSurfacePresentation = {
  input: { opacity: 1, pointerEvents: "auto" },
  overlay: { opacity: 0, pointerEvents: "none" },
};

const OVERLAY_PRESENTATION: ComposerSurfacePresentation = {
  input: { opacity: 0, pointerEvents: "none" },
  overlay: { opacity: 1, pointerEvents: "auto" },
};

export function resolveComposerSurfacePresentation(
  showOverlay: boolean,
): ComposerSurfacePresentation {
  return showOverlay ? OVERLAY_PRESENTATION : INPUT_PRESENTATION;
}

interface StopRealtimeVoiceContext {
  voice: { stopVoice: () => Promise<unknown> } | null | undefined;
  isRealtimeVoiceForCurrentAgent: boolean;
}

interface SendActionContext {
  /** Already adjusted for a pending permission by `resolveActiveSendBehavior`. */
  defaultSendBehavior: SendBehavior;
  alternateSendBehavior: SendBehavior;
  isAgentRunning: boolean;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  handleSendMessage: (activeTurnBehavior: ActiveTurnBehavior) => void;
  handleQueueMessage: () => void;
}

interface DictationTranscriptContext {
  isSubmitDisabled: boolean;
  value: string;
  defaultSendBehavior: SendBehavior;
  sendNowBehavior: ActiveTurnBehavior;
  isAgentRunning: boolean;
  onQueue: ((payload: MessagePayload) => void) | undefined;
  onSubmit: (payload: MessagePayload) => void;
  replaceText: (text: string) => void;
  attachments: MessagePayload["attachments"];
  cwd: string;
  autoSend: boolean;
}

export function applyDictationTranscript(text: string, ctx: DictationTranscriptContext): void {
  if (!text) return;
  const nextValue = appendTranscript(ctx.value, text);

  ctx.replaceText(nextValue);
  if (!ctx.autoSend || ctx.isSubmitDisabled) return;

  if (ctx.defaultSendBehavior === "queue" && ctx.isAgentRunning && ctx.onQueue) {
    ctx.onQueue({ text: nextValue, attachments: ctx.attachments, cwd: ctx.cwd, spoken: true });
    ctx.replaceText("");
    return;
  }

  ctx.onSubmit({
    text: nextValue,
    attachments: ctx.attachments,
    cwd: ctx.cwd,
    forceSend: ctx.isAgentRunning || undefined,
    activeTurnBehavior:
      ctx.defaultSendBehavior === "queue" ? ctx.sendNowBehavior : ctx.defaultSendBehavior,
    spoken: true,
  });
}

/** What the composer's keyboard actions ask the message input to do. */
export type MessageInputKeyboardActionKind =
  | "focus"
  | "send"
  | "dictation-toggle"
  | "dictation-cancel"
  | "dictation-confirm"
  | "voice-toggle"
  | "voice-mute-toggle"
  | "mode-cycle"
  | "model-toggle"
  | "effort-cycle";

interface MessageInputKeyboardActions {
  /** Active when dictation is in a failed or empty state awaiting Retry or Discard. */
  dictationDecision: {
    retry: () => void | Promise<void>;
    discard: () => void;
  } | null;
  focusInput: () => void;
  isDictationRecording: () => boolean;
  isDictationProcessing?: () => boolean;
  confirmDictationAndSend: () => void | Promise<void>;
  cancelDictation: () => void | Promise<void>;
  startDictation: () => void | Promise<void>;
  toggleRealtimeVoice: () => void;
  isRealtimeVoiceActive: boolean;
  toggleRealtimeVoiceMute: () => void;
}

export function computeCanStartDictation(input: {
  isReadyForDictation: boolean | undefined;
  disabled: boolean;
  dictationUnavailableMessage: string | null | undefined;
}): boolean {
  return (
    input.isReadyForDictation !== false && !input.disabled && !input.dictationUnavailableMessage
  );
}

/** What a send does now: "queue" only while a turn runs and the message can wait behind it. */
export function resolveSendAction(
  behavior: SendBehavior,
  ctx: Pick<
    SendActionContext,
    "defaultSendBehavior" | "alternateSendBehavior" | "isAgentRunning"
  > & {
    canQueue: boolean;
  },
): SendBehavior {
  if (behavior !== "queue") return behavior;
  if (ctx.isAgentRunning && ctx.canQueue) return "queue";
  return resolveSendNowBehavior({
    sendBehavior: ctx.defaultSendBehavior,
    alternateSendBehavior: ctx.alternateSendBehavior,
  });
}

function runSendAction(behavior: SendBehavior, ctx: SendActionContext): void {
  const action = resolveSendAction(behavior, { ...ctx, canQueue: ctx.onQueue !== undefined });
  if (action === "queue") ctx.handleQueueMessage();
  else ctx.handleSendMessage(action);
}

export function runDefaultSendAction(ctx: SendActionContext): void {
  runSendAction(ctx.defaultSendBehavior, ctx);
}

/**
 * What Mod+Enter and a long-press on Send do instead of the default send. Null while
 * no turn is running, where both fall back to the default send.
 */
export function resolveAlternateSendAction(
  ctx: Pick<SendActionContext, "alternateSendBehavior" | "isAgentRunning" | "onQueue">,
): SendBehavior | null {
  if (!ctx.isAgentRunning || !ctx.onQueue) return null;
  return ctx.alternateSendBehavior;
}

export function runAlternateSendAction(ctx: SendActionContext): void {
  runSendAction(resolveAlternateSendAction(ctx) ?? ctx.defaultSendBehavior, ctx);
}

export type MessageInputEnterAction = "alternate-send" | "default-send";

export interface MessageInputEnterContext {
  submitOnEnter: boolean;
  sendShortcut: SendShortcut;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  isAgentRunning: boolean;
  onQueue: ((payload: MessagePayload) => void) | undefined;
}

export function resolveMessageInputEnterAction(
  ctx: MessageInputEnterContext,
): MessageInputEnterAction | null {
  if (!ctx.submitOnEnter) return null;
  if (ctx.shiftKey) return null;
  const hasModifier = ctx.metaKey || ctx.ctrlKey;
  if (ctx.sendShortcut === "mod-enter") return hasModifier ? "default-send" : null;
  if (hasModifier && ctx.isAgentRunning && ctx.onQueue) return "alternate-send";
  return "default-send";
}

function runProcessingDictationKeyboardAction(
  action: MessageInputKeyboardActionKind,
  cancelDictation: () => void | Promise<void>,
): boolean | null {
  if (action === "dictation-cancel") {
    void cancelDictation();
    return true;
  }
  if (action === "dictation-toggle" || action === "dictation-confirm" || action === "send") {
    return true;
  }
  return null;
}

export function runMessageInputKeyboardAction(
  action: MessageInputKeyboardActionKind,
  actions: MessageInputKeyboardActions,
): boolean {
  if (actions.dictationDecision) {
    if (action === "dictation-confirm") return false;
    if (action === "dictation-cancel") actions.dictationDecision.discard();
    if (action === "dictation-toggle") void actions.dictationDecision.retry();
    return true;
  }
  if (actions.isDictationProcessing?.()) {
    const handled = runProcessingDictationKeyboardAction(action, actions.cancelDictation);
    if (handled !== null) return handled;
  }
  if (action === "focus") {
    actions.focusInput();
    return true;
  }
  if (action === "send" || action === "dictation-confirm") {
    if (actions.isDictationRecording()) {
      void actions.confirmDictationAndSend();
      return true;
    }
    return false;
  }
  if (action === "voice-toggle") {
    actions.toggleRealtimeVoice();
    return true;
  }
  if (action === "voice-mute-toggle") {
    if (actions.isRealtimeVoiceActive) {
      actions.toggleRealtimeVoiceMute();
    }
    return true;
  }
  if (action === "dictation-cancel") {
    if (actions.isDictationRecording()) {
      void actions.cancelDictation();
      return true;
    }
    return false;
  }
  if (action === "dictation-toggle") {
    if (actions.isDictationRecording()) {
      void actions.confirmDictationAndSend();
    } else {
      void actions.startDictation();
    }
    return true;
  }
  return false;
}

/** Ends live voice only. A running agent keeps running; only its own Stop cancels the run. */
export async function stopRealtimeVoice(ctx: StopRealtimeVoiceContext): Promise<void> {
  if (!ctx.voice || !ctx.isRealtimeVoiceForCurrentAgent) return;
  await ctx.voice.stopVoice();
}

/**
 * Put the fullscreen glyph's visible right edge on the text rail, letting its
 * hit area extend into the padding. Both Lucide glyphs reach x21 of 24 and use
 * the default 2-unit stroke (one viewBox unit beyond the path).
 */
export function resolveGlyphRailOffset(input: {
  controlSize: number;
  glyphIconSize: number;
}): number {
  const inkInset = (input.controlSize - input.glyphIconSize) / 2 + (2 * input.glyphIconSize) / 24;
  return -inkInset;
}

export function resolveComposerSurfaceText(
  liveText: string,
  replacement: TextReplacement,
  appliedReplacementKey: string,
): string {
  return replacement.key === appliedReplacementKey ? liveText : replacement.text;
}

/**
 * The prompt editor's reset key. A loaded draft starts a fresh undo history; a rewrite of the text
 * the user is editing stays one undo step in it.
 */
export function resolvePromptResetKey(currentKey: string, replacement: TextReplacement): string {
  return replacement.kind === "replace" ? currentKey : replacement.key;
}

/** The caret stays in his own words when text comes in above them; else the editor places it. */
export function resolveCaretBelow(
  replacement: TextReplacement,
  oldLength: number,
  caret: PromptSelection,
): PromptSelection | undefined {
  const added = replacement.text.length - oldLength;
  if (!replacement.isAboveCaret || added <= 0) return undefined;
  return { start: caret.start + added, end: caret.end + added };
}

/** A retained caret must fit the text the remounted editor shows. */
export function resolveRetainedSelection(
  retained: { start: number; end: number },
  textLength: number,
): { start: number; end: number } {
  const end = Math.min(Math.max(retained.end, 0), textLength);
  const start = Math.min(Math.max(retained.start, 0), end);
  return { start, end };
}

/** The phone default. A desktop default never drops below it either. */
const COMPOSER_DEFAULT_MAX_INPUT_HEIGHT = 160;
const WIDE_DEFAULT_MAX_INPUT_RATIO = 1 / 3;
// A dragged composer still leaves room to see the conversation it answers.
const MAX_INPUT_CEILING_RATIO = 0.8;

/** Holds an input height between one line and 80% of the window. */
export function clampComposerInputHeight(
  height: number,
  bounds: { windowHeight: number; minHeight: number },
): number {
  const floored = Math.max(bounds.minHeight, Math.round(height));
  // Before the first layout the window can report 0; only the floor applies then.
  if (!(bounds.windowHeight > 0)) return floored;
  const ceiling = Math.max(
    bounds.minHeight,
    Math.floor(bounds.windowHeight * MAX_INPUT_CEILING_RATIO),
  );
  return Math.min(ceiling, floored);
}

/**
 * How tall the input may grow before it scrolls. A size the user dragged wins
 * over the layout default; either way the window bounds it, so a size saved in
 * a tall window still fits a short one.
 */
export function resolveComposerMaxInputHeight(input: {
  windowHeight: number;
  compact: boolean;
  minHeight: number;
  preferredHeight: number | null;
}): number {
  const defaultHeight =
    input.compact || !(input.windowHeight > 0)
      ? COMPOSER_DEFAULT_MAX_INPUT_HEIGHT
      : Math.max(
          COMPOSER_DEFAULT_MAX_INPUT_HEIGHT,
          Math.floor(input.windowHeight * WIDE_DEFAULT_MAX_INPUT_RATIO),
        );
  return clampComposerInputHeight(input.preferredHeight ?? defaultHeight, input);
}

/**
 * Whether plain Enter (or Mod+Enter) submits from the composer. Requires a runtime
 * with configurable desktop send keys plus a hardware keyboard or Electron host,
 * regardless of window width.
 */
export function resolveShouldSubmitOnEnter(input: {
  supportsConfigurableComposerSendKeys: boolean;
  hasHardwareKeyboard: boolean;
  isElectron: boolean;
}): boolean {
  return (
    input.supportsConfigurableComposerSendKeys && (input.hasHardwareKeyboard || input.isElectron)
  );
}

/**
 * On non-web desktop runtimes (GPUI), setting `submitBehavior="submit"` sends on plain Return
 * while Shift+Return inserts a newline. Web handles Return in `onKeyPress` instead.
 */
export function resolveComposerSubmitBehavior(
  shouldSubmitOnEnter: boolean,
  sendShortcut: SendShortcut,
  isWebRuntime: boolean,
): "submit" | undefined {
  if (!shouldSubmitOnEnter || sendShortcut !== "enter" || isWebRuntime) return undefined;
  return "submit";
}
