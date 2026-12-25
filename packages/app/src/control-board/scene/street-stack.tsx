import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from "react";
import { Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useKeyboardIsOver } from "@/keyboard/shift";
import { afterTyping } from "../answer-typing";
import { BOARD } from "../board-colors";
import { Key } from "../keycap";
import { focusBoardChat, setBoardView, showRound } from "../place-store";
import { useStepBack } from "../step-back";
import { SceneSlot } from "./scene-slot";
import { onSceneTap, useSceneStore, type SceneTap } from "./scene-store";
import { useStreetFeed, type StreetSource } from "./street-feed";
import { findTapped, NO_PROJECT_SHOP } from "./street-model";
import { useStreetOn } from "./street-on";
import { STREET_BAR_HEIGHT, streetHeight } from "./street-size";
import { boardText } from "../text-size";

// The street over an upright phone's board (docs/control-board.md, "The street"). With graphics
// off, or on a device that cannot draw it, the board is its own parts alone. The wide board's
// street is `wide/street-band.tsx`.

interface StreetStackProps {
  source: StreetSource;
  /** Something of the board sits over the street. */
  covered: boolean;
  /** Answers wait for SEND, or he draws on a picture: the street stays a strip. */
  busy: boolean;
  /** Board layout and window size, as `phone 390x844`. */
  layout: string;
  /** What the board draws over the bottom of this part. */
  below: number;
  children: ReactNode;
}

/** A keyboard this far up the board is a real one on the screen, not a bar over a hardware one. */
export const KEYBOARD_FROM = 100;

export function StreetStack({ children, ...props }: StreetStackProps): ReactElement {
  const on = useStreetOn();
  const [full, setFull] = useState(false);
  const [room, setRoom] = useState<number | null>(null);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => setRoom(event.nativeEvent.layout.height),
    [],
  );
  // He came to the keyboard from the board's parts, so they are what he gets.
  const typing = useKeyboardIsOver(KEYBOARD_FROM);
  const shows = on && !typing;
  return (
    <View style={styles.stack} onLayout={handleLayout}>
      {on ? <StreetFeed source={props.source} /> : null}
      {shows ? <StreetPart {...props} room={room} full={full} onFull={setFull} /> : null}
      <View style={[styles.rest, shows && full ? styles.gone : null]}>{children}</View>
    </View>
  );
}

/** Apart from the street's window, so the page keeps up while the keyboard hides it. */
export function StreetFeed({ source }: { source: StreetSource }): null {
  useStreetFeed(source);
  return null;
}

/** An asking chat opens its question; anyone else, and a shop, opens the project. */
function openTapped(tap: SceneTap): void {
  const tapped = findTapped(useSceneStore.getState().street, tap);
  if (!tapped) return;
  const { shop, person } = tapped;
  if (person?.state === "ask") focusBoardChat(person.id);
  else if (shop.id === NO_PROJECT_SHOP) showRound();
  else setBoardView({ kind: "project", viewKey: shop.id });
}

function StreetPart({
  covered,
  busy,
  layout,
  below,
  room: measuredRoom,
  full,
  onFull,
}: Omit<StreetStackProps, "source" | "children"> & {
  room: number | null;
  full: boolean;
  onFull: (full: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  const dimensions = useWindowDimensions();
  // Until the first layout: the window less the strip or the two bars.
  const room = Math.max(1, (measuredRoom ?? dimensions.height - 180) - below);
  // A round that starts while the street is full takes the screen back.
  useEffect(() => {
    if (busy) onFull(false);
  }, [busy, onFull]);
  const leaveFull = useCallback(() => onFull(false), [onFull]);
  // Under the settings the press is theirs.
  useStepBack(full && !covered, leaveFull);

  useEffect(
    () =>
      onSceneTap((tap) =>
        afterTyping(() => {
          openTapped(tap);
          // What he tapped opens on the board under the street.
          onFull(false);
        }),
      ),
    [onFull],
  );

  const handleKey = useCallback(() => onFull(!full), [full, onFull]);
  const testing = useSceneStore((state) => state.test !== "none");
  return (
    <View style={styles.phone} testID={full ? "board-street-full" : "board-street-small"}>
      <SceneSlot covered={covered} layout={layout} height={streetHeight(full, room)} />
      <View style={styles.barRow}>
        <Text style={styles.note} numberOfLines={1}>
          {testing ? t("board.streetTesting") : ""}
        </Text>
        <Key
          label={t(full ? "board.streetTo.small" : "board.streetTo.full")}
          small
          tone="quiet"
          onPress={handleKey}
          style={styles.sizeKey}
          testID="board-street-size"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: {
    flex: 1,
    minHeight: 0,
  },
  rest: {
    flex: 1,
    minHeight: 0,
  },
  gone: {
    display: "none",
  },
  phone: {
    paddingTop: 8,
    paddingHorizontal: 10,
  },
  barRow: {
    height: STREET_BAR_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  note: {
    flexShrink: 1,
    color: BOARD.muted,
    fontSize: boardText(theme, 12),
  },
  sizeKey: {
    minHeight: 26,
    paddingVertical: 2,
  },
}));
