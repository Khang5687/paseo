// Changing the words of a card. Nothing here knows about chats, apps or posts.
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Keyboard, Platform, Pressable, Text, View } from "react-native";
import type { CardStyles } from "./styles";

/** A file, or a part the agent fills in, beside the words. */
export interface EditChip {
  key: string | number;
  icon: string;
  label: string;
  /** `off`: he took it out. `blank`: still to be filled in. */
  look: "plain" | "off" | "blank";
  /** The small button at its end: takes it out, or puts it back. */
  action?: { icon: string; label: string; onPress: () => void };
  /** A tap puts this in where the cursor is. */
  insert?: string;
  /** A tap puts braces in at the cursor, for a note, and the cursor between them. */
  isNote?: boolean;
}

interface EditViewProps {
  /** What a screen reader calls the text box. */
  label: string;
  text: string;
  onChange: (text: string) => void;
  chips?: readonly EditChip[];
  hint?: string | null;
  /** Leaves everything as it was before this edit. */
  onCancel: () => void;
  onRemove?: (() => void) | null;
  /** Keeps the words. It also runs when he closes the keyboard or puts the cursor elsewhere. */
  onDone: () => void;
  /** Null: closing the keyboard is no answer to this one. */
  onLeave?: (() => void) | null;
  /** It takes email addresses, one on each line: nothing is corrected. */
  isAddresses?: boolean;
  /** The cursor and the keyboard come with it. Not when he only comes back to a half written one. */
  autoFocus?: boolean;
  done?: string;
  blocked?: boolean;
  compact: boolean;
  styles: CardStyles;
}

export function EditView({
  label,
  text,
  onChange,
  chips = [],
  hint = null,
  onCancel,
  onRemove = null,
  onDone,
  onLeave = onDone,
  isAddresses = false,
  autoFocus = true,
  done = "Done",
  blocked = false,
  compact,
  styles,
}: EditViewProps) {
  const cursor = useRef({ start: text.length, end: text.length });
  // The answer first, so that the keyboard which goes with the text box finds nothing left to end. The keyboard goes
  // before the text box does: Android hands the cursor of a box that is gone to the next box, and the keyboard stays.
  const end = (answer: () => void) => () => {
    answer();
    Keyboard.dismiss();
  };
  // Done waits until the box let go of the cursor: on Android the last key can come a moment after the tap.
  const box = useRef<ComponentRef<typeof TextInput>>(null);
  const isDone = useRef(false);
  const doneNow = useRef(onDone);
  doneNow.current = onDone;
  const finish = () => {
    if (Platform.OS === "web" || !box.current?.isFocused()) return end(onDone)();
    isDone.current = true;
    Keyboard.dismiss();
  };
  const leave = () => {
    if (!isDone.current) return onLeave?.();
    isDone.current = false;
    doneNow.current();
  };
  // The keyboard closes before the box loses the cursor on one phone, and after it on another. Null while it is no answer.
  useLeaveWithKeyboard(leave);
  // Set once: a box that is told its cursor all the time jumps while he types.
  const [put, setPut] = useState<{ start: number; end: number } | undefined>(undefined);
  const insert = ({ insert: words = "", isNote }: EditChip) => {
    const { start, end: stop } = cursor.current;
    if (!isNote) return onChange(text.slice(0, start) + words + text.slice(stop));
    // Words he marked stay: the note is about them.
    const before = text.slice(0, stop);
    const gap = before === "" || /\s$/.test(before) ? "" : " ";
    onChange(`${before}${gap}{}${text.slice(stop)}`);
    const inside = stop + gap.length + 1;
    cursor.current = { start: inside, end: inside };
    setPut(cursor.current);
    box.current?.focus();
  };
  return (
    <View style={styles.editor} testID="edit-view">
      <TextInput
        ref={box}
        accessibilityLabel={label}
        autoFocus={autoFocus}
        multiline
        {...(isAddresses ? ADDRESSES : null)}
        onBlur={Platform.OS === "web" ? undefined : leave}
        onChangeText={(next) => {
          setPut(undefined);
          onChange(next);
        }}
        onSelectionChange={(event) => {
          cursor.current = event.nativeEvent.selection;
          setPut(undefined);
        }}
        selection={put}
        numberOfLines={editorRows(text, compact)}
        style={styles.input}
        testID="edit-view-input"
        value={text}
      />
      {chips.length > 0 ? (
        <ScrollView
          nestedScrollEnabled
          keyboardShouldPersistTaps="always"
          style={styles.chips}
          contentContainerStyle={styles.chipsContent}
          testID="edit-view-chips"
        >
          {chips.map((chip) => (
            <Chip key={chip.key} chip={chip} onInsert={insert} styles={styles} />
          ))}
        </ScrollView>
      ) : null}
      {hint ? (
        <Text numberOfLines={2} style={styles.editHint}>
          {hint}
        </Text>
      ) : null}
      <View style={styles.editButtons}>
        <EditButton label="Cancel" onPress={end(onCancel)} styles={styles} />
        {onRemove ? <EditButton label="Remove" onPress={end(onRemove)} styles={styles} /> : null}
        <Pressable
          accessibilityRole="button"
          disabled={blocked}
          onPress={finish}
          style={[styles.main, styles.done, blocked && styles.faded]}
          testID="edit-view-Done"
        >
          <Text style={styles.mainText}>{done}</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** Android leaves an email box on Enter instead of starting a new line (`TextView.shouldAdvanceFocusOnEnter`). */
const ADDRESSES = {
  keyboardType: Platform.OS === "android" ? "default" : "email-address",
  autoCapitalize: "none",
  autoCorrect: false,
} as const;

function EditButton({ label, onPress, styles }: { label: string; onPress: () => void; styles: CardStyles }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.quiet} testID={`edit-view-${label}`}>
      <Text numberOfLines={1} style={styles.quietText}>
        {label}
      </Text>
    </Pressable>
  );
}

