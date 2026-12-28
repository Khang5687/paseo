import { useCallback, useRef, type SyntheticEvent } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { MediaPlayerProps } from "./types";

const videoStyle = { width: "100%", height: "100%", objectFit: "contain" } as const;
const audioStyle = { width: "100%", maxWidth: 480 } as const;

/** The browser's own player with its native controls. It never plays until the user asks. */
export function MediaPlayer({ url, kind, testID, onError }: MediaPlayerProps) {
  const moment = useRef({ time: 0, playing: false });
  const handleError = useCallback(() => onError(url), [onError, url]);
  const handleTimeUpdate = useCallback((event: SyntheticEvent<HTMLMediaElement>) => {
    const { currentTime, paused, readyState } = event.currentTarget;
    // Taking a new URL sets the time to 0 and reports that before anything has loaded.
    if (readyState === HTMLMediaElement.HAVE_NOTHING) return;
    moment.current = { time: currentTime, playing: !paused };
  }, []);
  const handleLoadedMetadata = useCallback((event: SyntheticEvent<HTMLMediaElement>) => {
    const { time, playing } = moment.current;
    if (time === 0) return;
    event.currentTarget.currentTime = time;
    if (playing) event.currentTarget.play().catch(() => undefined);
  }, []);
  if (kind === "audio") {
    return (
      <View style={styles.audioContainer}>
        <audio
          data-testid={testID}
          src={url}
          controls
          preload="metadata"
          style={audioStyle}
          onError={handleError}
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={handleLoadedMetadata}
        />
      </View>
    );
  }
  return (
    <View style={styles.videoContainer}>
      <video
        data-testid={testID}
        src={url}
        controls
        playsInline
        preload="metadata"
        style={videoStyle}
        onError={handleError}
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleLoadedMetadata}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  videoContainer: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
  audioContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
    backgroundColor: theme.colors.surface0,
  },
}));
