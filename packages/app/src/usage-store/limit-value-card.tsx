import { useCallback, useMemo, useState, type ReactElement } from "react";
import {
  Text,
  View,
  type AccessibilityActionEvent,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PointerEvent,
} from "react-native";
import Svg, { Circle, Line, Path, Rect } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { UsageStoreLimitValue } from "@getpaseo/protocol/usage-store/schemas";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import type { Theme } from "@/styles/theme";
import {
  formatAxisDollars,
  layoutLimitChart,
  LIMIT_RANGES,
  nearestBar,
  timeTicks,
  viewLimitLogins,
  type LimitBarStep,
  type LimitChart,
  type LimitLoginView,
  type LimitRange,
  type LimitTotals,
  type LimitValueView,
} from "./limit-value";
import { formatDollars } from "./model";

const PLOT_HEIGHT = 140;
/** Above the plot, for the label of a bar that reaches the top. */
const LABEL_HEIGHT = 18;
const TIME_LABEL_WIDTH = 56;
const DOLLAR_AXIS_WIDTH = 48;
type Limit = UsageStoreLimitValue["limit"];
/** `app` is where else the same login is used. */
const LIMIT_NAMES: Record<Limit, { name: string; app: string }> = {
  claude: { name: "Claude", app: "Claude" },
  fable: { name: "Fable", app: "Claude" },
  chatgpt: { name: "ChatGPT", app: "ChatGPT" },
};
const STEP_ACTIONS = [{ name: "increment" }, { name: "decrement" }];

/**
 * What 1% of a login's week limit buys in list-price dollars: a bar where each step ended, with a
 * line of agents running. One login at a time, never a blend. See docs/usage-page.md.
 */
