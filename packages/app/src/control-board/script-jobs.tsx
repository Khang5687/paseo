import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import { createHostBackgroundWorkModel } from "@/background-work";
import {
  isScriptJobItem,
  scriptJobProgress,
  type ScriptJobItem,
} from "@/background-work/script-job";
import { useSessionStore } from "@/stores/session-store";
import { BOARD } from "./board-colors";
import { ElapsedText } from "./elapsed-text";
import { Lamp } from "./parts";
import { useNow } from "./use-now";
import { BigViewHead, KeptScrollView } from "./view-parts";

// The running long script on the strip (docs/control-board.md, docs/script-jobs.md): any running
// script job on any host, as a lit readout with its title, elapsed time and bar. It is a key that
// opens the job's log in the big area. No Stop key.

/** How often the bar and the words beside it catch up; they speak in minutes. */
const PROGRESS_STEP_MS = 10_000;

export interface BoardScriptJob {
  key: string;
  item: ScriptJobItem;
}

/** "server\u0000agent" for every agent whose summary lists a running script job. */
function selectAgentsWithRunningJobs(
  sessions: ReturnType<typeof useSessionStore.getState>["sessions"],
): string {
  const keys: string[] = [];
  for (const [serverId, session] of Object.entries(sessions)) {
    if (session?.serverInfo?.features?.scriptJobs !== true) continue;
    for (const agent of session.agents.values()) {
      if (agent.backgroundWork?.scriptJobs?.some((job) => job.running)) {
        keys.push(`${serverId}\u0000${agent.id}`);
      }
    }
  }
  // Hermes has no `toSorted`.
  return keys.sort().join("\n");
}

/** Lists one agent's background work while it has a running script job; draws nothing. */
function AgentJobsReader({
  serverId,
  agentId,
  onJobs,
}: {
  serverId: string;
  agentId: string;
  onJobs: (key: string, jobs: readonly ScriptJobItem[] | null) => void;
}): null {
  const model = useMemo(
    () => createHostBackgroundWorkModel(serverId, agentId),
    [serverId, agentId],
  );
  const { items } = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  const key = `${serverId}\u0000${agentId}`;
  const jobs = useMemo(
    () =>
      (items ?? []).filter(
        (item): item is ScriptJobItem => isScriptJobItem(item) && item.job.status === "running",
      ),
    [items],
  );
  useEffect(() => onJobs(key, jobs), [jobs, key, onJobs]);
  useEffect(() => () => onJobs(key, null), [key, onJobs]);
  return null;
}

/** The running script jobs on every host, oldest first, and the readers that list them. */
export function useRunningScriptJobs(): { jobs: BoardScriptJob[]; readers: ReactElement } {
  const agentsKey = useSessionStore((state) => selectAgentsWithRunningJobs(state.sessions));
  const [byAgent, setByAgent] = useState<ReadonlyMap<string, readonly ScriptJobItem[]>>(
    () => new Map(),
  );
  const handleJobs = useCallback((key: string, jobs: readonly ScriptJobItem[] | null) => {
    setByAgent((current) => {
      if ((current.get(key) ?? null) === jobs) return current;
      const next = new Map(current);
      if (jobs) next.set(key, jobs);
      else next.delete(key);
      return next;
    });
  }, []);
  const jobs = useMemo(
    () =>
      // Hermes has no `toSorted`; flatMap already made a new array.
      [...byAgent.entries()]
        .flatMap(([agentKey, items]) =>
          items.map((item) => ({ key: `${agentKey}\u0000${item.id}`, item })),
        )
        .sort((a, b) => Date.parse(a.item.startedAt) - Date.parse(b.item.startedAt)),
    [byAgent],
  );
  const readers = (
    <>
      {agentsKey
        .split("\n")
        .filter(Boolean)
        .map((key) => {
          const [serverId = "", agentId = ""] = key.split("\u0000");
          return (
            <AgentJobsReader key={key} serverId={serverId} agentId={agentId} onJobs={handleJobs} />
          );
        })}
    </>
  );
  return { jobs, readers };
}

export function ScriptJobReadout({
  jobs,
  large = false,
  onOpen,
}: {
  jobs: readonly BoardScriptJob[];
  large?: boolean;
  /** Opens the first job's log in the big area. */
  onOpen: (key: string) => void;
}): ReactElement | null {
  const { t } = useTranslation();
  const now = useNow(PROGRESS_STEP_MS);
  const first = jobs[0];
  const firstKey = first?.key ?? null;
  const handlePress = useCallback(() => {
    if (firstKey) onOpen(firstKey);
  }, [firstKey, onOpen]);
  if (!first) return null;
  const progress = scriptJobProgress(first.item, now);
  return (
    <PressHighlight
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={t("board.openLog", { title: first.item.description ?? "" })}
      style={[styles.readout, large ? styles.readoutLarge : null]}
      highlightStyle={styles.readoutPressed}
      testID="board-script-job"
    >
      <Lamp on tone="green" />
      <View style={styles.text}>
        <View style={styles.titleRow}>
          <Text style={[styles.title, large ? styles.titleLarge : null]} numberOfLines={1}>
            {first.item.description ?? ""}
          </Text>
          {jobs.length > 1 ? (
            // A count, the same in every language.
            <Text style={styles.more}>{`+${jobs.length - 1}`}</Text>
          ) : null}
        </View>
        <View style={styles.barRow}>
          {progress.fraction === null ? null : (
            <View style={[styles.track, large ? styles.trackLarge : null]}>
              <View
                style={[
                  styles.fill,
                  progress.slow ? styles.fillSlow : null,
                  { width: `${Math.round(progress.fraction * 100)}%` },
                ]}
              />
            </View>
          )}
          <Text style={[styles.label, large ? styles.labelLarge : null]} numberOfLines={1}>
            {progress.label}
          </Text>
        </View>
      </View>
      <View style={[styles.window, large ? styles.windowLarge : null]}>
        <ElapsedText
          since={Date.parse(first.item.startedAt)}
          style={[styles.elapsed, large ? styles.elapsedLarge : null]}
        />
      </View>
      <Text style={[styles.chevron, large ? styles.chevronLarge : null]}>›</Text>
    </PressHighlight>
  );
}

