import {
  useComposerEditingSession,
  useComposerFullscreen,
  type ComposerEditingSession,
} from "./editing-session";
import type { ComposerTextSource } from "./text-source";
import { createStore, type StoreApi } from "zustand/vanilla";
import { useStore } from "zustand";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { hasPromptCommandCandidate, type PromptSelection } from "@/rich-text";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Button } from "@/components/ui/button";
import type { PromptReplaceOptions } from "@/rich-text";
import { buildComposerTargetKey } from "@/composer/target-key";
import { keptDictationKey, type DictationTarget } from "@/dictation";
import { useCommittedKeyGuard } from "@/hooks/use-committed-key-guard";
import { parseWorkspaceRef } from "@/workspace/ref";
import { clearReloadFailure, useReloadFailure } from "@/workspace/use-reload-agent";
import {
  beginStagedProviderSwitch,
  clearStagedProviderSwitch,
  endStagedProviderSwitch,
  captureStagedProviderSwitch,
  isStagedProviderSwitchInFlight,
  settleCommittedProviderSwitch,
  settleStagedProviderSwitch,
  useFailedStartupSettings,
  useIsStagedProviderSwitchInFlight,
  useStagedProviderSwitch,
  useStagedProviderSwitchStore,
} from "@/composer/provider-switch";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { extractAgentModel } from "@/utils/extract-agent-model";
import { resolveProviderLabel } from "@/utils/provider-definitions";
import {
  Platform,
  View,
  Text,
  StyleSheet as RNStyleSheet,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
} from "react-native";
import type { TFunction } from "i18next";
import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
  useContext,
  useSyncExternalStore,
  useImperativeHandle,
  memo,
  type ReactElement,
} from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { CHAT_COLUMN_RAIL_DATASET } from "@/chat-rail";
import { COMPACT_CONTENT_WIDTH, useIsCompactFormFactor } from "@/constants/layout";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import {
  controlSizingForLayout,
  TOOLBAR_CONTROL_GAP,
  TOOLBAR_DISC_GLYPH_SIZES,
  toolbarDiscSize,
  TOOLBAR_RINGS,
  toolbarGlyphsFor,
  toolbarGlyphTone,
  type ToolbarGlyph,
  toolbarSlot,
} from "@/components/ui/control-geometry";
import {
  selectPresentedMobilePanel,
  usePanelStore,
  type MobilePanelView,
} from "@/stores/panel-store";
import { hasSoftwareKeyboard } from "@/keyboard";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import { useShallow } from "zustand/shallow";
import ArrowRightLeft from "lucide-react-native/icons/arrow-right-left";
import AudioLines from "lucide-react-native/icons/audio-lines";
import Camera from "lucide-react-native/icons/camera";
import ClipboardPaste from "lucide-react-native/icons/clipboard-paste";
import ImageIcon from "lucide-react-native/icons/image";
import Maximize2 from "lucide-react-native/icons/maximize-2";
import Paperclip from "lucide-react-native/icons/paperclip";
import Square from "lucide-react-native/icons/square";
import * as Clipboard from "expo-clipboard";
import { FOOTER_HEIGHT } from "@/constants/layout";
import {
  AgentControls,
  DraftAgentControls,
  type DraftAgentControlsProps,
} from "@/composer/agent-controls";
import { ContextWindowMeter } from "@/components/context-window-meter";
import { useImageAttachmentPicker } from "@/hooks/use-image-attachment-picker";
import {
  selectAgentSentMessages,
  selectAgentTurnPresentation,
  useSessionStore,
  useSessionStreamStore,
} from "@/stores/session-store";
import { useFilePicker } from "@/hooks/use-file-picker";
import { useFileDrop } from "@/components/file-drop/use-file-drop";
import type { DroppedItem } from "@/components/file-drop/types";
import {
  MessageInput,
  type AttachmentMenuItem,
  type ComposerKeyPressEvent,
  type MessageInputRef,
} from "./input/input";
import type { ImageAttachment, MessagePayload, TextReplacement } from "./types";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import type { DraftCommandTarget } from "@/agent-commands";
import { normalizePickedImageAssets } from "@/hooks/image-attachment-picker";
import { supportsPhotoCapture } from "@/photo-capture";
import { focusWithRetries } from "@/utils/web-focus";
import { isReturningFocus } from "@/keyboard/focus-return";
import {
  cancelComposerAgent,
  dispatchComposerAgentMessage,
  enqueueComposerAgentMessage,
  openComposerAttachment,
  pickAndPersistImages,
  removeComposerAttachmentAtIndex,
  appendNoteList,
  replaceComposerImage,
  toggleForgeAttachmentFromPicker,
  uploadFileAttachments,
  type AttachmentPersister,
} from "@/composer/actions";
import { ComposerCardsAboveContext } from "@/composer/status-line";
import { ComposerNotice } from "@/composer/notice";
import { canEditPhoto } from "@/composer/photo-editor/can-edit";
import { PhotoEditor } from "@/composer/photo-editor/photo-editor";
import type { PhotoEditorDictation, PhotoEditResult } from "@/composer/photo-editor/types";
import { numberedListText } from "@/composer/photo-editor/model";
import { useShowMeMenuItem } from "@/markup/show-me";
import { nextPinNumber, rememberMarkedPhoto } from "@/markup/store";
import { offersVoiceMode } from "@/composer/voice-mode-offer";
import {
  inlineRefLabels,
  insertInlineRefTokens,
  inlineRefId,
  isInlineRefAttachment,
  reconcileInlineRefEdit,
  removeInlineRefs,
} from "@/composer/attachments/inline-refs";
import { useVoiceOptional } from "@/contexts/voice-context";
import { useToast } from "@/contexts/toast-context";
import { useSayHostAway } from "@/hosts/use-say-host-away";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Shortcut } from "@/components/ui/shortcut";
import { useShortcutKeys } from "@/keyboard";
import {
  AutocompleteAnchor,
  AutocompletePopoverOverlay,
} from "@/components/ui/autocomplete-popover";
import type { AutocompleteOption } from "@/components/ui/autocomplete";
import { useAgentAutocomplete, useComposerPromptLanguage } from "@/hooks/use-agent-autocomplete";
import type { PluginClientSlashCommand } from "@/plugins/client-slash-commands";
import { useComposerPluginCommands } from "@/agent-commands";
import {
  executePluginClientSlashCommand,
  resolvePluginClientSlashCommand,
} from "@/plugins/client-slash-commands/model";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  deleteAttachments,
  persistAttachmentFromBlob,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
} from "@/attachments/service";
import { resolveAgentControlsMode } from "@/composer/agent-controls/mode";
import { resolveComposerInputMode, type ComposerInputMode } from "@/composer/input-mode";
import { phoneMessageHint, phoneSubagentHint } from "@/composer/message-hint";
import {
  SubagentRecipientLine,
  useMoveToParent,
  useSubagentRecipient,
  type SubagentRecipient,
} from "@/subagents/parent";
import type { DraftInput } from "@/stores/draft-store";
import { useIsInputLive } from "./input/use-input-live";
import { useSendTapGuard } from "./input/use-send-tap-guard";
import type { MessageInputKeyboardActionKind } from "./input/state";
import { resolveActiveSendBehavior, resolveSendNowBehavior } from "./input/state";
import type { ActionDeclined, ActionInvocation } from "@/actions";
import { submitAgentInput } from "@/composer/submit";
import { useIsTyping, useReportTyping } from "@/utils/typing-in-chat";
import { ComposerRecall } from "@/composer/recall";
import { joinDrafts } from "@/composer/draft/join-drafts";
import { ReturnedWords } from "@/composer/draft/returned-words";
import {
  createMessageDeliveryCheck,
  getResendClient,
} from "@/composer/submission/host-delivery-check";
import {
  createComposerOutbox,
  handBackWords,
  whenEarlierSendsEnd,
  type OutboxEntry,
  type SendingBox,
} from "@/composer/outbox";
import { readBoxContent } from "@/composer/outbox/hand-back";
import { selectIsSending, selectReturnedEntries, useOutboxStore } from "@/composer/outbox/store";
import { useChatOutbox } from "@/composer/outbox/use-chat-outbox";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import {
  ComposerKeyboardScopeProvider,
  useComposerKeyboardActions,
  useComposerKeyboardScope,
} from "@/composer/keyboard-scope";
import { usePaneHost } from "@/panels/pane-context";
import { useSettingsCoversWorkspace } from "@/navigation/settings-presentation/covers-workspace";
import { OverlayDismissalScope, useDismissOverlays } from "@/components/ui/overlay-dismissal";
import type { PaneHost } from "@/panels/panel-manifest";
import { useAppSettings } from "@/hooks/use-settings";
import { RenderProfile } from "@/utils/render-profiler";
import { AfterPaintPublication } from "@/composer/after-paint-publication";
import { isWeb, isNative } from "@/constants/platform";
import type { ActiveTurnBehavior, ForgeSearchItem } from "@getpaseo/protocol/messages";
import type { AgentMetric } from "@getpaseo/protocol/agent-types";
import type {
  AttachmentMetadata,
  ComposerAttachment,
  UserComposerAttachment,
  WorkspaceComposerAttachment,
  WorkspaceFileComposerAttachment,
} from "@/attachments/types";
import { selectedFileFromWebFile, type SelectedFile } from "@/attachments/selected-file";
import {
  applySendOriginalToImages,
  resolveComposerAttachmentSubmitFormat,
} from "@/composer/attachments/submit";
import { useChatChoices } from "@/composer/chat-choices";
import { ComposerInputProvider, type ComposerInput } from "@/composer/session";
import type { ComposerFocusOptions } from "@/composer/model";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { insertAtSelection } from "@/composer/insert-text";
import { composerWorkspaceAttachment } from "@/composer/attachments/workspace";
import { forgeItemKey } from "@/composer/attachments/forge-item-key";
import { ComposerCompactAttachments } from "@/composer/attachments/compact-tray";
import { ComposerRunResultChips } from "@/composer/run-results/run-result-chips";
import { useWaitingRunResults, waitingRunMessages } from "@/composer/run-results/waiting";
import type { RestoredQueuedMessage } from "@/composer/queue/actions";
import { ComposerPermissionNote } from "@/composer/permission-note";
import { returnToPlaceInQueue } from "@/composer/queue/actions";
import { QueueFlightLayer } from "@/composer/queue/flight-layer";
import { QueueFlightsContext } from "@/composer/queue/flights";
import { useOfferMessageBox } from "@/composer/queue/message-box";
import { isCompacting, selectCompactingAgent } from "@/agent-stream/compaction/model";
import { withoutRequestDetails } from "@/utils/error-messages";
import { chatShowsRefusal } from "@/agent-stream/turn-failure/retry";
import { generateMessageId, type StreamItem } from "@/types/stream";
import { ComposerCardCap, ComposerInputCap, useBelowCardProps } from "@/composer/dock";
import { useHostFeature, useHostFeatureAvailability } from "@/runtime/host-features";
import { useWorkspaceAttachmentsForScopes } from "@/attachments/workspace-attachments-store";
import { droppedItemsToSelectedFiles } from "@/composer/attachments/drop";
import { ComposerGithubPicker } from "./github-picker";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import { openExternalUrl } from "@/utils/open-external-url";
import { useIsDictationReady } from "@/hooks/use-is-dictation-ready";
import { useQueryClient } from "@tanstack/react-query";
import { useForgeSearchQuery } from "@/git/use-forge-search-query";
import { useCheckoutStatusQuery } from "@/git/use-status-query";
import { getCachedCheckoutForge, useCheckoutPrStatusQuery } from "@/git/use-pr-status-query";
import { getForgePresentation } from "@/git/forge";
import { ForgeBrandIcon } from "@/git/forge-icon";
import { useComposerForgeAutoAttach } from "./forge-auto-attach";
import { readClipboardImage } from "./clipboard-image";
import { normalizeNativePastedImages, type NativePastedFile } from "./native-pasted-image";
import { usePluginAttachmentPicker } from "@/plugins";
import {
  clientSlashCommandArgument,
  resolveClientSlashCommand,
  type ClientSlashCommand,
} from "@/client-slash-commands";
import { useKeyedObject, useKeyedState } from "@/hooks/use-keyed-state";
import { useStableEvent } from "@/hooks/use-stable-event";
import { AfterWorkspaceSwitch } from "@/mobile-panels/switch-cover";
import { appendWorkspaceFileAttachment } from "@/attachments/workspace-file";
import { recordTap } from "@/usage-store/taps";
import { useWorkspaceFileDrop } from "@/attachments/workspace-file-dnd";

const composerImageAttachmentPersister: Pick<
  AttachmentPersister,
  "persistFromBlob" | "persistFromDataUrl" | "persistFromFileUri"
> = {
  persistFromBlob: persistAttachmentFromBlob,
  persistFromDataUrl: persistAttachmentFromDataUrl,
  persistFromFileUri: persistAttachmentFromFileUri,
};

type AttachmentListUpdater =
  | UserComposerAttachment[]
  | ((prev: UserComposerAttachment[]) => UserComposerAttachment[]);

const EMPTY_ATTACHMENT_SCOPE_KEYS: readonly string[] = [];
const NO_PLUGIN_CLIENT_SLASH_COMMANDS: PluginClientSlashCommand[] = [];

function resolveIsComposerLocked(
  submitBehavior: "clear" | "preserve-and-lock",
  isSubmitLoading: boolean,
): boolean {
  return submitBehavior === "preserve-and-lock" && isSubmitLoading;
}

function resolveIsVoiceModeForAgent(
  voice: ReturnType<typeof useVoiceOptional>,
  serverId: string,
  agentId: string,
): boolean {
  return voice?.isVoiceModeForAgent(serverId, agentId) ?? false;
}

function resolveIsDesktopWebBreakpoint(isMobile: boolean): boolean {
  return !hasSoftwareKeyboard && !isMobile;
}

function resolveCompactLayout(input: {
  override: boolean | undefined;
  formFactor: boolean;
  viewportWidth: number;
}): boolean {
  if (input.viewportWidth < COMPACT_CONTENT_WIDTH) return true;
  return input.override ?? input.formFactor;
}

function resolveMessagePlaceholder(
  inputMode: ComposerInputMode,
  isDesktopWebBreakpoint: boolean,
  t: TFunction,
  override: string | undefined,
  screenWidth: number,
  fontSize: number,
  recipient: SubagentRecipient | null,
): string {
  // A terminal placeholder names what it launches ("Prompt Codex", "Run a
  // command"), which depends on the selected profile. Only the caller knows
  // that, so it wins when supplied.
  if (override !== undefined) {
    return override;
  }
  if (inputMode === "terminal") {
    return t("composer.placeholders.terminal");
  }
  if (recipient) {
    if (!isDesktopWebBreakpoint) return phoneSubagentHint(t, screenWidth, fontSize);
    return recipient.name
      ? t("subagents.recipient.hint", { name: recipient.name })
      : t("subagents.recipient.hintUnnamed");
  }
  return isDesktopWebBreakpoint
    ? t("composer.placeholders.desktop")
    : phoneMessageHint(t, screenWidth, fontSize);
}

function resolveGithubSearchEnabled(
  isGithubPickerOpen: boolean,
  isConnected: boolean,
  cwd: string,
): boolean {
  return isGithubPickerOpen && isConnected && cwd.trim().length > 0;
}

function resolveCheckoutRemoteUrl(
  checkoutStatus: ReturnType<typeof useCheckoutStatusQuery>["status"],
): string | null {
  return checkoutStatus?.remoteUrl ?? null;
}

function buildCancelButtonStyle(pressed: boolean, isConnected: boolean): object[] {
  const pressedStyle = pressed ? styles.discPressed : undefined;
  const disabled = !isConnected ? styles.buttonDisabled : undefined;
  return [styles.cancelButton, pressedStyle, disabled].filter((value): value is object =>
    Boolean(value),
  );
}

