import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import { formatUsd } from "@getpaseo/protocol/spend/schemas";
import { MenuHeader } from "@/components/headers/menu-header";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { useIsCompactFormFactor } from "@/constants/layout";
import { usePageGutter } from "@/styles/page-gutter";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import {
  buildSpendView,
  describeSpendAnswer,
  type SpendChatRow,
  type SpendPeriod,
  type SpendProjectRow,
} from "./model";
import { useSpendReports } from "./use-spend-reports";

/**
 * Spend (owner decision Q282): what each project and chat spent today and this week, biggest
 * first. Tapping a project shows its chats; tapping a chat opens it. See docs/spend.md.
 */
export function SpendScreen(): ReactElement {
  const isFocused = useIsFocused();
  if (!isFocused) return <View style={styles.container} />;
  return <SpendScreenContent />;
}

function SpendScreenContent(): ReactElement {
  const { t } = useTranslation();
  const contentStyle = usePageGutter(styles.scrollContent);
  const [period, setPeriod] = useState<SpendPeriod>("today");
  const [drillKey, setDrillKey] = useState<string | null>(null);
  const hosts = useSpendReports();
  const { reports, awayHosts, failedHosts, unsupportedHosts } = hosts;
  const today = useMemo(() => buildSpendView(reports, "today"), [reports]);
  const week = useMemo(() => buildSpendView(reports, "week"), [reports]);
  const view = period === "today" ? today : week;
  const answer = describeSpendAnswer(hosts, view);
  const amountsKnown = reports.length > 0;
  const drilled = drillKey ? (view.projects.find((row) => row.key === drillKey) ?? null) : null;

  const options = useMemo<SegmentedControlOption<SpendPeriod>[]>(
    () => [
      {
        value: "today",
        label: t("spend.today", { amount: amountsKnown ? formatUsd(today.totalUsd) : "–" }),
        testID: "spend-tab-today",
      },
      {
        value: "week",
        label: t("spend.week", { amount: amountsKnown ? formatUsd(week.totalUsd) : "–" }),
        testID: "spend-tab-week",
      },
    ],
    [amountsKnown, t, today.totalUsd, week.totalUsd],
  );
  const handleBack = useCallback(() => setDrillKey(null), []);
  const title = drilled
    ? t("spend.titleProject", { project: drilled.name ?? t("spend.noProject") })
    : t("spend.title");
  const rows = drilled ? drilled.chats : view.projects;
  const maxUsd = rows[0]?.usd ?? 0;

  return (
    <View style={styles.container} testID="spend-screen">
      <MenuHeader title={title} />
      <ScrollView style={styles.scroll} contentContainerStyle={contentStyle}>
        <SegmentedControl
          options={options}
          value={period}
          onValueChange={setPeriod}
          size="sm"
          testID="spend-tabs"
          style={styles.tabs}
        />
        {drilled ? (
          <Button
            variant="ghost"
            size="sm"
            leftIcon={ChevronLeft}
            onPress={handleBack}
            style={styles.back}
            testID="spend-back"
          >
            {t("spend.allProjects")}
          </Button>
        ) : null}
        {answer === "none" ? (
          <Text style={styles.empty} testID="spend-empty">
            {period === "today" ? t("spend.emptyToday") : t("spend.emptyWeek")}
          </Text>
        ) : null}
        {answer === "unknown" ? (
          <Text style={styles.empty} testID="spend-not-known">
            {t("settingsHelp.spend.notKnown")}
          </Text>
        ) : null}
        <View style={styles.rows}>
          {drilled
            ? drilled.chats.map((chat) => (
                <SpendChatLine key={chat.key} chat={chat} maxUsd={maxUsd} />
              ))
            : view.projects.map((project) => (
                <SpendProjectLine
                  key={project.key}
                  project={project}
                  maxUsd={maxUsd}
                  onOpen={setDrillKey}
                />
              ))}
        </View>
        {!drilled && view.unknownChats > 0 ? (
          <Text style={styles.note} testID="spend-unknown">
            {t("spend.unknown", { count: view.unknownChats })}
          </Text>
        ) : null}
        {awayHosts.length > 0 ? (
          <Text style={styles.note} testID="spend-hosts-away">
            {t("settingsHelp.spend.hostsAway", { hosts: awayHosts.join(", ") })}
          </Text>
        ) : null}
        {failedHosts.length > 0 ? (
          <Text style={styles.note}>
            {t("spend.hostFailed", { hosts: failedHosts.join(", ") })}
          </Text>
        ) : null}
        {unsupportedHosts.length > 0 ? (
          <Text style={styles.note}>
            {t("spend.hostTooOld", { hosts: unsupportedHosts.join(", ") })}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

function SpendBar({ usd, maxUsd }: { usd: number; maxUsd: number }): ReactElement {
  const width = `${maxUsd > 0 ? Math.max(2, Math.round((usd / maxUsd) * 100)) : 0}%` as const;
  return (
    <View style={styles.bar}>
      <View style={[styles.barFill, { width }]} />
    </View>
  );
}

function SpendProjectLine({
  project,
  maxUsd,
  onOpen,
}: {
  project: SpendProjectRow;
  maxUsd: number;
  onOpen: (key: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onOpen(project.key), [onOpen, project.key]);
  return (
    <PressHighlight
      accessibilityRole="button"
      onPress={handlePress}
      style={styles.row}
      highlightStyle={styles.rowPressed}
      testID={`spend-project-${project.projectId ?? "none"}`}
    >
      <RowName>{project.name ?? t("spend.noProject")}</RowName>
      <SpendBar usd={project.usd} maxUsd={maxUsd} />
      <Text style={styles.amount}>{formatUsd(project.usd)}</Text>
    </PressHighlight>
  );
}

function SpendChatLine({ chat, maxUsd }: { chat: SpendChatRow; maxUsd: number }): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(() => {
    navigateToAgent({
      serverId: chat.serverId,
      agentId: chat.agentId,
      workspaceId: chat.workspaceId,
    });
  }, [chat.agentId, chat.serverId, chat.workspaceId]);
  const title = chat.title ?? t("spend.untitledChat");
  return (
    <PressHighlight
      accessibilityRole="button"
      onPress={handlePress}
      style={styles.row}
      highlightStyle={styles.rowPressed}
      testID={`spend-chat-${chat.agentId}`}
    >
      <RowName>{chat.archived ? t("spend.archivedChat", { title }) : title}</RowName>
      <SpendBar usd={chat.usd} maxUsd={maxUsd} />
      <Text style={styles.amount}>{formatUsd(chat.usd)}</Text>
    </PressHighlight>
  );
}

/** A row's name, as wide in every row, so that the bars start on one line. */
function RowName({ children }: { children: ReactNode }): ReactElement {
  const isCompact = useIsCompactFormFactor();
  return (
    <Text style={[styles.name, isCompact ? styles.nameCompact : styles.nameWide]} numberOfLines={1}>
      {children}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.canvas,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  // As wide as the tabs, like every other tab switch.
  tabs: {
    alignSelf: "flex-start",
  },
  scrollContent: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    gap: theme.spacing[3],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[6],
  },
  back: {
    alignSelf: "flex-start",
  },
  rows: {
    gap: theme.spacing[2],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    minHeight: 40,
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface2,
  },
  name: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  nameCompact: {
    width: 112,
  },
  nameWide: {
    width: 180,
  },
  bar: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
    backgroundColor: theme.colors.surface2,
  },
  barFill: {
    height: "100%",
    borderRadius: 3,
    backgroundColor: theme.colors.statusWarning,
  },
  amount: {
    minWidth: 56,
    textAlign: "right",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    fontVariant: ["tabular-nums"],
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    paddingTop: theme.spacing[6],
  },
  note: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
