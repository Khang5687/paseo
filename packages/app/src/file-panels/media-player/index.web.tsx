import { useCallback, useEffect, useRef, type SyntheticEvent } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { attachPieces } from "./attach-pieces.web";
import type { MediaPlayerProps } from "./types";

const videoStyle = { width: "100%", height: "100%", objectFit: "contain" } as const;
const audioStyle = { width: "100%", maxWidth: 480 } as const;

/** The browser's own player with its native controls. It never plays until the user asks. */
export function MediaPlayer({ url, pieces, kind, moment, testID, onError }: MediaPlayerProps) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!video.current || !pieces) return;
    return attachPieces(video.current, {
      pieces,
      startAt: moment.time,
      onError: () => onError(url),
    });
  }, [moment, onError, pieces, url]);
  const handleError = useCallback(() => onError(url), [onError, url]);
  const handleTimeUpdate = useCallback(
    (event: SyntheticEvent<HTMLMediaElement>) => {
      const { currentTime, readyState } = event.currentTarget;
      // Taking a new URL sets the time to 0 and reports that before anything has loaded.
      if (readyState !== HTMLMediaElement.HAVE_NOTHING) moment.time = currentTime;
    },
    [moment],
  );
  const handlePlay = useCallback(() => {
    moment.playing = true;
  }, [moment]);
  const handlePause = useCallback(
    (event: SyntheticEvent<HTMLMediaElement>) => {
      // A player taken off the page pauses too. Only a pause the user sees counts.
      if (event.currentTarget.isConnected) moment.playing = false;
    },
    [moment],
  );
  const handleLoadedMetadata = useCallback(
    (event: SyntheticEvent<HTMLMediaElement>) => {
      if (moment.time > 0) event.currentTarget.currentTime = moment.time;
      if (moment.playing) event.currentTarget.play().catch(() => undefined);
    },
    [moment],
  );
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
          onPlay={handlePlay}
          onPause={handlePause}
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={handleLoadedMetadata}
        />
      </View>
    );
  }
  return (
    <View style={styles.videoContainer}>
      <video
        ref={video}
        data-testid={testID}
        data-quality={pieces ? "small" : "full"}
        src={pieces ? undefined : url}
        controls
        playsInline
        preload="metadata"
        style={videoStyle}
        onError={handleError}
        onPlay={handlePlay}
        onPause={handlePause}
        onTimeUpdate={handleTimeUpdate}
        // A jump that still waits for the host counts when another quality takes over.
        onSeeking={handleTimeUpdate}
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
