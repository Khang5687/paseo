import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Text, View, type LayoutChangeEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import type { AgentTodoRunResult } from "@getpaseo/protocol/messages";
import { todoRunMessage } from "@getpaseo/protocol/owner-todo-commands";
import { runEnding, runFailed, runTitle } from "@/code-run/run-title";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import type { AttachmentEntry } from "@/components/compact-attachments";
import { CHIP_HEIGHT } from "@/components/compact-attachments/chip";
import { AttachmentChips } from "@/components/compact-attachments/chips";
import { isWeb } from "@/constants/platform";
import { useToast } from "@/contexts/toast-context";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type { Theme } from "@/styles/theme";
import { useWaitingRunResults } from "./waiting";

const RunIcon = withUnistyles(SquareTerminal);
const okColor = (theme: Theme) => ({ color: theme.colors.statusSuccess });
const failedColor = (theme: Theme) => ({ color: theme.colors.statusDanger });
const stoppedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const OK_LEAD = { type: "icon", icon: <RunIcon size={16} uniProps={okColor} /> } as const;
const FAILED_LEAD = { type: "icon", icon: <RunIcon size={16} uniProps={failedColor} /> } as const;
const STOPPED_LEAD = { type: "icon", icon: <RunIcon size={16} uniProps={stoppedColor} /> } as const;
/** Half a pixel: layout rounds widths to the pixel grid, so equal widths can differ by that much. */
const FIT_TOLERANCE = 0.5;
/** What a chip and its gap need to hold an ending beside the first letters of a long name. */
const ROOM_WITH_ENDING = 158;

/** `C41 · exit 0 · output ▸`, `C41 · exit 0`, or `C41` with the icon's colour for its ending. */
type ChipForm = "full" | "short" | "name";

function chipForm(count: number, lineWidth: number | null, fullWidth: number | null): ChipForm {
  if (lineWidth === null || fullWidth === null) return "full";
  if (fullWidth <= lineWidth + FIT_TOLERANCE) return "full";
  return count * ROOM_WITH_ENDING <= lineWidth ? "short" : "name";
}

/**
 * The finished Runs that wait for the owner's next message, as chips above the composer's text
 * (owner decision Q606): a to-do's command by itself, any other once its output was sent here.
 * They belong to the chat on the host, so every device shows the same ones; the next message from
 * any device carries them and the host clears them. ✕ drops one everywhere. When the full
 * `C41 · exit 0 · output ▸` labels do not fit the line, every chip shortens to `C41 · exit 0`, and
 * to `C41` when there are too many for that, so none is pushed off the line.
 */
export function ComposerRunResultChips({
  serverId,
  agentId,
  disabled,
}: {
  serverId: string;
  agentId: string;
  disabled: boolean;
}): ReactElement | null {
  const results = useWaitingRunResults(serverId, agentId);
  if (results.length === 0) return null;
  return (
    <RunResultChipLine
      serverId={serverId}
      agentId={agentId}
      results={results}
      disabled={disabled}
    />
  );
}

