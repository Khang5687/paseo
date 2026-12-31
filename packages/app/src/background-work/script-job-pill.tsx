import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import * as Clipboard from "expo-clipboard";
import {
  ComposerTrackPill,
  ComposerTrackProgress,
  ComposerTrackRow,
  type ComposerTrackPillSegment,
} from "@/composer/tracks";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { Button } from "@/components/ui/button";
import { WAITING_SHORT_TITLE_CHARS } from "./presentation";
import { scriptJobProgress, type ScriptJobItem, type ScriptJobProgress } from "./script-job";

/** The label counts minutes, so a tick every 15 s keeps it within a quarter of one. */
const TICK_MS = 15_000;
const COPIED_NOTICE_MS = 1500;
const NO_LINES: readonly string[] = [];

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function jobSegment(
  title: string,
  progress: ScriptJobProgress,
  bucket: "running" | "waiting",
): ComposerTrackPillSegment {
  const name =
    title.length > WAITING_SHORT_TITLE_CHARS
      ? `${title.slice(0, WAITING_SHORT_TITLE_CHARS - 1)}…`
      : title;
  const text = `${name} · ${progress.label}`;
  if (progress.state === "ok") return { bucket: "attention", text };
  if (progress.state === "failed") return { bucket: "failed", text };
  return {
    bucket,
    text,
    ...(progress.fraction === null
      ? {}
      : { progress: { fraction: progress.fraction, striped: progress.slow } }),
  };
}

/**
 * One script job (a fork build the agent started) above the composer: its name, a bar and the
 * time left. Tapping it opens its log. See docs/script-jobs.md.
 */
export function ScriptJobPill({
  item,
  bucket,
}: {
  item: ScriptJobItem;
  bucket: "running" | "waiting";
}) {
  const running = item.job.status === "running";
  const shown = useRetainedPanelActive();
  const now = useNow(running && shown);
  const progress = scriptJobProgress(item, now);
  const title = item.description ?? "";
  const segment = jobSegment(title, progress, bucket);
  return (
    <ComposerTrackPill
      testID="script-job"
      panelTitle={title}
      panelStatus={null}
      accessibilityLabel={`${title} · ${progress.label}`}
      segments={[segment]}
    >
      <ScriptJobDetails item={item} progress={progress} />
    </ComposerTrackPill>
  );
}

function ScriptJobDetails({
  item,
  progress,
}: {
  item: ScriptJobItem;
  progress: ScriptJobProgress;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const lines = item.outputTail ?? NO_LINES;
  const startedAt = new Date(item.startedAt);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copyLines = useCallback(() => {
    void Clipboard.setStringAsync(lines.join("\n")).then(() => setCopied(true));
  }, [lines]);
  return (
    <View testID="script-job-details">
      <ComposerTrackRow>
        <View style={styles.row}>
          <Text style={styles.title} testID="script-job-details-label">
            {progress.label}
          </Text>
          {progress.state === "running" && progress.fraction !== null ? (
            <View style={styles.bar}>
              <ComposerTrackProgress
                fraction={progress.fraction}
                striped={progress.slow}
                wide
                testID="script-job-details-bar"
              />
            </View>
          ) : null}
          <Text style={styles.facts}>
            {t("message.backgroundWork.detailsStarted")}{" "}
            {startedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
          </Text>
        </View>
      </ComposerTrackRow>
      {item.job.summary ? (
        <ComposerTrackRow>
          <View style={styles.row}>
            <Text style={styles.sectionLabel}>{t("message.scriptJobs.result")}</Text>
            <Text style={styles.title}>{item.job.summary}</Text>
          </View>
        </ComposerTrackRow>
      ) : null}
      <ComposerTrackRow>
        <View style={styles.row}>
          <Text style={styles.sectionLabel}>{t("message.scriptJobs.logFile")}</Text>
          <Text style={styles.output} selectable>
            {item.job.logPath}
          </Text>
        </View>
      </ComposerTrackRow>
      <ComposerTrackRow>
        <View style={styles.row}>
          <Text style={styles.sectionLabel}>{t("message.scriptJobs.log")}</Text>
          {lines.length ? (
            <Text
              style={[styles.output, styles.outputBlock]}
              selectable
              testID="script-job-details-log"
            >
              {lines.join("\n")}
            </Text>
          ) : (
            <Text style={styles.facts}>{t("message.scriptJobs.noLog")}</Text>
          )}
        </View>
      </ComposerTrackRow>
      {lines.length ? (
        <ComposerTrackRow>
          <Button variant="ghost" size="sm" onPress={copyLines}>
            {copied ? t("message.backgroundWork.detailsCopied") : t("message.scriptJobs.copyLog")}
          </Button>
        </ComposerTrackRow>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexGrow: 1, flexShrink: 1, flexBasis: "auto", minWidth: 0, gap: theme.spacing[1] },
  bar: { paddingVertical: theme.spacing[1] },
  title: { fontSize: theme.fontSize.base, color: theme.colors.foreground },
  facts: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  output: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    color: theme.colors.foregroundMuted,
  },
  outputBlock: { paddingTop: theme.spacing[1] },
  sectionLabel: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
}));