function buildRealtimeVoiceButtonStyle(pressed: boolean, voiceButtonDisabled: boolean): object[] {
  const pressedStyle = pressed ? styles.discPressed : undefined;
  const disabledStyle = voiceButtonDisabled ? styles.buttonDisabled : undefined;
  return [styles.realtimeVoiceButton, pressedStyle, disabledStyle].filter(
    (value): value is object => Boolean(value),
  );
}

const EMPTY_METRICS: AgentMetric[] = [];
const EMPTY_STREAM_ITEMS: readonly StreamItem[] = [];

const EMPTY_AGENT_STATE = {
  provider: null,
  status: null,
  contextWindowMaxTokens: null,
  contextWindowUsedTokens: null,
  totalCostUsd: null,
  sessionMetrics: EMPTY_METRICS,
  model: null,
};

function captureComposerTarget(serverId: string, agentId: string) {
  const session = useSessionStore.getState().sessions[serverId];
  const agent = session?.agents.get(agentId);
  const staged = session?.serverInfo?.features?.providerSwitching
    ? captureStagedProviderSwitch(serverId, agentId)
    : null;
  return {
    currentProvider: agent?.provider ?? null,
    currentModel: extractAgentModel(agent),
    stagedProviderSwitch: staged && staged.snapshot.provider !== agent?.provider ? staged : null,
  };
}

function buildAgentStateSelector(serverId: string, agentId: string) {
  return (state: ReturnType<typeof useSessionStore.getState>) => {
    const agent = state.sessions[serverId]?.agents?.get(agentId) ?? null;
    if (!agent) return EMPTY_AGENT_STATE;
    const usage = agent.lastUsage;
    return {
      provider: agent.provider ?? null,
      status: agent.status ?? null,
      contextWindowMaxTokens: usage?.contextWindowMaxTokens ?? null,
      contextWindowUsedTokens: usage?.contextWindowUsedTokens ?? null,
      totalCostUsd: usage?.totalCostUsd ?? null,
      sessionMetrics: agent.sessionMetrics ?? EMPTY_METRICS,
      model: agent.model ?? null,
    };
  };
}

interface RenderLeftContentArgs {
  agentControls: DraftAgentControlsProps | undefined;
  agentId: string;
  serverId: string;
  focusInput: () => void;
  isCompactLayout: boolean;
  showAgentControls: boolean;
}

function renderLeftContent(args: RenderLeftContentArgs): ReactElement | null {
  const { agentControls, agentId, serverId, focusInput, isCompactLayout } = args;
  if (!args.showAgentControls) return null;
  if (resolveAgentControlsMode(agentControls) === "draft" && agentControls) {
    return (
      <DraftAgentControls
        {...agentControls}
        onDropdownClose={agentControls.onDropdownClose ?? focusInput}
        draftId={agentId}
        serverId={serverId}
        isCompactLayout={isCompactLayout}
      />
    );
  }
  return (
    <AgentControls
      agentId={agentId}
      serverId={serverId}
      onDropdownClose={focusInput}
      isCompactLayout={isCompactLayout}
    />
  );
}

const createCursorStore = () => createStore<number>(() => 0);
const createRecall = () => new ComposerRecall();
const createReturnedWords = () => new ReturnedWords();

/** `items` without the first occurrence of `item`. */
function withoutOne(items: readonly string[], item: string): string[] {
  const index = items.indexOf(item);
  return items.filter((_, position) => position !== index);
}

interface PendingFileAttachment {
  id: number;
  file: SelectedFile;
  /** The composer target that started the upload; only its tray shows it. */
  targetKey: string;
}

interface RenderAttachmentTrayArgs {
  serverId: string;
  selectedAttachments: ComposerAttachment[];
  pendingFiles: PendingFileAttachment[];
  isComposerLocked: boolean;
  handleOpenAttachment: (attachment: ComposerAttachment) => void;
  handleRemoveAttachment: (index: number) => void;
  inlineRefsEnabled: boolean;
  labels: {
    openImage: string;
    removeImage: string;
    removeFile: string;
    openGithub: (kind: string, numberLabel: string) => string;
    removeGithub: (kind: string, numberLabel: string) => string;
  };
}

function renderAttachmentTray(args: RenderAttachmentTrayArgs): ReactElement | null {
  const {
    serverId,
    selectedAttachments,
    pendingFiles,
    isComposerLocked,
    handleOpenAttachment,
    handleRemoveAttachment,
    inlineRefsEnabled,
    labels,
  } = args;
  if (selectedAttachments.length === 0 && pendingFiles.length === 0) return null;
  return (
    <ComposerCompactAttachments
      serverId={serverId}
      attachments={selectedAttachments}
      refLabels={inlineRefsEnabled ? inlineRefLabels(selectedAttachments) : null}
      pendingFiles={pendingFiles.map(({ id, file }) => ({ id, fileName: file.fileName }))}
      pendingIcon={pendingFilePillIcon}
      isComposerLocked={isComposerLocked}
      onOpen={handleOpenAttachment}
      onRemove={handleRemoveAttachment}
      labels={labels}
    />
  );
}

function resolveErrorMessage(error: unknown): string | null {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return null;
}

interface AttemptStartRealtimeVoiceArgs {
  voice: ReturnType<typeof useVoiceOptional>;
  isConnected: boolean;
  hasAgent: boolean;
  serverId: string;
  agentId: string;
  toastErrorRef: { current: (message: string) => void };
}

function attemptStartRealtimeVoice(args: AttemptStartRealtimeVoiceArgs): void {
  const { voice, isConnected, hasAgent, serverId, agentId, toastErrorRef } = args;
  if (!voice || !isConnected || !hasAgent) return;
  if (voice.isVoiceSwitching) return;
  if (voice.isVoiceModeForAgent(serverId, agentId)) return;
  recordTap("voice_mode_start");
  void voice.startVoice(serverId, agentId).catch((error) => {
    console.error("[Composer] Failed to start voice mode", error);
    const message = resolveErrorMessage(error);
    if (message && message.trim().length > 0) {
      toastErrorRef.current(message);
    }
  });
}

function focusMessageInputWithPlatformStrategy(messageInputRef: {
  current: MessageInputRef | null;
}): void {
  if (isNative || isReturningFocus()) {
    messageInputRef.current?.focus();
    return;
  }
  focusWithRetries({
    focus: () => messageInputRef.current?.focus(),
    isFocused: () => messageInputRef.current?.isFocused() ?? false,
  });
}

const DECLINED: ActionDeclined = { handled: false };

const PAGE_KEYS: Readonly<Record<string, 1 | -1 | undefined>> = { PageUp: -1, PageDown: 1 };

const COMPOSER_KEYBOARD_ACTIONS = [
  "paseo/agent.interrupt",
  "paseo/message-input.focus",
  "paseo/message-input.dictation-toggle",
  "paseo/message-input.dictation-confirm",
  "paseo/message-input.voice-toggle",
  "paseo/message-input.voice-mute-toggle",
] as const;

interface ComposerKeyboardActionArgs {
  messageInputRef: { current: MessageInputRef | null };
  autocompleteRef: { current: ComposerAutocompleteHandle | null };
  isAgentRunning: boolean;
  isConnected: boolean;
  handleCancelAgent: () => void;
  focusMessageInputForKeyboardAction: () => void;
}

function runComposerKeyboardAction(
  invocation: ActionInvocation,
  args: ComposerKeyboardActionArgs,
): void | ActionDeclined {
  const {
    messageInputRef,
    autocompleteRef,
    isAgentRunning,
    isConnected,
    handleCancelAgent,
    focusMessageInputForKeyboardAction,
  } = args;

  if (invocation.actionId === "paseo/agent.interrupt") {
    // This runs before the text sees the key. An open / or @ list takes it, and the agent goes on.
    if (autocompleteRef.current?.dismiss()) return;
    if (messageInputRef.current?.runKeyboardAction("dictation-cancel")) return;
    if (!isAgentRunning || !isConnected) return DECLINED;
    handleCancelAgent();
    return;
  }

  if (invocation.actionId === "paseo/message-input.focus") {
    focusMessageInputForKeyboardAction();
    return;
  }

  const passthroughAction = resolveMessageInputPassthroughAction(invocation.actionId);
  if (!passthroughAction) return DECLINED;
  const result = messageInputRef.current?.runKeyboardAction(passthroughAction);
  if (passthroughAction === "dictation-confirm" && result !== true) return DECLINED;
}

/** Runs the composer's keyboard actions; it sits inside the composer's action scope. */
function ComposerKeyboardRegistration(props: ComposerKeyboardActionArgs) {
  useComposerKeyboardActions(COMPOSER_KEYBOARD_ACTIONS, (invocation) =>
    runComposerKeyboardAction(invocation, props),
  );
  return null;
}

function ComposerAutocomplete(props: React.ComponentProps<typeof AutocompletePopoverOverlay>) {
  const { isActiveComposer } = useComposerKeyboardScope();
  return <AutocompletePopoverOverlay {...props} visible={isActiveComposer && props.visible} />;
}

function resolveMessageInputPassthroughAction(
  actionId: string,
): MessageInputKeyboardActionKind | null {
  switch (actionId) {
    case "paseo/message-input.dictation-confirm":
      return "dictation-confirm";
    case "paseo/message-input.dictation-toggle":
      return "dictation-toggle";
    case "paseo/message-input.voice-toggle":
      return "voice-toggle";
    case "paseo/message-input.voice-mute-toggle":
      return "voice-mute-toggle";
    default:
      return null;
  }
}

/** A message for the composer's error slot, with the way to clear it from whoever holds it. */
export interface ComposerError {
  message: string;
  dismiss: () => void;
}

/** Why a send from the box failed. */
interface SendFailure {
  message: string;
  /** The message it was, which the chat may show with the reason. */
  messageId?: string | null;
  canRetry?: boolean;
}

interface ComposerBaseProps {
  agentId: string;
  serverId: string;
  workspaceId?: string | null;
  isPaneFocused: boolean;
  /** What dictating here writes to, also once this composer is gone. */
  dictationTarget: DictationTarget;
  onSubmitMessage?: (payload: MessagePayload) => Promise<void>;
  /** `args` is the text after the command's name, for commands that take one (`/btw`). */
  onClientSlashCommand?: (command: ClientSlashCommand, args: string) => Promise<void>;
  /** When true, the submit button is enabled even without text or images (e.g. external attachment selected). */
  hasExternalContent?: boolean;
  /** When true, the composer can submit even with no text or attachments. */
  allowEmptySubmit?: boolean;
  /** Optional accessibility label for the primary submit button. */
  submitButtonAccessibilityLabel?: string;
  /** Optional testID for the primary submit button. */
  submitButtonTestID?: string;
  submitIcon?: "arrow" | "return";
  /** Externally controlled loading state. When true, disables the submit button. */
  isSubmitLoading?: boolean;
  /** Disables the submit button without locking the draft, so the text stays editable. */
  isSubmitBlocked?: boolean;
  /** When true, waits for pasted forge links to resolve before enabling submit. */
  waitForForgeAutoAttachOnSubmit?: boolean;
  /** When true, blurs the input immediately when submitting. */
  blurOnSubmit?: boolean;
  textSource: ComposerTextSource;
  onChangeText: (text: string) => void;
  /** Sets the text for something other than typing; an input that is off screen shows it later. */
  onReplaceText: (text: string) => void;
  textReplacement: TextReplacement;
  attachments: UserComposerAttachment[];
  attachmentScopeKeys?: readonly string[];
  onOpenWorkspaceAttachment?: (attachment: WorkspaceComposerAttachment) => void;
  onChangeAttachments: (updater: AttachmentListUpdater) => void;
  onForgeChangeRequestDetected?: () => void;
  onForgeChangeRequestAutoAttach?: (item: ForgeSearchItem) => void;
  cwd: string;
  getDraftRevision: () => number;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  /** When true, auto-focuses the text input on web. */
  autoFocus?: boolean;
  /** Changing this value requests focus again while autoFocus remains true. */
  autoFocusKey?: string;
  /** Callback to expose a focus function to parent components (desktop only). */
  onFocusInput?: (focus: () => void) => void;
  /** Draft context for listing commands before an agent exists. Omitted for running agents. */
  commandDraft?: DraftCommandTarget;
  /** Called when a message is about to be sent (any path: keyboard, dictation, queued). */
  onMessageSent?: () => void;
  /** Page Up (-1) or Page Down (1) in an empty message box, which has nothing to page through. */
  onPageChat?: (direction: 1 | -1) => void;
  onComposerHeightChange?: (height: number) => void;
  onAttentionInputFocus?: () => void;
  onAttentionPromptSend?: () => void;
  /** Controlled agent controls rendered in input area (draft flows). */
  agentControls?: DraftAgentControlsProps;
  /** Extra styles merged onto the message input wrapper (e.g. elevated background). */
  inputWrapperStyle?: import("react-native").ViewStyle;
  /** Optional panel/container layout breakpoint. Defaults to the screen breakpoint. */
  isCompactLayout?: boolean;
  /**
   * What this composer is for. Terminal drops the chat-agent affordances and
   * uses the terminal font; see `@/composer/input-mode`. Callers set the mode
   * and nothing else — never branch on it at the call site.
   */
  inputMode?: ComposerInputMode;
  /** Renders the current text as static text on the same surface, for content there is nothing to type into. */
  readOnly?: boolean;
  /** Replaces the submit icon with this label, still inside the composer's own toolbar row. */
  submitLabel?: string;
  /** Overrides the mode's default placeholder, for text only the caller can build. */
  placeholder?: string;
  /** In a subagent's chat, the box says that it writes to a subagent and offers its main agent. */
  namesSubagent?: boolean;
  /**
   * The host that also lays out the dock and chrome shares this session so its
   * fullscreen state and the composer's agree. Defaults to the tab's session for
   * `inputMode`.
   */
  editingSession?: ComposerEditingSession;
  /** Quiet controls drawn just above the input, inside the composer's width (hidden in fullscreen). */
  topAccessory?: React.ReactNode;
  /** Pinned above everything else in the composer's column, with a bounded height (hidden in fullscreen). */
  pinnedCards?: React.ReactNode;
  /** Caller-owned submission error rendered in the composer's shared error slot. */
  error?: ComposerError | null;
  /**
   * Offers the Voice mode disc before the agent exists (the new-chat screen). The tap calls this,
   * and the caller makes the chat and starts voice in it.
   */
  onStartVoiceChat?: () => void;
  /** Dims that disc, for a host with voice turned off. */
  isStartVoiceChatDisabled?: boolean;
}

/** What happens to the words on Send. A box that clears them must take them back when it fails. */
type ComposerSubmitProps =
  | {
      submitBehavior?: "clear";
      /** Joins words with what the box holds, above it unless told. */
      onReturnDraft: (draft: DraftInput, place?: "above" | "below") => void;
      /**
       * For a new chat, whose first message is on no to-send list: keeps the sent words on the
       * device until the function it returns is called.
       */
      onKeepDraft?: () => () => void;
    }
  | { submitBehavior: "preserve-and-lock"; onReturnDraft?: undefined; onKeepDraft?: undefined };

type ComposerProps = ComposerBaseProps & ComposerSubmitProps;

const StableMessageInput = memo(MessageInput);

interface ComposerAutocompleteHandle {
  onKeyPress: (event: ComposerKeyPressEvent) => boolean;
  dismiss: () => boolean;
}

