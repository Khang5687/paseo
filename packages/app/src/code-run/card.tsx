import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ScrollView,
  Text,
  View,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CircleCheck from "lucide-react-native/icons/circle-check";
import CircleDot from "lucide-react-native/icons/circle-dot";
import CircleX from "lucide-react-native/icons/circle-x";
import Copy from "lucide-react-native/icons/copy";
import Eye from "lucide-react-native/icons/eye";
import EyeOff from "lucide-react-native/icons/eye-off";
import Play from "lucide-react-native/icons/play";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import X from "lucide-react-native/icons/x";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { markdownCopyDataSet } from "@/assistant-selection-copy/markup";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { createControlGeometry } from "@/components/ui/control-geometry";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { IndependentScrollBoundary } from "@/components/ui/independent-scroll-boundary";
import { useFollowOutput } from "@/components/ui/use-follow-output";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { isNative, isWeb } from "@/constants/platform";
import { useIsCompactFormFactor } from "@/constants/layout";
import {
  resolveComposerSubmitBehavior,
  resolveMessageInputEnterAction,
} from "@/composer/input/state";
import { useOptionalToast } from "@/contexts/toast-api-context";
import { buildChatDrawerKey } from "@/terminal-drawer/model";
import { useTerminalDrawerStore } from "@/terminal-drawer/store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { useAppVisible } from "@/hooks/use-app-visible";
import { supportsConfigurableComposerSendKeys } from "@/keyboard";
import { useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { normalizeWorkspaceDescriptor, useSessionStore } from "@/stores/session-store";
import type { WorkspaceDescriptorPayload } from "@getpaseo/protocol/messages";
import { formatRunDuration } from "@getpaseo/protocol/command-run";
import { isImeComposingKeyboardEvent } from "@/utils/keyboard-ime";
import { openExternalUrl } from "@/utils/open-external-url";
import { splitOutputLinks } from "./output-links";
import { shortenPath } from "@/utils/shorten-path";
import { recordTap } from "@/usage-store/taps";
import { commandRisk, resolveRunPrompt, type RunPrompt } from "./command";
import { fitField } from "./fit";
import { revealField } from "./reveal";
import {
  answerCodeRun,
  closeCodeRun,
  interruptCodeRun,
  isCodeRunLive,
  observeCodeRun,
  pressCodeRunKey,
  startCodeRun,
  wasInterrupted,
  type CodeRunClient,
} from "./runner";
import { useCodeRunComposer, type CodeRunScope } from "./scope";
import { SendOutputButton } from "./send-output";
import { reportTodoRun } from "@/needs-you/todo-runs";
import { fenceHashOfKey } from "./run-key";
import { RunTellSwitch } from "./run-tell-switch";
import { useRunTell, useTellOnRun } from "./run-tells";
import { targetServerId, type CodeRunTarget, type RunPlace } from "./target";
import { adoptHostRun, type HostRun } from "./host-runs";
import { findHostRun, useWantedRun } from "./use-host-run";
import { resolveRunWorkspace, RunWorkspaceError, type RunWorkspaceClient } from "./workspace";
import {
  forgetCodeRun,
  setCodeRunLive,
  useCodeRunStore,
  type CodeRunLive,
  type CodeRunRecord,
} from "./store";

const EMPTY_LINES: readonly string[] = [];
const COPIED_RESET_MS = 1500;
/** A press on Run waits this long for the host to say whether the command already runs. */
const LOOKUP_TIMEOUT_MS = 3000;
/** The answer box grows to this many lines, then scrolls. */
const ANSWER_MAX_LINES = 6;
// A web textarea opens two rows tall; the command and answer boxes start at one and `fitField`
// grows them. `rows` is a web-only TextInput prop, so it goes in through a spread.
const ONE_WEB_ROW = isWeb ? { rows: 1 } : {};

const MutedX = withUnistyles(X, mutedIconColorMapping);
const MutedTerminal = withUnistyles(SquareTerminal, mutedIconColorMapping);
const MutedCopy = withUnistyles(Copy, mutedIconColorMapping);
const MutedCheck = withUnistyles(Check, mutedIconColorMapping);
const MutedEye = withUnistyles(Eye, mutedIconColorMapping);
const MutedEyeOff = withUnistyles(EyeOff, mutedIconColorMapping);
const MutedChevronDown = withUnistyles(ChevronDown, mutedIconColorMapping);
const MutedChevronRight = withUnistyles(ChevronRight, mutedIconColorMapping);
const SuccessIcon = withUnistyles(CircleCheck, (theme) => ({ color: theme.colors.statusSuccess }));
const FailureIcon = withUnistyles(CircleX, (theme) => ({ color: theme.colors.statusDanger }));
const RunningIcon = withUnistyles(CircleDot, mutedIconColorMapping);

const STATUS_ICON = {
  running: <RunningIcon size={12} />,
  done: <SuccessIcon size={12} />,
  failed: <FailureIcon size={12} />,
};

interface CodeRunCardProps {
  runKey: string;
  /** The host and folder the fence runs in; a tagged fence can name another host. */
  target: CodeRunTarget;
  openTerminal: CodeRunScope["openTerminal"];
  /** The chat the command came from: a finished run of one of its to-dos' commands reports there. */
  chat: Pick<CodeRunScope, "serverId" | "agentId">;
  command: string;
  /** The block says `tell=agent`: "Tell the agent when it ends" starts on. */
  tellMarked: boolean;
  /** Called after the card's run is forgotten, so the fence can fold the card away. */
  onClose: () => void;
}

/** Inline card under a shell fence: confirm the command, then follow and answer its run. */
export function CodeRunCard({
  runKey,
  target,
  openTerminal,
  chat,
  command,
  tellMarked,
  onClose,
}: CodeRunCardProps) {
  const record = useCodeRunStore((state) => state.records[runKey]);
  const serverId = targetServerId(target);
  const client = useSessionStore((state) =>
    serverId === null ? null : (state.sessions[serverId]?.client ?? null),
  );
  let body: ReactNode;
  if (record && serverId !== null)
    body = (
      <RunSession
        runKey={runKey}
        serverId={serverId}
        place={target.kind === "ready" ? target.place : null}
        chat={chat}
        openTerminal={openTerminal}
        record={record}
        client={client}
        tellMarked={tellMarked}
        onClose={onClose}
      />
    );
  else if (target.kind === "ready")
    body = (
      <RunDraft
        runKey={runKey}
        place={target.place}
        chat={chat}
        command={command}
        client={client}
        tellMarked={tellMarked}
        onClose={onClose}
      />
    );
  else body = <UnreachableTarget runKey={runKey} target={target} onClose={onClose} />;
  return (
    <View style={styles.card} dataSet={markdownCopyDataSet.ignore} testID="code-run-card">
      {body}
    </View>
  );
}

/** A fence that names a host the app cannot run on: say why, and offer no Run. */
function UnreachableTarget({
  runKey,
  target,
  onClose,
}: {
  runKey: string;
  target: Exclude<CodeRunTarget, { kind: "ready" }>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const cancel = useCallback(() => {
    forgetCodeRun(runKey);
    onClose();
  }, [onClose, runKey]);
  let reason: string;
  if (target.kind === "unknownHost") reason = t("codeRun.hostUnknown", { host: target.name });
  else if (target.kind === "offline")
    reason = t("common.hostNotConnected", { host: target.hostLabel });
  else reason = t("codeRun.homeUnknown", { host: target.hostLabel });
  return (
    <>
      <Text style={styles.error} testID="code-run-unreachable">
        {reason}
      </Text>
      <View style={styles.confirmRow}>
        <Button variant="ghost" size="md" onPress={cancel} testID="code-run-cancel">
          {t("codeRun.cancel")}
        </Button>
      </View>
    </>
  );
}

/** "Runs as admin" and similar: a quiet warning next to a command, never an extra tap. */
export function CommandRiskLabel({ command }: { command: string }) {
  const { t } = useTranslation();
  const risk = commandRisk(command);
  if (risk === null) return null;
  const label = risk === "admin" ? t("codeRun.risk.admin") : t("codeRun.risk.deletes");
  return (
    <Text style={styles.risk} testID="code-run-risk">
      {label}
    </Text>
  );
}

/** The session client: runs a command and, for a `host=` run, opens its hidden workspace. */
type CardClient = CodeRunClient & RunWorkspaceClient;

interface RunDraftProps {
  runKey: string;
  place: RunPlace;
  chat: Pick<CodeRunScope, "serverId" | "agentId">;
  command: string;
  client: CardClient | null;
  tellMarked: boolean;
  onClose: () => void;
}

function storeRunWorkspace(serverId: string, workspace: WorkspaceDescriptorPayload): void {
  useSessionStore.getState().mergeWorkspaces(serverId, [normalizeWorkspaceDescriptor(workspace)]);
}

interface OpenRunInput {
  client: CardClient;
  place: RunPlace;
  key: string;
  command: string;
  onOpened: ReturnType<typeof useTellOnRun>;
}

async function openRun(input: OpenRunInput): Promise<void> {
  const { client, place, key, command, onOpened } = input;
  const workspaceId = await resolveRunWorkspace({
    client,
    place,
    onCreated: (workspace) => storeRunWorkspace(place.serverId, workspace),
  });
  const drawer = place.drawerAgentId
    ? useTerminalDrawerStore.getState().chats[
        buildChatDrawerKey(place.serverId, place.drawerAgentId)
      ]
    : undefined;
  await startCodeRun({
    client,
    place: { ...place, workspaceId },
    key,
    command,
    shownTerminalId: drawer?.open ? drawer.activeTerminalId : null,
    onOpened: ({ terminalId, nonce }) => onOpened({ terminalId, nonce, command }),
  });
}

async function startDraftRun({
  lookup,
  blockCommand,
  ...run
}: OpenRunInput & {
  /** The run another device already started, when there is one. */
  lookup: Promise<HostRun | null>;
  /** The block's own command, before he edited it. */
  blockCommand: string;
}): Promise<void> {
  const { key } = run;
  setCodeRunLive(key, { kind: "starting" });
  try {
    const timeout = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), LOOKUP_TIMEOUT_MS);
    });
    const found = await Promise.race([lookup, timeout]);
    if (found) {
      setCodeRunLive(key, { kind: "output", lines: [] });
      adoptHostRun(key, found, blockCommand);
      return;
    }
    await openRun(run);
  } catch (error) {
    console.error("Unable to start code run", error);
    setCodeRunLive(
      key,
      error instanceof RunWorkspaceError
        ? { kind: "startFailed", workspaceError: error.reason }
        : { kind: "startFailed" },
    );
  }
}

