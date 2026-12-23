import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { ResizeHandle } from "@/components/resize-handle";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useAppSettings } from "@/hooks/use-settings";
import { useKeyboardIsOver } from "@/keyboard/shift";
import { afterTyping } from "../answer-typing";
import { BOARD } from "../board-colors";
import { Key } from "../keycap";
import { focusBoardChat, setBoardView, showRound } from "../place-store";
import { AskRoomContext } from "./ask-room";
import { gpuProblem } from "./gpu";
import { useStepBack } from "../step-back";
import { SceneSlot } from "./scene-slot";
import { onSceneTap, useSceneStore, type SceneTap } from "./scene-store";
import { useStreetFeed, type StreetSource } from "./street-feed";
import { useStreetMemory } from "./street-memory";
import { findTapped, NO_PROJECT_SHOP } from "./street-model";
import {
  hasStreetRoom,
  keepOwnPick,
  nextStreetSize,
  ownPickOf,
  snapStreetSize,
  STREET_BAR_HEIGHT,
  streetHeight,
  streetHeightOver,
  streetSize,
  type AskRoom,
  type OwnPick,
  type StreetSize,
} from "./street-size";

// The street over the board's own parts (docs/control-board.md, "The street"). With graphics off,
// or on a device that cannot draw it, the board is its own parts alone.

interface StreetStackProps {
  source: StreetSource;
  phone: boolean;
  /** Something of the board sits over the street. */
  covered: boolean;
  /** Answers wait for SEND, a chat is open beside the question, or he draws on a picture. */
  busy: boolean;
  /** A chat waits on him. */
  waiting: boolean;
  /** Board layout and window size, as `wide 1180x820`. */
  layout: string;
  /** What the board draws over the bottom of this part. */
  below: number;
  children: ReactNode;
}

/** A keyboard this far up the board is a real one on the screen, not a bar over a hardware one. */
const KEYBOARD_FROM = 100;
const GLIDE_MS = 280;
/** A question's room is taken once, after its first layouts; later ones must not move what he reads. */
const ASK_SETTLES_MS = 500;

/**
 * The room the question in the big area needs, as it was when that question came up or the window
 * turned; null until one did.
 */
function useAskedRoom(layout: string): {
  asked: AskRoom | null;
  report: (key: string, room: AskRoom) => void;
} {
  const [asked, setAsked] = useState<AskRoom | null>(null);
  const first = useRef({ key: "", at: 0 });
  const report = useCallback(
    (key: string, room: AskRoom) => {
      const now = performance.now();
      const shownKey = `${layout} ${key}`;
      if (first.current.key !== shownKey) first.current = { key: shownKey, at: now };
      if (now - first.current.at <= ASK_SETTLES_MS) setAsked(room);
    },
    [layout],
  );
  return { asked, report };
}

export function StreetStack({ children, ...props }: StreetStackProps): ReactElement {
  const { settings } = useAppSettings();
  const { graphics } = settings.controlBoard;
  const blocked = useSceneStore((state) => state.blocked);
  const on = graphics !== "off" && !blocked && gpuProblem(graphics) === null;
  const [full, setFull] = useState(false);
  const [room, setRoom] = useState<number | null>(null);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => setRoom(event.nativeEvent.layout.height),
    [],
  );
  const typing = useKeyboardIsOver(KEYBOARD_FROM);
  // He came to the keyboard from the board's parts, so they are what he gets.
  const shows = on && !typing && (props.phone || room === null || hasStreetRoom(room));
  const hidden = shows && full;
  const slotRef = useRef<View>(null);
  const { asked, report } = useAskedRoom(props.layout);
  const makesRoom = shows && !props.phone;
  const askRoom = useMemo(
    () => (makesRoom ? { street: slotRef, report } : null),
    [makesRoom, report],
  );
  return (
    <View style={styles.stack} onLayout={handleLayout}>
      {on ? <Feed source={props.source} /> : null}
      {shows ? (
        <StreetPart
          {...props}
          slotRef={slotRef}
          room={room}
          asked={asked}
          full={full}
          onFull={setFull}
        />
      ) : null}
      <View style={[styles.rest, props.phone ? null : styles.gap, hidden ? styles.gone : null]}>
        <AskRoomContext.Provider value={askRoom}>{children}</AskRoomContext.Provider>
      </View>
    </View>
  );
}

