import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type {
  UsageStorePeriod,
  UsageStoreReport,
  UsageStoreRow,
  UsageStoreRunDay,
  UsageStoreSplit,
  UsageStoreTaps,
} from "@getpaseo/protocol/usage-store/schemas";
import type { TFunction } from "i18next";
import { MenuHeader } from "@/components/headers/menu-header";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { useAppSettings } from "@/hooks/use-settings";
import { useIsCompactFormFactor } from "@/constants/layout";
import { usePageGutter } from "@/styles/page-gutter";
import {
  barPercent,
  buildAccountCards,
  formatDollars,
  formatDuration,
  formatTokenCount,
  newestCollected,
  summarizeRunDays,
  summarizeTaps,
  tapScreenKey,
  type UsageAccountCard,
  type UsageStoreStatus,
  type UsageStoreTab,
} from "./model";
import { LimitValueCard } from "./limit-value-card";
import { useUsageStoreReport, useUsageStoreStatus } from "./use-usage-store-report";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { buildSpendRoute } from "@/utils/host-routes";

const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedChevronDown = withUnistyles(ChevronDown);
const warningColor = (theme: Theme) => ({ color: theme.colors.statusWarning });
const openIcon = <ThemedChevronDown size={ICON_SIZE.md} uniProps={warningColor} />;
const closedIcon = <ThemedChevronRight size={ICON_SIZE.md} uniProps={warningColor} />;

const PERIODS: readonly UsageStorePeriod[] = ["today", "week", "month", "all"];
const SPLITS: readonly UsageStoreSplit[] = ["tool", "project", "agent", "model", "account"];
const CHART_HEIGHT = 120;
const HOUR_CHART_HEIGHT = 72;
const HOUR_TICKS = [0, 6, 12, 18] as const;

function openSpend(): void {
  router.push(buildSpendRoute());
}

/** The way on from a page without numbers: Spend works on every computer. */
function OpenSpend(): ReactElement {
  const { t } = useTranslation();
  return (
    <Button
      variant="outline"
      size="sm"
      onPress={openSpend}
      style={styles.openSpend}
      testID="usage-store-open-spend"
    >
      {t("settingsHelp.openSpend")}
    </Button>
  );
}

/**
 * Agent usage (owner decisions Q857, Q859, Q875): what agents cost on every machine, split five
 * ways, with plan limits; their runs, fails and the time they waited on the owner; and the owner's
 * own taps (Q858). Read from the usage store on the host that has it. Counts, names and dollars
 * only. See docs/usage-page.md.
 */
export function UsageStoreScreen(): ReactElement {
  const isFocused = useIsFocused();
  if (!isFocused) return <View style={styles.container} />;
  return <UsageStoreScreenContent />;
}

