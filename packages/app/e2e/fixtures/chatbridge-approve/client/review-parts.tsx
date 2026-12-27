// The look of a card that holds words for the owner to check. Nothing here knows about chats or apps.
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { ActivityIndicator, Animated, Keyboard, PanResponder, Pressable, Text, View, type GestureResponderHandlers } from "react-native";
import { FADE, MORE, type CardStyles } from "./styles";

export interface Choice {
  label: string;
  onPress: () => void;
}

/** Longer than the gap between two quick taps, and long enough to see that something changed. */
const REST_MS = 1000;
/** After he opened the card himself: the second half of a double tap still counts for nothing. */
const OPENED_REST_MS = 400;

/**
 * Buttons change under his finger: Done becomes Send, Send becomes "Yes, send", one card leaves and the next moves up.
 * So a row takes no press for a moment after `row` changed, and a press counts only for the row the finger went down on.
 * A press in that moment starts it again, so quick taps in a row never get through.
 * `opened`: he just opened the card, so its first row looks awake and rests for less.
 */
export function useRest(row: string, opened = false) {
  const first = useRef(opened);
  const [resting, setResting] = useState(!opened);
  const awake = useRef(false);
  /** The row under the finger, "" while it rested. Null for a press without a finger, as from a screen reader. */
  const under = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const restMs = useRef(REST_MS);
  const wakeLater = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      awake.current = true;
      setResting(false);
    }, restMs.current);
  };
  // Before the new row is on the screen, so no press can come first.
  useLayoutEffect(() => {
    awake.current = false;
    setResting(!first.current);
    restMs.current = first.current ? OPENED_REST_MS : REST_MS;
    first.current = false;
    wakeLater();
    return () => clearTimeout(timer.current);
  }, [row]);
  const onDown = () => {
    under.current = awake.current ? row : "";
    if (!awake.current) wakeLater();
  };
  return {
    resting,
    /** For the view around the buttons. A key press has no finger, and the button keeps it to itself. */
    finger: { onTouchStart: onDown, onPointerDown: onDown, onKeyDownCapture: () => (under.current = null) },
    guard: (press: () => void) => () => {
      const from = under.current;
      under.current = null;
      if (awake.current && (from === null || from === row)) press();
    },
  };
}

/** Further than this, or a quick flick, and the card folds. */
const FOLD_AFTER = 56;
const FLICK = 0.5;

/**
 * The card goes down with his finger, and folds when he lets go far enough. Up it gives nothing. `top` is for the
 * head of the card; `rest` for the part under it, where a list that still scrolls keeps the finger.
 */
export function usePullToFold(onFold: (() => void) | null) {
  const y = useRef(new Animated.Value(0)).current;
  const fold = useRef(onFold);
  fold.current = onFold;
  const scrolls = useRef(false);
  // The keyboard first: Android hands the cursor of a box that is gone to the next box, and the keyboard stays.
  const foldNow = useRef(() => {
    Keyboard.dismiss();
    fold.current?.();
  }).current;
  const [top, rest] = useMemo(() => {
    const handlers = (isFree: () => boolean): GestureResponderHandlers => {
      const back = () => Animated.spring(y, { toValue: 0, useNativeDriver: false, bounciness: 0, speed: 24 }).start();
      return PanResponder.create({
        // In the way down to the buttons, or a tap that slips would press one.
        onMoveShouldSetPanResponderCapture: (_event, { dx, dy }) => fold.current !== null && isFree() && dy > 8 && dy > 2 * Math.abs(dx),
        onPanResponderGrant: () => y.stopAnimation(),
        onPanResponderMove: (_event, { dy }) => y.setValue(Math.max(0, dy)),
        onPanResponderRelease: (_event, { dy, vy }) => {
          if (dy < FOLD_AFTER && !(vy > FLICK && dy > 0)) return back();
          foldNow();
        },
        onPanResponderTerminate: back,
      }).panHandlers;
    };
    return [handlers(() => true), handlers(() => !scrolls.current)];
  }, [y, foldNow]);
  return { top, rest, scrolls, fold: foldNow, style: { transform: [{ translateY: y }] } };
}
export type Pull = ReturnType<typeof usePullToFold>;

