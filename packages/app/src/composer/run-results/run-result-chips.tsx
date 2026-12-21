import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Text, View, type LayoutChangeEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import type { AgentTodoRunResult } from "@getpaseo/protocol/messages";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import type { AttachmentEntry } from "@/components/compact-attachments";
import { CHIP_HEIGHT } from "@/components/compact-attachments/chip";
import { AttachmentChips } from "@/components/compact-attachments/chips";
import { isWeb } from "@/constants/platform";
import { useToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";

const OkIcon = withUnistyles(SquareTerminal, (theme) => ({ color: theme.colors.statusSuccess }));
const FailedIcon = withUnistyles(SquareTerminal, (theme) => ({
  color: theme.colors.statusDanger,
}));
const OK_LEAD = { type: "icon", icon: <OkIcon size={16} /> } as const;
const FAILED_LEAD = { type: "icon", icon: <FailedIcon size={16} /> } as const;
const NO_RESULTS: readonly AgentTodoRunResult[] = [];
/** Half a pixel: layout rounds widths to the pixel grid, so equal widths can differ by that much. */
const FIT_TOLERANCE = 0.5;

/**
 * The to-do Runs that ended since the owner's last message, as chips above the composer's text
 * (owner decision Q606). They belong to the chat on the host, so every device shows the same ones;
 * the next message from any device carries them and the host clears them. ✕ drops one everywhere.
 * When the full `C41 · exit 0 · output ▸` labels do not fit the line, every chip shortens to
 * `C41 · exit 0`.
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
  const results = useRunResults(serverId, agentId);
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

function useRunResults(serverId: string, agentId: string): readonly AgentTodoRunResult[] {
  const enabled = useHostFeature(serverId, "runResultChips");
  const results = useSessionStore(
    (state) => state.sessions[serverId]?.agents.get(agentId)?.runResults,
  );
  return enabled && results ? results : NO_RESULTS;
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
    () => results.map((result) => runResultEntry(result, { short: false, t, setOpenId, drop })),
    [drop, results, t],
  );
  const shortEntries = useMemo(
    () => results.map((result) => runResultEntry(result, { short: true, t, setOpenId, drop })),
    [drop, results, t],
  );
  const short = lineWidth !== null && fullWidth !== null && fullWidth > lineWidth + FIT_TOLERANCE;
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
      <AttachmentChips
        entries={short ? shortEntries : fullEntries}
        disabled={disabled}
        onOpen={openEntry}
      />
      {opened ? <RunResultSheet result={opened} onClose={closeSheet} /> : null}
    </View>
  );
}

function runResultEntry(
  result: AgentTodoRunResult,
  options: {
    short: boolean;
    t: TFunction;
    setOpenId: (id: string) => void;
    drop: (runId: string) => void;
  },
): AttachmentEntry {
  const { short, t, setOpenId, drop } = options;
  const failed = result.exitCode !== 0;
  return {
    key: result.id,
    lead: failed ? FAILED_LEAD : OK_LEAD,
    title: runResultTitle(result),
    type: short ? "" : t("codeRun.todoRunChipType"),
    kind: { type: "other", name: result.label },
    open: { type: "call", run: () => setOpenId(result.id) },
    openLabel: t("codeRun.todoRunChipOpen", { label: result.label }),
    onRemove: () => drop(result.id),
    removeLabel: t("codeRun.todoRunChipRemove", { label: result.label }),
    testID: `composer-run-result-${result.label}`,
    ...(failed ? { tone: "danger" as const } : {}),
  };
}

function runResultTitle(result: AgentTodoRunResult): string {
  return `${result.label} · exit ${result.exitCode}`;
}

/** The end of one run's output and where its full log is, as the agent will get it. */
function RunResultSheet({ result, onClose }: { result: AgentTodoRunResult; onClose: () => void }) {
  const { t } = useTranslation();
  const header = useMemo(() => ({ title: runResultTitle(result) }), [result]);
  const output = useMemo(() => result.lines.join("\n"), [result.lines]);
  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={onClose}
      desktopMaxWidth={640}
      testID="run-result-sheet"
    >
      <View style={styles.sheetBody}>
        {result.lines.length > 0 ? (
          <View style={styles.outputBox}>
            <Text selectable style={styles.output} testID="run-result-output">
              {output}
            </Text>
          </View>
        ) : (
          <Text style={styles.muted}>{t("codeRun.todoRunNoOutput")}</Text>
        )}
        <Text style={result.exitCode === 0 ? styles.muted : styles.failed}>
          {`[exit ${result.exitCode}]`}
        </Text>
        {result.log ? (
          <Text selectable style={styles.muted}>
            {t("codeRun.todoRunLog", { host: result.log.host, path: result.log.path })}
          </Text>
        ) : null}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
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
  outputBox: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
  },
  output: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    lineHeight: Math.round(theme.fontSize.code * 1.45),
    color: theme.colors.foreground,
    padding: theme.spacing[2],
    ...(isWeb ? { overflowWrap: "anywhere" as const, whiteSpace: "pre-wrap" as const } : {}),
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
}));