/** Apart from the street's window, so the page keeps up while the keyboard hides it. */
function Feed({ source }: { source: StreetSource }): null {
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

/**
 * Moves to `target` once, evenly; at once while `still`, and when `place` changed, since then the
 * whole board did (a rotation, the street going full).
 */
function useGlide(target: number, { still, place }: { still: boolean; place: string }): number {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const at = useRef(target);
  const lastPlace = useRef(place);
  const jumps = still || lastPlace.current !== place;
  useEffect(() => {
    lastPlace.current = place;
  }, [place]);
  useEffect(() => {
    const from = at.current;
    if (jumps || from === target) {
      at.current = target;
      return undefined;
    }
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const left = 1 - Math.min(1, Math.max(0, now - start) / GLIDE_MS);
      at.current = Math.round(target + (from - target) * left ** 3);
      redraw();
      if (left > 0) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [jumps, target]);
  return jumps ? target : at.current;
}

function StreetPart({
  phone,
  covered,
  busy,
  waiting,
  layout,
  below,
  slotRef,
  room: measuredRoom,
  asked,
  full,
  onFull,
}: Omit<StreetStackProps, "source" | "children"> & {
  slotRef: RefObject<View | null>;
  room: number | null;
  asked: AskRoom | null;
  full: boolean;
  onFull: (full: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  const dimensions = useWindowDimensions();
  // Until the first layout: the window less the strip or the two bars.
  const room = Math.max(1, (measuredRoom ?? dimensions.height - 180) - below);
  const tall = dimensions.height > dimensions.width;
  const saved = useStreetMemory((state) => state.size);
  const [own, setOwn] = useState<OwnPick>(null);
  useEffect(() => setOwn((pick) => keepOwnPick(pick, { busy, waiting })), [busy, waiting]);
  const wanted = streetSize({ phone, saved, full, busy, own });
  // Half gives up what the question in the big area needs, unless he set the size himself.
  const over = wanted === "half" && waiting && own === null ? asked : null;
  const restHeight = over
    ? streetHeightOver(over, { height: room, tall })
    : streetHeight(wanted, { height: room, tall });
  const size = over ? snapStreetSize(restHeight, { height: room, tall }) : wanted;
  const ownBeforeFull = useRef<OwnPick>(null);
  const choose = useCallback(
    (next: StreetSize) => {
      if (next === "full") ownBeforeFull.current = own;
      onFull(next === "full");
      if (next !== "full" && !phone) useStreetMemory.setState({ size: next });
      setOwn(ownPickOf(next, busy));
    },
    [busy, onFull, own, phone],
  );
  const leaveFull = useCallback(() => {
    onFull(false);
    setOwn(keepOwnPick(ownBeforeFull.current, { busy, waiting }));
  }, [busy, onFull, waiting]);

  const [dragged, setDragged] = useState<number | null>(null);
  const reducedMotion = useReducedMotion();
  const isFull = size === "full";
  // Under the settings the press is theirs.
  useStepBack(isFull && !covered, leaveFull);
  const height = useGlide(dragged ?? restHeight, {
    still: reducedMotion || dragged !== null,
    place: `${room} ${isFull}`,
  });
  const roomRef = useRef(room);
  roomRef.current = room;
  const readRoom = useCallback(() => roomRef.current, []);
  const preview = useCallback((_id: string, sizes: number[]) => {
    useSceneStore.setState({ dragging: true });
    const most = roomRef.current - STREET_BAR_HEIGHT;
    setDragged(Math.min(most, (sizes[0] ?? 0) * roomRef.current));
  }, []);
  const commit = useCallback(
    (_id: string, sizes: number[]) => {
      useSceneStore.setState({ dragging: false });
      setDragged(null);
      const left = (sizes[0] ?? 0) * roomRef.current;
      choose(snapStreetSize(left, { height: roomRef.current, tall }));
    },
    [choose, tall],
  );
  const share = height / room;
  const sizes = useMemo(() => [share, 1 - share], [share]);

  useEffect(
    () =>
      onSceneTap((tap) =>
        afterTyping(() => {
          openTapped(tap);
          // What he tapped opens on the board under the street.
          if (isFull) onFull(false);
        }),
      ),
    [isFull, onFull],
  );

  const next = nextStreetSize(size, phone);
  const handleKey = useCallback(() => choose(next), [choose, next]);
  const testing = useSceneStore((state) => state.test !== "none");
  return (
    <View style={phone ? styles.phone : null} testID={`board-street-${size}`}>
      <SceneSlot slotRef={slotRef} covered={covered} layout={layout} height={height} />
      <View style={styles.bar}>
        {phone ? null : (
          <>
            <ResizeHandle
              testID="board-street-handle"
              direction="vertical"
              groupId="board-street"
              index={0}
              sizes={sizes}
              readContainerSize={readRoom}
              onPreviewResizeSplit={preview}
              onResizeSplit={commit}
            />
            <View style={styles.gripBox} pointerEvents="none">
              <View style={styles.grip} />
            </View>
          </>
        )}
        <View style={styles.barRow} pointerEvents="box-none">
          <Text style={styles.note} numberOfLines={1} pointerEvents="none">
            {testing ? t("board.streetTesting") : ""}
          </Text>
          <Key
            label={t(`board.streetTo.${next}`)}
            small
            tone="dark"
            onPress={handleKey}
            style={styles.sizeKey}
            testID="board-street-size"
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    flex: 1,
    minHeight: 0,
  },
  rest: {
    flex: 1,
    minHeight: 0,
  },
  gap: {
    gap: 12,
  },
  gone: {
    display: "none",
  },
  phone: {
    paddingTop: 8,
    paddingHorizontal: 10,
  },
  bar: {
    height: STREET_BAR_HEIGHT,
    justifyContent: "center",
  },
  gripBox: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  grip: {
    width: 48,
    height: 5,
    borderRadius: 3,
    backgroundColor: "#5a5b66",
  },
  barRow: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    // Over the handle, whose strip runs the whole width under a mouse.
    zIndex: 20,
  },
  note: {
    flexShrink: 1,
    color: BOARD.muted,
    fontSize: 12,
  },
  sizeKey: {
    minHeight: 26,
    paddingVertical: 2,
  },
});