/**
 * Asks the host once, when the card opens, whether another device already started this command,
 * and shows that run instead of offering a second one.
 */
function useEarlierRun({
  runKey,
  place,
  chat,
  command,
  client,
}: Omit<RunDraftProps, "onClose" | "tellMarked">): {
  current: Promise<HostRun | null>;
} {
  const wanted = useWantedRun(chat, runKey, command);
  const lookup = useRef<Promise<HostRun | null>>(Promise.resolve(null));
  const { cwd, workspaceId } = place;
  useEffect(() => {
    if (!client) return;
    let current = true;
    const found = findHostRun(client, { cwd, workspaceId }, wanted).catch((error) => {
      console.error("Unable to look for an earlier code run", error);
      return null;
    });
    lookup.current = found;
    void found.then((run) => {
      if (run && current) adoptHostRun(runKey, run, command);
      return run;
    });
    return () => {
      current = false;
    };
  }, [client, command, cwd, runKey, wanted, workspaceId]);
  return lookup;
}

function RunDraft({ runKey, place, chat, command, client, tellMarked, onClose }: RunDraftProps) {
  const { t } = useTranslation();
  const input = useRef<EditingTextInputHandle>(null);
  const live = useCodeRunStore((state) => state.live[runKey]);
  const connected = useHostRuntimeIsConnected(place.serverId);
  const hostLabel =
    useHosts().find((host) => host.serverId === place.serverId)?.label ?? place.serverId;
  const [draft, setDraft] = useState(command);
  const starting = live?.kind === "starting";
  const earlier = useEarlierRun({ runKey, place, chat, command, client });
  const tellOnRun = useTellOnRun({
    chat,
    runKey,
    runServerId: place.serverId,
    marked: tellMarked,
  });
  const run = useCallback(() => {
    const edited = draft.trim();
    if (!client || edited === "") return;
    recordTap("command_run");
    void startDraftRun({
      client,
      place,
      key: runKey,
      command: edited,
      onOpened: tellOnRun,
      lookup: earlier.current,
      blockCommand: command,
    });
  }, [client, command, draft, earlier, place, runKey, tellOnRun]);
  const cancel = useCallback(() => {
    forgetCodeRun(runKey);
    onClose();
  }, [onClose, runKey]);
  const changeCommand = useCallback((next: string) => {
    setDraft(next);
    if (input.current) fitField(input.current);
  }, []);
  // The fence's command may already span several lines.
  useEffect(() => {
    if (input.current) fitField(input.current);
  }, []);
  let failure: string | null = null;
  if (live?.kind === "startFailed")
    failure =
      live.workspaceError === undefined
        ? t("codeRun.startFailed")
        : t("codeRun.workspaceFailed", { host: hostLabel, error: live.workspaceError });
  return (
    <>
      <Text style={styles.where} numberOfLines={1} ellipsizeMode="middle" testID="code-run-where">
        {t("codeRun.where", { host: hostLabel, folder: shortenPath(place.cwd) })}
      </Text>
      <FormTextInput
        ref={input}
        initialValue={command}
        onChangeText={changeCommand}
        multiline
        {...ONE_WEB_ROW}
        size="sm"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        accessibilityLabel={t("codeRun.commandLabel")}
        monospace
        frameStyle={styles.oneLineFrame}
        inputStyle={styles.commandText}
        testID="code-run-command"
      />
      <CommandRiskLabel command={draft} />
      {failure === null ? null : (
        <Text style={styles.error} testID="code-run-start-failed">
          {failure}
        </Text>
      )}
      {connected ? null : <Text style={styles.hint}>{t("codeRun.hostOffline")}</Text>}
      <RunTellSwitch
        chat={chat}
        runKey={runKey}
        runServerId={place.serverId}
        record={null}
        marked={tellMarked}
      />
      <View style={styles.confirmRow}>
        <Button variant="ghost" size="md" onPress={cancel} testID="code-run-cancel">
          {t("codeRun.cancel")}
        </Button>
        <Button
          variant="default"
          size="md"
          leftIcon={Play}
          loading={starting}
          disabled={!connected || !client || draft.trim() === ""}
          onPress={run}
          style={styles.confirmButton}
          testID="code-run-confirm"
        >
          {t("codeRun.run")}
        </Button>
      </View>
    </>
  );
}