export function LimitValueCard({
  limitValue,
  hostLabel,
}: {
  /** Absent from a daemon that does not work it out yet. */
  limitValue: readonly UsageStoreLimitValue[] | undefined;
  hostLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  let message: string | null = null;
  // Daemons without `logins` sent the logins added up, a number that says nothing.
  if (!limitValue || limitValue.some((entry) => !entry.logins))
    message = t("usageStore.limitValue.needsUpdate", { host: hostLabel });
  else if (limitValue.length === 0) message = t("usageStore.limits.none");
  return (
    <View style={styles.card} testID="limit-value-card">
      <Text style={styles.title}>{t("usageStore.limitValue.title")}</Text>
      {message === null && limitValue ? (
        <LimitValueBody limitValue={limitValue} hostLabel={hostLabel} />
      ) : (
        <Text style={styles.muted} testID="limit-value-message">
          {message}
        </Text>
      )}
    </View>
  );
}

function LimitValueBody({
  limitValue,
  hostLabel,
}: {
  limitValue: readonly UsageStoreLimitValue[];
  hostLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  const [limit, setLimit] = useState<Limit>("claude");
  const [range, setRange] = useState<LimitRange>("24h");
  const [account, setAccount] = useState<string | null>(null);
  // A limit or a login can leave the store while the page is open; the first one takes its place.
  const current = limitValue.find((entry) => entry.limit === limit) ?? limitValue[0]!;
  const { logins, unknownUsd } = useMemo(
    () => viewLimitLogins(current, range, Date.now()),
    [current, range],
  );
  const shown = logins.find(({ login }) => login.account === account) ?? logins[0];
  const limitOptions = useMemo<SegmentedControlOption<Limit>[]>(
    () =>
      limitValue.map((entry) => ({
        value: entry.limit,
        label: LIMIT_NAMES[entry.limit].name,
        testID: `limit-value-limit-${entry.limit}`,
      })),
    [limitValue],
  );
  const rangeOptions = useMemo<SegmentedControlOption<LimitRange>[]>(
    () =>
      LIMIT_RANGES.map((value) => ({
        value,
        label: t(`usageStore.limitValue.ranges.${value}`),
        testID: `limit-value-range-${value}`,
      })),
    [t],
  );
  const { name, app } = LIMIT_NAMES[current.limit];

  return (
    <>
      <View style={styles.pickers}>
        {limitOptions.length > 1 ? (
          <SegmentedControl
            options={limitOptions}
            value={current.limit}
            onValueChange={setLimit}
            size="sm"
            testID="limit-value-limits"
          />
        ) : null}
        <SegmentedControl
          options={rangeOptions}
          value={range}
          onValueChange={setRange}
          size="sm"
          testID="limit-value-ranges"
        />
      </View>
      {shown ? (
        <>
          {logins.length > 1 ? (
            <View accessibilityRole="radiogroup" testID="limit-value-logins">
              {logins.map((entry) => (
                <LoginRow
                  key={entry.login.account}
                  entry={entry}
                  selected={entry === shown}
                  onSelect={setAccount}
                />
              ))}
            </View>
          ) : (
            <Text style={styles.muted} testID="limit-value-login">
              {[planName(shown.login.plan), shown.login.account].filter(Boolean).join(" · ")}
            </Text>
          )}
          <View style={styles.totalLine}>
            <Text style={styles.total} testID="limit-value-total">
              {dollars(shown.view.totals?.valueUsd)}
            </Text>
            <Text style={styles.muted}>{t("usageStore.listPrice")}</Text>
          </View>
          {/* Always a line, so a range with nothing to compare does not move the chart. */}
          <Text style={styles.muted} testID="limit-value-change">
            {changeText(shown.view.changePct, t)}
          </Text>
          <LimitValueChart view={shown.view} range={range} />
          {unknownUsd === null ? null : (
            <Text style={styles.muted} testID="limit-value-unknown-login">
              {t("usageStore.limitValue.unknownLogin", {
                amount: dollars(unknownUsd),
                limit: name,
              })}
            </Text>
          )}
          <Text style={styles.muted}>{t("usageStore.limitValue.note", { plan: app })}</Text>
        </>
      ) : (
        <Text style={styles.muted} testID="limit-value-message">
          {t("usageStore.limitValue.needsLogins", { host: hostLabel, limit: name })}
        </Text>
      )}
    </>
  );
}

/** The provider's own word, which can be lower case ("plus"). */
function planName(plan: string): string {
  return plan.charAt(0).toUpperCase() + plan.slice(1);
}

/** One login with its own number, so two plans can be compared; a press puts it in the chart. */
function LoginRow({
  entry: { login, view },
  selected,
  onSelect,
}: {
  entry: LimitLoginView;
  selected: boolean;
  onSelect: (account: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(login.account), [login.account, onSelect]);
  const accessibilityState = useMemo(() => ({ checked: selected }), [selected]);
  const value = dollars(view.totals?.valueUsd);
  const plan = planName(login.plan);
  return (
    <PressHighlight
      style={[styles.login, selected && styles.loginSelected]}
      highlightStyle={styles.loginSelected}
      onPress={handlePress}
      accessibilityRole="radio"
      accessibilityState={accessibilityState}
      aria-checked={selected}
      accessibilityLabel={[plan, login.account, value].filter(Boolean).join(", ")}
      testID={`limit-value-login-${login.account}`}
    >
      {plan ? <Text style={styles.loginPlan}>{plan}</Text> : null}
      <Text style={[styles.muted, styles.loginAccount]} numberOfLines={1}>
        {login.account}
      </Text>
      <Text style={styles.loginPlan}>{value}</Text>
    </PressHighlight>
  );
}

/** Unknown dollars read as a dash, never as $0. */
function dollars(value: number | null | undefined): string {
  return value == null ? "–" : formatDollars(value);
}

function changeText(changePct: number | null, t: TFunction): string {
  if (changePct === null) return t("usageStore.limitValue.noChange");
  if (changePct === 0) return t("usageStore.limitValue.same");
  return changePct > 0
    ? t("usageStore.limitValue.more", { percent: changePct })
    : t("usageStore.limitValue.less", { percent: -changePct });
}

function LimitValueChart({
  view,
  range,
}: {
  view: LimitValueView;
  range: LimitRange;
}): ReactElement {
  const { t, i18n } = useTranslation();
  const [width, setWidth] = useState(0);
  // Bars are named by their end, so a refresh or another range keeps or drops the choice by itself.
  const [pressedMs, setPressedMs] = useState<number | null>(null);
  const [hoveredMs, setHoveredMs] = useState<number | null>(null);
  const { steps, fromMs, toMs, totals } = view;
  const chart = useMemo(() => layoutLimitChart(view, width, PLOT_HEIGHT), [view, width]);
  const ticks = useMemo(() => timeTicks(range, fromMs, toMs), [range, fromMs, toMs]);
  const chosenMs = hoveredMs ?? pressedMs;
  const chosen = chart.bars.findIndex((bar) => bar.step.endMs === chosenMs);
  const step = chart.bars[chosen]?.step ?? null;

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    setWidth(event.nativeEvent.layout.width);
  }, []);
  const handleRelease = useCallback(
    (event: GestureResponderEvent) => {
      const index = nearestBar(chart.bars, event.nativeEvent.locationX);
      const endMs = index === null ? null : chart.bars[index]!.step.endMs;
      setPressedMs((current) => (current === endMs ? null : endMs));
    },
    [chart.bars],
  );
  const handlePointerMove = useCallback(
    (event: PointerEvent) => {
      // A finger dragging the page also moves over the chart.
      if (event.nativeEvent.pointerType !== "mouse") return;
      const index = nearestBar(chart.bars, event.nativeEvent.offsetX);
      setHoveredMs(index === null ? null : chart.bars[index]!.step.endMs);
    },
    [chart.bars],
  );
  const handlePointerLeave = useCallback(() => setHoveredMs(null), []);
  const handleAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => {
      const move = event.nativeEvent.actionName === "increment" ? 1 : -1;
      const { bars } = chart;
      const from = chosen === -1 ? bars.length : chosen;
      const next = bars[Math.max(0, Math.min(bars.length - 1, from + move))];
      if (next) setPressedMs(next.step.endMs);
    },
    [chart, chosen],
  );

  let heading = t("usageStore.limitValue.steps", { count: steps.length });
  if (step) heading = stepTime(step, i18n.language);
  else if (steps.length > 0) heading += ` · ${t("usageStore.limitValue.tapHint")}`;
  const shown: LimitTotals | null = step ?? totals;
  const value = dollars(shown?.valueUsd);
  const unrecorded =
    shown && shown.pricedPoints < shown.points ? t("usageStore.limitValue.unrecorded") : null;
  const accessibilityValue = useMemo(
    () => ({ text: [`${heading}: ${value}`, unrecorded].filter(Boolean).join(". ") }),
    [heading, unrecorded, value],
  );
  const dollarStep = chart.dollarTicks[1]!;

  return (
    <>
      <View style={styles.legend}>
        <View style={styles.legendItem}>
          <View style={styles.legendBar} />
          <Text style={styles.muted}>{t("usageStore.limitValue.perPoint")}</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={styles.legendLine} />
          <Text style={styles.muted}>{t("usageStore.limitValue.agents")}</Text>
        </View>
      </View>
      <View style={styles.plotRow}>
        <View style={styles.dollarAxis}>
          {chart.dollarTicks.map((tick, index) => (
            <Text
              key={tick}
              style={[styles.axisLabel, styles.dollarLabel, tickPlace(index)]}
              numberOfLines={1}
            >
              {formatAxisDollars(tick, dollarStep)}
            </Text>
          ))}
        </View>
        <View
          style={styles.plot}
          onLayout={handleLayout}
          onStartShouldSetResponder={isPressable}
          onResponderRelease={handleRelease}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={t("usageStore.limitValue.title")}
          accessibilityValue={accessibilityValue}
          accessibilityActions={STEP_ACTIONS}
          onAccessibilityAction={handleAccessibilityAction}
          testID="limit-value-plot"
        >
          <View style={styles.drawing}>
            {width > 0 ? (
              <ChartDrawing chart={chart} width={width} chosen={chosen} uniProps={chartColors} />
            ) : null}
          </View>
          {chart.bars.map((bar) =>
            bar.labelled && bar.height !== null && bar.step.valueUsd !== null ? (
              <Text
                key={bar.step.endMs}
                style={[
                  styles.barLabel,
                  {
                    left: Math.max(
                      0,
                      Math.min(
                        width - TIME_LABEL_WIDTH,
                        bar.x + (bar.width - TIME_LABEL_WIDTH) / 2,
                      ),
                    ),
                    bottom: bar.height,
                  },
                ]}
                numberOfLines={1}
              >
                {bar.step.valueUsd >= 10
                  ? `$${Math.round(bar.step.valueUsd).toLocaleString("en-US")}`
                  : `$${bar.step.valueUsd.toFixed(2)}`}
              </Text>
            ) : null,
          )}
          {steps.length === 0 ? (
            <View style={styles.emptyPlot}>
              <Text style={styles.emptyText} testID="limit-value-empty">
                {t("usageStore.limitValue.empty")}
              </Text>
            </View>
          ) : null}
        </View>
        <View style={styles.agentAxis}>
          {chart.agentTicks.map((tick, index) => (
            <Text key={tick} style={[styles.axisLabel, tickPlace(index)]}>
              {tick}
            </Text>
          ))}
        </View>
      </View>
      <View style={styles.timeAxis}>
        {ticks.map((tick) => (
          <Text
            key={tick.atMs}
            style={[
              styles.timeLabel,
              { left: ((tick.atMs - fromMs) / (toMs - fromMs)) * width - TIME_LABEL_WIDTH / 2 },
            ]}
            numberOfLines={1}
          >
            {new Date(tick.atMs).toLocaleString(
              i18n.language,
              tick.kind === "day" ? { weekday: "short" } : { hour: "numeric" },
            )}
          </Text>
        ))}
      </View>
      <View style={styles.readout} testID="limit-value-readout">
        <View style={styles.readoutHead}>
          <Text style={[styles.muted, styles.readoutTime]} numberOfLines={1}>
            {heading}
          </Text>
          <Text style={styles.readoutValue}>{value}</Text>
        </View>
        <View style={styles.facts}>
          <Fact label={t("usageStore.limitValue.spent")} value={dollars(shown?.costUsd)} />
          <Fact
            label={t("usageStore.limitValue.used")}
            value={shown ? `${Math.round(shown.points)}%` : "–"}
          />
          <Fact
            label={t("usageStore.limitValue.left")}
            value={shown ? `${Math.round(shown.leftPct)}%` : "–"}
          />
          <Fact
            label={t("usageStore.limitValue.agents")}
            value={shown ? String(Math.round(shown.agents * 10) / 10) : "–"}
          />
        </View>
        {/* Keeps its line in a range that needs it, so moving over the bars does not move the page. */}
        {totals && totals.pricedPoints < totals.points ? (
          <Text style={styles.muted} testID="limit-value-unrecorded">
            {unrecorded ?? " "}
          </Text>
        ) : null}
      </View>
    </>
  );
}