export function Buttons({
  acts,
  styles,
  busy,
  blocked = false,
  quiet,
  extra = null,
  extraBlocked = false,
  main,
  opened = false,
}: {
  /** What the buttons act on, as far as their labels do not say it: the card's digest and its place. */
  acts: string;
  styles: CardStyles;
  busy: boolean;
  /** Nothing to send. */
  blocked?: boolean;
  quiet: Choice | null;
  /** A second quiet one. */
  extra?: Choice | null;
  extraBlocked?: boolean;
  /** `stop` keeps it from going out, `plain` is no answer to tap by habit. Neither looks like Send. */
  main: Choice & { tone?: "stop" | "plain" };
  /** The first buttons of a card that he just opened. */
  opened?: boolean;
}) {
  const { resting, finger, guard } = useRest([acts, quiet?.label, extra?.label, main.label].join("\n"), opened);
  const off = busy || resting;
  const look = [styles.main, main.tone === "stop" && styles.mainStop, main.tone === "plain" && styles.mainPlain, (off || blocked) && styles.faded];
  const guarded = ({ label, onPress }: Choice): Choice => ({ label, onPress: guard(onPress) });
  return (
    <View style={styles.buttons} {...finger}>
      {quiet ? <QuietButton choice={guarded(quiet)} off={off} styles={styles} testID="send-card-quiet" /> : null}
      {extra ? <QuietButton choice={guarded(extra)} off={off || extraBlocked} styles={styles} testID="send-card-extra" /> : null}
      <Pressable
        accessibilityRole="button"
        disabled={off || blocked}
        onPress={guard(main.onPress)}
        style={look}
        testID="send-card-main"
      >
        {main.tone === "stop" ? <Icon name="CircleStop" size={18} color={styles.danger.color} /> : null}
        <Text style={main.tone ? [styles.mainText, styles.mainTextPlain] : styles.mainText}>{main.label}</Text>
      </Pressable>
    </View>
  );
}

function QuietButton({ choice, off, styles, testID }: { choice: Choice; off: boolean; styles: CardStyles; testID: string }) {
  return (
    <Pressable accessibilityRole="button" disabled={off} onPress={choice.onPress} style={off ? [styles.quiet, styles.faded] : styles.quiet} testID={testID}>
      <Text numberOfLines={1} style={styles.quietText}>
        {choice.label}
      </Text>
    </Pressable>
  );
}