interface RunSessionProps {
  runKey: string;
  /** The host the run's terminal lives on, which may not be the chat's. */
  serverId: string;
  /** Where a re-run opens; null while that host cannot be reached. */
  place: RunPlace | null;
  chat: Pick<CodeRunScope, "serverId" | "agentId">;
  openTerminal: CodeRunScope["openTerminal"];
  record: CodeRunRecord;
  client: CardClient | null;
  tellMarked: boolean;
  onClose: () => void;
}

type ActionState = "idle" | "busy" | "failed";

function ActionErrors({ close, rerun }: { close: ActionState; rerun: ActionState }) {
  const { t } = useTranslation();
  return (
    <>
      {close === "failed" ? <Text style={styles.error}>{t("codeRun.closeFailed")}</Text> : null}
      {rerun === "failed" ? <Text style={styles.error}>{t("codeRun.startFailed")}</Text> : null}
    </>
  );
}

/** Runs the same command again in a new terminal; the box then shows that run. */
function useRerun(input: {
  runKey: string;
  place: RunPlace | null;
  chat: RunSessionProps["chat"];
  command: string;
  client: CardClient | null;
  runServerId: string;
  tellMarked: boolean;
  onStarted: () => void;
}) {
  const { runKey, place, chat, command, client, runServerId, tellMarked, onStarted } = input;
  const [rerunState, setRerunState] = useState<ActionState>("idle");
  const onOpened = useTellOnRun({ chat, runKey, runServerId, marked: tellMarked });
  const rerun = useCallback(async () => {
    if (!client || !place) return;
    setRerunState("busy");
    try {
      await openRun({ client, place, key: runKey, command, onOpened });
      onStarted();
      setRerunState("idle");
    } catch (error) {
      console.error("Unable to re-run command", error);
      setRerunState("failed");
    }
  }, [client, command, onOpened, onStarted, place, runKey]);
  return { rerunState, rerun };
}