function ComposerAutocompleteBindingInner({
  text,
  cursor,
  recall,
  configuration,
  inputRef,
  show,
  ref,
}: {
  text: ComposerTextSource;
  cursor: StoreApi<number>;
  recall: ComposerRecall;
  configuration: Omit<
    Parameters<typeof useAgentAutocomplete>[0],
    "userInput" | "cursorIndex" | "onAutocompleteApplied"
  >;
  inputRef: React.RefObject<MessageInputRef | null>;
  show: boolean;
  ref: React.Ref<ComposerAutocompleteHandle>;
}) {
  const userInput = useSyncExternalStore(text.subscribe, text.getSnapshot, text.getSnapshot);
  const cursorIndex = useStore(cursor);
  const autocomplete = useAgentAutocomplete({
    ...configuration,
    userInput,
    cursorIndex: Math.min(cursorIndex, userInput.length),
    onAutocompleteApplied: () => inputRef.current?.focus(),
  });
  // A recalled message is sent as is; its leading `/command` must not open the picker.
  const isShown = show && !recall.isShowing(userInput);
  const { onKeyPress, dismiss } = autocomplete;
  useImperativeHandle(
    ref,
    () => ({
      onKeyPress: (event) => isShown && onKeyPress(event),
      dismiss: () => isShown && dismiss(),
    }),
    [dismiss, isShown, onKeyPress],
  );
  const selectOption = autocomplete.onSelectOption;
  const onSelect = useCallback(
    (option: AutocompleteOption) => {
      const input = inputRef.current;
      const snapshot = input?.getInputSnapshot();
      // The clicked suggestion takes focus. Restore it before applying the edit.
      input?.focus();
      selectOption(option, snapshot);
    },
    [selectOption, inputRef],
  );
  return (
    <ComposerAutocomplete
      visible={autocomplete.isVisible && isShown}
      options={autocomplete.options}
      selectedIndex={autocomplete.selectedIndex}
      onSelect={onSelect}
      status={autocomplete.status}
    />
  );
}

function ComposerAutocompleteBinding({
  targetKey,
  needed,
  ...rest
}: React.ComponentProps<typeof ComposerAutocompleteBindingInner> & {
  targetKey: string;
  needed: boolean;
}) {
  return (
    <AfterWorkspaceSwitch key={targetKey} needed={needed}>
      <ComposerAutocompleteBindingInner {...rest} />
    </AfterWorkspaceSwitch>
  );
}

function ComposerForgeBindingInner({
  text,
  configuration,
  ref,
  onResolvingChange,
}: {
  text: ComposerTextSource;
  configuration: Omit<Parameters<typeof useComposerForgeAutoAttach>[0], "text" | "remoteUrl">;
  ref: React.Ref<ReturnType<typeof useComposerForgeAutoAttach>>;
  onResolvingChange: (resolving: boolean) => void;
}) {
  const checkoutStatusQuery = useCheckoutStatusQuery({
    serverId: configuration.serverId,
    cwd: configuration.cwd,
  });
  const value = useSyncExternalStore(text.subscribe, text.getSnapshot, text.getSnapshot);
  const binding = useComposerForgeAutoAttach({
    ...configuration,
    remoteUrl: resolveCheckoutRemoteUrl(checkoutStatusQuery.status),
    text: value,
  });
  useImperativeHandle(ref, () => binding, [binding]);
  const lastReportedRef = useRef(false);
  useEffect(() => {
    if (lastReportedRef.current === binding.isResolving) return;
    lastReportedRef.current = binding.isResolving;
    onResolvingChange(binding.isResolving);
  }, [binding.isResolving, onResolvingChange]);
  return null;
}

function ComposerForgeBinding({
  targetKey,
  needed,
  ...rest
}: React.ComponentProps<typeof ComposerForgeBindingInner> & {
  targetKey: string;
  needed: boolean;
}) {
  return (
    <AfterWorkspaceSwitch key={targetKey} needed={needed}>
      <ComposerForgeBindingInner {...rest} />
    </AfterWorkspaceSwitch>
  );
}

function ComposerGithubPickerHostInner({
  client,
  serverId,
  cwd,
  isConnected,
  supportsForgeSearch,
  searchQuery,
  selectedAttachments,
  hasGithubAttachment,
  open,
  anchorRef,
  onOpenChange,
  onSearchQueryChange,
  onToggleItem,
}: {
  client: ReturnType<typeof useHostRuntimeClient>;
  serverId: string;
  cwd: string;
  isConnected: boolean;
  supportsForgeSearch: boolean;
  searchQuery: string;
  selectedAttachments: ComposerAttachment[];
  hasGithubAttachment: boolean;
  open: boolean;
  anchorRef: React.RefObject<View | null>;
  onOpenChange: (open: boolean) => void;
  onSearchQueryChange: (query: string) => void;
  onToggleItem: (item: ForgeSearchItem) => void;
}) {
  const { t } = useTranslation();
  // Composer stays mounted for each focused agent, so avoid a forge CLI call
  // until the forge-specific picker or attachment presentation is visible.
  const { forge } = useCheckoutPrStatusQuery({
    serverId,
    cwd,
    enabled: isConnected && cwd.trim().length > 0 && (open || hasGithubAttachment),
  });
  const forgePresentation = useMemo(() => getForgePresentation(forge), [forge]);
  const githubSearchQueryTrimmed = searchQuery.trim();
  const githubSearchResultsQuery = useForgeSearchQuery({
    client,
    serverId,
    cwd,
    query: githubSearchQueryTrimmed,
    supportsForgeSearch,
    enabled: resolveGithubSearchEnabled(open, isConnected, cwd),
  });
  const githubSearchItemsRaw = githubSearchResultsQuery.isPlaceholderData
    ? undefined
    : githubSearchResultsQuery.data?.items;
  const githubSearchItems = useMemo(() => githubSearchItemsRaw ?? [], [githubSearchItemsRaw]);
  const githubEmptyText = githubSearchResultsQuery.isFetching
    ? t("composer.github.searching")
    : t("composer.github.noResults");

  return (
    <ComposerGithubPicker
      items={githubSearchItems}
      searchQuery={searchQuery}
      searchPending={
        githubSearchResultsQuery.isPlaceholderData || githubSearchResultsQuery.isFetching
      }
      emptyText={githubEmptyText}
      selectedAttachments={selectedAttachments}
      open={open}
      anchorRef={anchorRef}
      changeRequestContext={forgePresentation.changeRequestContext}
      onOpenChange={onOpenChange}
      onSearchQueryChange={onSearchQueryChange}
      onToggleItem={onToggleItem}
    />
  );
}

function ComposerGithubPickerHost({
  targetKey,
  open,
  hasGithubAttachment,
  ...rest
}: React.ComponentProps<typeof ComposerGithubPickerHostInner> & { targetKey: string }) {
  return (
    <AfterWorkspaceSwitch key={targetKey} needed={open || hasGithubAttachment}>
      <ComposerGithubPickerHostInner
        open={open}
        hasGithubAttachment={hasGithubAttachment}
        {...rest}
      />
    </AfterWorkspaceSwitch>
  );
}

interface ComposerCancelButtonProps {
  discGlyphSize: number;
  cancelButtonStyle: (state: PressableStateCallbackType) => object[];
  handleCancelAgent: () => void;
  isCancellingAgent: boolean;
  agentInterruptKeys: ReturnType<typeof useShortcutKeys>;
  t: TFunction;
}

