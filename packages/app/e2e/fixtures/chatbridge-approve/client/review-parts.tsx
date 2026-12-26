// The look of a card that holds words for the owner to check. Nothing here knows about chats or apps.
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type ComponentRef, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import type { CardStyles } from "./styles";

export interface Choice {
  label: string;
  onPress: () => void;
}

export function Buttons({
  styles,
  busy,
  blocked = false,
  quiet,
  main,
}: {
  styles: CardStyles;
  busy: boolean;
  /** Nothing to send. */
  blocked?: boolean;
  quiet: Choice | null;
  main: Choice;
}) {
  return (
    <View style={styles.buttons}>
      {quiet ? (
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={quiet.onPress}
          style={styles.quiet}
          testID="send-card-quiet"
        >
          <Text style={styles.quietText}>{quiet.label}</Text>
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        disabled={busy || blocked}
        onPress={main.onPress}
        style={busy || blocked ? [styles.main, styles.faded] : styles.main}
        testID="send-card-main"
      >
        <Text style={styles.mainText}>{main.label}</Text>
      </Pressable>
    </View>
  );
}

export function BusyButton({ styles }: { styles: CardStyles }) {
  return (
    <View style={styles.buttons}>
      <View style={[styles.main, styles.faded]}>
        <ActivityIndicator color={styles.mainText.color} />
      </View>
    </View>
  );
}

export function Link({
  icon,
  label,
  onPress,
  styles,
}: {
  icon: string;
  label: string;
  onPress: () => void;
  styles: CardStyles;
}) {
  return (
    <Pressable accessibilityRole="button" hitSlop={6} onPress={onPress} style={styles.link} testID={`send-card-${label}`}>
      <Icon name={icon} size={15} color={styles.muted.color} />
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

export function Problem({ text, styles }: { text: string | null; styles: CardStyles }) {
  if (!text) return null;
  return (
    <View style={styles.problem} testID="send-card-problem">
      <Icon name="TriangleAlert" size={18} color={styles.danger.color} />
      <Text selectable style={styles.problemText}>
        {text}
      </Text>
    </View>
  );
}

/** Less than this hidden is only the space under the last line. */
const HIDDEN_ENOUGH = 24;

/** Several bubbles, in the room there is. Says so when some are out of sight, or he would send what he never saw. */
export function BubbleList({ children, styles }: { children: ReactNode; styles: CardStyles }) {
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const [room, setRoom] = useState(0);
  const [length, setLength] = useState(0);
  const [at, setAt] = useState(0);
  const more = room > 0 && length - room - at > HIDDEN_ENOUGH;
  return (
    <>
      <ScrollView
        ref={list}
        nestedScrollEnabled
        onContentSizeChange={(_width, height) => setLength(height)}
        onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
        onScroll={(event) => setAt(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={64}
        style={styles.body}
        contentContainerStyle={[styles.bodyContent, styles.several]}
        testID="send-card-body"
      >
        {children}
      </ScrollView>
      {more ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => list.current?.scrollTo({ y: at + room * 0.8, animated: true })}
          style={styles.more}
          testID="send-card-more"
        >
          <Icon name="ChevronDown" size={15} color={styles.muted.color} />
          <Text style={styles.linkText}>More below</Text>
        </Pressable>
      ) : null}
    </>
  );
}

/** How far one bubble got. */
export interface Mark {
  label: string;
  tone: "good" | "bad" | "busy" | "quiet";
}

function MarkLine({ mark, styles }: { mark: Mark; styles: CardStyles }) {
  return (
    <View style={styles.link} testID="send-card-mark">
      {mark.tone === "good" ? <Icon name="Check" size={15} color={styles.success.color} /> : null}
      {mark.tone === "bad" ? <Icon name="TriangleAlert" size={15} color={styles.danger.color} /> : null}
      {mark.tone === "busy" ? <ActivityIndicator size="small" color={styles.muted.color} /> : null}
      <Text style={styles.linkText}>{mark.label}</Text>
    </View>
  );
}

/** One bubble with what belongs to it: its files, how far it got, and what he can do with it. */
export function Bubble({
  text,
  mark = null,
  children,
  links,
  styles,
}: {
  text: string;
  mark?: Mark | null;
  /** The files. */
  children?: ReactNode;
  links?: ReactNode;
  styles: CardStyles;
}) {
  return (
    <View style={styles.message} testID="send-card-message">
      {text === "" ? null : (
        <View style={mark?.tone === "good" ? [styles.bubble, styles.past] : styles.bubble}>
          <Text selectable style={styles.bubbleText}>
            {text}
          </Text>
        </View>
      )}
      {children}
      {mark || links ? (
        <View style={styles.links}>
          {mark ? <MarkLine mark={mark} styles={styles} /> : null}
          {links}
        </View>
      ) : null}
    </View>
  );
}

/** What is left of a bubble he took off, so a slip of the thumb costs nothing. */
export function RemovedBubble({ text, onPutBack, styles }: { text: string; onPutBack: () => void; styles: CardStyles }) {
  return (
    <View style={styles.removed} testID="send-card-removed">
      <Text numberOfLines={1} style={styles.removedText}>
        {`Removed: ${text}`}
      </Text>
      <Link icon="Undo2" label="Put back" onPress={onPutBack} styles={styles} />
    </View>
  );
}