function RunHeader({
  record,
  status,
  expanded,
  running,
  told,
  terminalClosed,
  closing,
  onToggle,
  onOpenTerminal,
  onClose,
}: {
  record: CodeRunRecord;
  status: RunStatus;
  expanded: boolean;
  running: boolean;
  told: boolean;
  terminalClosed: boolean;
  closing: boolean;
  onToggle: () => void;
  onOpenTerminal: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  // A phone's row has no room for it beside the buttons, so there it gets the line below them.
  const toldLine =
    told && !running ? (
      <Text style={compact ? styles.toldBelow : styles.told} testID="code-run-told">
        {t("codeRun.tell.told")}
      </Text>
    ) : null;
  const terminalLabel = record.inDrawer ? t("codeRun.showInDrawer") : t("codeRun.openTerminal");
  return (
    <View style={styles.header}>
      <StatusLine status={status} expanded={expanded} collapsible={!running} onToggle={onToggle} />
      {compact ? null : toldLine}
      <View style={styles.headerActions}>
        {compact ? (
          <ToolbarButton
            label={terminalLabel}
            onPress={onOpenTerminal}
            disabled={terminalClosed}
            testID="code-run-open-terminal"
          >
            <MutedTerminal size={14} />
          </ToolbarButton>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            leftIcon={SquareTerminal}
            disabled={terminalClosed}
            onPress={onOpenTerminal}
            testID="code-run-open-terminal"
          >
            {terminalLabel}
          </Button>
        )}
        <ToolbarButton
          label={t("codeRun.close")}
          onPress={onClose}
          disabled={closing}
          testID="code-run-close"
        >
          <MutedX size={14} />
        </ToolbarButton>
      </View>
      {compact ? toldLine : null}
    </View>
  );
}

function RunSession({
  runKey,
  serverId,
  place,
  chat,
  openTerminal: openWorkspaceTerminal,
  record,
  client,
  tellMarked,
  onClose,
}: RunSessionProps) {
  const { t } = useTranslation();
  const { told } = useRunTell({
    chat,
    runKey,
    block: fenceHashOfKey(runKey),
    runId: record.nonce,
    marked: tellMarked,
  });
  const live = useCodeRunStore((state) => state.live[runKey]);
  const composer = useCodeRunComposer();
  const [closeState, setCloseState] = useState<ActionState>("idle");
  const terminalClosed = live?.kind === "terminalClosed";
  const running = isCodeRunLive(record, live);
  const status = runStatus(record, live);
  // A successful run folds to its status line; anything else stays open to read.
  const [expanded, setExpanded] = useState(status.kind !== "exited" || status.exitCode !== 0);
  const lines = outputLines(live);
  const screen = live?.kind === "output" && live.screen === true;
  const secretInput = live?.kind === "output" ? live.secretInput : undefined;
  const unfold = useCallback(() => setExpanded(true), []);
  const { rerunState, rerun } = useRerun({
    runKey,
    place,
    chat,
    command: record.command,
    client,
    runServerId: serverId,
    tellMarked,
    onStarted: unfold,
  });
  // One that ended well before this device looked folds too, as after a restart.
  const foldFoundRun = useCallback(() => setExpanded(false), []);
  useRunObservation({
    runKey,
    serverId,
    chat,
    record,
    client,
    enabled: !terminalClosed,
    onFoundDone: foldFoundRun,
  });

  const openTerminal = useCallback(() => {
    openWorkspaceTerminal({
      serverId,
      workspaceId: record.workspaceId,
      terminalId: record.terminalId,
    });
  }, [openWorkspaceTerminal, record.terminalId, record.workspaceId, serverId]);

  const close = useCallback(async () => {
    setCloseState("busy");
    try {
      const closed = await closeCodeRun({
        client,
        key: runKey,
        confirmStop: () =>
          confirmDialog({
            title: t("codeRun.stopTitle"),
            message: t("codeRun.stopMessage"),
            confirmLabel: t("codeRun.stopConfirm"),
            cancelLabel: t("codeRun.stopKeep"),
            destructive: true,
          }),
      });
      setCloseState("idle");
      if (closed) onClose();
    } catch (error) {
      console.error("Unable to close code run terminal", error);
      setCloseState("failed");
    }
  }, [client, onClose, runKey, t]);

  const finishedRun = useMemo(() => ({ serverId, record, lines }), [lines, record, serverId]);

  const toggleExpanded = useCallback(() => setExpanded((open) => !open), []);
  return (
    <>
      <RunHeader
        record={record}
        status={status}
        expanded={expanded}
        running={running}
        told={told}
        terminalClosed={terminalClosed}
        closing={closeState === "busy"}
        onToggle={toggleExpanded}
        onOpenTerminal={openTerminal}
        onClose={close}
      />
      {running && screen ? (
        <Text style={styles.hint} testID="code-run-full-screen">
          {t("codeRun.fullScreen")}
        </Text>
      ) : null}
      {expanded ? (
        <RunOutput lines={lines} running={running} terminalClosed={terminalClosed} />
      ) : null}
      <ActionErrors close={closeState} rerun={rerunState} />
      {running ? (
        <>
          <RunTellSwitch
            chat={chat}
            runKey={runKey}
            runServerId={serverId}
            record={record}
            marked={tellMarked}
          />
          <RunControls
            runKey={runKey}
            record={record}
            client={client}
            lines={lines}
            screen={screen}
            secretInput={secretInput}
          />
        </>
      ) : null}
      {!running && expanded ? (
        <View style={styles.finishRow}>
          {record.edited ? null : (
            <Button
              variant="outline"
              size="sm"
              leftIcon={RotateCcw}
              loading={rerunState === "busy"}
              disabled={!client || !place}
              onPress={rerun}
              testID="code-run-rerun"
            >
              {t("codeRun.rerun")}
            </Button>
          )}
          {composer ? <SendOutputButton chat={chat} composer={composer} run={finishedRun} /> : null}
        </View>
      ) : null}
    </>
  );
}

interface StatusLineProps {
  status: RunStatus;
  expanded: boolean;
  collapsible: boolean;
  onToggle: () => void;
}

function StatusLine({ status, expanded, collapsible, onToggle }: StatusLineProps) {
  const { t } = useTranslation();
  const badge = (
    <StatusBadge
      size="xs"
      label={statusLabel(status, t)}
      variant={statusVariant(status)}
      leading={statusIcon(status)}
    />
  );
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  if (!collapsible) return <View style={styles.status}>{badge}</View>;
  return (
    <PressHighlight
      onPress={onToggle}
      style={styles.status}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      accessibilityLabel={expanded ? t("codeRun.collapse") : t("codeRun.expand")}
      testID="code-run-status"
    >
      {expanded ? <MutedChevronDown size={14} /> : <MutedChevronRight size={14} />}
      {badge}
    </PressHighlight>
  );
}

/** A web address in the output. Opens on a tap; dragging over it to copy it does not. */
function OutputLink({ url }: { url: string }) {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const open = useCallback(() => {
    if (isWeb && window.getSelection()?.toString()) return;
    void openExternalUrl(url).catch((error) => {
      console.warn("[CodeRunCard] Failed to open a link", error);
      toast?.error(t("workspace.linkActions.openFailed"));
    });
  }, [t, toast, url]);
  return (
    <Text
      style={styles.outputLink}
      accessibilityRole="link"
      onPress={open}
      testID="code-run-output-link"
    >
      {url}
    </Text>
  );
}

/** Scrollable tail of the run. Follows new output unless the reader scrolled up. */
function RunOutput({
  lines,
  running,
  terminalClosed,
}: {
  lines: readonly string[];
  running: boolean;
  /** The output went with the terminal, unless this card read it before. */
  terminalClosed: boolean;
}) {
  const { t } = useTranslation();
  const segments = useMemo(() => splitOutputLinks(lines.join("\n")), [lines]);
  const followOutput = useFollowOutput();
  const [copied, setCopied] = useState(false);
  const resetCopied = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetCopied.current), []);
  const copyOutput = useCallback(async () => {
    await Clipboard.setStringAsync(lines.join("\n"));
    setCopied(true);
    clearTimeout(resetCopied.current);
    resetCopied.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
  }, [lines]);
  let empty = t("codeRun.noOutputFinished");
  if (running) empty = t("codeRun.noOutput");
  else if (terminalClosed) empty = t("codeRun.terminalClosed");
  return (
    <View style={styles.outputBox}>
      {/* It scrolls inside a sheet and a page that scroll too: his finger on it moves only it. */}
      <IndependentScrollBoundary activateOnStart={false} holdsSheet>
        <ScrollView {...followOutput} style={styles.outputScroll} nestedScrollEnabled>
          <Text style={styles.output} selectable testID="code-run-output">
            {lines.length > 0
              ? segments.map((segment) =>
                  segment.isUrl ? (
                    <OutputLink key={segment.start} url={segment.text} />
                  ) : (
                    segment.text
                  ),
                )
              : empty}
          </Text>
        </ScrollView>
      </IndependentScrollBoundary>
      {lines.length > 0 ? (
        <View style={styles.outputCopy}>
          <ToolbarButton
            label={copied ? t("codeRun.copied") : t("codeRun.copyOutput")}
            onPress={copyOutput}
            testID="code-run-copy-output"
          >
            {copied ? <MutedCheck size={14} /> : <MutedCopy size={14} />}
          </ToolbarButton>
        </View>
      ) : null}
    </View>
  );
}

