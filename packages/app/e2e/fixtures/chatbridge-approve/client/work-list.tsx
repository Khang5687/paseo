import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useRest } from "./review-parts";
import type { CardStyles } from "./styles";

/** How long a pill says that something is out before it goes away. */
const FRESH_MS = 8_000;

/** Whether `at` was just now, by the host's clock. Draws again when it no longer is. */
export function useJustNow(at: number | null, now: number): boolean {
  const [over, setOver] = useState<number | null>(null);
  const left = at === null ? 0 : at + FRESH_MS - now;
  const fresh = at !== null && over !== at && left > 0;
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => setOver(at), left);
    return () => clearTimeout(timer);
    // A later `now` must not start the time again.
  }, [at, fresh]);
  return fresh;
}

/** What one pill counts. The first group that has something names it, so the order is who must act first. */
export interface WorkGroup {
  count: number;
  /** For one: "Send waits". */
  one: string;
  /** For more: "3 to send". */
  many: string;
  icon: string;
}

export function pillOf(groups: readonly WorkGroup[]): { label: string; icon: string } | null {
  const [first, ...others] = groups.filter(({ count }) => count > 0);
  if (!first) return null;
  const more = others.reduce((sum, { count }) => sum + count, 0);
  return { label: `${first.count > 1 ? first.many : first.one}${more > 0 ? ` +${more}` : ""}`, icon: first.icon };
}

/** "18:00", "Tue 08:30" or "29 Dec 08:30": a pill cuts more than about 17 letters. */
export function shortWhen(at: number, now: number): string {
  const [date, today] = [new Date(at), new Date(now)];
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  if (date.toDateString() === today.toDateString()) return time;
  const [weekday, month, day] = date.toDateString().split(" ");
  return at - now < 6 * 24 * 3_600_000 ? `${weekday} ${time}` : `${Number(day)} ${month} ${time}`;
}

/** The list behind the pill. A wide screen shows it in a popover; the sheet of a phone has its own title. */
export function WorkList({ title, children, styles }: { title: string | null; children: ReactNode; styles: CardStyles }) {
  return (
    <ScrollView style={styles.workList} contentContainerStyle={styles.workListContent} testID="work-list">
      {title === null ? null : (
        <Text accessibilityRole="header" style={styles.workListTitle}>
          {title}
        </Text>
      )}
      {children}
    </ScrollView>
  );
}

export interface WorkRowProps {
  /** Changes when a tap on the row would mean something else. */
  row: string;
  icon: string;
  tone: "good" | "bad" | "busy" | "quiet";
  text: string;
  /** Tells two rows with the same text apart: the first words. */
  about: string;
  /** For a screen reader, what a tap on the words does. */
  hint: string;
  onPress: (() => void) | null;
  action: { label: string; onPress: () => void } | null;
  busy: boolean;
  styles: CardStyles;
}

export function WorkRow({ row, icon, tone, text, about, hint, onPress, action, busy, styles }: WorkRowProps) {
  // A row leaves and the next one moves up under his finger.
  const { resting, finger, guard } = useRest(row, true);
  return (
    <View style={styles.workRow} {...finger} testID="work-row">
      <Pressable accessibilityRole="button" accessibilityHint={hint} disabled={onPress === null || resting} onPress={guard(() => onPress?.())} style={styles.workRowPress} testID="work-row-open">
        {tone === "busy" ? (
          <ActivityIndicator size="small" color={styles.muted.color} />
        ) : (
          <Icon name={icon} size={18} color={(tone === "good" ? styles.success : tone === "bad" ? styles.danger : styles.muted).color} />
        )}
        <View style={styles.workRowWords}>
          <Text numberOfLines={2} style={styles.workRowText}>
            {text}
          </Text>
          {about ? (
            <Text numberOfLines={1} style={styles.small}>
              {about}
            </Text>
          ) : null}
        </View>
      </Pressable>
      {action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${action.label}: ${text}`}
          disabled={busy || resting}
          onPress={guard(action.onPress)}
          style={busy || resting ? [styles.workRowButton, styles.faded] : styles.workRowButton}
          testID="work-row-action"
        >
          <Text style={styles.workRowButtonText}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