const isPressable = () => true;

/** Centres an axis value on its grid line, counted from the bottom. */
function tickPlace(index: number): { bottom: number } {
  return { bottom: (index * PLOT_HEIGHT) / 4 - LABEL_HEIGHT / 2 };
}

/** "Wed 14:00 – 15:00", or with the second day's name when the step runs past midnight. */
function stepTime(step: LimitBarStep, language: string): string {
  const start = new Date(step.startMs);
  const end = new Date(step.endMs);
  const time = { hour: "numeric", minute: "2-digit" } as const;
  const sameDay = start.toDateString() === end.toDateString();
  const from = start.toLocaleString(language, { weekday: "short", ...time });
  const to = end.toLocaleString(language, sameDay ? time : { weekday: "short", ...time });
  return `${from} – ${to}`;
}

function Fact({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <View style={styles.fact}>
      <Text style={styles.factValue} numberOfLines={1}>
        {value}
      </Text>
      <Text style={styles.muted} numberOfLines={2}>
        {label}
      </Text>
    </View>
  );
}

const chartColors = (theme: Theme) => ({
  barColor: theme.colors.statusWarning,
  lineColor: theme.colors.foregroundMuted,
  gridColor: theme.colors.border,
  cutColor: theme.colors.surface1,
});

// Wrap the whole SVG: withUnistyles adds a div on web, which cannot sit inside an SVG.
const ChartDrawing = withUnistyles(function ChartDrawing({
  chart,
  width,
  chosen,
  barColor,
  lineColor,
  gridColor,
  cutColor,
}: {
  chart: LimitChart;
  width: number;
  /** Index of the chosen bar, or -1. */
  chosen: number;
  barColor: string;
  lineColor: string;
  gridColor: string;
  /** The card behind the chart. */
  cutColor: string;
}): ReactElement {
  // One level per step: the number is a mean over the step, not a reading at a moment.
  const line = chart.bars
    .map(({ line: { fromX, toX, y } }, index) => {
      const inside = Math.max(1, Math.min(PLOT_HEIGHT - 1, y));
      return `${index === 0 ? "M" : "L"}${fromX} ${inside}L${toX} ${inside}`;
    })
    .join("");
  return (
    <Svg width={width} height={PLOT_HEIGHT}>
      {chart.dollarTicks.map((tick, index) => {
        const y = Math.max(0.5, PLOT_HEIGHT - (index * PLOT_HEIGHT) / 4 - 0.5);
        return (
          <Line key={tick} x1={0} x2={width} y1={y} y2={y} stroke={gridColor} strokeWidth={1} />
        );
      })}
      {chart.bars.map((bar, index) => {
        const fillOpacity = chosen === -1 || chosen === index ? 1 : 0.4;
        // A dot where the limit rose but nobody recorded the dollars, so it differs from a quiet hour.
        return bar.height === null ? (
          <Circle
            key={bar.x}
            cx={bar.x + bar.width / 2}
            cy={PLOT_HEIGHT - 7}
            r={chosen === index ? 3.5 : 2.5}
            fill={lineColor}
            fillOpacity={fillOpacity}
          />
        ) : (
          <Rect
            key={bar.x}
            x={bar.x}
            y={PLOT_HEIGHT - bar.height}
            width={bar.width}
            height={bar.height}
            fill={barColor}
            fillOpacity={fillOpacity}
          />
        );
      })}
      {/* A slanted cut near the top says that the bar goes on. */}
      {chart.bars.map((bar) =>
        bar.cut ? (
          <Line
            key={bar.x}
            x1={bar.x - 2}
            x2={bar.x + bar.width + 2}
            y1={14}
            y2={8}
            stroke={cutColor}
            strokeWidth={3}
          />
        ) : null,
      )}
      <Path d={line} fill="none" stroke={lineColor} strokeWidth={1} strokeLinejoin="round" />
    </Svg>
  );
});