interface RunControlsProps {
  runKey: string;
  record: CodeRunRecord;
  client: CodeRunClient | null;
  lines: readonly string[];
  /** `lines` is a full screen the command drew, not its printed output. */
  screen: boolean;
  /** The host's pty reading: true while the command reads a hidden line, absent when unknown. */
  secretInput: boolean | undefined;
}

/** Everything a running command can be asked for: an answer, a quick choice, or a key. */
function RunControls({ runKey, record, client, lines, screen, secretInput }: RunControlsProps) {
  const { t } = useTranslation();
  const prompt = resolveRunPrompt({ lines, screen, secretInput });
  const answer = useCallback(
    (text: string) => {
      if (client) answerCodeRun(client, record, text);
    },
    [client, record],
  );
  const pressEnter = useCallback(() => {
    if (client) pressCodeRunKey(client, record, "enter");
  }, [client, record]);
  const pressTab = useCallback(() => {
    if (client) pressCodeRunKey(client, record, "tab");
  }, [client, record]);
  const interrupt = useCallback(() => {
    if (client) void interruptCodeRun(client, runKey, record);
  }, [client, record, runKey]);
  const answerYes = useCallback(() => answer("y"), [answer]);
  const answerNo = useCallback(() => answer("n"), [answer]);
  return (
    <>
      {prompt?.kind === "confirm" ? (
        <View style={styles.chips}>
          <Button variant="secondary" size="sm" onPress={answerYes} testID="code-run-chip-yes">
            {t("codeRun.chips.yes")}
          </Button>
          <Button variant="secondary" size="sm" onPress={answerNo} testID="code-run-chip-no">
            {t("codeRun.chips.no")}
          </Button>
          <Button variant="outline" size="sm" onPress={pressEnter} testID="code-run-chip-enter">
            {t("codeRun.keys.enter")}
          </Button>
        </View>
      ) : (
        <AnswerField key={prompt?.kind ?? "input"} prompt={prompt} onAnswer={answer} />
      )}
      <View style={styles.keyRow}>
        <Button variant="ghost" size="sm" onPress={pressEnter} testID="code-run-key-enter">
          {t("codeRun.keys.enter")}
        </Button>
        <Button variant="ghost" size="sm" onPress={pressTab} testID="code-run-key-tab">
          {t("codeRun.keys.tab")}
        </Button>
        <Button variant="outline" size="sm" onPress={interrupt} testID="code-run-stop">
          {t("codeRun.keys.interrupt")}
        </Button>
      </View>
    </>
  );
}