function UsageStoreScreenContent(): ReactElement {
  const { t, i18n } = useTranslation();
  const contentStyle = usePageGutter(styles.scrollContent);
  const [tab, setTab] = useState<UsageStoreTab>("agents");
  const reportState = useUsageStoreReport();
  const { host, report } = reportState;
  const status = useUsageStoreStatus(reportState);
  const tabs = useMemo<SegmentedControlOption<UsageStoreTab>[]>(
    () => [
      { value: "agents", label: t("usageStore.tabs.agents"), testID: "usage-store-tab-agents" },
      { value: "runs", label: t("usageStore.tabs.runs"), testID: "usage-store-tab-runs" },
      { value: "taps", label: t("usageStore.tabs.taps"), testID: "usage-store-tab-taps" },
    ],
    [t],
  );
  const collected = report ? newestCollected(report) : null;

  return (
    <View style={styles.container} testID="usage-store-screen">
      <MenuHeader title={t("usageStore.title")} />
      <ScrollView style={styles.scroll} contentContainerStyle={contentStyle}>
        <SegmentedControl
          options={tabs}
          value={tab}
          onValueChange={setTab}
          size="sm"
          testID="usage-store-tabs"
          style={styles.tabs}
        />
        {report && host && tab === "agents" ? (
          <AgentsTab report={report} hostLabel={host.label} />
        ) : null}
        {report && tab === "runs" ? <RunsTab report={report} /> : null}
        {report && host && tab === "taps" ? (
          <TapsTabOrUpdate taps={report.taps} hostLabel={host.label} />
        ) : null}
        {status ? <UsageStoreStatusText status={status} hostLabel={host?.label ?? ""} /> : null}
        {status && status.kind !== "loading" && !report ? <OpenSpend /> : null}
        {report && host ? (
          <Text style={styles.note} testID="usage-store-updated">
            {collected
              ? t("usageStore.updated", {
                  time: new Date(collected).toLocaleString(i18n.language, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                  host: host.label,
                })
              : t("usageStore.fromHost", { host: host.label })}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

/** Fills the usage store; run it on the computer the daemon runs on (docs/usage-page.md). */
const FILL_COMMAND = "agent-home usage store";

function UsageStoreStatusText({
  status,
  hostLabel,
}: {
  status: UsageStoreStatus;
  hostLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  let text: string;
  switch (status.kind) {
    case "loading":
      text = t("usageStore.loading");
      break;
    case "failed":
      text = t("usageStore.hostFailed", { host: hostLabel });
      break;
    case "away":
      text = t("usageStore.away", { hosts: status.hosts.join(", ") });
      break;
    case "none":
      text = t("usageStore.noStore");
      break;
  }
  return (
    <View testID="usage-store-status">
      <Text style={styles.empty}>{text}</Text>
      {status.kind === "none" ? (
        <Text style={styles.empty}>{t("usageStore.howToFill", { command: FILL_COMMAND })}</Text>
      ) : null}
    </View>
  );
}

function Bar({
  percent,
  tone = "cost",
}: {
  percent: number;
  tone?: "cost" | "limit" | "failed";
}): ReactElement {
  const width = `${percent}%` as const;
  return (
    <View style={styles.bar}>
      <View
        style={[
          styles.barFill,
          tone === "limit" && styles.barFillLimit,
          tone === "failed" && styles.barFillFailed,
          { width },
        ]}
      />
    </View>
  );
}

function AgentsTab({
  report,
  hostLabel,
}: {
  report: UsageStoreReport;
  hostLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<UsageStorePeriod>("week");
  const [split, setSplit] = useState<UsageStoreSplit>("project");
  const breakdown = report.periods[period];
  const splitOptions = useMemo<SegmentedControlOption<UsageStoreSplit>[]>(
    () =>
      SPLITS.map((value) => ({
        value,
        label: t(`usageStore.splits.${value}`),
        testID: `usage-store-split-${value}`,
      })),
    [t],
  );
  const accountCards = useMemo(
    () => (split === "account" ? buildAccountCards(breakdown.account, report.limits) : []),
    [breakdown.account, report.limits, split],
  );
  const rows = breakdown[split];
  const maxUsd = rows[0]?.costUsd ?? 0;
  const empty = split === "account" ? accountCards.length === 0 : rows.length === 0;

  return (
    <>
      <PeriodPicker period={period} onChange={setPeriod} />
      <View style={styles.totalLine}>
        <Text style={styles.total} testID="usage-store-total">
          {formatDollars(breakdown.total.costUsd)}
        </Text>
        <Text style={styles.muted}>{t("usageStore.listPrice")}</Text>
        <Text style={styles.muted}>
          {t("usageStore.amount", { amount: formatTokenCount(breakdown.total.tokens) })}
        </Text>
      </View>
      <SegmentedControl
        options={splitOptions}
        value={split}
        onValueChange={setSplit}
        size="sm"
        testID="usage-store-splits"
        style={styles.tabs}
      />
      {empty ? (
        <Text style={styles.empty} testID="usage-store-empty">
          {t("usageStore.emptyPeriod")}
        </Text>
      ) : null}
      {split === "account" ? (
        <View style={styles.rows}>
          {accountCards.map((card) => (
            <AccountCard key={card.account} card={card} />
          ))}
        </View>
      ) : (
        <View style={styles.rows}>
          {rows.map((row) => (
            <CostRow key={row.key} row={row} maxUsd={maxUsd} split={split} />
          ))}
        </View>
      )}
      <LimitValueCard limitValue={report.limitValue} hostLabel={hostLabel} />
    </>
  );
}

function CostRow({
  row,
  maxUsd,
  split,
}: {
  row: UsageStoreRow;
  maxUsd: number;
  split: UsageStoreSplit;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.row} testID={`usage-store-row-${split}-${row.key || "unknown"}`}>
      <RowName>{row.key || t("usageStore.unknown")}</RowName>
      <Bar percent={barPercent(row.costUsd, maxUsd)} />
      <Text style={styles.amount}>{formatDollars(row.costUsd)}</Text>
    </View>
  );
}

function AccountCard({ card }: { card: UsageAccountCard }): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.card} testID={`usage-store-account-${card.account || "unknown"}`}>
      <View style={styles.cardHead}>
        <Text style={styles.cardTitle} numberOfLines={1}>
          {card.account || t("usageStore.unknown")}
        </Text>
        {card.providers.length > 0 ? (
          <Text style={styles.muted} numberOfLines={1}>
            {card.providers.join(", ")}
          </Text>
        ) : null}
        <View style={styles.spacer} />
        <Text style={styles.amount}>{formatDollars(card.amount.costUsd)}</Text>
      </View>
      {card.fiveHour ? (
        <LimitLine label={t("usageStore.limits.fiveHour")} usedPct={card.fiveHour.usedPct} />
      ) : null}
      {card.week ? (
        <LimitLine label={t("usageStore.limits.week")} usedPct={card.week.usedPct} />
      ) : null}
      {!card.fiveHour && !card.week ? (
        <Text style={styles.muted}>{t("usageStore.limits.none")}</Text>
      ) : null}
    </View>
  );
}

function LimitLine({ label, usedPct }: { label: string; usedPct: number }): ReactElement {
  const percent = Math.max(0, Math.min(100, Math.round(usedPct)));
  return (
    <View style={styles.limitLine}>
      <Text style={styles.limitLabel}>{label}</Text>
      <Bar percent={percent} tone="limit" />
      <Text style={styles.limitPct}>{`${percent}%`}</Text>
    </View>
  );
}

function RunsTab({ report }: { report: UsageStoreReport }): ReactElement {
  const { t } = useTranslation();
  const [dayIndex, setDayIndex] = useState<number | null>(null);
  const [waitsOpen, setWaitsOpen] = useState(false);
  const { days, typicalRunS } = report.runs;
  const summary = useMemo(() => summarizeRunDays(days), [days]);
  const day = dayIndex === null ? null : (days[dayIndex] ?? null);
  const handleBack = useCallback(() => setDayIndex(null), []);
  const toggleWaits = useCallback(() => setWaitsOpen((open) => !open), []);
  const waitsState = useMemo(() => ({ expanded: waitsOpen }), [waitsOpen]);

  return (
    <>
      {day ? (
        <RunDayDetail day={day} onBack={handleBack} />
      ) : (
        <>
          <Text style={styles.muted}>{t("usageStore.runs.lastDays", { count: days.length })}</Text>
          <View style={styles.summaryLine}>
            <Text style={styles.summary} testID="usage-store-runs-total">
              {t("usageStore.runs.count", { count: summary.runs })}
            </Text>
            {summary.failed > 0 ? (
              <Text style={styles.failedText}>
                {t("usageStore.runs.failed", { failed: summary.failed })}
              </Text>
            ) : null}
            {typicalRunS !== null ? (
              <Text style={styles.muted}>
                {t("usageStore.runs.typical", { duration: formatDuration(typicalRunS) })}
              </Text>
            ) : null}
          </View>
          <View style={styles.chart}>
            {days.map((entry, index) => (
              <RunDayColumn
                key={entry.startMs}
                day={entry}
                index={index}
                maxRuns={summary.maxRuns}
                onOpen={setDayIndex}
              />
            ))}
          </View>
        </>
      )}
      <PressHighlight
        accessibilityRole="button"
        accessibilityState={waitsState}
        onPress={toggleWaits}
        style={styles.waitCard}
        highlightStyle={styles.waitCardPressed}
        testID="usage-store-waits"
      >
        <View style={styles.waitText}>
          <Text style={styles.waitLabel}>{t("usageStore.waits.title")}</Text>
          <Text style={styles.waitTotal}>{waitSummary(report.waits, t)}</Text>
        </View>
        {waitsOpen ? openIcon : closedIcon}
      </PressHighlight>
      {waitsOpen ? <WaitList report={report} /> : null}
    </>
  );
}

/** "half within 12 min · 3 still open (oldest 2 d 4 h)"; the open part only when some are open. */
function waitSummary(waits: UsageStoreReport["waits"], t: TFunction): string {
  const answered =
    waits.answeredMedianS === null
      ? t("usageStore.waits.noAnswers")
      : t("usageStore.waits.median", { duration: formatDuration(waits.answeredMedianS) });
  if (waits.open === 0 || waits.oldestOpenS === null) return answered;
  const open = t("usageStore.waits.stillOpen", {
    count: waits.open,
    duration: formatDuration(waits.oldestOpenS),
  });
  return `${answered} · ${open}`;
}

function RunDayColumn({
  day,
  index,
  maxRuns,
  onOpen,
}: {
  day: UsageStoreRunDay;
  index: number;
  maxRuns: number;
  onOpen: (index: number) => void;
}): ReactElement {
  const { i18n } = useTranslation();
  const handlePress = useCallback(() => onOpen(index), [index, onOpen]);
  const height = `${barPercent(day.runs, maxRuns)}%` as const;
  const failedHeight = `${day.runs > 0 ? barPercent(day.failed, day.runs) : 0}%` as const;
  const label = new Date(day.startMs).toLocaleDateString(i18n.language, { weekday: "short" });
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${day.runs}`}
      onPress={handlePress}
      style={styles.column}
      highlightStyle={styles.columnPressed}
      testID={`usage-store-day-${index}`}
    >
      <Text style={styles.columnCount} numberOfLines={1}>
        {day.runs}
        {day.failed > 0 ? <Text style={styles.failedText}>{` ${day.failed}`}</Text> : null}
      </Text>
      <View style={styles.columnTrack}>
        <View style={[styles.columnBar, { height }]}>
          <View style={[styles.columnFailed, { height: failedHeight }]} />
        </View>
      </View>
      <Text style={styles.columnLabel} numberOfLines={1}>
        {label}
      </Text>
    </PressHighlight>
  );
}

function RunDayDetail({ day, onBack }: { day: UsageStoreRunDay; onBack: () => void }) {
  const { t, i18n } = useTranslation();
  const name = new Date(day.startMs).toLocaleDateString(i18n.language, { weekday: "long" });
  const longest = day.failedRuns[0]?.durationS ?? 0;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        leftIcon={ChevronLeft}
        onPress={onBack}
        style={styles.back}
        testID="usage-store-day-back"
      >
        {t("usageStore.runs.back")}
      </Button>
      <View style={styles.summaryLine}>
        <Text style={styles.summary} testID="usage-store-day-title">
          {t("usageStore.runs.dayTitle", {
            day: name,
            runs: t("usageStore.runs.count", { count: day.runs }),
          })}
        </Text>
        {day.failed > 0 ? (
          <Text style={styles.failedText}>
            {t("usageStore.runs.failed", { failed: day.failed })}
          </Text>
        ) : null}
      </View>
      {day.failedRuns.length === 0 ? (
        <Text style={styles.empty}>{t("usageStore.runs.noFailed")}</Text>
      ) : (
        <>
          <Text style={styles.sectionLabel}>{t("usageStore.runs.failedHeading")}</Text>
          <View style={styles.rows}>
            {day.failedRuns.map((run) => (
              <View key={run.id} style={styles.row} testID={`usage-store-failed-${run.id}`}>
                <RowName>
                  {run.agent || t("usageStore.unknown")}
                  {run.job ? <Text style={styles.muted}>{` ${run.job}`}</Text> : null}
                </RowName>
                <Bar percent={barPercent(run.durationS, longest)} tone="failed" />
                <Text style={styles.amount}>{formatDuration(run.durationS)}</Text>
              </View>
            ))}
          </View>
        </>
      )}
    </>
  );
}

function PeriodPicker({
  period,
  onChange,
}: {
  period: UsageStorePeriod;
  onChange: (period: UsageStorePeriod) => void;
}): ReactElement {
  const { t } = useTranslation();
  const options = useMemo<SegmentedControlOption<UsageStorePeriod>[]>(
    () =>
      PERIODS.map((value) => ({
        value,
        label: t(`usageStore.periods.${value}`),
        testID: `usage-store-period-${value}`,
      })),
    [t],
  );
  return (
    <SegmentedControl
      options={options}
      value={period}
      onValueChange={onChange}
      size="sm"
      testID="usage-store-periods"
      style={styles.tabs}
    />
  );
}

/** A daemon from before taps sends a report without them. */
function TapsTabOrUpdate({
  taps,
  hostLabel,
}: {
  taps: UsageStoreTaps | undefined;
  hostLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  if (taps) return <TapsTab taps={taps} />;
  return (
    <Text style={styles.empty} testID="usage-store-taps-update">
      {t("usageStore.taps.needsUpdate", { host: hostLabel })}
    </Text>
  );
}

/** Most used screens and time of day for the period; chats opened over the last seven days. */
function TapsTab({ taps }: { taps: UsageStoreTaps }): ReactElement {
  const { t, i18n } = useTranslation();
  const { settings } = useAppSettings();
  const [period, setPeriod] = useState<UsageStorePeriod>("week");
  const summary = useMemo(() => summarizeTaps(taps, period), [taps, period]);

  return (
    <>
      {settings.recordTaps ? null : (
        <Text style={styles.muted} testID="usage-store-taps-off">
          {t("usageStore.taps.off")}
        </Text>
      )}
      <PeriodPicker period={period} onChange={setPeriod} />
      <Text style={styles.sectionLabel}>{t("usageStore.taps.screensHeading")}</Text>
      {summary.screens.length === 0 ? (
        <Text style={styles.empty} testID="usage-store-taps-empty">
          {t("usageStore.taps.empty")}
        </Text>
      ) : (
        <View style={styles.rows}>
          {summary.screens.map((screen) => (
            <View
              key={screen.event}
              style={styles.row}
              testID={`usage-store-screen-${screen.event}`}
            >
              <RowName>
                {t(`usageStore.taps.screens.${tapScreenKey(screen.event)}`, {
                  defaultValue: tapScreenKey(screen.event),
                })}
              </RowName>
              <Bar percent={barPercent(screen.count, summary.maxScreen)} tone="limit" />
              <Text style={styles.amount}>{screen.count.toLocaleString(i18n.language)}</Text>
            </View>
          ))}
        </View>
      )}

      <View style={styles.summaryLine}>
        <Text style={styles.sectionLabel}>{t("usageStore.taps.hoursHeading")}</Text>
        <Text style={styles.muted}>{t("usageStore.taps.tapCount", { total: summary.taps })}</Text>
      </View>
      <View style={styles.hourChart} testID="usage-store-taps-hours">
        {summary.hours.map((count, hour) => (
          <View
            // oxlint-disable-next-line no-array-index-key -- the 24 hours are fixed slots
            key={hour}
            style={styles.hourColumn}
            accessible
            accessibilityLabel={`${hour}:00 ${count}`}
          >
            <View style={styles.hourTrack}>
              <View
                style={[styles.hourBar, { height: `${barPercent(count, summary.maxHour)}%` }]}
              />
            </View>
          </View>
        ))}
      </View>
      {/* One label per six hours, under the first of its six bars. */}
      <View style={styles.hourAxis}>
        {HOUR_TICKS.map((hour) => (
          <Text key={hour} style={styles.hourLabel}>
            {String(hour)}
          </Text>
        ))}
      </View>

      <View style={styles.summaryLine}>
        <Text style={styles.sectionLabel}>{t("usageStore.taps.chatsHeading")}</Text>
        <Text style={styles.muted}>
          {t("usageStore.runs.lastDays", { count: taps.chatDays.length })}
        </Text>
      </View>
      <View style={styles.chart} testID="usage-store-taps-chats">
        {taps.chatDays.map((day, index) => {
          const label = new Date(day.startMs).toLocaleDateString(i18n.language, {
            weekday: "short",
          });
          return (
            <View
              key={day.startMs}
              style={styles.column}
              accessible
              accessibilityLabel={`${label}: ${day.chats}`}
              testID={`usage-store-chats-${index}`}
            >
              <Text style={styles.columnCount} numberOfLines={1}>
                {day.chats}
              </Text>
              <View style={styles.columnTrack}>
                <View
                  style={[
                    styles.columnBar,
                    { height: `${barPercent(day.chats, summary.maxChats)}%` },
                  ]}
                />
              </View>
              <Text style={styles.columnLabel} numberOfLines={1}>
                {label}
              </Text>
            </View>
          );
        })}
      </View>
      <Text style={styles.note}>{t("usageStore.taps.privacy")}</Text>
    </>
  );
}

function WaitList({ report }: { report: UsageStoreReport }): ReactElement {
  const { t } = useTranslation();
  const { longest } = report.waits;
  if (longest.length === 0) {
    return <Text style={styles.empty}>{t("usageStore.waits.none")}</Text>;
  }
  return (
    <View style={styles.rows} testID="usage-store-wait-list">
      <Text style={styles.sectionLabel}>{t("usageStore.waits.longest")}</Text>
      {longest.map((wait) => (
        <View key={`${wait.project}:${wait.question}`} style={styles.row}>
          <RowName>
            {wait.question}
            <Text style={styles.muted}>{` ${wait.project}`}</Text>
          </RowName>
          <View style={styles.spacer} />
          {wait.answered === "" ? (
            <Text style={styles.openTag}>{t("usageStore.waits.open")}</Text>
          ) : null}
          <Text style={styles.amount}>{formatDuration(wait.waitedS)}</Text>
        </View>
      ))}
    </View>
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
  totalLine: {
    flexDirection: "row",
    alignItems: "baseline",
    flexWrap: "wrap",
    columnGap: theme.spacing[2],
  },
  total: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize["2xl"],
    fontWeight: theme.fontWeight.semibold,
    fontVariant: ["tabular-nums"],
  },
  summaryLine: {
    flexDirection: "row",
    alignItems: "baseline",
    flexWrap: "wrap",
    columnGap: theme.spacing[2],
  },
  summary: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.semibold,
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  failedText: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
  },
  sectionLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    textTransform: "uppercase",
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
  name: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  nameCompact: {
    width: 128,
  },
  nameWide: {
    width: 200,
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
  barFillLimit: {
    backgroundColor: theme.colors.accent,
  },
  barFillFailed: {
    backgroundColor: theme.colors.statusDanger,
  },
  amount: {
    minWidth: 56,
    textAlign: "right",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    fontVariant: ["tabular-nums"],
  },
  card: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  cardHead: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: theme.spacing[2],
  },
  cardTitle: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  spacer: {
    flex: 1,
  },
  limitLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  limitLabel: {
    width: 56,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  limitPct: {
    minWidth: 40,
    textAlign: "right",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  chart: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: theme.spacing[2],
  },
  column: {
    flex: 1,
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  columnPressed: {
    backgroundColor: theme.colors.surface2,
  },
  columnCount: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  columnTrack: {
    width: "70%",
    height: CHART_HEIGHT,
    justifyContent: "flex-end",
  },
  columnBar: {
    width: "100%",
    borderRadius: theme.borderRadius.base,
    overflow: "hidden",
    backgroundColor: theme.colors.accent,
  },
  columnFailed: {
    width: "100%",
    backgroundColor: theme.colors.statusDanger,
  },
  columnLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  waitCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 44,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.statusWarning,
    backgroundColor: theme.colors.statusWarningTint,
  },
  waitCardPressed: {
    opacity: 0.8,
  },
  waitText: {
    flex: 1,
    gap: theme.spacing[1],
  },
  waitLabel: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  waitTotal: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    fontVariant: ["tabular-nums"],
  },
  openTag: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    paddingTop: theme.spacing[4],
  },
  openSpend: {
    alignSelf: "center",
  },
  note: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  hourChart: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 2,
  },
  hourColumn: {
    flex: 1,
  },
  hourAxis: {
    flexDirection: "row",
    marginTop: -theme.spacing[2],
  },
  hourTrack: {
    width: "100%",
    height: HOUR_CHART_HEIGHT,
    justifyContent: "flex-end",
    borderRadius: 2,
    backgroundColor: theme.colors.surface1,
  },
  hourBar: {
    width: "100%",
    borderRadius: 2,
    backgroundColor: theme.colors.accent,
  },
  hourLabel: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
}));