function Chip({ chip, onInsert, styles }: { chip: EditChip; onInsert: (chip: EditChip) => void; styles: CardStyles }) {
  const { icon, label, look, action, insert, isNote } = chip;
  const body = (
    <>
      <Icon name={icon} size={16} color={styles.muted.color} />
      <Text numberOfLines={1} ellipsizeMode="middle" style={look === "off" ? [styles.chipText, styles.chipTextOff] : styles.chipText}>
        {label}
      </Text>
    </>
  );
  const box = [styles.chip, look === "off" && styles.chipOff, look === "blank" && styles.chipBlank, action && styles.chipWithAction];
  if (insert !== undefined || isNote) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={isNote ? label : `Put ${label} in`} onPress={() => onInsert(chip)} style={box} testID={isNote ? "edit-view-note" : "edit-view-insert"}>
        {body}
      </Pressable>
    );
  }
  return (
    <View style={box} testID="edit-view-chip">
      {body}
      {action ? (
        <Pressable accessibilityRole="button" accessibilityLabel={action.label} onPress={action.onPress} style={styles.chipAction} testID={`edit-view-chip-${action.icon}`}>
          <Icon name={action.icon} size={18} color={styles.muted.color} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Back closes the keyboard and leaves the cursor in the box. He is done then, so the box must not wait for a Done. */
function useLeaveWithKeyboard(onLeave: () => void): void {
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useEffect(() => {
    // One that was still closing when the box opened is not his answer to it.
    let shown = Keyboard.isVisible();
    const listeners = [
      Keyboard.addListener("keyboardDidShow", () => (shown = true)),
      Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => {
        if (shown) leave.current();
      }),
    ];
    return () => listeners.forEach((listener) => listener.remove());
  }, []);
}

/** A web text box does not grow by itself, so guess the lines; past eight it scrolls. */
function editorRows(text: string, compact: boolean): number {
  const width = compact ? 38 : 80;
  const rows = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / width)), 0);
  return Math.min(8, Math.max(2, rows));
}
