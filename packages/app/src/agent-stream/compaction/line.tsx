import { memo, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Scissors from "lucide-react-native/icons/scissors";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import { LiveElapsed } from "@/components/message";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import type { CompactionItem } from "@/types/stream";
import {
  type CompactionPhase,
  describeCompaction,
  resolveCompactionPhase,
  selectCompactingAgent,
} from "./model";

const ThemedSpinner = withUnistyles(LoadingSpinner);
const ThemedScissors = withUnistyles(Scissors);
const ThemedTriangleAlert = withUnistyles(TriangleAlert);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const ICON_SIZE = 12;

interface CompactionLineProps {
  serverId: string;
  agentId: string;
  item: CompactionItem;
  isLastRow: boolean;
}

/** The one place a chat says that it compacts, and how that ended. */
export const CompactionLine = memo(function CompactionLine({
  serverId,
  agentId,
  item,
  isLastRow,
}: CompactionLineProps) {
  const { t } = useTranslation();
  const isPanelActive = useRetainedPanelActive();
  const phase = useSessionStore((state) =>
    resolveCompactionPhase({
      item,
      agent: selectCompactingAgent(state.sessions[serverId], agentId),
      isLastRow,
    }),
  );

  return (
    <View style={styles.container} testID={`compaction-line-${phase}`}>
      <View style={styles.line} />
      <View style={styles.label}>
        <CompactionIcon phase={phase} />
        <Text style={styles.text}>{describeCompaction(item, phase, t)}</Text>
        {phase === "running" ? (
          <LiveElapsed
            startedAt={item.timestamp}
            active={isPanelActive}
            style={styles.elapsed}
            testID="compaction-elapsed"
          />
        ) : null}
      </View>
      <View style={styles.line} />
    </View>
  );
});

function CompactionIcon({ phase }: { phase: CompactionPhase }): ReactElement {
  if (phase === "running") return <ThemedSpinner size="small" uniProps={mutedColorMapping} />;
  if (phase === "failed" || phase === "unfinished") {
    return <ThemedTriangleAlert size={ICON_SIZE} uniProps={mutedColorMapping} />;
  }
  return <ThemedScissors size={ICON_SIZE} uniProps={mutedColorMapping} />;
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    gap: theme.spacing[2],
  },
  // A long reason wraps instead of pushing the rules off the row, so they keep a stub.
  line: {
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: theme.spacing[4],
    height: 1,
    backgroundColor: theme.colors.border,
  },
  label: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  text: {
    flexShrink: 1,
    fontFamily: theme.fontFamily.ui,
    fontSize: 13,
    color: theme.colors.foregroundMuted,
  },
  elapsed: {
    fontFamily: theme.fontFamily.ui,
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    color: theme.colors.foregroundMuted,
  },
}));
