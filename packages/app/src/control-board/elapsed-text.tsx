import { useCallback, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { Animated, StyleSheet, Text, View } from "react-native";
import type { ElapsedTextProps } from "./elapsed-text-props";
import { elapsedSecondDigits, formatElapsedLead, formatElapsedMinutes } from "./model";
import { readTick, subscribeSeconds, useNowText } from "./use-now";

// On a phone or tablet a text that React renders each second fills the memory within the hour
// (docs/control-board.md, "Left open for hours"). So React renders the hours and minutes, and the
// two digits of the seconds are all there: a tick only tells the native animation driver which one
// shows. That is no render and no shadow tree commit, as in `components/synced-loader`.

/** One digit's place: `count` digits on top of each other, of which the driver shows one. */
function createPlace(start: number, count: number) {
  const value = new Animated.Value(start, { useNativeDriver: true });
  const digits = Array.from({ length: count }, (_, digit) => ({
    digit,
    shown: {
      opacity: value.interpolate({
        inputRange: [digit - 1, digit, digit + 1],
        outputRange: [0, 1, 0],
        extrapolate: "clamp",
      }),
    },
  }));
  let last = start;
  return {
    digits,
    show(digit: number): void {
      if (digit === last) return;
      last = digit;
      value.setValue(digit);
    },
  };
}

type Place = ReturnType<typeof createPlace>;

function DigitPlace({
  place,
  style,
}: {
  place: Place;
  style: ElapsedTextProps["style"];
}): ReactElement {
  return (
    <View>
      {place.digits.map(({ digit, shown }) => (
        // The first one gives the place its size.
        <Animated.View key={digit} style={[digit > 0 ? StyleSheet.absoluteFill : null, shown]}>
          <Text style={style}>{digit}</Text>
        </Animated.View>
      ))}
    </View>
  );
}

/** The two digits after `lead`, which is the text React has on screen before them. */
function Seconds({ since, lead, style }: ElapsedTextProps & { lead: string }): ReactElement {
  const [places] = useState(() => {
    const now = elapsedSecondDigits(readTick() - since);
    return { tens: createPlace(now?.tens ?? 0, 6), ones: createPlace(now?.ones ?? 0, 10) };
  });
  useLayoutEffect(() => {
    const show = () => {
      const elapsed = readTick() - since;
      const digits = elapsedSecondDigits(elapsed);
      // The driver is faster than React's render. When a minute is full the old seconds stay until
      // the new `lead` is in place, or 17:58:59 reads 17:58:00 first.
      if (!digits || formatElapsedLead(elapsed) !== lead) return;
      places.tens.show(digits.tens);
      places.ones.show(digits.ones);
    };
    // The first reader starts the clock, so it comes before the first reading.
    const stop = subscribeSeconds(show);
    show();
    return stop;
  }, [lead, places, since]);
  return (
    <>
      <DigitPlace place={places.tens} style={style} />
      <DigitPlace place={places.ones} style={style} />
    </>
  );
}

/** The time since `since`, counting seconds. */
export function ElapsedText({ since, style }: ElapsedTextProps): ReactElement {
  const ref = useRef<Text>(null);
  const format = useCallback((now: number) => formatElapsedLead(now - since), [since]);
  const lead = useNowText(format, ref);
  return (
    <View
      style={styles.row}
      accessible
      accessibilityRole="text"
      accessibilityLabel={formatElapsedMinutes(readTick() - since)}
    >
      <Text ref={ref} style={style}>
        {lead}
      </Text>
      {lead.endsWith(":") ? <Seconds since={since} lead={lead} style={style} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
  },
});
