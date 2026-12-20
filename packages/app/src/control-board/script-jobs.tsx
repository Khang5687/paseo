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
import { createHostBackgroundWorkModel } from "@/background-work";
import {
  isScriptJobItem,
  scriptJobProgress,
  type ScriptJobItem,
} from "@/background-work/script-job";
import { useSessionStore } from "@/stores/session-store";
import { BOARD } from "./board-colors";
import { formatElapsed } from "./model";
import { Lamp } from "./parts";
import { useNow } from "./use-now";

// The running long script on the strip (docs/control-board.md, docs/script-jobs.md): any running
// script job on any host, as a lit readout with its title, elapsed time and bar. No Stop key.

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
  return keys.toSorted().join("\n");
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
      [...byAgent.entries()]
        .flatMap(([agentKey, items]) =>
          items.map((item) => ({ key: `${agentKey}\u0000${item.id}`, item })),
        )
        .toSorted((a, b) => Date.parse(a.item.startedAt) - Date.parse(b.item.startedAt)),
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
}: {
  jobs: readonly BoardScriptJob[];
  large?: boolean;
}): ReactElement | null {
  const now = useNow();
  const first = jobs[0];
  if (!first) return null;
  const progress = scriptJobProgress(first.item, now);
  const elapsed = formatElapsed(now - Date.parse(first.item.startedAt));
  return (
    <View style={[styles.readout, large ? styles.readoutLarge : null]} testID="board-script-job">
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
        <Text style={[styles.elapsed, large ? styles.elapsedLarge : null]}>{elapsed}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  readout: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    flexShrink: 1,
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
