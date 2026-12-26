import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ChangeLine, Link } from "./copied/review-parts";
import { changedWords } from "../shared/words";
import type { PostStyles } from "./post-styles";

interface QuoteProps {
  label: string;
  text: string;
  /** How much of a long one shows before he taps it. */
  lines?: number;
  compact: boolean;
  styles: PostStyles;
}

/** Words that stand somewhere already: what the other person wrote, or his live post. */
export function Quote({ label, text, lines = 4, compact, styles }: QuoteProps) {
  const [whole, setWhole] = useState(false);
  // Letters in one line of a phone, and of a wide card.
  const width = compact ? 38 : 90;
  const long = text.length > lines * width || text.split("\n").length > lines;
  return (
    <Pressable
      accessibilityRole={long ? "button" : undefined}
      accessibilityState={long ? { expanded: whole } : undefined}
      disabled={!long}
      onPress={() => setWhole((shown) => !shown)}
      style={styles.quote}
      testID="post-card-quote"
    >
      <Text style={styles.quoteLabel}>{label}</Text>
      <Text numberOfLines={long && !whole ? lines : undefined} style={styles.quoteText}>
        {text}
      </Text>
      {long ? <Text style={styles.showAll}>{whole ? "Show less" : "Show all"}</Text> : null}
    </Pressable>
  );
}

interface PostTextProps {
  text: string;
  /** What to mark the changes against. */
  base: string | null;
  /** Null where he cannot change it any more. */
  onEdit: (() => void) | null;
  /** Set when these are his own words. */
  onUndo?: (() => void) | null;
  /** The old words are struck through between the new ones from the start. */
  showOld?: boolean;
  styles: PostStyles;
}

/** The post, letter for letter. Changed words are marked; the old ones come in only when he asks. */
export function PostText({ text, base, onEdit, onUndo = null, showOld = false, styles }: PostTextProps) {
  const [old, setOld] = useState(showOld);
  const pieces = useMemo(() => (base === null ? [] : changedWords(base, text)), [base, text]);
  const changed = pieces.some((piece) => piece.kind !== "same");
  const shown = pieces.filter((piece) => old || piece.kind !== "old");
  const words = changed
    ? shown.map((piece, index) => (
          <Text key={index} style={piece.kind === "same" ? null : piece.kind === "new" ? styles.newWords : styles.oldWords}>
            {piece.text}
            {/* An old word and the new one in its place would read as one. */}
            {piece.kind === "old" && shown[index + 1]?.kind === "new" && /\S$/.test(piece.text) ? " " : null}
          </Text>
        ))
    : text;
  const bubble = (
    <View style={styles.bubble}>
      <Text selectable={onEdit === null} style={styles.bubbleText}>
        {words}
      </Text>
    </View>
  );
  return (
    <View style={styles.message} testID="post-card-text">
      {onEdit ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={text === "" ? "Add text" : `Edit the text: ${text}`}
          onPress={onEdit}
          style={styles.bubbleRow}
          testID="post-card-edit"
        >
          {text === "" ? <Text style={styles.linkText}>Add text</Text> : bubble}
          <View style={styles.pencil}>
            <Icon name="Pencil" size={14} color={styles.muted.color} />
          </View>
        </Pressable>
      ) : (
        <View style={styles.bubbleRow}>{bubble}</View>
      )}
      {changed ? (
        <Link
          icon={old ? "EyeOff" : "Eye"}
          label={old ? "Hide the old words" : "Changes are marked. Show the old words"}
          onPress={() => setOld((shown) => !shown)}
          styles={styles}
        />
      ) : null}
      {onUndo ? <ChangeLine text="Your words" undo="Undo edit" onUndo={onUndo} styles={styles} testID="post-card-edited" /> : null}
    </View>
  );
}