function ComposerCancelButton({
  discGlyphSize,
  cancelButtonStyle,
  handleCancelAgent,
  isCancellingAgent,
  agentInterruptKeys,
  t,
}: ComposerCancelButtonProps) {
  const accessibilityLabel = isCancellingAgent
    ? t("composer.cancel.cancelingAgent")
    : t("composer.cancel.stopAgent");
  const icon = isCancellingAgent ? (
    <LoadingSpinner size="small" color="white" />
  ) : (
    <Square size={discGlyphSize} color="white" fill="white" />
  );
  const shortcutNode = agentInterruptKeys ? <Shortcut chord={agentInterruptKeys} /> : null;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={handleCancelAgent}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        style={cancelButtonStyle}
      >
        <View style={styles.cancelButtonDisc}>{icon}</View>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>{t("composer.cancel.interrupt")}</Text>
          {shortcutNode}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

interface ComposerVoiceModeButtonProps {
  glyph: ToolbarGlyph;
  handleToggleRealtimeVoice: () => void;
  disabled: boolean;
  isVoiceSwitching: boolean;
  realtimeVoiceButtonStyle: (
    state: PressableStateCallbackType & { hovered?: boolean },
  ) => (object | undefined)[];
  voiceToggleKeys: ReturnType<typeof useShortcutKeys>;
  t: TFunction;
}

function ComposerVoiceModeButton({
  glyph,
  handleToggleRealtimeVoice,
  disabled,
  isVoiceSwitching,
  realtimeVoiceButtonStyle,
  voiceToggleKeys,
  t,
}: ComposerVoiceModeButtonProps) {
  const shortcutNode = voiceToggleKeys ? <Shortcut chord={voiceToggleKeys} /> : null;
  const renderTriggerContent = useCallback(
    ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => {
      const colorMapping =
        toolbarGlyphTone(glyph, Boolean(hovered)) === "foreground"
          ? iconForegroundMapping
          : iconForegroundMutedMapping;
      return (
        <View style={styles.voiceModeDisc}>
          {isVoiceSwitching ? (
            <LoadingSpinner size="small" color="white" />
          ) : (
            <ThemedAudioLines
              size={glyph.size}
              strokeWidth={glyph.strokeWidth}
              uniProps={colorMapping}
            />
          )}
        </View>
      );
    },
    [glyph, isVoiceSwitching],
  );
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={handleToggleRealtimeVoice}
        disabled={disabled}
        accessibilityLabel={t("composer.voice.enableVoiceMode")}
        accessibilityRole="button"
        style={realtimeVoiceButtonStyle}
      >
        {renderTriggerContent}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>{t("composer.voice.voiceMode")}</Text>
          {shortcutNode}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

// A plugin modal can refuse to close; the request then tries the cursor anyway and settles.
const OVERLAY_CLOSE_TIMEOUT_MS = 1_000;

function closedWithin(closed: Promise<void>, timeoutMs: number): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<void>((resolve) => {
    timeout = setTimeout(resolve, timeoutMs);
  });
  return Promise.race([closed, expired]).finally(() => clearTimeout(timeout));
}

/** Only the agent list can cover a screen outside a workspace: the Explorer lives in the workspace. */
function isMobilePanelCoveringHost(target: MobilePanelView, host: PaneHost | null): boolean {
  if (target === "agent-list") return true;
  if (host === null) return false;
  return target !== (host === "explorer" ? "file-explorer" : "agent");
}

export function Composer({ isPaneFocused, ...props }: ComposerProps) {
  // A compact overlay panel (agent list, explorer) covers the pane without taking its
  // focus. The composer gives up input from the moment the user asks for the panel,
  // not when its motion settles, so the exit action and autocomplete never race it.
  // Pane focus stays put, so the keyboard the panel dismisses is a blur in the
  // user's own pane: closing the panel does not bring focus back.
  const isCompact = useIsCompactFormFactor();
  const paneHost = usePaneHost();
  const mobilePanelTarget = usePanelStore(selectPresentedMobilePanel);
  const coveredByOverlayPanel = isCompact && isMobilePanelCoveringHost(mobilePanelTarget, paneHost);
  // Search from the sidebar uses the center pane as its context.
  const commandCenterPanel = mobilePanelTarget === "agent-list" ? "agent" : mobilePanelTarget;
  const coveredForCommandCenter =
    isCompact && isMobilePanelCoveringHost(commandCenterPanel, paneHost);
  // Desktop Settings covers the workspace, which stays mounted beneath it.
  const coveredBySettings = useSettingsCoversWorkspace();
  const isActiveComposer = isPaneFocused && !coveredByOverlayPanel && !coveredBySettings;
  return (
    <ComposerKeyboardScopeProvider
      isPaneFocused={isPaneFocused}
      isActiveComposer={isActiveComposer}
      isCommandCenterTarget={isPaneFocused && !coveredForCommandCenter}
    >
      <OverlayDismissalScope>
        <RenderProfile id="ComposerContent">
          <ComposerContent {...props} />
        </RenderProfile>
      </OverlayDismissalScope>
    </ComposerKeyboardScopeProvider>
  );
}

type ComposerContentProps = Omit<ComposerProps, "isPaneFocused">;

const ComposerContent = memo(ComposerContentImpl);

// oxlint-disable-next-line complexity
function ComposerContentImpl({
  agentId,
  dictationTarget,
  serverId,
  workspaceId,
  onSubmitMessage,
  onClientSlashCommand,
  hasExternalContent = false,
  allowEmptySubmit: ownerAllowsEmptySubmit = false,
  submitButtonAccessibilityLabel,
  submitButtonTestID,
  submitIcon = "arrow",
  isSubmitLoading = false,
  isSubmitBlocked = false,
  waitForForgeAutoAttachOnSubmit = false,
  submitBehavior = "clear",
  blurOnSubmit = false,
  textSource,
  onChangeText,
  onReplaceText,
  onReturnDraft,
  onKeepDraft,
  textReplacement,
  attachments,
  attachmentScopeKeys = EMPTY_ATTACHMENT_SCOPE_KEYS,
  onOpenWorkspaceAttachment,
  onChangeAttachments,
  onForgeChangeRequestDetected,
  onForgeChangeRequestAutoAttach,
  cwd,
  getDraftRevision,
  clearDraft,
  autoFocus = false,
  autoFocusKey,
  onFocusInput,
  commandDraft,
  onMessageSent,
  onPageChat,
  onComposerHeightChange,
  onAttentionInputFocus,
  onAttentionPromptSend,
  agentControls,
  inputWrapperStyle,
  isCompactLayout: isCompactLayoutOverride,
  inputMode = "chat",
  editingSession: providedEditingSession,
  error: externalError,
  readOnly = false,
  submitLabel,
  placeholder,
  namesSubagent = false,
  topAccessory,
  pinnedCards,
  onStartVoiceChat,
  isStartVoiceChatDisabled = false,
}: ComposerContentProps) {
  const mode = resolveComposerInputMode(inputMode);
  const { t } = useTranslation();
  // The composer stays mounted while its agent changes, so whatever it holds for one agent is
  // keyed by this, and async work started for an earlier one must not reach the current one.
  const targetKey = buildComposerTargetKey(serverId, agentId);
  const isTargetShown = useCommittedKeyGuard(targetKey);
  const [sendFailure, setSendFailure] = useKeyedState<SendFailure | null>(targetKey, null);
  const reloadFailure = useReloadFailure(serverId, agentId);
  // Whatever the composer reports next, a send starting included, replaces what Reload agent said.
  const setSendError = useCallback(
    (message: string | null, send?: Omit<SendFailure, "message">) => {
      clearReloadFailure(serverId, agentId);
      setSendFailure(message ? { message, ...send } : null);
    },
    [agentId, serverId, setSendFailure],
  );
  /** The message of the last send the to-send list did not take. */
  const directSendIdRef = useRef<string | null>(null);
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supportsAgentFork = useHostFeature(serverId, "agentFork");
  const sayHostAway = useSayHostAway(serverId);
  const toast = useToast();
  const toastErrorRef = useRef(toast.error);
  toastErrorRef.current = toast.error;
  const lastDockHeightRef = useRef<number | null>(null);
  const voice = useVoiceOptional();
  const voiceToggleKeys = useShortcutKeys("paseo/message-input.voice-toggle");
  const agentInterruptKeys = useShortcutKeys("paseo/agent.interrupt");
  const isDictationReady = useIsDictationReady({
    serverId,
  });

  const { settings: appSettings } = useAppSettings();

  const agentState = useSessionStore(useShallow(buildAgentStateSelector(serverId, agentId)));
  // A draft composer's key is not an agent id; the daemon only gets one for a real chat.
  const isAgentChat = useSessionStore(
    (state) => state.sessions[serverId]?.agents?.has(agentId) === true,
  );
  // New workspace gives its chat and its terminal prompt one id, but each keeps its own recording.
  const keptComposerKey = inputMode === "chat" ? agentId : `${agentId}:${inputMode}`;
  const keptDictationTarget = useMemo<DictationTarget>(
    () => ({
      ...dictationTarget,
      agentId: isAgentChat ? agentId : undefined,
      keep: { key: keptDictationKey(serverId, keptComposerKey), serverId },
    }),
    [agentId, dictationTarget, isAgentChat, keptComposerKey, serverId],
  );
  const supportsProviderSwitching = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerSwitching === true,
  );
  const rawStagedSwitch = useStagedProviderSwitch(serverId, agentId);
  const isStagedSwitchInFlight = useIsStagedProviderSwitchInFlight(serverId, agentId);
  const failedStartupSettings = useFailedStartupSettings(serverId, agentId);
  const stagedSwitch =
    supportsProviderSwitching &&
    rawStagedSwitch &&
    agentState.provider &&
    rawStagedSwitch.provider !== agentState.provider
      ? rawStagedSwitch
      : null;
  // Finished runs that wait on the chat are something to send. A provider switch takes them along,
  // but an older host would send it empty, so with one staged the message needs words.
  const hasWaitingRuns = useWaitingRunResults(serverId, agentId).length > 0;
  // A message on its way takes them along, so nothing is left for an empty one.
  const isSending = useOutboxStore((state) => selectIsSending(state, { serverId, agentId }));
  const sendsRunsAlone =
    useHostFeature(serverId, "runResultAdd") && hasWaitingRuns && !stagedSwitch && !isSending;
  const allowEmptySubmit = ownerAllowsEmptySubmit || sendsRunsAlone;
  const { entries: providerSnapshotEntries } = useProvidersSnapshot(serverId, { cwd });
  const stagedProviderLabel = stagedSwitch
    ? resolveProviderLabel(stagedSwitch.provider, providerSnapshotEntries)
    : null;

  useEffect(() => {
    if (
      rawStagedSwitch &&
      agentState.provider &&
      rawStagedSwitch.provider === agentState.provider &&
      !isStagedProviderSwitchInFlight(serverId, agentId)
    ) {
      clearStagedProviderSwitch(serverId, agentId);
    }
  }, [agentId, agentState.provider, rawStagedSwitch, serverId]);

  const handleCancelStagedSwitch = useCallback(() => {
    clearStagedProviderSwitch(serverId, agentId);
    // Dropping the staged provider is not a new report, so what Reload agent said stays.
    setSendFailure(null);
  }, [agentId, serverId, setSendFailure]);

  const handleRetryFailedStartupSettings = useCallback(() => {
    void getHostRuntimeStore().recoverFailedStartupSettings(serverId, agentId, "retry");
  }, [agentId, serverId]);

  const handleDismissFailedStartupSettings = useCallback(() => {
    void getHostRuntimeStore().recoverFailedStartupSettings(serverId, agentId, "discard");
  }, [agentId, serverId]);

  const dismissSendError = useCallback(() => setSendError(null), [setSendError]);

  const isCompactFormFactor = useIsCompactFormFactor();
  const { width: viewportWidth, fontScale } = useViewportSnapshot();
  const isCompactLayout = resolveCompactLayout({
    override: isCompactLayoutOverride,
    formFactor: isCompactFormFactor,
    viewportWidth,
  });
  const controlSizing = controlSizingForLayout(isCompactFormFactor);
  const toolbarGlyph = toolbarGlyphsFor(controlSizing).icon;
  const discGlyphSize = TOOLBAR_DISC_GLYPH_SIZES[controlSizing];
  const isDesktopWebBreakpoint = resolveIsDesktopWebBreakpoint(isCompactFormFactor);
  const { finePointer: hasFinePointer } = usePointerCapabilities();
  const isDesktopLayout = resolveIsDesktopWebBreakpoint(isCompactLayout);
  const recipient = useSubagentRecipient(serverId, agentId, namesSubagent);
  const messagePlaceholder = resolveMessagePlaceholder(
    inputMode,
    isDesktopLayout,
    t,
    placeholder,
    viewportWidth,
    appSettings.contentFontSize * fontScale,
    recipient,
  );
  const setUserInput = onChangeText;
  const workspaceAttachments = useWorkspaceAttachmentsForScopes(attachmentScopeKeys);
  const {
    selectedAttachments,
    buildOutgoingAttachments,
    removeAttachment,
    openAttachment,
    beginSubmit,
    completeSubmit,
    resetSuppression,
  } = composerWorkspaceAttachment.useBinding({
    // What is left out of the next message is a choice about this workspace's attachments.
    scopeKey: parseWorkspaceRef({ serverId, workspaceId })?.key ?? serverId,
    normalAttachments: attachments,
    workspaceAttachments,
    onOpenWorkspaceAttachment,
  });
  const setSelectedAttachments = onChangeAttachments;
  const queryClient = useQueryClient();
  const supportsForgeSearch = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.forgeSearch === true,
  );
  const forgeAutoAttachRef = useRef<ReturnType<typeof useComposerForgeAutoAttach>>(null);
  const [isForgeResolving, setIsForgeResolving] = useKeyedState(targetKey, false);
  const forgeConfiguration = useMemo(
    () => ({
      // A mode without attachments sends text as written, so links stay text.
      enabled: mode.showAttachments,
      attachments,
      client,
      isConnected,
      serverId,
      cwd,
      supportsForgeSearch,
      setAttachments: setSelectedAttachments,
      onChangeRequestDetected: onForgeChangeRequestDetected,
      onChangeRequestAdded: onForgeChangeRequestAutoAttach,
    }),
    [
      mode.showAttachments,
      attachments,
      client,
      isConnected,
      serverId,
      cwd,
      supportsForgeSearch,
      setSelectedAttachments,
      onForgeChangeRequestDetected,
      onForgeChangeRequestAutoAttach,
    ],
  );
  const hasLiveDraftText = useSyncExternalStore(
    textSource.subscribe,
    () => textSource.getSnapshot().trim().length > 0,
    () => textSource.getSnapshot().trim().length > 0,
  );
  const [isInputFocused, setIsInputFocused] = useKeyedState(targetKey, false);
  const cursor = useKeyedObject(targetKey, createCursorStore);
  const cursorPublication = useMemo(
    () => new AfterPaintPublication<number>((position) => cursor.setState(position)),
    [cursor],
  );
  useEffect(() => () => cursorPublication.cancel(), [cursorPublication]);
  const autocompleteRef = useRef<ComposerAutocompleteHandle>(null);
  const recall = useKeyedObject(targetKey, createRecall);
  const returnedWords = useKeyedObject(targetKey, createReturnedWords);
  // Sends, uploads and pastes outlive a switch, so each is tracked under the target that began it.
  const [processingTargets, setProcessingTargets] = useState<ReadonlySet<string>>(() => new Set());
  const isProcessing = processingTargets.has(targetKey);
  const setIsProcessing = useCallback(
    (processing: boolean) => {
      setProcessingTargets((current) => {
        const next = new Set(current);
        if (processing) next.add(targetKey);
        else next.delete(targetKey);
        return next;
      });
    },
    [targetKey],
  );
  const [uploads, setUploads] = useState<PendingFileAttachment[]>([]);
  const pendingFiles = useMemo(
    () => uploads.filter((upload) => upload.targetKey === targetKey),
    [targetKey, uploads],
  );
  const nextPendingFileId = useRef(0);
  const isUploadingFile = pendingFiles.length > 0;
  const [attachingImageTargets, setAttachingImageTargets] = useState<readonly string[]>([]);
  const isAttachingImages = attachingImageTargets.includes(targetKey);
  const attachFailures = useRef(0);
  const finishWord = useCallback(async (pressedAt: number) => {
    const input = messageInputRef.current;
    const heard = input?.finishWord(pressedAt);
    // iOS settles the last word only as the box loses its focus.
    if (heard && Platform.OS === "ios") input?.blur();
    await heard;
  }, []);
  const editingSession = useComposerEditingSession(inputMode, providedEditingSession);
  const isFullscreen = useComposerFullscreen(editingSession);
  const trayOccupied = selectedAttachments.length > 0 || isUploadingFile || isAttachingImages;
  useLayoutEffect(() => {
    editingSession.setAttachmentTrayOccupied(trayOccupied);
    return () => editingSession.setAttachmentTrayOccupied(false);
  }, [editingSession, trayOccupied]);
  const [isGithubPickerOpen, setIsGithubPickerOpen] = useKeyedState(targetKey, false);
  const [githubSearchQuery, setGithubSearchQuery] = useKeyedState(targetKey, "");
  const [lightboxMetadata, setLightboxMetadata] = useKeyedState<AttachmentMetadata | null>(
    targetKey,
    null,
  );
  const {
    editingPhoto,
    setEditingPhoto,
    sendOriginalImages,
    setSendOriginalImages,
    editedMessageAhead,
    setEditedMessageAhead,
  } = useChatChoices(targetKey);
  const isEditingQueuedMessage = editedMessageAhead !== null;
  const stopEditingQueued = useCallback(() => setEditedMessageAhead(null), [setEditedMessageAhead]);
  const { move: moveToParent, isWaiting: isMovingToParent } = useMoveToParent({
    serverId,
    agentId,
    workspaceId: workspaceId ?? null,
    cwd,
    recipient,
    attachments: selectedAttachments,
    isAttaching: isUploadingFile || isAttachingImages,
    attachFailures,
    dictationKey: dictationTarget.key,
    finishWord,
    onMoved: stopEditingQueued,
  });
  const recipientLine = useMemo(
    () =>
      recipient ? (
        <SubagentRecipientLine
          recipient={recipient}
          isMoving={isMovingToParent}
          onMove={moveToParent}
        />
      ) : null,
    [isMovingToParent, moveToParent, recipient],
  );

  const attachButtonRef = useRef<View | null>(null);
  const messageInputRef = useRef<MessageInputRef>(null);
  const pluginAttachments = usePluginAttachmentPicker({
    serverId,
    targetKey,
    attachments,
    onChangeAttachments: setSelectedAttachments,
    anchorRef: attachButtonRef,
  });
  const installedPluginClientSlashCommands = useComposerPluginCommands({
    serverId,
    workspaceId,
    agentId,
  });
  // One switch for every client-side command, built-in or plugin, on the send and queue paths.
  const handlesClientCommands = mode.runsClientCommands;
  const pluginClientSlashCommands = handlesClientCommands
    ? installedPluginClientSlashCommands
    : NO_PLUGIN_CLIENT_SLASH_COMMANDS;
  const isComposerLocked = resolveIsComposerLocked(submitBehavior, isSubmitLoading);
  // Re-renders only when the draft gains or loses a `/` that could be a command.
  const draftHasCommandCandidate = useSyncExternalStore(
    textSource.subscribe,
    () => hasPromptCommandCandidate(textSource.getSnapshot()),
    () => hasPromptCommandCandidate(textSource.getSnapshot()),
  );
  const promptLanguage = useComposerPromptLanguage({
    serverId,
    agentId,
    draft: commandDraft,
    pluginClientSlashCommands,
    // Native shows no pills, so its menu loads the commands it needs on its own.
    listCommands: !isNative && mode.showAutocomplete && draftHasCommandCandidate,
  });
  // Pills are part of the same affordance as the menu: a prompt sent as written shows none.
  const prompt = mode.showAutocomplete ? promptLanguage : undefined;

  // The input shows whichever target is current. Work asked for an earlier one finds no input, so
  // a failed send putting its text back reaches that target's draft alone.
  const boundInput = useCallback(
    () => (isTargetShown() ? messageInputRef.current : null),
    [isTargetShown],
  );
  const replaceUserInput = useCallback(
    (text: string, selection?: PromptSelection, options?: PromptReplaceOptions) => {
      returnedWords.forget();
      const input = boundInput();
      if (input) {
        input.replaceText(text, selection, options);
        return;
      }
      onReplaceText(text);
    },
    [boundInput, onReplaceText, returnedWords],
  );

  const returnToDraft = useCallback(
    (returned: DraftInput & { spoken?: boolean }) => {
      onReturnDraft?.({ text: returned.text, attachments: returned.attachments });
      if (returned.spoken && returned.text) boundInput()?.markSpoken();
    },
    [boundInput, onReturnDraft],
  );

  /** A message comes back on its own, so he may be typing the next one at that moment. */
  const returnUnsent = useCallback(
    (returned: DraftInput & { spoken: boolean }) => {
      const input = boundInput();
      const held = input?.getText().trim() ?? "";
      returnToDraft(returned);
      if (!input) return;
      returnedWords.cameBack({ words: returned.text, held, shown: textSource.getSnapshot() });
    },
    [boundInput, returnToDraft, returnedWords, textSource],
  );

  const insertUserInput = useCallback(
    (text: string) => {
      const input = boundInput();
      if (!input) {
        onReplaceText(textSource.getSnapshot() + text);
        return;
      }
      const inserted = insertAtSelection(input.getInputSnapshot(), text);
      input.replaceText(inserted.text, inserted.selection);
    },
    [boundInput, onReplaceText, textSource],
  );
  const isInputLive = useIsInputLive(messageInputRef);
  const isPanelActive = useRetainedPanelActive();
  const { isActiveComposer, reportInputFocus } = useComposerKeyboardScope();
  const inputRevealed = isPanelActive && isActiveComposer;
  const isActiveComposerRef = useRef(isActiveComposer);
  isActiveComposerRef.current = isActiveComposer;
  const isInputRevealed = useCallback(
    () => isInputLive() && isActiveComposerRef.current,
    [isInputLive],
  );
  const dismissOverlays = useDismissOverlays();
  const latestFocusRef = useRef<Promise<void> | null>(null);
  const takeInputFocus = useCallback(
    (options?: ComposerFocusOptions) => {
      const isFocused = () => boundInput()?.isFocused() ?? false;
      const place = () => {
        boundInput()?.focus();
        if (options?.selection) boundInput()?.setSelection(options.selection);
      };
      // The sheets, menus and modals this composer opened would otherwise cover the cursor, or take
      // focus back as they close.
      const request: Promise<void> = closedWithin(dismissOverlays(), OVERLAY_CLOSE_TIMEOUT_MS).then(
        () => {
          // A newer request decides where the cursor goes, and this one ends with it.
          const latest = latestFocusRef.current;
          if (latest && latest !== request) return latest;
          if (isNative) {
            place();
            // A native input refuses focus without saying so, such as while dictation holds it.
            if (!isFocused()) throw new Error("The composer input could not take focus.");
            return;
          }
          return new Promise<void>((resolve, reject) => {
            focusWithRetries({
              focus: place,
              isFocused,
              onSuccess: resolve,
              onTimeout: () => reject(new Error("The composer input could not take focus.")),
            });
          });
        },
      );
      latestFocusRef.current = request;
      return request;
    },
    [boundInput, dismissOverlays],
  );
  const isComposerLockedRef = useRef(isComposerLocked);
  isComposerLockedRef.current = isComposerLocked;
  const composerInput = useMemo<ComposerInput>(
    () => ({
      locked: isComposerLocked,
      isLocked: () => isComposerLockedRef.current,
      isLive: isInputLive,
      revealed: inputRevealed,
      isRevealed: isInputRevealed,
      isFocused: () => messageInputRef.current?.isFocused() ?? false,
      focus: takeInputFocus,
      textSource,
      setText: replaceUserInput,
      insertText: insertUserInput,
      markSpoken: () => boundInput()?.markSpoken(),
      attachments,
      changeAttachments: setSelectedAttachments,
    }),
    [
      attachments,
      boundInput,
      inputRevealed,
      insertUserInput,
      isComposerLocked,
      isInputLive,
      isInputRevealed,
      replaceUserInput,
      setSelectedAttachments,
      takeInputFocus,
      textSource,
    ],
  );

  const runClientSlashCommand = useCallback(
    (command: ClientSlashCommand, args = ""): boolean => {
      if (!handlesClientCommands) return false;
      if (command.execution !== "immediate" || !onClientSlashCommand) {
        return false;
      }

      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      clearDraft("sent");
      replaceUserInput("");
      setSelectedAttachments([]);
      resetSuppression();
      setSendError(null);
      setIsProcessing(true);
      const runCommand = async () => {
        // A side question stands apart; the others end or copy the chat, so they come after what
        // he sent before. One of those that came back needs him first.
        if (command.kind !== "side-topic") {
          const ended = await whenEarlierSendsEnd(serverId, agentId);
          const cameBack = selectReturnedEntries(useOutboxStore.getState(), { serverId, agentId });
          if (!ended || cameBack.some((entry) => !entry.questionIds)) {
            handBackWords({
              serverId,
              agentId,
              text: `/${command.name} ${args}`.trim(),
              failure: ended ? "" : t("codeRun.hostOffline"),
            });
            return;
          }
        }
        await onClientSlashCommand(command, args);
      };
      void runCommand()
        .catch((error) => {
          console.error("[Composer] Failed to run client slash command:", error);
          setSendError(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          setIsProcessing(false);
        });
      return true;
    },
    [
      agentId,
      blurOnSubmit,
      clearDraft,
      handlesClientCommands,
      onClientSlashCommand,
      resetSuppression,
      setSelectedAttachments,
      replaceUserInput,
      serverId,
      setIsProcessing,
      setSendError,
      t,
    ],
  );

  const runPluginClientSlashCommand = useCallback(
    (
      resolved: { command: (typeof pluginClientSlashCommands)[number]; args: string },
      hasAttachments: boolean,
    ) => {
      if (hasAttachments) {
        setSendError(
          t("composer.errors.removePluginCommandAttachments", { command: resolved.command.name }),
        );
        return;
      }
      if (blurOnSubmit) messageInputRef.current?.blur();
      clearDraft("sent");
      replaceUserInput("");
      setSelectedAttachments([]);
      resetSuppression();
      setSendError(null);
      executePluginClientSlashCommand({
        command: resolved.command,
        args: resolved.args,
        onError(error) {
          console.error("[Composer] Failed to run plugin client slash command:", error);
          toastErrorRef.current(error instanceof Error ? error.message : String(error));
        },
      });
    },
    [
      blurOnSubmit,
      clearDraft,
      replaceUserInput,
      resetSuppression,
      setSelectedAttachments,
      setSendError,
      t,
    ],
  );

  /** Runs `text` as a client command when it is one; false sends it to the agent. */
  const runComposerClientCommand = useCallback(
    (text: string, hasAttachments: boolean): boolean => {
      const clientSlashCommand = resolveClientSlashCommand({
        text,
        hasAttachments,
        supportsAgentFork,
      });
      if (
        clientSlashCommand &&
        runClientSlashCommand(clientSlashCommand, clientSlashCommandArgument(text))
      ) {
        return true;
      }
      const pluginSlashCommand = resolvePluginClientSlashCommand({
        text,
        commands: pluginClientSlashCommands,
      });
      if (!pluginSlashCommand) return false;
      runPluginClientSlashCommand(pluginSlashCommand, hasAttachments);
      return true;
    },
    [
      pluginClientSlashCommands,
      runClientSlashCommand,
      runPluginClientSlashCommand,
      supportsAgentFork,
    ],
  );

  const { pickImages, takePhoto } = useImageAttachmentPicker();
  const { pickFiles } = useFilePicker();
  const agentIdRef = useRef(agentId);
  const sendAgentMessageRef = useRef<
    | ((
        agentId: string,
        text: string,
        attachments: ComposerAttachment[],
        activeTurnBehavior: "interrupt" | "steer",
        spoken: boolean,
        letGo: () => void,
        finalText: Promise<string> | undefined,
      ) => Promise<void>)
    | null
  >(null);
  const onSubmitMessageRef = useRef(onSubmitMessage);

  // COMPAT(inlineAttachmentRefs): older hosts do not label attachments, so their drafts get no
  // inline tokens.
  const inlineRefsEnabled = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.inlineAttachmentRefs === true,
  );
  // Picks and pastes finish asynchronously; numbering reads the latest list, not a render's.
  const latestAttachmentsRef = useRef(attachments);
  latestAttachmentsRef.current = attachments;

  const appendAttachments = useCallback(
    (added: UserComposerAttachment[]) => {
      // The list and the input below belong to the chat on screen now, so these go in the draft.
      if (!isTargetShown()) {
        const labels = inlineRefsEnabled ? [...inlineRefLabels(added).values()] : [];
        const text = labels.map((label) => `[${label}]`).join(" ");
        if (onReturnDraft) onReturnDraft({ text, attachments: added }, "below");
        else setSelectedAttachments((prev) => [...prev, ...added]);
        return;
      }
      const before = latestAttachmentsRef.current;
      const after = [...before, ...added];
      const input = messageInputRef.current;
      if (inlineRefsEnabled && input) {
        const labels = inlineRefLabels(after);
        const addedLabels = added.flatMap((_, offset) => labels.get(before.length + offset) ?? []);
        if (addedLabels.length > 0) {
          const next = insertInlineRefTokens({ ...input.getInputSnapshot(), labels: addedLabels });
          input.replaceText(next.text, next.selection);
        }
      }
      latestAttachmentsRef.current = after;
      setSelectedAttachments((prev) => [...prev, ...added]);
    },
    [inlineRefsEnabled, isTargetShown, onReturnDraft, setSelectedAttachments],
  );

  const addImages = useCallback(
    (images: ImageAttachment[]) => {
      recordTap("attach");
      appendAttachments(images.map((metadata) => ({ kind: "image" as const, metadata })));
    },
    [appendAttachments],
  );

  const addFiles = useCallback(
    (files: UserComposerAttachment[]) => {
      recordTap("attach");
      appendAttachments(files);
    },
    [appendAttachments],
  );

  const reconcileTextEdit = useCallback(
    (previous: string, next: string) => {
      const apart = returnedWords.apart(next);
      if (apart !== null) {
        return { text: apart, selection: { start: apart.length, end: apart.length } };
      }
      if (!inlineRefsEnabled) return null;
      const reconciled = reconcileInlineRefEdit({
        previous,
        next,
        attachments: latestAttachmentsRef.current,
      });
      if (!reconciled) return null;
      const kept = new Set(reconciled.attachments);
      const removed = latestAttachmentsRef.current.filter((attachment) => !kept.has(attachment));
      if (removed.length > 0) {
        void deleteAttachments(
          removed.flatMap((attachment) =>
            attachment.kind === "image" ? [attachment.metadata] : [],
          ),
        );
        // The attachment store may hand back copies, so match on ids rather than identity.
        const removedIds = new Set(removed.flatMap((attachment) => inlineRefId(attachment) ?? []));
        const keep = (attachment: ComposerAttachment) => {
          const id = inlineRefId(attachment);
          return id === null || !removedIds.has(id);
        };
        latestAttachmentsRef.current = latestAttachmentsRef.current.filter(keep);
        setSelectedAttachments((prev) => prev.filter(keep));
      }
      return { text: reconciled.text, selection: reconciled.selection };
    },
    [inlineRefsEnabled, returnedWords, setSelectedAttachments],
  );

  const focusInput = useCallback(() => {
    if (isNative) return;
    focusWithRetries({
      focus: () => messageInputRef.current?.focus(),
      isFocused: () => messageInputRef.current?.isFocused() ?? false,
    });
  }, []);

  const handleImagesDropped = useCallback(
    (images: ImageAttachment[]) => {
      if (images.length === 0) return;
      addImages(images);
      focusInput();
    },
    [addImages, focusInput],
  );

  const handleWorkspaceFileDropped = useCallback(
    (attachment: WorkspaceFileComposerAttachment) => {
      setSelectedAttachments((current) => appendWorkspaceFileAttachment(current, attachment));
      focusInput();
    },
    [focusInput, setSelectedAttachments],
  );

  useEffect(() => {
    onFocusInput?.(focusInput);
  }, [focusInput, onFocusInput]);

  // The error line shows only in the chat it belongs to, and he may be reading another one by now.
  const reportFailureOffScreen = useCallback(() => {
    if (!isAgentChat || (boundInput() !== null && isInputLive())) return;
    const chat =
      useSessionStore.getState().sessions[serverId]?.agents?.get(agentId)?.title ??
      t("composer.sendInBackground.untitledChat");
    toastErrorRef.current(t("composer.errors.sendFailedInOtherChat", { chat }));
  }, [agentId, boundInput, isAgentChat, isInputLive, serverId, t]);

  /** The box as the to-send list sees it, for one send. */
  const createSendingBox = useCallback(
    (letGo: () => void): SendingBox => ({
      onListed: letGo,
      onReturned: (error) => {
        console.error("[Composer] Failed to send message:", error);
        reportFailureOffScreen();
      },
    }),
    [reportFailureOffScreen],
  );

  const sendNowBehavior = resolveSendNowBehavior(appSettings);
  const submitMessage = useCallback(
    async (
      text: string,
      submitAttachments: ComposerAttachment[],
      activeTurnBehavior: ActiveTurnBehavior = sendNowBehavior,
      spoken: boolean,
      letGo: () => void,
      finalText: Promise<string> | undefined,
    ) => {
      onMessageSent?.();
      // A parent-managed submit (new chat, new workspace, terminal launch) gets the words as
      // typed plus the spoken mark: its text may also become a title, a branch or a command, so
      // only the parent knows which part reaches the agent.
      if (onSubmitMessageRef.current) {
        await onSubmitMessageRef.current({
          text,
          attachments: submitAttachments,
          cwd,
          spoken,
        });
        return;
      }
      if (!sendAgentMessageRef.current) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      await sendAgentMessageRef.current(
        agentIdRef.current,
        text,
        submitAttachments,
        activeTurnBehavior,
        spoken,
        letGo,
        finalText,
      );
    },
    [sendNowBehavior, cwd, onMessageSent, t],
  );

  // Send, Queue and Stop read these, so they move in the same commit as the composer's agent.
  useLayoutEffect(() => {
    agentIdRef.current = agentId;
  }, [agentId]);

  useLayoutEffect(() => {
    sendAgentMessageRef.current = async (
      targetAgentId: string,
      text: string,
      sendAttachments: ComposerAttachment[],
      activeTurnBehavior: "interrupt" | "steer",
      spoken: boolean,
      letGo: () => void,
      finalText: Promise<string> | undefined,
    ) => {
      const { currentProvider, currentModel, stagedProviderSwitch } = captureComposerTarget(
        serverId,
        targetAgentId,
      );
      if (stagedProviderSwitch) {
        beginStagedProviderSwitch(serverId, targetAgentId);
      }
      const messageId = generateMessageId();
      directSendIdRef.current = messageId;
      try {
        await dispatchComposerAgentMessage({
          client,
          messageId,
          agentId: targetAgentId,
          text,
          finalText,
          spoken,
          attachments: sendAttachments,
          attachmentSubmitFormat: resolveComposerAttachmentSubmitFormat({
            supportsForgeAttachments: supportsForgeSearch,
          }),
          runResults: stagedProviderSwitch ? [] : waitingRunMessages(serverId, targetAgentId),
          submission: createMessageSubmissionWriter(serverId),
          checkDelivery: createMessageDeliveryCheck(serverId, targetAgentId),
          resendClient: () => getResendClient(serverId),
          outbox: createComposerOutbox(serverId, targetAgentId, createSendingBox(letGo)),
          currentProvider,
          currentModel,
          stagedProviderSwitch: stagedProviderSwitch?.snapshot,
          waitForAgentArchiveSettled: () =>
            getHostRuntimeStore().whenAgentArchiveSettled(serverId, targetAgentId),
          onProviderSwitchCommitted: async (agent) => {
            if (agent) {
              getHostRuntimeStore().tryAcceptAgentSnapshot(
                serverId,
                normalizeAgentSnapshot(agent, serverId),
              );
            }
            if (stagedProviderSwitch && client) {
              // A failure is kept as failed startup settings, which the error slot renders.
              await settleCommittedProviderSwitch({
                serverId,
                agentId: targetAgentId,
                sentDraft: stagedProviderSwitch,
                committedProvider: agent?.provider ?? null,
                client,
              });
            }
          },
          onProviderSwitchQueued: () => {
            if (stagedProviderSwitch) {
              settleStagedProviderSwitch(serverId, targetAgentId, stagedProviderSwitch);
            }
          },
          activeTurnBehavior,
        });
      } finally {
        if (stagedProviderSwitch) {
          endStagedProviderSwitch(serverId, targetAgentId);
        }
      }
      onAttentionPromptSend?.();
    };
  }, [
    client,
    createSendingBox,
    onAttentionPromptSend,
    serverId,
    setSendError,
    supportsForgeSearch,
  ]);

  useLayoutEffect(() => {
    onSubmitMessageRef.current = onSubmitMessage;
  }, [onSubmitMessage]);

  const hasActiveTurn = useSessionStore(
    (state) => selectAgentTurnPresentation(state.sessions[serverId], agentId).isActive,
  );
  const isCancellingAgent = useSessionStore(
    (state) => selectAgentTurnPresentation(state.sessions[serverId], agentId).isCancelling,
  );
  const isAgentRunning = hasActiveTurn;
  const agentCompacts = useSessionStore((state) =>
    isCompacting(selectCompactingAgent(state.sessions[serverId], agentId)),
  );
  // Queueing behind a permission prompt would strand the message: the turn is
  // parked until the request is answered.
  const hasPendingPermission = useSessionStore((state) => {
    const pendingPermissions = state.sessions[serverId]?.pendingPermissions;
    if (!pendingPermissions) return false;
    for (const permission of pendingPermissions.values()) {
      if (permission.agentId === agentId) return true;
    }
    return false;
  });
  // COMPAT(agentMessageQueue): added in v0.18.2, remove gate after 2027-06-01.
  const supportsQueue = useHostFeatureAvailability(serverId, "agentMessageQueue") === true;
  // COMPAT(agentQueueControls): added in fork v0.18.x, remove gate after 2027-12-04.
  const canMoveQueued = useHostFeature(serverId, "agentQueueControls");
  const activeSendBehavior = resolveActiveSendBehavior(
    isEditingQueuedMessage ? "queue" : appSettings.sendBehavior,
    hasPendingPermission && !isEditingQueuedMessage,
    supportsQueue,
  );
  // The alternate send is a deliberate choice, so a pending permission does not turn its queue
  // into an interrupt: the host holds the message until the turn ends, as upstream's Mod+Enter does.
  const activeAlternateSendBehavior = resolveActiveSendBehavior(
    appSettings.alternateSendBehavior,
    false,
    supportsQueue,
  );
  const hasAgent = agentState.status !== null;
  const queueFlights = useContext(QueueFlightsContext);

  const enqueueMessage = useCallback(
    async (
      text: string,
      queuedAttachments: ComposerAttachment[],
      spoken: boolean,
      activeTurnBehavior: ActiveTurnBehavior | undefined,
      ahead: readonly string[] | null,
      letGo: () => void,
      finalText: Promise<string> | undefined,
    ) => {
      const targetAgentId = agentIdRef.current;
      const { stagedProviderSwitch: sent } = captureComposerTarget(serverId, targetAgentId);
      const messageId = await enqueueComposerAgentMessage({
        client,
        agentId: targetAgentId,
        text,
        finalText,
        spoken,
        attachments: queuedAttachments,
        activeTurnBehavior,
        attachmentSubmitFormat: resolveComposerAttachmentSubmitFormat({
          supportsForgeAttachments: supportsForgeSearch,
        }),
        runResults: sent ? [] : waitingRunMessages(serverId, targetAgentId),
        stagedProviderSwitch: sent?.snapshot,
        checkDelivery: createMessageDeliveryCheck(serverId, targetAgentId),
        resendClient: () => getResendClient(serverId),
        outbox: createComposerOutbox(serverId, targetAgentId, createSendingBox(letGo)),
        waitForAgentArchiveSettled: () =>
          getHostRuntimeStore().whenAgentArchiveSettled(serverId, targetAgentId),
        onShowInQueue: queueFlights?.queued,
        onSendFailed: queueFlights?.failed,
        // The host owns the switch now. A choice made since then stays staged.
        onProviderSwitchQueued: () => {
          if (sent) settleStagedProviderSwitch(serverId, targetAgentId, sent);
        },
      });
      if (!messageId || !ahead || !canMoveQueued || !client) return;
      // The message is safe in the queue by now, so its place is no reason to call the send failed.
      await returnToPlaceInQueue({ client, agentId: targetAgentId, messageId, ahead }).catch(
        (error) => console.warn("[Composer] Failed to move the edited message back", error),
      );
    },
    [canMoveQueued, client, createSendingBox, queueFlights, serverId, supportsForgeSearch],
  );

  const sendMessageWithContent = useCallback(
    async (
      outgoingMessage: string,
      outgoingAttachments: ComposerAttachment[],
      forceSend?: boolean,
      activeTurnBehavior?: ActiveTurnBehavior,
      spoken = false,
      finalText?: Promise<string>,
    ) => {
      setEditedMessageAhead(null);
      directSendIdRef.current = null;
      // The host holds every message while the chat compacts, so it goes straight to the queue
      // instead of showing as a sent bubble first.
      const waitsForCompaction = isCompacting(
        selectCompactingAgent(useSessionStore.getState().sessions[serverId], agentIdRef.current),
      );
      const mustQueue = (stagedSwitch && isAgentRunning) || waitsForCompaction;
      const endKeeping = onKeepDraft?.();
      const result = await submitAgentInput({
        message: outgoingMessage,
        finalMessage: finalText,
        attachments: outgoingAttachments,
        hasExternalContent,
        allowEmptySubmit,
        forceSend: mustQueue ? false : forceSend,
        submitBehavior,
        isAgentRunning: isAgentRunning && supportsQueue,
        // Parent-managed submits are still valid submit paths even when the
        // transport is disconnected, because the parent decides the failure mode.
        canSubmit: Boolean(sendAgentMessageRef.current || onSubmitMessageRef.current),
        queueMessage: async ({ message: queuedText, attachments: queuedAttachments, letGo }) => {
          if (submitBehavior !== "preserve-and-lock") {
            beginSubmit(queuedAttachments);
          }
          await enqueueMessage(
            queuedText,
            queuedAttachments,
            spoken,
            waitsForCompaction ? activeTurnBehavior : undefined,
            editedMessageAhead,
            letGo,
            finalText,
          );
        },
        submitMessage: async ({ message: submitText, attachments: submitAttachments, letGo }) => {
          if (submitBehavior !== "preserve-and-lock") {
            beginSubmit(submitAttachments);
          }
          await submitMessage(
            submitText,
            submitAttachments,
            activeTurnBehavior,
            spoken,
            letGo,
            finalText,
          );
        },
        clearDraft,
        getDraftRevision,
        clearInput: () => {
          replaceUserInput("");
          setSelectedAttachments([]);
        },
        // Sending the words again still says they were spoken.
        returnToInput: (returned) => {
          endKeeping?.();
          returnUnsent({
            text: returned.message,
            attachments: composerWorkspaceAttachment.userAttachmentsOnly(returned.attachments),
            spoken,
          });
        },
        setSendError: (message) => {
          setSendError(message, { messageId: directSendIdRef.current, canRetry: true });
          if (message !== null) reportFailureOffScreen();
        },
        setIsProcessing,
        onSubmitError: (error) => {
          console.error("[AgentInput] Failed to send message:", error);
        },
        failedToSendMessage: t("composer.errors.failedToSend"),
      }).finally(() => endKeeping?.());
      completeSubmit({
        result,
        outgoingAttachments,
      });
      // A parent-managed submit is a new chat or a launch; its parent counts it.
      if ((result === "submitted" || result === "queued") && !onSubmitMessageRef.current) {
        recordTap("send");
      }
      if (
        (result === "submitted" || result === "queued") &&
        outgoingAttachments.some((attachment) => attachment.kind === "image")
      ) {
        setSendOriginalImages(false);
      }
    },
    [
      allowEmptySubmit,
      beginSubmit,
      clearDraft,
      completeSubmit,
      editedMessageAhead,
      enqueueMessage,
      getDraftRevision,
      hasExternalContent,
      isAgentRunning,
      supportsQueue,
      onKeepDraft,
      setSelectedAttachments,
      replaceUserInput,
      returnUnsent,
      reportFailureOffScreen,
      setEditedMessageAhead,
      setIsProcessing,
      serverId,
      setSendError,
      setSendOriginalImages,
      stagedSwitch,
      submitBehavior,
      submitMessage,
      t,
    ],
  );

  /**
   * These stay in the box until their last letter is in: the name of a command says what to do with
   * it, and the first message of a new chat is on no list that an app closed right now would keep.
   */
  const whenWhole = useCallback(
    (
      payload: MessagePayload,
      deliver: (payload: MessagePayload) => void,
      closesKeyboard: boolean,
    ) => {
      const { finalText } = payload;
      const staysInBox = payload.text.startsWith("/") || onSubmitMessageRef.current;
      if (!finalText || !staysInBox) {
        deliver(payload);
        return;
      }
      // iOS settles the last word only as the box loses its focus.
      const isBlurred = closesKeyboard || Platform.OS === "ios";
      if (isBlurred) messageInputRef.current?.blur();
      void (async () => {
        deliver({ ...payload, text: await finalText, finalText: undefined });
        if (isBlurred && !closesKeyboard) messageInputRef.current?.focus();
      })();
    },
    [],
  );

  const submitPayload = useCallback(
    (payload: MessagePayload) => {
      const outgoingAttachments = applySendOriginalToImages(
        buildOutgoingAttachments(attachments),
        sendOriginalImages,
      );
      if (runComposerClientCommand(payload.text, outgoingAttachments.length > 0)) return;

      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      void sendMessageWithContent(
        payload.text,
        outgoingAttachments,
        payload.forceSend,
        payload.activeTurnBehavior,
        payload.spoken,
        payload.finalText,
      );
    },
    [
      attachments,
      blurOnSubmit,
      buildOutgoingAttachments,
      runComposerClientCommand,
      sendMessageWithContent,
      sendOriginalImages,
    ],
  );

  const handleSubmit = useCallback(
    (payload: MessagePayload) => whenWhole(payload, submitPayload, blurOnSubmit),
    [blurOnSubmit, submitPayload, whenWhole],
  );

  /** Holds this chat's Send until the images are attached, so none miss the message or land in the next draft. */
  const attachImages = useCallback(
    async (
      pickSource: Parameters<typeof pickAndPersistImages>[0]["pickImages"],
      failureMessage: string,
    ) => {
      setAttachingImageTargets((targets) => [...targets, targetKey]);
      try {
        const newImages = await pickAndPersistImages({
          pickImages: pickSource,
          persister: composerImageAttachmentPersister,
        });
        if (newImages.length > 0) {
          addImages(newImages);
        }
      } catch (error) {
        attachFailures.current += 1;
        console.error("[Composer] Failed to attach images:", error);
        toastErrorRef.current(failureMessage);
      } finally {
        setAttachingImageTargets((targets) => withoutOne(targets, targetKey));
      }
    },
    [addImages, targetKey],
  );

  const handlePickImage = useCallback(() => {
    void attachImages(pickImages, t("imageAttachmentPicker.failedToSelect"));
  }, [attachImages, pickImages, t]);

  const handleTakePhoto = useCallback(() => {
    void attachImages(takePhoto, t("imageAttachmentPicker.failedToCapture"));
  }, [attachImages, t, takePhoto]);

  const handlePasteImage = useCallback(() => {
    void attachImages(async () => {
      const image = await readClipboardImage(Clipboard);
      if (!image) {
        toastErrorRef.current(t("composer.errors.noClipboardImage"));
        return null;
      }
      return [image];
    }, t("composer.errors.pasteImageFailed"));
  }, [attachImages, t]);

  const handleNativePasteImages = useCallback(
    (files: readonly NativePastedFile[]) => {
      void attachImages(async () => {
        const pasted = normalizeNativePastedImages(files);
        const result = [];
        for (const item of pasted) {
          if (
            item.source.kind === "file_uri" &&
            (item.mimeType === "image/heic" || item.mimeType === "image/heif")
          ) {
            const converted = await normalizePickedImageAssets([
              { uri: item.source.uri, mimeType: item.mimeType, fileName: item.fileName },
            ]);
            result.push(...converted);
          } else {
            result.push(item);
          }
        }
        return result;
      }, t("composer.errors.pasteImageFailed"));
    },
    [attachImages, t],
  );

  const uploadSelectedFiles = useCallback(
    async (files: SelectedFile[]) => {
      if (files.length === 0) return;
      if (!client) {
        toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
        return;
      }

      const placeholders = files.map((file) => ({
        id: nextPendingFileId.current++,
        file,
        targetKey,
      }));
      setUploads((pending) => [...pending, ...placeholders]);
      try {
        const uploaded = await uploadFileAttachments({ client, files });
        addFiles(uploaded);
      } catch (error) {
        attachFailures.current += 1;
        console.error("[Composer] Failed to upload file:", error);
        toastErrorRef.current(
          error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
        );
      } finally {
        setUploads((pending) => pending.filter((entry) => !placeholders.includes(entry)));
      }
    },
    [addFiles, client, t, targetKey],
  );

  const handlePasteFiles = useCallback(
    (files: File[]) => {
      void uploadSelectedFiles(files.map(selectedFileFromWebFile));
    },
    [uploadSelectedFiles],
  );

  const handlePickFile = useCallback(async () => {
    if (!client) {
      toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
      return;
    }
    try {
      const files = await pickFiles();
      if (!files) return;
      await uploadSelectedFiles(files);
    } catch (error) {
      console.error("[Composer] Failed to upload file:", error);
      toastErrorRef.current(
        error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
      );
    }
  }, [client, pickFiles, t, uploadSelectedFiles]);

  const handleGenericFilesDropped = useCallback(
    async (items: DroppedItem[]) => {
      try {
        const files = droppedItemsToSelectedFiles(items);
        if (files.length === 0) return;
        if (!client || !isConnected) {
          toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
          return;
        }
        focusInput();
        await uploadSelectedFiles(files);
      } catch (error) {
        console.error("[Composer] Failed to upload dropped files:", error);
        toastErrorRef.current(
          error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
        );
      }
    },
    [client, focusInput, isConnected, t, uploadSelectedFiles],
  );

  const handleRemoveAttachment = useCallback(
    (index: number) => {
      forgeAutoAttachRef.current?.markForgeAttachmentRemoved(selectedAttachments[index]);
      const didRemoveWorkspaceAttachment = removeAttachment({
        selectedAttachments,
        index,
      });
      if (didRemoveWorkspaceAttachment) {
        return;
      }
      const input = messageInputRef.current;
      const removedAttachment = latestAttachmentsRef.current[index];
      if (
        inlineRefsEnabled &&
        input &&
        removedAttachment &&
        isInlineRefAttachment(removedAttachment)
      ) {
        const snapshot = input.getInputSnapshot();
        const next = removeInlineRefs({
          text: snapshot.text,
          attachments: latestAttachmentsRef.current,
          removed: new Set([index]),
          caret: snapshot.selection.start,
        });
        if (next.text !== snapshot.text) {
          input.replaceText(next.text, { start: next.caret, end: next.caret });
        }
      }
      setSelectedAttachments((prev) =>
        removeComposerAttachmentAtIndex({ attachments: prev, index, deleteAttachments }),
      );
    },
    [inlineRefsEnabled, removeAttachment, selectedAttachments, setSelectedAttachments],
  );

  const handleOpenAttachment = useCallback(
    (attachment: ComposerAttachment) => {
      openComposerAttachment({
        attachment,
        // A draft photo opens in the editor where it can draw (iOS and Android); elsewhere, and
        // for a photo not stored as a local file, it opens in the lightbox.
        openImage: (metadata) => {
          if (canEditPhoto(metadata)) {
            setEditingPhoto(metadata);
          } else {
            setLightboxMetadata(metadata);
          }
        },
        openWorkspaceAttachment: openAttachment,
        openExternalUrl: (url) => {
          void openExternalUrl(url);
        },
      });
    },
    [openAttachment, setEditingPhoto, setLightboxMetadata],
  );

  const handleCancelAgent = useCallback(() => {
    const targetAgentId = agentIdRef.current;
    const cancellation = cancelComposerAgent({
      client,
      agentId: targetAgentId,
      isAgentRunning,
      isConnected,
    });
    if (!cancellation) return;
    recordTap("stop_agent");
    const requestId = getHostRuntimeStore().beginAgentCancellation(serverId, targetAgentId);
    void cancellation
      .catch((error) => {
        const message = resolveErrorMessage(error);
        if (message && message.trim().length > 0) {
          toastErrorRef.current(message);
        }
      })
      .finally(() => {
        getHostRuntimeStore().settleAgentCancellation(serverId, targetAgentId, requestId);
      });
    messageInputRef.current?.focus();
  }, [client, isAgentRunning, isConnected, serverId]);

  const focusMessageInputForKeyboardAction = useCallback(() => {
    focusMessageInputWithPlatformStrategy(messageInputRef);
  }, []);

  const isVoiceModeForAgent = resolveIsVoiceModeForAgent(voice, serverId, agentId);

  const handleToggleRealtimeVoice = useCallback(() => {
    if (!hasAgent && onStartVoiceChat) {
      onStartVoiceChat();
      return;
    }
    attemptStartRealtimeVoice({
      voice,
      isConnected,
      hasAgent,
      serverId,
      agentId,
      toastErrorRef,
    });
  }, [agentId, hasAgent, isConnected, onStartVoiceChat, serverId, voice]);

  const handleRestoreQueuedMessage = useCallback(
    (message: RestoredQueuedMessage) => {
      // He may have words of his own in the box. They stay, under the ones he edits.
      returnToDraft(message);
      if (message.providerSwitch) {
        useStagedProviderSwitchStore.getState().stage(serverId, agentId, message.providerSwitch);
      }
      setEditedMessageAhead(message.ahead);
      focusInput();
    },
    [agentId, focusInput, returnToDraft, serverId, setEditedMessageAhead],
  );
  const handleQueuedMessageAlreadySending = useCallback(() => {
    toastErrorRef.current(t("composer.queue.alreadySending"));
  }, [t]);
  const handleQueueError = useCallback(
    (error: unknown) => {
      setSendError(resolveErrorMessage(error) ?? t("composer.errors.failedToSend"));
    },
    [setSendError, t],
  );
  const sendTapGuard = useSendTapGuard();
  // The pill row stands outside this composer on a wide screen, and the queue's list in a panel.
  useOfferMessageBox(
    useMemo(
      () => ({
        onMessageSent,
        onRestore: handleRestoreQueuedMessage,
        onAlreadySending: handleQueuedMessageAlreadySending,
        onError: handleQueueError,
        onListLeft: sendTapGuard.coverLeft,
        readSendButton: () => messageInputRef.current?.getSendButton() ?? null,
      }),
      [
        handleQueueError,
        handleQueuedMessageAlreadySending,
        handleRestoreQueuedMessage,
        onMessageSent,
        sendTapGuard,
      ],
    ),
  );

  const queuePayload = useCallback(
    (payload: MessagePayload) => {
      const outgoingAttachments = buildOutgoingAttachments(attachments);
      if (runComposerClientCommand(payload.text, outgoingAttachments.length > 0)) return;
      void sendMessageWithContent(
        payload.text,
        outgoingAttachments,
        undefined,
        undefined,
        payload.spoken,
        payload.finalText,
      );
    },
    [attachments, buildOutgoingAttachments, runComposerClientCommand, sendMessageWithContent],
  );

  const handleQueue = useCallback(
    (payload: MessagePayload) => whenWhole(payload, queuePayload, false),
    [queuePayload, whenWhole],
  );

  // An open autocomplete owns the arrows; otherwise they may recall sent messages.
  const handleCommandKeyPress = useCallback(
    (event: ComposerKeyPressEvent) => {
      const list = autocompleteRef.current;
      // For a user who took Escape off the interrupt action.
      if (event.key === "Escape" && list?.dismiss()) {
        event.preventDefault();
        return true;
      }
      if (list?.onKeyPress(event)) return true;
      const page = PAGE_KEYS[event.key];
      if (page && onPageChat && !event.hasModifier && event.input.text === "") {
        event.preventDefault();
        onPageChat(page);
        return true;
      }
      const recalledText = recall.handleKeyPress(event, () =>
        selectAgentSentMessages(useSessionStore.getState().sessions[serverId], agentId),
      );
      if (recalledText === null) return false;
      event.preventDefault();
      // Browsing history is an edit the user can undo, back to the empty draft too.
      replaceUserInput(recalledText, undefined, { undoable: true });
      return true;
    },
    [agentId, onPageChat, recall, replaceUserInput, serverId],
  );

  const cancelButtonStyle = useCallback(
    (state: PressableStateCallbackType) => buildCancelButtonStyle(state.pressed, isConnected),
    [isConnected],
  );

  const isVoiceSwitching = voice?.isVoiceSwitching ?? false;
  const voiceButtonDisabled =
    !isConnected || isVoiceSwitching || (!hasAgent && isStartVoiceChatDisabled);
  const realtimeVoiceButtonStyle = useCallback(
    (state: PressableStateCallbackType & { hovered?: boolean }) =>
      buildRealtimeVoiceButtonStyle(state.pressed, voiceButtonDisabled),
    [voiceButtonDisabled],
  );

  // The buttons only: Escape and the other keys stop at once.
  const stopAgent = useStableEvent(() => (isConnected ? handleCancelAgent() : sayHostAway()));
  const handleStopPress = useMemo(
    () => sendTapGuard.guardPress(stopAgent),
    [sendTapGuard, stopAgent],
  );
  const stableHandleToggleRealtimeVoice = useStableEvent(handleToggleRealtimeVoice);
  const handleVoiceModePress = useMemo(
    () => sendTapGuard.guardPress(stableHandleToggleRealtimeVoice),
    [sendTapGuard, stableHandleToggleRealtimeVoice],
  );
  const stableOnChangeText = useStableEvent(setUserInput);
  const stableHandleSubmit = useStableEvent(handleSubmit);
  const stableHandleQueue = useStableEvent(handleQueue);
  const stableHandleCommandKeyPress = useStableEvent(handleCommandKeyPress);
  const stableAddImages = useStableEvent(addImages);
  const stableHandlePasteFiles = useStableEvent(handlePasteFiles);
  const stableHandleNativePasteImages = useStableEvent(handleNativePasteImages);

  const activeActionContent = useMemo(
    () => (
      <ComposerCancelButton
        discGlyphSize={discGlyphSize}
        cancelButtonStyle={cancelButtonStyle}
        handleCancelAgent={handleStopPress}
        isCancellingAgent={isCancellingAgent}
        agentInterruptKeys={agentInterruptKeys}
        t={t}
      />
    ),
    [agentInterruptKeys, discGlyphSize, cancelButtonStyle, handleStopPress, isCancellingAgent, t],
  );

  const voiceModeContent = useMemo(
    () =>
      offersVoiceMode({
        isVoiceModeForAgent,
        hasAgent,
        startsNewChat: onStartVoiceChat !== undefined,
        showVoice: mode.showVoice,
      }) ? (
        <View style={styles.rightControls}>
          <ComposerVoiceModeButton
            glyph={toolbarGlyph}
            handleToggleRealtimeVoice={handleVoiceModePress}
            disabled={voiceButtonDisabled}
            isVoiceSwitching={isVoiceSwitching}
            realtimeVoiceButtonStyle={realtimeVoiceButtonStyle}
            voiceToggleKeys={voiceToggleKeys}
            t={t}
          />
        </View>
      ) : null,
    [
      toolbarGlyph,
      handleVoiceModePress,
      hasAgent,
      isVoiceModeForAgent,
      isVoiceSwitching,
      mode.showVoice,
      onStartVoiceChat,
      realtimeVoiceButtonStyle,
      voiceButtonDisabled,
      t,
      voiceToggleKeys,
    ],
  );

  const showsUsage = mode.showUsage;
  const beforeVoiceContent = useMemo(
    () =>
      hasAgent && showsUsage ? (
        <View style={styles.contextWindowMeterSlot}>
          <ContextWindowMeter
            serverId={serverId}
            agentId={agentId}
            maxTokens={agentState.contextWindowMaxTokens}
            usedTokens={agentState.contextWindowUsedTokens}
            totalCostUsd={agentState.totalCostUsd}
            sessionMetrics={agentState.sessionMetrics}
            toolbarRing={TOOLBAR_RINGS[controlSizing]}
          />
        </View>
      ) : null,
    [
      hasAgent,
      showsUsage,
      serverId,
      agentId,
      agentState.contextWindowMaxTokens,
      agentState.contextWindowUsedTokens,
      agentState.totalCostUsd,
      agentState.sessionMetrics,
      controlSizing,
    ],
  );

  const hasGithubAttachment = useMemo(
    () => selectedAttachments.some((attachment) => forgeItemKey(attachment) !== null),
    [selectedAttachments],
  );

  const showMeMenuItem = useShowMeMenuItem({
    serverId,
    agentId,
    activeTurnBehavior: sendNowBehavior,
  });
  const buildAttachmentMenuItems = useStableEvent(
    (sendsOriginals: boolean): AttachmentMenuItem[] => {
      const forgePresentation = getForgePresentation(
        getCachedCheckoutForge(queryClient, serverId, cwd),
      );
      const items: AttachmentMenuItem[] = [
        {
          id: "image",
          label: t("composer.attachments.addImage"),
          icon: <ThemedImageIcon size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
          onSelect: handlePickImage,
        },
      ];
      if (supportsPhotoCapture) {
        items.push({
          id: "take-photo",
          label: t("composer.attachments.takePhoto"),
          icon: <ThemedCamera size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
          onSelect: handleTakePhoto,
        });
      }
      if (isNative) {
        items.push({
          id: "paste-image",
          label: t("composer.attachments.pasteImage"),
          icon: <ThemedClipboardPaste size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
          onSelect: handlePasteImage,
        });
      }
      items.push(
        {
          id: "send-original-size",
          label: t("composer.attachments.sendOriginalSize"),
          description: t("composer.attachments.sendOriginalSizeDescription"),
          icon: <ThemedMaximize size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
          checked: sendsOriginals,
          onSelect: () => {
            setSendOriginalImages(!sendsOriginals);
          },
        },
        // Not next to Add image, and not among the last rows: on a phone the sheet draws those where
        // the + button was, and a slow second tap there must not send a message.
        ...(showMeMenuItem ? [showMeMenuItem] : []),
        {
          id: "github",
          label: t("composer.attachments.addIssueOrPr", {
            context: forgePresentation.changeRequestContext,
          }),
          icon: renderForgeAttachmentIcon(forgePresentation.icon),
          onSelect: () => {
            setIsGithubPickerOpen(true);
          },
        },
        ...pluginAttachments.menuItems,
        {
          id: "file",
          label: t("composer.attachments.addFile"),
          icon: <ThemedPaperclip size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />,
          onSelect: () => {
            void handlePickFile();
          },
        },
      );
      return items;
    },
  );
  // A new function when the toggle flips, so an open menu shows the new mark.
  const getAttachmentMenuItems = useCallback(
    () => buildAttachmentMenuItems(sendOriginalImages),
    [buildAttachmentMenuItems, sendOriginalImages],
  );

  const handleToggleGithubItem = useCallback(
    (item: ForgeSearchItem) => {
      const nextAttachments = toggleForgeAttachmentFromPicker({
        current: attachments,
        item,
        markForgeAttachmentRemoved: (attachment) =>
          forgeAutoAttachRef.current?.markForgeAttachmentRemoved(attachment),
      });
      setSelectedAttachments(nextAttachments);
      setIsGithubPickerOpen(false);
      setGithubSearchQuery("");
    },
    [attachments, setSelectedAttachments, setGithubSearchQuery, setIsGithubPickerOpen],
  );

  const leftContent = useMemo(() => {
    const controls = renderLeftContent({
      agentControls,
      agentId,
      serverId,
      focusInput,
      isCompactLayout,
      showAgentControls: mode.showAgentControls,
    });
    return controls ? (
      <ComposerInputProvider value={composerInput}>{controls}</ComposerInputProvider>
    ) : null;
  }, [
    agentControls,
    agentId,
    composerInput,
    focusInput,
    isCompactLayout,
    mode.showAgentControls,
    serverId,
  ]);

  const handleAttachButtonRef = useCallback((node: View | null) => {
    attachButtonRef.current = node;
  }, []);

  const handleSelectionChange = useStableEvent((selection: { start: number; end: number }) => {
    if (isWeb) {
      cursorPublication.stage(selection.start);
    } else {
      cursor.setState(selection.start);
    }
  });

  const reportTyping = useReportTyping({ serverId, agentId, field: "messageBox" });
  const handleFocusChange = useStableEvent((focused: boolean) => {
    setIsInputFocused(focused);
    reportInputFocus(focused);
    reportTyping(focused);
    if (focused) {
      onAttentionInputFocus?.();
    }
  });

  const handleLightboxClose = useCallback(() => {
    setLightboxMetadata(null);
  }, [setLightboxMetadata]);

  const handlePhotoEditCancel = useCallback(() => {
    setEditingPhoto(null);
  }, [setEditingPhoto]);
  const editingPhotoTitle = useMemo(() => {
    if (!editingPhoto) return "";
    const index = attachments.findIndex(
      (attachment) => attachment.kind === "image" && attachment.metadata.id === editingPhoto.id,
    );
    const label = inlineRefLabels(attachments).get(index);
    return t("composer.photoEditor.title", { number: label?.replace(/^\S+ #/, "") ?? "" });
  }, [attachments, editingPhoto, t]);
  const handlePhotoEditSaved = useCallback(
    ({ photo, closeUps, numbered, marked }: PhotoEditResult) => {
      const original = editingPhoto;
      setEditingPhoto(null);
      if (!original) return;
      const drafted = isTargetShown() ? latestAttachmentsRef.current : attachments;
      const imageCount = drafted.filter((attachment) => attachment.kind === "image").length;
      const replace = { originalId: original.id, edited: photo, closeUps };
      if (isTargetShown()) {
        latestAttachmentsRef.current = replaceComposerImage({ attachments: drafted, ...replace });
      }
      setSelectedAttachments((prev) => replaceComposerImage({ attachments: prev, ...replace }));
      void deleteAttachments([original]);
      rememberMarkedPhoto({ from: original.id, photo, numbered, marked });
      if (numbered.length === 0) return;
      const heading = imageCount > 1 ? editingPhotoTitle : null;
      const draft = appendNoteList(textSource.getSnapshot(), {
        list: numberedListText(numbered),
        heading,
      });
      replaceUserInput(draft, undefined, { undoable: true });
    },
    [
      attachments,
      editingPhoto,
      editingPhotoTitle,
      isTargetShown,
      replaceUserInput,
      setEditingPhoto,
      setSelectedAttachments,
      textSource,
    ],
  );
  const handlePhotoEditFailed = useCallback((message: string) => {
    toastErrorRef.current(message);
  }, []);
  const photoEditDictation = useMemo<PhotoEditorDictation>(
    () => ({
      serverId,
      agentId: isAgentChat ? agentId : undefined,
      ready: isDictationReady && isConnected,
    }),
    [agentId, isAgentChat, isConnected, isDictationReady, serverId],
  );
  const lightboxSource = useMemo<ImageLightboxSource | null>(
    () => (lightboxMetadata ? { type: "attachment", metadata: lightboxMetadata } : null),
    [lightboxMetadata],
  );

  const handleGithubPickerOpenChange = useCallback(
    (open: boolean) => {
      setIsGithubPickerOpen(open);
      if (!open) {
        setGithubSearchQuery("");
      }
    },
    [setGithubSearchQuery, setIsGithubPickerOpen],
  );

  // Fullscreen fills the dock slot: the chain down to the input stretches and drops
  // the inline padding, which the fullscreen presentation supplies itself.
  // Under a phone's keyboard the box and the find bar together leave the chat a few lines. It is
  // hidden, not removed, so its draft and its own state stay.
  const stepsAside = useIsTyping({ serverId, agentId, field: "find" }) && isCompactFormFactor;
  const inputAreaContainerStyle = useMemo(
    () => [
      styles.inputAreaContainer,
      isFullscreen && styles.inputAreaFullscreen,
      stepsAside && styles.inputAreaAside,
    ],
    [isFullscreen, stepsAside],
  );
  const belowCard = useBelowCardProps();
  const inputAreaContentStyle = useMemo(
    () => [styles.inputAreaContent, isFullscreen && styles.fullscreenFill],
    [isFullscreen],
  );
  const messageInputContainerStyle = useMemo(
    () => [
      styles.messageInputContainer,
      // The lines above the box keep their full color: one may say why it is locked.
      isComposerLocked && styles.inputLocked,
      isFullscreen && styles.fullscreenFill,
    ],
    [isComposerLocked, isFullscreen],
  );

  const attachmentTray = useMemo(
    () =>
      renderAttachmentTray({
        serverId,
        selectedAttachments,
        pendingFiles,
        isComposerLocked,
        handleOpenAttachment,
        handleRemoveAttachment,
        inlineRefsEnabled,
        labels: {
          openImage: t("composer.attachments.openImage"),
          removeImage: t("composer.attachments.removeImage"),
          removeFile: t("composer.attachments.removeFile"),
          openGithub: (kind: string, numberLabel: string) =>
            t("composer.attachments.openGithub", { kind, number: numberLabel }),
          removeGithub: (kind: string, numberLabel: string) =>
            t("composer.attachments.removeGithub", { kind, number: numberLabel }),
        },
      }),
    [
      handleOpenAttachment,
      handleRemoveAttachment,
      inlineRefsEnabled,
      isComposerLocked,
      serverId,
      selectedAttachments,
      pendingFiles,
      t,
    ],
  );
  // Finished Runs wait above the draft's own attachments and go with the next message.
  const attachmentSlot = useMemo(
    () => (
      <>
        <ComposerRunResultChips serverId={serverId} agentId={agentId} disabled={isComposerLocked} />
        {attachmentTray}
      </>
    ),
    [agentId, attachmentTray, isComposerLocked, serverId],
  );

  const autocompleteConfiguration = useMemo(
    () => ({
      // A picked suggestion joins the editor's Undo history.
      setUserInput: (text: string, selection?: PromptSelection) =>
        replaceUserInput(text, selection, { undoable: true }),
      serverId,
      agentId,
      draft: commandDraft,
      canExecuteClientSlashCommand: buildOutgoingAttachments(attachments).length === 0,
      onClientSlashCommand: runClientSlashCommand,
      pluginClientSlashCommands,
    }),
    [
      replaceUserInput,
      serverId,
      agentId,
      commandDraft,
      buildOutgoingAttachments,
      attachments,
      runClientSlashCommand,
      pluginClientSlashCommands,
    ],
  );

  const isSubmitting = isProcessing || isSubmitLoading;
  const isSubmitLoadingVisible = isSubmitting || isUploadingFile || isAttachingImages;
  const isSubmitDisabled =
    isSubmitBlocked ||
    isSubmitLoadingVisible ||
    (waitForForgeAutoAttachOnSubmit && isForgeResolving);

  // Disable drops while submitting/uploading: the submit path clears and restores attachments,
  // so a drop in that window would be lost or land on a locked draft. `disabled` hides the
  // backdrop and rejects the drop atomically, instead of accepting a drop with no feedback.
  // A mode without attachments refuses files by any route, not only the button.
  const isDropDisabled = isSubmitLoadingVisible || !mode.showAttachments;
  useFileDrop(
    {
      onFiles: handleImagesDropped,
      onGenericFiles: handleGenericFilesDropped,
    },
    { disabled: isDropDisabled },
  );
  useWorkspaceFileDrop({
    serverId,
    workspaceId,
    onDrop: handleWorkspaceFileDropped,
    disabled: isDropDisabled,
  });

  // Focusing the composer on a touch screen raises the on-screen keyboard over the conversation.
  const messageInputAutoFocus = autoFocus && isDesktopWebBreakpoint && hasFinePointer;
  // Send also shows loading while a file or image is being added. A tap then must not stop the agent.
  const submitLoadingPressHandler = isAgentRunning && isSubmitting ? handleStopPress : undefined;
  const restoreOutboxEntries = useCallback(
    (entries: OutboxEntry[]) => {
      // Answers are still on their question cards, and those are back.
      const words = entries.filter((entry) => !entry.questionIds);
      if (words.length > 0) {
        const joined = words.reduce<DraftInput>(joinDrafts, { text: "", attachments: [] });
        returnUnsent({ ...joined, spoken: words.some((entry) => entry.spoken) });
      }
      // The one the host refused says why; those behind it only came along.
      const refused = entries.find((entry) => entry.failure);
      setSendError(refused?.failure || null, {
        messageId: refused?.id,
        canRetry: !refused?.questionIds,
      });
    },
    [returnUnsent, setSendError],
  );
  const hasAttachments = attachments.length > 0;
  const readBox = () => readBoxContent(textSource.getSnapshot(), hasAttachments);
  const { sendingPhotos, held } = useChatOutbox({
    serverId,
    agentId,
    canRestore: isAgentChat && !isProcessing,
    box: useSyncExternalStore(textSource.subscribe, readBox, readBox),
    restore: restoreOutboxEntries,
  });
  const heldText = held
    ? t("composer.comesBackToEmptyBox", { message: held.text.trim().slice(0, 40) })
    : null;
  const sendingPhotosText = sendingPhotos
    ? t("composer.sendingPhotos", { count: sendingPhotos.total, current: sendingPhotos.current })
    : null;
  // The error stays until the send starts, which clears it.
  const handleRetrySend = useCallback(() => messageInputRef.current?.submit(), []);
  const refusedId = sendFailure?.messageId ?? (sendFailure ? null : held?.id);
  // The chat gives the reason of a refused send itself. The full-screen box covers the chat.
  const isFailureInChat = useSessionStreamStore((state) => {
    if (!isAgentChat || isFullscreen || !refusedId) return false;
    const session = state.sessions[serverId];
    return chatShowsRefusal({
      tail: session?.agentStreamTail.get(agentId) ?? EMPTY_STREAM_ITEMS,
      head: session?.agentStreamHead.get(agentId) ?? EMPTY_STREAM_ITEMS,
      messageId: refusedId,
    });
  });
  // The message and its buttons come from one source. A command error is shown first; dismissing
  // it reveals any failed startup settings.
  const errorNode = useMemo(() => {
    if (externalError) {
      return (
        <ComposerNotice
          kind="error"
          text={externalError.message}
          onDismiss={externalError.dismiss}
        />
      );
    }
    if (reloadFailure) {
      return <ComposerNotice kind="error" text={reloadFailure} onDismiss={dismissSendError} />;
    }
    if (sendFailure && !isFailureInChat) {
      return (
        <ComposerNotice
          kind="error"
          text={withoutRequestDetails(sendFailure.message)}
          onRetry={sendFailure.canRetry ? handleRetrySend : undefined}
          onDismiss={dismissSendError}
        />
      );
    }
    if (failedStartupSettings) {
      return (
        <ComposerNotice
          kind="error"
          text={failedStartupSettings.errorMessage}
          onRetry={handleRetryFailedStartupSettings}
          retryTestID="retry-failed-startup-settings"
          onDismiss={handleDismissFailedStartupSettings}
          dismissTestID="dismiss-failed-startup-settings"
        />
      );
    }
    if (held?.failure && !isFailureInChat) {
      return <ComposerNotice kind="error" text={withoutRequestDetails(held.failure)} />;
    }
    return null;
  }, [
    dismissSendError,
    externalError,
    failedStartupSettings,
    handleDismissFailedStartupSettings,
    handleRetryFailedStartupSettings,
    handleRetrySend,
    held,
    isFailureInChat,
    reloadFailure,
    sendFailure,
  ]);
  // Nothing else says where a held command is, so it has a line of its own.
  const progress = heldText ?? (errorNode ? null : sendingPhotosText);
  const noticeNode = useMemo(
    () => (
      <>
        {errorNode}
        {progress ? <ComposerNotice kind="progress" text={progress} /> : null}
      </>
    ),
    [errorNode, progress],
  );
  const stagedSwitchBannerNode = useMemo(() => {
    if (!stagedSwitch || !stagedProviderLabel || isStagedSwitchInFlight) return null;
    const message = isAgentRunning
      ? t("composer.providerSwitch.switchingAfterTurn", { provider: stagedProviderLabel })
      : t("composer.providerSwitch.switchingNextMessage", { provider: stagedProviderLabel });
    return (
      <View style={styles.stagedSwitchBanner} testID="staged-provider-switch-banner">
        <View style={styles.stagedSwitchLabelRow}>
          <ThemedArrowRightLeft size={ICON_SIZE.sm} uniProps={iconForegroundMutedMapping} />
          <Text style={styles.stagedSwitchText} numberOfLines={1}>
            {message}
          </Text>
        </View>
        <Button
          variant="ghost"
          size="sm"
          onPress={handleCancelStagedSwitch}
          testID="cancel-staged-provider-switch"
        >
          {t("common.actions.cancel")}
        </Button>
      </View>
    );
  }, [
    handleCancelStagedSwitch,
    isAgentRunning,
    isStagedSwitchInFlight,
    stagedProviderLabel,
    stagedSwitch,
    t,
  ]);

  const messageInputNode = (
    <RenderProfile id="MessageInput">
      <StableMessageInput
        ref={messageInputRef}
        editingSession={editingSession}
        submissionError={noticeNode}
        value={textSource.getSnapshot()}
        onChangeText={stableOnChangeText}
        reconcileTextEdit={reconcileTextEdit}
        onSubmit={stableHandleSubmit}
        hasExternalContent={hasExternalContent}
        allowEmptySubmit={allowEmptySubmit}
        submitButtonAccessibilityLabel={
          agentCompacts && !isSubmitLoadingVisible
            ? t("composer.input.queueMessage")
            : submitButtonAccessibilityLabel
        }
        submitButtonTestID={submitButtonTestID}
        submitIcon={submitIcon}
        isSubmitDisabled={isSubmitDisabled}
        isSubmitLoading={isSubmitLoadingVisible}
        preserveTextOnSubmit={submitBehavior === "preserve-and-lock"}
        attachments={selectedAttachments}
        cwd={cwd}
        getAttachmentMenuItems={getAttachmentMenuItems}
        onAttachButtonRef={handleAttachButtonRef}
        onAttachAway={sayHostAway}
        onAddImages={mode.showAttachments ? stableAddImages : undefined}
        onPasteFiles={mode.showAttachments ? stableHandlePasteFiles : undefined}
        onPasteImages={mode.showAttachments ? stableHandleNativePasteImages : undefined}
        client={client}
        isReadyForDictation={isDictationReady}
        placeholder={messagePlaceholder}
        autoFocus={messageInputAutoFocus}
        autoFocusKey={messageInputAutoFocus ? `${targetKey}:${autoFocusKey ?? ""}` : undefined}
        disabled={isSubmitLoading}
        leftContent={leftContent}
        beforeVoiceContent={beforeVoiceContent}
        voiceModeContent={voiceModeContent}
        activeActionContent={activeActionContent}
        voiceServerId={serverId}
        voiceAgentId={agentId}
        dictationTarget={keptDictationTarget}
        isAgentRunning={isAgentRunning}
        defaultSendBehavior={activeSendBehavior}
        alternateSendBehavior={activeAlternateSendBehavior}
        sendShortcut={appSettings.sendShortcut}
        muteAudioWhileDictating={appSettings.muteAudioWhileDictating}
        onQueue={supportsQueue ? stableHandleQueue : undefined}
        onSubmitLoadingPress={submitLoadingPressHandler}
        sendTapGuard={sendTapGuard}
        onKeyPress={stableHandleCommandKeyPress}
        onSelectionChange={handleSelectionChange}
        onFocusChange={handleFocusChange}
        inputWrapperStyle={inputWrapperStyle}
        recipientLine={recipientLine}
        attachmentSlot={attachmentSlot}
        inputMode={inputMode}
        readOnly={readOnly}
        textReplacement={textReplacement}
        submitLabel={submitLabel}
        prompt={prompt}
      />
    </RenderProfile>
  );

  const [hasCardsAbove, setHasCardsAbove] = useState(false);
  const handleCardsLayout = useCallback((event: LayoutChangeEvent) => {
    setHasCardsAbove(event.nativeEvent.layout.height > 0);
  }, []);
  const handleDockLayout = useCallback(
    (event: LayoutChangeEvent) => {
      if (isFullscreen) return;
      const height = Math.round(event.nativeEvent.layout.height);
      if (height === lastDockHeightRef.current) return;
      lastDockHeightRef.current = height;
      onComposerHeightChange?.(event.nativeEvent.layout.height);
    },
    [isFullscreen, onComposerHeightChange],
  );

  return (
    <>
      <ComposerKeyboardRegistration
        messageInputRef={messageInputRef}
        autocompleteRef={autocompleteRef}
        isAgentRunning={isAgentRunning}
        isConnected={isConnected}
        handleCancelAgent={handleCancelAgent}
        focusMessageInputForKeyboardAction={focusMessageInputForKeyboardAction}
      />
      <View
        style={
          isFullscreen ? animatedStaticStyles.fullscreenContainer : animatedStaticStyles.container
        }
      >
        <AfterWorkspaceSwitch needed={lightboxSource !== null}>
          <AttachmentLightbox source={lightboxSource} onClose={handleLightboxClose} />
        </AfterWorkspaceSwitch>
        <PhotoEditor
          metadata={editingPhoto}
          title={editingPhotoTitle}
          firstNumber={editingPhoto ? nextPinNumber(editingPhoto.id) : 1}
          dictation={photoEditDictation}
          onCancel={handlePhotoEditCancel}
          onSaved={handlePhotoEditSaved}
          onSaveFailed={handlePhotoEditFailed}
        />
        {/* Input area */}
        <View
          style={inputAreaContainerStyle}
          dataSet={isFullscreen ? undefined : CHAT_COLUMN_RAIL_DATASET}
          onLayout={handleDockLayout}
        >
          {isFullscreen || !pinnedCards ? null : (
            <View style={styles.pinnedCards} onLayout={handleCardsLayout}>
              <ComposerCardCap>{pinnedCards}</ComposerCardCap>
            </View>
          )}
          <View
            style={inputAreaContentStyle}
            onFocus={belowCard.onFocus}
            onLayout={isFullscreen ? undefined : belowCard.onLayout}
          >
            {isFullscreen ? null : (
              <ComposerCardsAboveContext.Provider value={hasCardsAbove}>
                {topAccessory}
              </ComposerCardsAboveContext.Provider>
            )}
            {isFullscreen ? null : stagedSwitchBannerNode}
            {!isFullscreen && noticeNode}
            {!isFullscreen && activeSendBehavior !== "queue" ? (
              <ComposerPermissionNote serverId={serverId} agentId={agentId} text={textSource} />
            ) : null}

            <ComposerInputCap fullscreen={isFullscreen}>
              <AutocompleteAnchor style={messageInputContainerStyle}>
                {/* MessageInput handles everything: text, dictation, attachments, all buttons */}
                {messageInputNode}
                <ComposerForgeBinding
                  targetKey={targetKey}
                  needed={hasLiveDraftText}
                  text={textSource}
                  configuration={forgeConfiguration}
                  ref={forgeAutoAttachRef}
                  onResolvingChange={setIsForgeResolving}
                />
                <ComposerAutocompleteBinding
                  targetKey={targetKey}
                  needed={isInputFocused}
                  text={textSource}
                  cursor={cursor}
                  recall={recall}
                  inputRef={messageInputRef}
                  show={mode.showAutocomplete && !isFullscreen && !isComposerLocked}
                  ref={autocompleteRef}
                  configuration={autocompleteConfiguration}
                />
                <ComposerGithubPickerHost
                  targetKey={targetKey}
                  client={client}
                  serverId={serverId}
                  cwd={cwd}
                  isConnected={isConnected}
                  supportsForgeSearch={supportsForgeSearch}
                  searchQuery={githubSearchQuery}
                  selectedAttachments={selectedAttachments}
                  hasGithubAttachment={hasGithubAttachment}
                  open={isGithubPickerOpen}
                  anchorRef={attachButtonRef}
                  onOpenChange={handleGithubPickerOpenChange}
                  onSearchQueryChange={setGithubSearchQuery}
                  onToggleItem={handleToggleGithubItem}
                />
                {pluginAttachments.picker}
              </AutocompleteAnchor>
            </ComposerInputCap>
            <QueueFlightLayer />
          </View>
        </View>
      </View>
    </>
  );
}

const animatedStaticStyles = RNStyleSheet.create({
  container: {
    flexDirection: "column",
    // Propagate the viewport's height constraint down to the scrolling input.
    flexShrink: 1,
    position: "relative",
  },
  fullscreenContainer: {
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    position: "relative",
  },
});

const styles = StyleSheet.create((theme: Theme) => ({
  borderSeparator: {
    height: theme.borderWidth[1],
    backgroundColor: theme.colors.border,
  },
  inputAreaContainer: {
    flexShrink: 1,
    position: "relative",
    minHeight: FOOTER_HEIGHT,
    marginHorizontal: "auto",
    alignItems: "center",
    width: "100%",
    overflow: "visible",
    paddingHorizontal: theme.spacing[4],
  },
  inputAreaAside: {
    display: "none",
  },
  inputLocked: {
    opacity: 0.6,
  },
  pinnedCards: {
    flexShrink: 1000,
    minHeight: 0,
    width: "100%",
    maxWidth: theme.contentMaxWidth,
  },
  inputAreaFullscreen: {
    flex: 1,
    minHeight: 0,
    alignItems: "stretch",
    paddingHorizontal: 0,
  },
  fullscreenFill: {
    flex: 1,
    minHeight: 0,
    maxWidth: "100%",
  },
  inputAreaContent: {
    flexShrink: 1,
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    gap: theme.spacing[3],
  },
  messageInputContainer: {
    flexShrink: 1,
    position: "relative",
    width: "100%",
    gap: theme.spacing[3],
  },
  cancelButton: {
    ...toolbarSlot(theme),
    alignItems: "center",
    justifyContent: "center",
  },
  cancelButtonDisc: {
    width: toolbarDiscSize(theme),
    height: toolbarDiscSize(theme),
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.palette.red[600],
    alignItems: "center",
    justifyContent: "center",
  },
  rightControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: TOOLBAR_CONTROL_GAP,
  },
  contextWindowMeterSlot: {
    ...toolbarSlot(theme),
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceModeDisc: {
    width: toolbarDiscSize(theme),
    height: toolbarDiscSize(theme),
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface3,
    alignItems: "center",
    justifyContent: "center",
  },
  realtimeVoiceButton: {
    ...toolbarSlot(theme),
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  realtimeVoiceButtonActive: {
    backgroundColor: theme.colors.palette.green[600],
    borderColor: theme.colors.palette.green[800],
  },
  discPressed: {
    opacity: 0.7,
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  stagedSwitchBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[1.5],
    paddingVertical: theme.spacing[1],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    gap: theme.spacing[2],
  },
  stagedSwitchLabelRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    minWidth: 0,
  },
  stagedSwitchText: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
})) as unknown as Record<string, object>;

const ThemedAttachmentSpinner = withUnistyles(LoadingSpinner);
const ThemedArrowRightLeft = withUnistyles(ArrowRightLeft);
const ThemedAudioLines = withUnistyles(AudioLines);
const ThemedPaperclip = withUnistyles(Paperclip);
const ThemedImageIcon = withUnistyles(ImageIcon);
const ThemedMaximize = withUnistyles(Maximize2);
const ThemedCamera = withUnistyles(Camera);
const ThemedClipboardPaste = withUnistyles(ClipboardPaste);
const iconForegroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const iconForegroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function renderForgeAttachmentIcon(icon: string): ReactElement {
  return (
    <ForgeBrandIcon iconKind={icon} size={ICON_SIZE.md} uniProps={iconForegroundMutedMapping} />
  );
}

const pendingFilePillIcon = (
  <ThemedAttachmentSpinner size={18} uniProps={iconForegroundMutedMapping} />
);
