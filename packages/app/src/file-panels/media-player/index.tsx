import { useEventListener } from "expo";
import { useVideoPlayer, VideoView, type VideoSource } from "expo-video";
import { useRef } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { MediaPlayerProps } from "./types";

/**
 * The platform player (AVPlayerViewController, Media3) with its native controls, for video and
 * audio alike. It never plays until the user asks.
 */
export function MediaPlayer({ url, kind, moment, testID, onError }: MediaPlayerProps) {
  const resumed = useRef<string | null>(null);
  // Every URL gets a player of its own.
  const player = useVideoPlayer(sourceOf(url), (created) => {
    created.timeUpdateEventInterval = 1;
  });
  useEventListener(player, "statusChange", ({ status }) => {
    if (status === "error") onError(url);
    if (status !== "readyToPlay" || resumed.current === url) return;
    resumed.current = url;
    if (moment.time > 0) player.currentTime = moment.time;
    if (moment.playing) player.play();
  });
  useEventListener(player, "timeUpdate", ({ currentTime }) => {
    if (resumed.current === url) moment.time = currentTime;
  });
  useEventListener(player, "playingChange", ({ isPlaying }) => {
    // A player that waits for the host or broke off stops too. Only a pause by the user counts.
    if (isPlaying || player.status === "readyToPlay") moment.playing = isPlaying;
  });
  return (
    <View style={kind === "audio" ? styles.audioContainer : styles.videoContainer}>
      <VideoView
        testID={testID}
        player={player}
        nativeControls
        contentFit="contain"
        style={kind === "audio" ? styles.audio : styles.video}
      />
    </View>
  );
}

/** The phone finds out what a file is by itself, except for a list of pieces. */
function sourceOf(url: string): VideoSource {
  return url.endsWith(".m3u8") ? { uri: url, contentType: "hls" } : url;
}

const styles = StyleSheet.create((theme) => ({
  videoContainer: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
  video: { flex: 1 },
  audioContainer: {
    flex: 1,
    justifyContent: "center",
    padding: theme.spacing[4],
    backgroundColor: theme.colors.surface0,
  },
  audio: { width: "100%", height: 160 },
}));
