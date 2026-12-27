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

/** The list behind the pill: a sheet on a phone, a popover on a wide screen. The host gives it no edge and no scroll. */
export function WorkList({ title, children, styles }: { title: string; children: ReactNode; styles: CardStyles }) {
  return (
    <ScrollView style={styles.workList} contentContainerStyle={styles.workListContent} testID="work-list">
      <Text accessibilityRole="header" style={styles.workListTitle}>
        {title}
      </Text>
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
      <Pressable accessibilityRole="button" accessibilityHint={hint} disabled={onPress === null} onPress={guard(() => onPress?.())} style={styles.workRowPress} testID="work-row-open">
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