interface AnswerFieldProps {
  prompt: RunPrompt;
  /** Receives the typed text once; the field clears itself and keeps no copy. */
  onAnswer: (text: string) => void;
}

type AnswerKeyPressEvent = NativeSyntheticEvent<
  TextInputKeyPressEventData & {
    shiftKey?: boolean;
    metaKey?: boolean;
    ctrlKey?: boolean;
    isComposing?: boolean;
    keyCode?: number;
  }
>;

/**
 * The answer box. It takes several lines (a list a prompt reads until an empty line) and sends
 * them as typed. A password prompt keeps one masked line: masking needs a single-line input.
 */
function AnswerField({ prompt, onAnswer }: AnswerFieldProps) {
  const { t } = useTranslation();
  const input = useRef<EditingTextInputHandle>(null);
  const [revealed, setRevealed] = useState(false);
  const secret = prompt?.kind === "password";
  // The chat composer's rule: Enter sends where a hardware keyboard is the norm; elsewhere it
  // starts a new line and Send sends. Shift+Enter always starts a new line.
  const compact = useIsCompactFormFactor();
  const enterSends = supportsConfigurableComposerSendKeys && !compact;
  const submitBehavior = resolveComposerSubmitBehavior(enterSends, "enter", isWeb);
  const send = useCallback(() => {
    const field = input.current;
    if (!field) return;
    onAnswer(field.getText());
    field.reset();
    fitField(field);
  }, [onAnswer]);
  const fit = useCallback(() => {
    if (input.current) fitField(input.current);
  }, []);
  const sendOnEnter = useCallback(
    (event: AnswerKeyPressEvent) => {
      const key = event.nativeEvent;
      if (key.key !== "Enter" || isImeComposingKeyboardEvent(key)) return;
      const action = resolveMessageInputEnterAction({
        submitOnEnter: enterSends,
        sendShortcut: "enter",
        shiftKey: key.shiftKey ?? false,
        metaKey: key.metaKey ?? false,
        ctrlKey: key.ctrlKey ?? false,
        isAgentRunning: false,
        onQueue: undefined,
      });
      if (action === null) return;
      event.preventDefault();
      send();
    },
    [enterSends, send],
  );
  const reveal = useCallback(() => {
    if (input.current) revealField(input.current);
  }, []);
  const toggleRevealed = useCallback(() => setRevealed((shown) => !shown), []);
  let label: string | null = null;
  if (prompt?.kind === "password" && prompt.named)
    label = prompt.sudo ? t("codeRun.prompt.sudoPassword") : t("codeRun.prompt.password");
  const placeholder = label ?? t("codeRun.answerPlaceholder");
  const lineProps = secret
    ? {
        blurOnSubmit: false,
        returnKeyType: "send" as const,
        onSubmitEditing: send,
        frameStyle: styles.answerBox,
      }
    : {
        multiline: true,
        ...ONE_WEB_ROW,
        onChangeText: fit,
        onKeyPress: isWeb ? sendOnEnter : undefined,
        submitBehavior,
        onSubmitEditing: submitBehavior === "submit" ? send : undefined,
        frameStyle: [styles.answerBox, styles.oneLineFrame],
        inputStyle: styles.answerText,
      };
  return (
    <View style={styles.answer}>
      {label ? <Text style={styles.answerLabel}>{label}</Text> : null}
      <View style={styles.answerRow}>
        <FormTextInput
          ref={input}
          size="sm"
          placeholder={placeholder}
          accessibilityLabel={placeholder}
          autoFocus={secret}
          onFocus={reveal}
          secureTextEntry={secret && !revealed}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="off"
          importantForAutofill="no"
          textContentType="none"
          keyboardType={secret ? "default" : "visible-password"}
          {...lineProps}
          monospace
          testID="code-run-answer"
        />
        {secret ? (
          <ToolbarButton
            label={revealed ? t("codeRun.hidePassword") : t("codeRun.showPassword")}
            onPress={toggleRevealed}
            testID="code-run-reveal"
          >
            {revealed ? <MutedEyeOff size={16} /> : <MutedEye size={16} />}
          </ToolbarButton>
        ) : null}
        <Button variant="secondary" size="sm" onPress={send} testID="code-run-answer-send">
          {t("codeRun.send")}
        </Button>
      </View>
    </View>
  );
}