const NO_LINES: readonly string[] = [];

/** The big area while a script job's log is open: its progress, result, log file and last lines. */
export function ScriptLogView({
  job,
  phone,
  onClose,
}: {
  job: BoardScriptJob;
  phone: boolean;
  onClose: () => void;
}): ReactElement {
  const { t, i18n } = useTranslation();
  const now = useNow(PROGRESS_STEP_MS);
  const { item } = job;
  const progress = scriptJobProgress(item, now);
  const lines = item.outputTail ?? NO_LINES;
  const startedAt = new Date(item.startedAt);
  const log = lines.length ? (
    <Text style={styles.logText} selectable testID="board-script-log-lines">
      {lines.join("\n")}
    </Text>
  ) : (
    <Text style={styles.label}>{t("message.scriptJobs.noLog")}</Text>
  );
  return (
    <View style={phone ? styles.logViewPhone : styles.logView} testID="board-script-log">
      <BigViewHead title={t("board.scriptLog")} onClose={onClose} />
      <View style={styles.logHead}>
        <Text style={styles.titleLarge} numberOfLines={2}>
          {item.description ?? ""}
        </Text>
        <View style={styles.barRow}>
          {progress.fraction === null ? null : (
            <View style={[styles.track, styles.trackLarge]}>
              <View
                style={[
                  styles.fill,
                  progress.slow ? styles.fillSlow : null,
                  { width: `${Math.round(progress.fraction * 100)}%` },
                ]}
              />
            </View>
          )}
          <Text style={styles.labelLarge}>{progress.label}</Text>
          <View style={styles.window}>
            <ElapsedText since={startedAt.getTime()} style={styles.elapsed} />
          </View>
        </View>
        <Text style={styles.label}>
          {`${t("message.backgroundWork.detailsStarted")} ${startedAt.toLocaleTimeString(
            i18n.language,
            { hour: "2-digit", minute: "2-digit" },
          )}`}
        </Text>
        {item.job.summary ? <Text style={styles.summary}>{item.job.summary}</Text> : null}
        <Text style={styles.logPath} selectable numberOfLines={2}>
          {item.job.logPath}
        </Text>
      </View>
      {phone ? (
        <View style={styles.logWindow}>{log}</View>
      ) : (
        <KeptScrollView area={`script:${job.key}`} style={[styles.logWindow, styles.logScroll]}>
          {log}
        </KeptScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  readout: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    minHeight: 44,
    flexShrink: 1,
    paddingHorizontal: 6,
    marginHorizontal: -6,
    borderRadius: 8,
  },
  readoutPressed: {
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  chevron: {
    color: BOARD.muted,
    fontSize: 20,
    fontWeight: "500",
  },
  chevronLarge: {
    fontSize: 28,
  },
  logView: {
    flex: 1,
    minHeight: 0,
    gap: 14,
  },
  logViewPhone: {
    gap: 12,
  },
  logHead: {
    gap: 8,
    paddingHorizontal: 6,
  },
  summary: {
    color: BOARD.text,
    fontSize: 15,
  },
  logPath: {
    color: BOARD.muted,
    fontFamily: theme.fontFamily.mono,
    fontSize: 12,
  },
  logWindow: {
    padding: 12,
    borderRadius: 10,
    backgroundColor: BOARD.window,
    boxShadow: BOARD.windowShadow,
  },
  logScroll: {
    flex: 1,
    minHeight: 0,
  },
  logText: {
    color: BOARD.lcdGreen,
    fontFamily: theme.fontFamily.mono,
    fontSize: 12.5,
    lineHeight: 18,
  },
  readoutLarge: {
    gap: 14,
  },
  text: {
    flexShrink: 1,
    minWidth: 0,
    gap: 4,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
    minWidth: 0,
  },
  title: {
    flexShrink: 1,
    color: BOARD.text,
    fontSize: 13.5,
    fontWeight: "600",
  },
  titleLarge: {
    fontSize: 20,
  },
  more: {
    color: BOARD.muted,
    fontSize: 12,
  },
  barRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  track: {
    width: 90,
    height: 5,
    borderRadius: 3,
    overflow: "hidden",
    backgroundColor: "#202026",
    boxShadow: "inset 0 1px 2px rgba(0,0,0,0.8)",
  },
  trackLarge: {
    width: 220,
    height: 8,
    borderRadius: 4,
  },
  fill: {
    height: "100%",
    backgroundColor: BOARD.green,
    boxShadow: "0 0 6px rgba(52,211,153,0.6)",
  },
  fillSlow: {
    backgroundColor: BOARD.amber,
  },
  label: {
    flexShrink: 1,
    color: BOARD.muted,
    fontSize: 12,
  },
  labelLarge: {
    fontSize: 15,
  },
  window: {
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: BOARD.window,
    boxShadow: BOARD.windowShadow,
  },
  windowLarge: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  elapsed: {
    color: BOARD.lcdGreen,
    fontFamily: theme.fontFamily.mono,
    fontVariant: ["tabular-nums"],
    fontSize: 14,
    textShadowColor: BOARD.lcdGreenGlow,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 7,
  },
  elapsedLarge: {
    fontSize: 24,
  },
}));
