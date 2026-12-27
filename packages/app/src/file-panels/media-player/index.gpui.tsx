import { Text, View } from "react-native";
import type { MediaPlayerProps } from "./types";

export function MediaPlayer({ testID }: MediaPlayerProps) {
  return (
    <View testID={testID}>
      <Text>Video and sound are not available in the GPUI build yet.</Text>
    </View>
  );
}