/** Follows the terminal only while the card is on screen, its panel is shown and the app is in front. */
function useRunObservation(input: {
  runKey: string;
  serverId: string;
  chat: Pick<CodeRunScope, "serverId" | "agentId">;
  record: CodeRunRecord;
  client: CodeRunClient | null;
  enabled: boolean;
  /** The first look found the run already ended with exit 0. */
  onFoundDone: () => void;
}) {
  const { runKey, serverId, chat, record, client, enabled, onFoundDone } = input;
  const appVisible = useAppVisible();
  const panelActive = useRetainedPanelActive();
  const connected = useHostRuntimeIsConnected(serverId);
  const liveRestore = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.["terminal-restore-modes"] === true,
  );
  const { terminalId, nonce, startedAt, command } = record;
  const adoptedAt = record.adopted ? startedAt : null;
  const { serverId: chatServerId, agentId } = chat;
  const active = enabled && appVisible && panelActive && connected && client !== null;
  useEffect(() => {
    if (!active || !client) return;
    return observeCodeRun({
      client,
      key: runKey,
      record: { terminalId, nonce, startedAt },
      liveRestore,
      onFinish: ({ exitCode, lines, watched }) => {
        if (watched) signalFinish(exitCode);
        else if (exitCode === 0) onFoundDone();
        // He stopped it, so it says nothing about the to-do.
        if (wasInterrupted({ exitCode })) return;
        reportTodoRun({
          serverId: chatServerId,
          agentId,
          command,
          exitCode,
          runId: nonce,
          adoptedAt,
          stopped: useCodeRunStore.getState().records[runKey]?.stopped === true,
          run: { serverId, terminalId, lines },
        });
      },
    });
  }, [
    active,
    adoptedAt,
    agentId,
    chatServerId,
    client,
    command,
    liveRestore,
    nonce,
    onFoundDone,
    runKey,
    serverId,
    startedAt,
    terminalId,
  ]);
}

function signalFinish(exitCode: number) {
  if (!isNative) return;
  const feedback =
    exitCode === 0
      ? Haptics.NotificationFeedbackType.Success
      : Haptics.NotificationFeedbackType.Error;
  void Haptics.notificationAsync(feedback).catch(() => {});
}

