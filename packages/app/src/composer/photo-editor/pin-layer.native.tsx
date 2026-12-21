import { useCallback, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import MicIcon from "lucide-react-native/icons/mic";
import { FormTextInput } from "@/components/ui/form-field";
import { toScreen, type Mark, type PinMark, type Size, type Viewport } from "./model";
import type { ListeningPin } from "./point-dictation";

/** The pin whose note box is open; `fresh` while the pin was just dropped. */
export interface NoteDraft {
  index: number;
  value: string;
  fresh: boolean;
}

const NOTE_BOX_WIDTH = 220;
const LABEL_MAX_WIDTH = 180;
const MIC_RING_SIZE = 52;
/** The note box stays in the upper part of the canvas, clear of the keyboard. */
const NOTE_BOX_MAX_TOP_SHARE = 0.42;

interface PinLayerProps {
  marks: readonly Mark[];
  viewport: Viewport;
  area: Size;
  noteDraft: NoteDraft | null;
  listening: ListeningPin | null;
  /** Mic level, 0 to 1. */
  volume: number;
  listeningLabel: string;
  notePlaceholder: (number: number) => string;
  onNoteChange: (value: string) => void;
  /** The box of the pin at `index` was submitted or lost focus. */
  onNoteDone: (index: number) => void;
}

/**
 * What sits over the photo for pins and only on screen: each note beside its pin, the note box
 * under a pin being written, and the mic ring while a pin listens.
 */
export function PinLayer(props: PinLayerProps): ReactElement {
  const { marks, viewport, noteDraft, listening } = props;
  const labels: ReactElement[] = [];
  marks.forEach((mark, index) => {
    if (mark.kind !== "pin" || mark.note.length === 0 || noteDraft?.index === index) return;
    labels.push(<PinLabel key={`pin-${mark.number}`} mark={mark} viewport={viewport} />);
  });
  const draftPin = noteDraft ? marks[noteDraft.index] : null;
  const listeningPin = listening ? marks[listening.index] : null;
  return (
    <View style={styles.layer} pointerEvents="box-none">
      {labels}
      {listeningPin?.kind === "pin" ? (
        <MicRing
          mark={listeningPin}
          viewport={viewport}
          volume={props.volume}
          label={props.listeningLabel}
        />
      ) : null}
      {noteDraft && draftPin?.kind === "pin" ? (
        <NoteBox
          key={noteDraft.index}
          index={noteDraft.index}
          mark={draftPin}
          viewport={viewport}
          area={props.area}
          value={noteDraft.value}
          placeholder={props.notePlaceholder(draftPin.number)}
          onChange={props.onNoteChange}
          onDone={props.onNoteDone}
        />
      ) : null}
    </View>
  );
}

function PinLabel({ mark, viewport }: { mark: PinMark; viewport: Viewport }): ReactElement {
  const at = toScreen(mark.at, viewport);
  const radius = mark.radius * viewport.scale;
  const position = { left: at.x + radius + 4, top: at.y - radius };
  return (
    <View style={[styles.label, position]} pointerEvents="none">
      <Text style={styles.labelText} numberOfLines={2}>
        {mark.note}
      </Text>
    </View>
  );
}

function MicRing(props: {
  mark: PinMark;
  viewport: Viewport;
  volume: number;
  label: string;
}): ReactElement {
  const at = toScreen(props.mark.at, props.viewport);
  const ring = {
    left: at.x - MIC_RING_SIZE / 2,
    top: at.y - MIC_RING_SIZE / 2,
    // The ring swells with the voice, so it is clear the mic hears you.
    transform: [{ scale: 1 + Math.min(1, props.volume) * 0.35 }],
  };
  const labelPosition = { left: at.x + MIC_RING_SIZE / 2 + 6, top: at.y - 14 };
  return (
    <>
      <View style={[styles.micRing, ring]} pointerEvents="none" testID="photo-editor-mic-ring" />
      <View style={[styles.listening, labelPosition]} pointerEvents="none">
        <MicIcon color="#ffffff" size={14} />
        <Text style={styles.labelText}>{props.label}</Text>
      </View>
    </>
  );
}

function NoteBox(props: {
  index: number;
  mark: PinMark;
  viewport: Viewport;
  area: Size;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onDone: (index: number) => void;
}): ReactElement {
  const { index, onDone } = props;
  const handleDone = useCallback(() => onDone(index), [index, onDone]);
  const at = toScreen(props.mark.at, props.viewport);
  const below = at.y + props.mark.radius * props.viewport.scale + 8;
  const position = {
    left: Math.max(8, Math.min(at.x - NOTE_BOX_WIDTH / 2, props.area.width - NOTE_BOX_WIDTH - 8)),
    top: Math.max(8, Math.min(below, props.area.height * NOTE_BOX_MAX_TOP_SHARE)),
  };
  return (
    <View style={[styles.noteBox, position]} pointerEvents="box-none">
      <FormTextInput
        autoFocus
        initialValue={props.value}
        onChangeText={props.onChange}
        onSubmitEditing={handleDone}
        onBlur={handleDone}
        returnKeyType="done"
        submitBehavior="blurAndSubmit"
        placeholder={props.placeholder}
        testID="photo-editor-pin-note"
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  layer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  label: {
    position: "absolute",
    maxWidth: LABEL_MAX_WIDTH,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: "rgba(0,0,0,0.62)",
  },
  labelText: {
    color: "#ffffff",
    fontSize: theme.fontSize.sm,
  },
  micRing: {
    position: "absolute",
    width: MIC_RING_SIZE,
    height: MIC_RING_SIZE,
    borderRadius: theme.borderRadius.full,
    borderWidth: 3,
    borderColor: theme.colors.accent,
  },
  listening: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.full,
    backgroundColor: "rgba(0,0,0,0.62)",
  },
  noteBox: {
    position: "absolute",
    width: NOTE_BOX_WIDTH,
  },
}));