export function BusyButton({ label, styles }: { label: string; styles: CardStyles }) {
  return (
    <View style={styles.buttons}>
      <View style={[styles.main, styles.busy, styles.faded]}>
        <ActivityIndicator size="small" color={styles.mainText.color} />
        <Text style={styles.mainText}>{label}</Text>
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
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.link} testID={`send-card-${label}`}>
      <Icon name={icon} size={15} color={styles.muted.color} />
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

/**
 * Stays above the bubbles, so no scroll hides it. A very long one scrolls in itself, and in the lowest card two of
 * its lines stay.
 */
export function Problem({ text, styles }: { text: string | null; styles: CardStyles }) {
  const [height, setHeight] = useState(0);
  if (!text) return null;
  return (
    <ScrollView
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      onContentSizeChange={(_width, whole) => setHeight(whole)}
      style={[styles.problem, { minHeight: Math.min(height, styles.problemLeast.height) }]}
      contentContainerStyle={styles.problemContent}
      testID="send-card-problem"
    >
      <Icon name="TriangleAlert" size={18} color={styles.danger.color} />
      <Text selectable style={styles.problemText}>
        {text}
      </Text>
    </ScrollView>
  );
}

const FADE_STEPS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

/** The bubbles dissolve into the card at an edge that hides some of them. Plugins get no gradient, so thin strips. */
function EdgeFade({ edge, low = false, styles }: { edge: "top" | "bottom"; low?: boolean; styles: CardStyles }) {
  return (
    <View
      pointerEvents="none"
      style={[styles.fade, edge === "top" ? styles.fadeTop : styles.fadeBottom, low && styles.fadeBottomLow]}
      testID={`send-card-fade-${edge}`}
    >
      {FADE_STEPS.map((step) => (
        <View key={step} style={[styles.fadeStrip, { opacity: 1 - (step + 0.5) / FADE_STEPS.length }]} />
      ))}
    </View>
  );
}

/** A message with less than this in view shows no word he could read through the fade: it counts as out of sight. */
const GLIMPSE = 40;
/** Under the last line, whatever it is, there is this much of plain card. Hiding more cuts letters. */
const BLANK = 8;

/**
 * The bubbles, in the room there is. Both edges fade while something is behind them, and a pill says that there is
 * more below, or he would send what he never saw.
 */
export function BubbleList({ items, pull, styles }: { items: readonly { key: number; node: ReactNode }[]; pull?: Pull; styles: CardStyles }) {
  const list = useRef<ComponentRef<typeof ScrollView>>(null);
  const [room, setRoom] = useState(0);
  const [length, setLength] = useState(0);
  const [at, setAt] = useState(0);
  const [tops, setTops] = useState<Readonly<Record<number, number>>>({});
  const bottom = at + room;
  // The keyboard is up for the message box, so the card has next to nothing.
  const low = room < MORE + 2 * FADE;
  const hidden = (edge: number) => (room > 0 ? items.filter(({ key }) => (tops[key] ?? 0) > edge - GLIMPSE).length : 0);
  // The pill's own row hides a little more, and what it hides counts too.
  const below = hidden(bottom) > 0 ? hidden(low ? bottom : bottom - MORE) : 0;
  // No whole message, but the end of one: a file under a long text must not go out unseen.
  const more = below > 0 ? `${below} more` : room > 0 && length - bottom > BLANK ? "More" : null;
  if (pull) pull.scrolls.current = length > room + 1;
  return (
    <View style={styles.body} {...pull?.rest}>
      <ScrollView
        ref={list}
        nestedScrollEnabled
        // From the message box one tap on the words must do, not one to close the keyboard and one to edit.
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={(_width, height) => setLength(height)}
        onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
        onScroll={(event) => setAt(event.nativeEvent.contentOffset.y)}
        scrollEventThrottle={32}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        testID="send-card-body"
      >
        {items.map(({ key, node }) => (
          <View
            key={key}
            onLayout={(event) => {
              const { y } = event.nativeEvent.layout;
              setTops((known) => (known[key] === y ? known : { ...known, [key]: y }));
            }}
          >
            {node}
          </View>
        ))}
      </ScrollView>
      {at > 1 ? <EdgeFade edge="top" styles={styles} /> : null}
      {more !== null ? <EdgeFade edge="bottom" low={low} styles={styles} /> : null}
      {more !== null ? (
        <View pointerEvents="box-none" style={[styles.moreRow, low && styles.moreRowLow]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${more} below`}
            onPress={() => list.current?.scrollTo({ y: at + Math.max(MORE, room - MORE - 2 * FADE), animated: true })}
            style={[styles.moreTouch, low && styles.moreTouchLow]}
            testID="send-card-more"
          >
            <View style={styles.more}>
              <Text style={styles.moreText}>{more}</Text>
              <Icon name="ChevronDown" size={14} color={styles.note.color} />
            </View>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/** How far one bubble got. */
export interface Mark {
  label: string;
  tone: "good" | "bad" | "busy" | "quiet";
}

function MarkLine({ mark, styles }: { mark: Mark; styles: CardStyles }) {
  return (
    <View style={styles.mark} testID="send-card-mark">
      {mark.tone === "good" ? <Icon name="Check" size={15} color={styles.success.color} /> : null}
      {mark.tone === "bad" ? <Icon name="TriangleAlert" size={15} color={styles.danger.color} /> : null}
      {mark.tone === "busy" ? <ActivityIndicator size="small" color={styles.muted.color} /> : null}
      <Text style={styles.linkText}>{mark.label}</Text>
    </View>
  );
}

/** What a tap on a bubble does. Null where he cannot change it any more. */
export interface BubbleEdit {
  /** For a screen reader, before the words: "Edit message 1". */
  label: string;
  onPress: () => void;
}

function Pencil({ styles }: { styles: CardStyles }) {
  return (
    <View style={styles.pencil}>
      <Icon name="Pencil" size={14} color={styles.muted.color} />
    </View>
  );
}

/** One bubble with what belongs to it: its files, and how far it got. A tap on the words changes them. */
export function Bubble({
  text,
  words = text,
  edit,
  mark = null,
  note = null,
  children,
  styles,
}: {
  text: string;
  /** The same words, drawn with marks in them. */
  words?: ReactNode;
  edit: BubbleEdit | null;
  mark?: Mark | null;
  /** One line about his own change. */
  note?: ReactNode;
  /** The files. */
  children?: ReactNode;
  styles: CardStyles;
}) {
  const bubble = (
    <View style={mark?.tone === "good" ? [styles.bubble, styles.past] : styles.bubble}>
      <Text selectable={edit === null} style={styles.bubbleText}>
        {words}
      </Text>
    </View>
  );
  return (
    <View style={styles.message} testID="send-card-message">
      {text === "" ? null : edit ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${edit.label}: ${text}`}
          onPress={edit.onPress}
          style={styles.bubbleRow}
          testID="send-card-edit"
        >
          {bubble}
          <Pencil styles={styles} />
        </Pressable>
      ) : (
        <View style={styles.bubbleRow}>{bubble}</View>
      )}
      {children ? (
        <View style={styles.filesRow}>
          {children}
          {text === "" && edit ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={edit.label}
              onPress={edit.onPress}
              style={styles.iconButton}
              testID="send-card-edit"
            >
              <Pencil styles={styles} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {mark ? <MarkLine mark={mark} styles={styles} /> : null}
      {note}
    </View>
  );
}

/** A small line about his own change, with the way back. */
export function ChangeLine({
  text,
  undo,
  icon = "Undo2",
  onUndo,
  styles,
  testID,
}: {
  text: string;
  undo: string;
  icon?: string;
  onUndo: () => void;
  styles: CardStyles;
  testID: string;
}) {
  return (
    <View style={styles.changed} testID={testID}>
      {/* On the left: on the right a thumb that slips lands on Send. */}
      <Link icon={icon} label={undo} onPress={onUndo} styles={styles} />
      <Text numberOfLines={1} style={styles.changedText}>
        {text}
      </Text>
    </View>
  );
}