function RunResultChipLine({
  serverId,
  agentId,
  results,
  disabled,
}: {
  serverId: string;
  agentId: string;
  results: readonly AgentTodoRunResult[];
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useHostRuntimeClient(serverId);
  const [openId, setOpenId] = useState<string | null>(null);
  const [shown, setShown] = useState<AgentTodoRunResult | null>(null);
  const [lineWidth, setLineWidth] = useState<number | null>(null);
  const [fullWidth, setFullWidth] = useState<number | null>(null);

  const drop = useCallback(
    (runId: string) => {
      if (!client) return;
      client
        .dropAgentRunResult({ agentId, runId })
        .catch(() => toast.error(t("codeRun.todoRunChipRemoveFailed")));
    },
    [agentId, client, t, toast],
  );
  const fullEntries = useMemo(
    () => results.map((result) => runResultEntry(result, { form: "full", t, setOpenId, drop })),
    [drop, results, t],
  );
  const form = chipForm(results.length, lineWidth, fullWidth);
  const shownEntries = useMemo(
    () =>
      form === "full"
        ? fullEntries
        : results.map((result) => runResultEntry(result, { form, t, setOpenId, drop })),
    [drop, form, fullEntries, results, t],
  );
  const handleLineLayout = useCallback(
    (event: LayoutChangeEvent) => setLineWidth(event.nativeEvent.layout.width),
    [],
  );
  const handleFullLayout = useCallback(
    (event: LayoutChangeEvent) => setFullWidth(event.nativeEvent.layout.width),
    [],
  );
  const openEntry = useCallback((entry: AttachmentEntry) => {
    if (entry.open?.type === "call") entry.open.run();
  }, []);
  const closeSheet = useCallback(() => setOpenId(null), []);
  const opened = results.find((result) => result.id === openId) ?? null;
  // The result was sent or dropped on another device while its output was open.
  if (openId !== null && opened === null) setOpenId(null);
  // The sheet stays mounted until it has left the screen: one unmounted while it still slides in
  // finishes opening, and nothing is left to close it.
  if (opened !== null && opened !== shown) setShown(opened);
  const forgetShown = useCallback(() => setShown(null), []);

  return (
    <View style={styles.line} onLayout={handleLineLayout} testID="composer-run-results">
      {/* Laid out unseen at full width, so the line learns whether the full labels fit. */}
      <AttachmentChips
        entries={fullEntries}
        disabled={disabled}
        onOpen={openEntry}
        natural
        hidden
        onLayout={handleFullLayout}
      />
      <AttachmentChips entries={shownEntries} disabled={disabled} onOpen={openEntry} />
      {shown ? (
        <RunResultSheet
          result={shown}
          visible={opened !== null}
          onClose={closeSheet}
          onDismiss={forgetShown}
        />
      ) : null}
    </View>
  );
}

function runResultEntry(
  result: AgentTodoRunResult,
  options: {
    form: ChipForm;
    t: TFunction;
    setOpenId: (id: string) => void;
    drop: (runId: string) => void;
  },
): AttachmentEntry {
  const { form, t, setOpenId, drop } = options;
  const run = todoRunMessage(result);
  const failed = runFailed(run);
  let lead: AttachmentEntry["lead"] = failed ? FAILED_LEAD : OK_LEAD;
  if (run.exitCode === null) lead = STOPPED_LEAD;
  return {
    key: result.id,
    lead,
    title: result.label,
    // The space must hold at the start of its own text.
    titleEnd: form === "name" ? "" : `\u00a0· ${runEnding(run, t)}`,
    type: form === "full" ? t("codeRun.todoRunChipType") : "",
    kind: { type: "other", name: result.label },
    open: { type: "call", run: () => setOpenId(result.id) },
    openLabel: t("codeRun.todoRunChipOpen", { label: result.label }),
    onRemove: () => drop(result.id),
    removeLabel: t("codeRun.todoRunChipRemove", { label: result.label }),
    testID: `composer-run-result-${result.label}`,
    ...(failed ? { tone: "danger" as const } : {}),
  };
}

/** One run as the agent will get it: the command, the end of its output and the full log's place. */
function RunResultSheet({
  result,
  visible,
  onClose,
  onDismiss,
}: {
  result: AgentTodoRunResult;
  visible: boolean;
  onClose: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const run = useMemo(() => todoRunMessage(result), [result]);
  const header = useMemo(() => ({ title: runTitle(run, t) }), [run, t]);
  const output = useMemo(() => result.lines.join("\n"), [result.lines]);
  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      onDismiss={onDismiss}
      desktopMaxWidth={640}
      testID="run-result-sheet"
    >
      <View style={styles.sheetBody}>
        {result.command === undefined ? null : (
          <Text selectable style={styles.command} testID="run-result-command">
            {result.command}
          </Text>
        )}
        {result.lines.length > 0 ? (
          <View style={styles.outputBox}>
            <Text selectable style={styles.output} testID="run-result-output">
              {output}
            </Text>
          </View>
        ) : (
          <Text style={styles.muted}>{t("codeRun.todoRunNoOutput")}</Text>
        )}
        <Text
          style={runFailed(run) ? styles.failed : styles.muted}
        >{`[${runEnding(run, t)}]`}</Text>
        {result.log ? (
          <Text selectable style={styles.muted}>
            {t("codeRun.todoRunLog", { host: result.log.host, path: result.log.path })}
          </Text>
        ) : null}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => {
  const code = {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    lineHeight: Math.round(theme.fontSize.code * 1.45),
    color: theme.colors.foreground,
    ...(isWeb ? { overflowWrap: "anywhere" as const, whiteSpace: "pre-wrap" as const } : {}),
  };
  return {
    line: {
      height: CHIP_HEIGHT,
      flexDirection: "row",
      alignItems: "flex-start",
      overflow: "hidden",
      minWidth: 0,
    },
    sheetBody: {
      gap: theme.spacing[2],
    },
    command: code,
    outputBox: {
      backgroundColor: theme.colors.surface2,
      borderRadius: theme.borderRadius.md,
    },
    output: {
      ...code,
      padding: theme.spacing[2],
    },
    muted: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
      ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
    },
    failed: {
      color: theme.colors.statusDanger,
      fontSize: theme.fontSize.sm,
    },
  };
});
