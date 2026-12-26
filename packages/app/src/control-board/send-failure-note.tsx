import type { ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { BOARD } from "./board-colors";
import { Lamp } from "./parts";
import type { SendFailure } from "./place-store";
import { boardText } from "./text-size";

/** On the card of a chat the last SEND did not reach: his answers are safe, and why it failed. */
export function SendFailureNote({
  failure,
  testID,
}: {
  failure: SendFailure;
  testID: string;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.note} testID={testID} accessibilityRole="alert">
      <View style={styles.lamp}>
        <Lamp on tone="red" small />
      </View>
      <View style={styles.words}>
        <Text style={styles.title}>{t("board.notSentRetry")}</Text>
        {failure.reason ? <Text style={styles.reason}>{failure.reason}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  note: {
    flexDirection: "row",
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: BOARD.red,
    backgroundColor: BOARD.card,
  },
  lamp: {
    paddingTop: 5,
  },
  words: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  title: {
    color: BOARD.text,
    fontSize: boardText(theme, 15),
    lineHeight: boardText(theme, 20),
    fontWeight: "600",
  },
  reason: {
    color: BOARD.red,
    fontSize: boardText(theme, 14),
    lineHeight: boardText(theme, 19),
  },
}));