function outputLines(live: CodeRunLive | undefined): readonly string[] {
  if (live?.kind === "output" || live?.kind === "terminalClosed") return live.lines;
  return EMPTY_LINES;
}

type RunStatus =
  | { kind: "running" }
  /** Ctrl-C was sent and the command has not ended: it cleans up, or goes on. */
  | { kind: "stopping" }
  | { kind: "exited"; exitCode: number; durationSeconds: number | null }
  | { kind: "stopped" }
  | { kind: "terminalClosed" };

function runStatus(record: CodeRunRecord, live: CodeRunLive | undefined): RunStatus {
  if (wasInterrupted(record)) return { kind: "stopped" };
  if (record.exitCode !== null)
    return { kind: "exited", exitCode: record.exitCode, durationSeconds: record.durationSeconds };
  if (live?.kind === "terminalClosed") return { kind: "terminalClosed" };
  return record.stopped ? { kind: "stopping" } : { kind: "running" };
}

function statusVariant(status: RunStatus): StatusBadgeVariant {
  if (status.kind !== "exited") return "muted";
  return status.exitCode === 0 ? "success" : "error";
}

function statusIcon(status: RunStatus) {
  if (status.kind === "running" || status.kind === "stopping") return STATUS_ICON.running;
  if (status.kind !== "exited") return null;
  return status.exitCode === 0 ? STATUS_ICON.done : STATUS_ICON.failed;
}

function statusLabel(status: RunStatus, t: TFunction): string {
  switch (status.kind) {
    case "running":
      return t("codeRun.running");
    case "stopping":
      return t("codeRun.stopping");
    case "exited": {
      const label =
        status.exitCode === 0
          ? t("codeRun.done", { code: status.exitCode })
          : t("codeRun.failed", { code: status.exitCode });
      return status.durationSeconds === null
        ? label
        : `${label} · ${formatRunDuration(status.durationSeconds)}`;
    }
    case "stopped":
      return t("codeRun.stopped");
    case "terminalClosed":
      return t("codeRun.terminalClosed");
  }
}

const styles = StyleSheet.create((theme) => {
  const geometry = createControlGeometry(theme);
  const outputLineHeight = Math.round(theme.fontSize.code * 1.45);
  return {
    card: {
      marginTop: theme.spacing[2],
      padding: theme.spacing[3],
      gap: theme.spacing[2],
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: theme.borderRadius.lg,
    },
    where: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    risk: {
      color: theme.colors.statusWarning,
      fontSize: theme.fontSize.sm,
    },
    header: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      columnGap: theme.spacing[2],
    },
    // Neither half shrinks: a row too narrow for both, as with large text, wraps instead.
    status: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1],
      flexShrink: 0,
      minHeight: 32,
      borderRadius: theme.borderRadius.md,
    },
    told: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    toldBelow: {
      width: "100%",
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    headerActions: {
      flexShrink: 0,
      marginLeft: "auto",
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1],
    },
    confirmRow: {
      flexDirection: "row",
      gap: theme.spacing[2],
    },
    confirmButton: {
      flex: 1,
    },
    finishRow: {
      flexDirection: "row",
      gap: theme.spacing[2],
    },
    commandText: {
      fontSize: theme.fontSize.code,
    },
    outputBox: {
      backgroundColor: theme.colors.surface2,
      borderRadius: theme.borderRadius.md,
    },
    outputScroll: {
      maxHeight: 280,
    },
    output: {
      fontFamily: theme.fontFamily.mono,
      fontSize: theme.fontSize.code,
      lineHeight: outputLineHeight,
      color: theme.colors.foreground,
      padding: theme.spacing[2],
      paddingRight: theme.spacing[8],
    },
    outputLink: {
      color: theme.colors.accentBright,
    },
    // As tall as a one-line box, so the icon stands level with the first line at any button size.
    outputCopy: {
      position: "absolute",
      top: 0,
      right: theme.spacing[1],
      height: outputLineHeight + theme.spacing[2] * 2,
      justifyContent: "center",
    },
    chips: {
      flexDirection: "row",
      gap: theme.spacing[2],
    },
    keyRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1],
    },
    answer: {
      gap: theme.spacing[1],
    },
    answerLabel: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.sm,
      fontWeight: theme.fontWeight.medium,
    },
    answerRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[2],
    },
    // The box fills the row up to its buttons.
    answerBox: {
      flex: 1,
      minWidth: 0,
    },
    // Multi-line fields frame three lines by default; the command and answer boxes start as one
    // line and grow. Not `numberOfLines={1}`: on native that also caps the box at one line.
    oneLineFrame: {
      minHeight: geometry.fieldControlSm.minHeight,
      paddingVertical: geometry.fieldControlSm.paddingVertical,
    },
    answerText: {
      maxHeight: geometry.fieldTextSm.lineHeight * ANSWER_MAX_LINES,
    },
    hint: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    error: {
      color: theme.colors.statusDanger,
      fontSize: theme.fontSize.sm,
    },
  };
});