const styles = StyleSheet.create((theme) => ({
  card: {
    gap: theme.spacing[2],
    marginTop: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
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
  pickers: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  login: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 44,
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
  },
  loginSelected: {
    backgroundColor: theme.colors.surface2,
  },
  loginPlan: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    fontVariant: ["tabular-nums"],
  },
  loginAccount: {
    flex: 1,
  },
  legend: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: theme.spacing[4],
    marginTop: theme.spacing[1],
  },
  legendItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  legendBar: {
    width: 10,
    height: 10,
    borderRadius: 2,
    backgroundColor: theme.colors.statusWarning,
  },
  legendLine: {
    width: 14,
    height: 1,
    backgroundColor: theme.colors.foregroundMuted,
  },
  plotRow: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  plot: {
    flex: 1,
    height: PLOT_HEIGHT + LABEL_HEIGHT,
  },
  drawing: {
    position: "absolute",
    bottom: 0,
    left: 0,
    pointerEvents: "none",
  },
  dollarAxis: {
    width: DOLLAR_AXIS_WIDTH,
  },
  agentAxis: {
    width: 24,
  },
  axisLabel: {
    position: "absolute",
    left: 0,
    right: 0,
    height: LABEL_HEIGHT,
    lineHeight: LABEL_HEIGHT,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  dollarLabel: {
    textAlign: "right",
  },
  barLabel: {
    position: "absolute",
    width: TIME_LABEL_WIDTH,
    height: LABEL_HEIGHT,
    lineHeight: LABEL_HEIGHT,
    textAlign: "center",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
    pointerEvents: "none",
  },
  emptyPlot: {
    position: "absolute",
    top: LABEL_HEIGHT,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    justifyContent: "center",
    pointerEvents: "none",
  },
  emptyText: {
    paddingHorizontal: theme.spacing[2],
    textAlign: "center",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    backgroundColor: theme.colors.surface1,
  },
  timeAxis: {
    height: LABEL_HEIGHT,
    marginLeft: DOLLAR_AXIS_WIDTH + theme.spacing[2],
  },
  timeLabel: {
    position: "absolute",
    width: TIME_LABEL_WIDTH,
    textAlign: "center",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  readout: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  readoutHead: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  readoutTime: {
    flexShrink: 1,
  },
  readoutValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    fontVariant: ["tabular-nums"],
  },
  facts: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  fact: {
    flex: 1,
  },
  factValue: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    fontVariant: ["tabular-nums"],
  },
}));
