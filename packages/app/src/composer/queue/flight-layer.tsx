import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type RefObject,
} from "react";
import {
  StyleSheet as NativeStyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import ListEnd from "lucide-react-native/icons/list-end";
import { PILL_ICON_SIZE } from "@/components/ui/pill";
import { boundsOf, type Bounds } from "@/composer/bounds";
import { isNative } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import { QueueFlightsContext, type Flight, type QueueFlights } from "./flights";

export const FLIGHT_MS = 280;
/** The copy goes while the pill under it swells. */
const LAND_FADE_MS = 100;
/** The copy starts a little smaller, as something let go of, and never from nothing. */
const START_SCALE = 0.9;
const MAX_WIDTH = 200;
/** Long enough for a screen reader to take the words up. */
const SAID_MS = 2_000;
/** Strong ease-out that still shows the first frames beside Send. */
const FLIGHT_CURVE = cubicBezier(0.32, 0.72, 0, 1);

/**
 * Draws a queued message on its way from Send to the pill. It stands inside the message box's own
 * moving part and over all of it: Send closes the keyboard on a phone, and what flies goes down
 * with Send and the pill instead of missing both.
 */
export function QueueFlightLayer(): ReactElement | null {
  const flights = useContext(QueueFlightsContext);
  return flights ? <Layer flights={flights} /> : null;
}

function Layer({ flights }: { flights: QueueFlights }): ReactElement {
  const { flight, hasLanded, said } = useSyncExternalStore(
    flights.subscribe,
    flights.getView,
    flights.getView,
  );
  const originRef = useRef<View>(null);
  useEffect(() => {
    if (!hasLanded) return undefined;
    const timer = setTimeout(() => flights.clear(), LAND_FADE_MS);
    return () => clearTimeout(timer);
  }, [flight, flights, hasLanded]);
  useEffect(() => {
    if (!said) return undefined;
    const timer = setTimeout(flights.hush, SAID_MS);
    return () => clearTimeout(timer);
  }, [flights, said]);
  return (
    <View ref={originRef} style={styles.layer} collapsable={false}>
      {flight ? (
        <FlyingMessage
          key={flight.id}
          flight={flight}
          hasLanded={hasLanded}
          originRef={originRef}
        />
      ) : null}
      {isNative ? null : (
        <Text aria-live="polite" style={styles.said} testID="composer-queue-said">
          {said}
        </Text>
      )}
    </View>
  );
}

/** Where the copy ends, and how far from there it starts. */
interface FlightPlace {
  stand: { left: number; top: number; height: number };
  awayX: number;
  awayY: number;
}

function placeFlight({ from, to }: Flight, origin: Bounds, width: number): FlightPlace {
  // Its end lies on Send, as if the button itself were let go.
  const startX = from.x + from.width - (width * START_SCALE) / 2;
  const startY = from.y + from.height / 2;
  return {
    stand: { left: to.x - origin.x, top: to.y - origin.y, height: to.height },
    awayX: startX - (to.x + width / 2),
    awayY: startY - (to.y + to.height / 2),
  };
}

function FlyingMessage({
  flight,
  hasLanded,
  originRef,
}: {
  flight: Flight;
  hasLanded: boolean;
  originRef: RefObject<View | null>;
}): ReactElement {
  const copyRef = useRef<View>(null);
  const [place, setPlace] = useState<FlightPlace | null>(null);
  // Its width is known once it is laid out, so it is drawn in the second commit of the same frame.
  useLayoutEffect(() => {
    const origin = boundsOf(originRef.current);
    const copy = boundsOf(copyRef.current);
    if (origin && copy) setPlace(placeFlight(flight, origin, copy.width));
  }, [flight, originRef]);
  const flightStyle = useMemo(() => {
    if (!place) return motionStyles.unplaced;
    return {
      ...place.stand,
      animationName: {
        from: {
          transform: [
            { translateX: place.awayX },
            { translateY: place.awayY },
            { scale: START_SCALE },
          ],
        },
        to: { transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }] },
      },
      animationDuration: FLIGHT_MS,
      animationTimingFunction: FLIGHT_CURVE,
      animationFillMode: "both" as const,
    };
  }, [place]);
  const fadeStyle = useMemo(() => [motionStyles.fade, hasLanded && motionStyles.gone], [hasLanded]);
  return (
    <Animated.View
      ref={copyRef}
      style={[motionStyles.flight, flightStyle]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      testID="composer-queue-flight"
    >
      <Animated.View style={fadeStyle}>
        <LitPillBody icon={litQueuedIcon} text={flight.words} style={styles.raised} />
      </Animated.View>
    </Animated.View>
  );
}

/** A pill in the accent colour, the Send button's own: a message under way, or just there. */
export function LitPillBody({
  icon,
  text,
  style,
}: {
  icon: ReactElement;
  text: string;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  return (
    <View style={[styles.body, style]}>
      {icon}
      <Text style={styles.label} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

export const litIconColorMapping = (theme: Theme) => ({ color: theme.colors.accentForeground });
const ThemedListEnd = withUnistyles(ListEnd);
const litQueuedIcon = <ThemedListEnd size={PILL_ICON_SIZE} uniProps={litIconColorMapping} />;

// Plain styles: Reanimated's views must not carry theme-driven ones (docs/unistyles.md).
const motionStyles = {
  ...NativeStyleSheet.create({
    flight: { position: "absolute", maxWidth: MAX_WIDTH },
    unplaced: { opacity: 0 },
    gone: { opacity: 0 },
  }),
  fade: {
    flex: 1,
    transitionProperty: "opacity",
    transitionDuration: LAND_FADE_MS,
    transitionTimingFunction: "ease",
  } as const,
};

const styles = StyleSheet.create((theme) => ({
  // No height of its own: it only says where the composer's top left corner is.
  layer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 0,
    pointerEvents: "none",
  },
  body: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
  raised: { ...theme.shadow.sm },
  label: {
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.accentForeground,
  },
  said: {
    position: "absolute",
    width: 1,
    height: 1,
    overflow: "hidden",
    opacity: 0,
  },
}));
